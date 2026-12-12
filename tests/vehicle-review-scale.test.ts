// @vitest-environment node
// Opt-in. All mutations run on the throwaway D1 database in the local Worker.
import { expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { customerCoverageFixture } from './support/customer-coverage-fixture';
import { actors, portfolioRuntime } from './support/portfolio-runtime';
import type { VehicleIssue } from '../src/shared/vehicle-review';
type Fixture = Awaited<ReturnType<typeof customerCoverageFixture>>;
type Page = {
  items: { id: string; endDate: string; version: number; labels: { vehicleIssue: VehicleIssue } }[];
  nextCursor: string | null;
  hasMore: boolean;
};
const list =
  '/api/policies?vehicleReview=required&includeLabels=true&sort=end_date_asc&pageSize=20';
const policyId = (i: number, k: number) => 'vp-' + String(i).padStart(5, '0') + '-' + k;
const prefix = 'membership-coverage-a';
async function populate(f: Fixture, from: number, to: number) {
  const { db } = f;
  for (let start = from + 1; start <= to; start += 400) {
    const end = Math.min(start + 399, to);
    const seq =
      'WITH RECURSIVE n(i) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT i+1 FROM n WHERE i<?)';
    const sql = (query: string) => db.prepare(seq + ' ' + query).bind(start, end);
    await db.batch([
      sql(`INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id)
      SELECT 'vc-'||i,'agency-auth-test','INDIVIDUAL','Sentetik '||i,'Sentetik','Kişi '||i,'${prefix}' FROM n`),
      sql(`, cars(j) AS (VALUES(0),(1))
      INSERT INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate)
      SELECT 'car-'||i||'-'||j,'agency-auth-test','vc-'||i,json_object('plate',printf('34 %s %05d',CASE j WHEN 0 THEN 'A' ELSE 'B' END,i)),printf('34%s%05d',CASE j WHEN 0 THEN 'A' ELSE 'B' END,i) FROM n CROSS JOIN cars`),
      sql(`, lines(k,branch) AS (VALUES(0,'kasko'),(1,'trafik'),(2,'kasko'),(3,'trafik'),(4,'konut'))
      INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
      SELECT printf('vp-%05d-%d',i,k),'agency-auth-test','vc-'||i,'coverage-i','coverage-product-'||branch,'coverage-'||branch,'coverage-pay','${prefix}',printf('V-%05d-%d',i,k),printf('V%05d%d',i,k),date('2025-07-01','+'||(i%73)||' days'),date('2026-07-01','+'||(i%73)||' days'),10000,'TRY' FROM n CROSS JOIN lines`),
      sql(`, lines(k) AS (VALUES(0),(1),(2),(3))
      INSERT INTO policy_vehicle_snapshots(policy_id,agency_id,customer_id,vehicle_id,vehicle_version,details_json)
      SELECT printf('vp-%05d-%d',i,k),v.agency_id,v.customer_id,v.id,v.version,v.details_json FROM n CROSS JOIN lines
      JOIN customer_vehicles v ON v.id='car-'||i||'-'||(k/2)
      WHERE NOT(i%40=1 AND k=0)`),
      sql(
        `UPDATE customer_vehicles SET version=version+1,details_json=json_set(details_json,'$.model','Yeni') WHERE id IN (SELECT 'car-'||i||'-0' FROM n WHERE i%40=2)`,
      ),
      sql(
        `UPDATE customer_vehicles SET version=version+1,status='INACTIVE' WHERE id IN (SELECT 'car-'||i||'-1' FROM n WHERE i%40=3)`,
      ),
      sql(`, lines(k) AS (VALUES(0),(1),(2),(3),(4))
      INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id)
      SELECT printf('vr-%05d-%d',i,k),'agency-auth-test',printf('vp-%05d-%d',i,k),'${prefix}' FROM n CROSS JOIN lines`),
    ]);
  }
}
function expected(count: number) {
  const rows: { id: string; day: number; issue: VehicleIssue }[] = [];
  for (let i = 1; i <= count; i++) {
    const put = (k: number, issue: VehicleIssue) =>
      rows.push({ id: policyId(i, k), day: i % 73, issue });
    switch (i % 40) {
      case 1:
        put(0, 'MISSING');
        break;
      case 2:
        put(0, 'CHANGED');
        put(1, 'CHANGED');
        break;
      case 3:
        put(2, 'INACTIVE');
        put(3, 'INACTIVE');
        break;
    }
  }
  return rows.sort((a, b) => a.day - b.day || (a.id < b.id ? -1 : 1));
}
it.skipIf(process.env.MAYI_VEHICLE_SCALE !== '1')(
  'checks vehicle review coverage, concurrent reads and corrections across pages',
  async () => {
    const { runtime, origin } = await portfolioRuntime();
    const dir = 'dist/release-audit/vehicle-review';
    const report: Record<string, unknown>[] = [];
    try {
      await mkdir(dir, { recursive: true });
      const f = await customerCoverageFixture(undefined, runtime);
      await f.db
        .prepare(
          "UPDATE insurance_branches SET supports_vehicle_details=1,version=version+1 WHERE id IN ('coverage-kasko','coverage-trafik')",
        )
        .run();
      const staff = await actors(f);
      async function read(path: string, cookie = staff[0]!) {
        const res = await runtime.dispatchFetch(origin + path, { headers: { cookie } });
        const body = (await res.json()) as { data: Page };
        expect(res.status, path).toBe(200);
        return body.data;
      }
      for (const size of [15000, 100000]) {
        const count = size / 5;
        await populate(f, size === 15000 ? 0 : 3000, count);
        const rows = expected(count);
        expect(await f.db.prepare('SELECT count(*) AS total FROM policies').first('total')).toBe(
          size,
        );
        const url = (cursor: string | null) =>
          list + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
        const check = (page: Page, want: typeof rows) => {
          expect(page.items.map((x) => [x.id, x.labels.vehicleIssue])).toEqual(
            want.slice(0, 20).map((x) => [x.id, x.issue]),
          );
          expect(page.hasMore).toBe(want.length > 20);
          expect(Boolean(page.nextCursor)).toBe(page.hasMore);
        };
        const cursor = (row: (typeof rows)[number]) =>
          btoa(
            JSON.stringify([
              new Date(Date.UTC(2026, 6, 1 + row.day)).toISOString().slice(0, 10),
              row.id,
            ]),
          );
        const offset = rows.length - 25;
        const probes = [
          ['first', list, rows],
          [
            'wide',
            list + '&search=V-0&searchMode=prefix',
            rows.filter((x) => x.id.startsWith('vp-0')),
          ],
          ['deep', url(cursor(rows[offset - 1]!)), rows.slice(offset)],
          [
            'date',
            list + '&endFrom=2026-08-01&endTo=2026-08-15',
            rows.filter((x) => x.day >= 31 && x.day <= 45),
          ],
          [
            'exact',
            list + '&search=V-00001-0&searchMode=exact',
            rows.filter((x) => x.id === policyId(1, 0)),
          ],
          [
            'prefix',
            list + '&search=V-001&searchMode=prefix',
            rows.filter((x) => x.id.startsWith('vp-001')),
          ],
        ] as const;
        for (const [name, path, want] of probes) {
          check(await read(path), want);
          const times: number[] = [];
          for (let round = 0; round < 3; round++) {
            await Promise.all(
              staff.map(async (cookie) => {
                const start = performance.now();
                const page = await read(path, cookie);
                times.push(Math.round(performance.now() - start));
                check(page, want);
              }),
            );
          }
          times.sort((a, b) => a - b);
          const result = {
            size,
            name,
            users: staff.length,
            n: times.length,
            p50: times[Math.ceil(times.length * 0.5) - 1],
            p95: times[Math.ceil(times.length * 0.95) - 1],
            max: times.at(-1),
          };
          report.push(result);
          console.info('VEHICLE_SCALE', JSON.stringify(result));
          await writeFile(dir + '/results.json', JSON.stringify(report, null, 2));
        }
        async function scan() {
          let next: string | null = null;
          const start = performance.now();
          const seen = new Set<string>();
          const cursors: (string | null)[] = [];
          let pages = 0;
          do {
            cursors.push(next);
            const page = await read(url(next));
            check(page, rows.slice(seen.size));
            for (const item of page.items) {
              expect(seen.has(item.id)).toBe(false);
              seen.add(item.id);
            }
            next = page.nextCursor;
            pages++;
          } while (next);
          expect(seen.size).toBe(rows.length);
          return {
            cursors,
            pages,
            found: seen.size,
            scanMs: Math.round(performance.now() - start),
          };
        }
        const { cursors, ...totals } = await scan();
        const summary = { size, ...totals };
        console.info('VEHICLE_SCAN', JSON.stringify(summary));
        report.push(summary);
        if (size === 100000) {
          const csrf = await f.csrf(f.member);
          const repairs: string[] = [];
          for (const index of [rows.length - 1, 39, 19, 0]) {
            const row = rows[index]!;
            const customer = Number(row.id.split('-')[1]);
            const k = Number(row.id.at(-1));
            const vehicleId = 'car-' + customer + '-' + Math.floor(k / 2);
            if (row.issue === 'INACTIVE') {
              // Both policies on this car now have an older snapshot. Neither should disappear.
              await f.db
                .prepare(
                  "UPDATE customer_vehicles SET status='ACTIVE',version=version+1 WHERE id=? AND status='INACTIVE'",
                )
                .bind(vehicleId)
                .run();
              for (const related of rows)
                if (related.id.startsWith(row.id.slice(0, -1))) related.issue = 'CHANGED';
            }
            const vehicleVersion = await f.db
              .prepare('SELECT version FROM customer_vehicles WHERE id=?')
              .bind(vehicleId)
              .first('version');
            const res = await f.request(
              '/api/policies/' + row.id + '/vehicle',
              'PUT',
              f.member,
              { expectedVersion: 1, vehicleId, vehicleVersion },
              csrf,
              { 'idempotency-key': crypto.randomUUID() },
            );
            expect(res.status, row.id).toBe(200);
            repairs.push(row.id);
            rows.splice(index, 1);
            const boundary = Math.floor(index / 20) * 20;
            check(await read(url(cursors[boundary / 20]!)), rows.slice(boundary));
          }
          const refreshed = await scan();
          expect(
            await f.db
              .prepare(
                "SELECT count(*) AS n FROM renewal_opportunities WHERE state='CONTACT_PENDING' AND version=1",
              )
              .first('n'),
          ).toBe(size);
          report.push({
            size,
            repairs,
            remaining: refreshed.found,
            pagesAfter: refreshed.pages,
            renewalsUnchanged: size,
          });
        }
        await writeFile(dir + '/results.json', JSON.stringify(report, null, 2));
      }
    } finally {
      await runtime.dispose();
    }
  },
  900000,
);
