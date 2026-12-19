// @vitest-environment node
// Opt in with MAYI_LOCAL_SCALE=1. Only an isolated Miniflare DB, never an external host.
import { it, expect } from 'vitest';
import { actors, portfolioRuntime } from './support/portfolio-runtime';
import { mkdir, writeFile } from 'node:fs/promises';
import { customerCoverageFixture } from './support/customer-coverage-fixture';

type Fixture = Awaited<ReturnType<typeof customerCoverageFixture>>;
async function populate({ db }: Fixture, from: number, to: number) {
  for (let lo = from + 1; lo <= to; lo += 2500) {
    const hi = Math.min(to, lo + 2499);
    const numbers =
      'WITH RECURSIVE n(i) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT i+1 FROM n WHERE i<?)';
    await db.batch([
      db
        .prepare(
          `${numbers}
      INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id)
      SELECT 'bulk-'||i,'agency-auth-test','INDIVIDUAL','Sentetik'||(i%500)||' Kayit'||i,'Sentetik'||(i%500),'Kayit'||i,'membership-coverage-a' FROM n`,
        )
        .bind(lo, hi),
      db
        .prepare(
          `${numbers}
      INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency)
      SELECT 'bp-'||i,'agency-auth-test','bulk-'||i,'coverage-i','coverage-product-kasko','coverage-kasko','coverage-pay','membership-coverage-a',
      'SYN-'||printf('%06d',i),'SYN'||printf('%06d',i),date('2025-01-01','+'||(i%365)||' days'),date('2026-01-01','+'||(i%365)||' days'),10000,'TRY' FROM n`,
        )
        .bind(lo, hi),
      db
        .prepare(
          `${numbers}
      INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id)
      SELECT 'br-'||i,'agency-auth-test','bp-'||i,'membership-coverage-a' FROM n`,
        )
        .bind(lo, hi),
    ]);
  }
  for (const name of ['customers', 'policies', 'renewal_opportunities']) {
    expect(await db.prepare('SELECT count(*) as total FROM ' + name).first('total')).toBe(to);
  }
}

it.skipIf(process.env.MAYI_LOCAL_SCALE !== '1')(
  'measures warm staff reads at 15k and 100k on disposable D1',
  async () => {
    const { runtime, origin } = await portfolioRuntime();
    const results: {
      size: number;
      route: string;
      users: number;
      n: number;
      p50: number;
      p95: number;
      max: number;
    }[] = [];
    const dir = 'dist/release-audit/portfolio';
    try {
      await mkdir(dir, { recursive: true });
      const f = await customerCoverageFixture(undefined, runtime);
      const cookies = await actors(f);
      for (const size of [15000, 100000]) {
        await populate(f, size === 15000 ? 0 : 15000, size);
        const probes = [
          ['renewals', '/api/renewals?view=OPEN&limit=20', 'br-'],
          ['near', '/api/renewals?view=OPEN&limit=20&from=2026-12-12&to=2026-12-19', 'br-'],
          ['renewal-prefix', '/api/renewals?view=OPEN&limit=20&q=Sentetik17', 'br-'],
          ['renewal-search', '/api/renewals?view=OPEN&limit=20&q=Kayit', 'br-'],
          [
            'policy-search',
            '/api/policies?searchMode=prefix&sort=end_date_asc&pageSize=20&includeLabels=true&search=SYN-',
            'bp-',
          ],
          [
            'policy-name-search',
            '/api/policies?searchMode=any&sort=end_date_asc&pageSize=20&includeLabels=true&search=ayit',
            'bp-',
          ],
          ['customer-search', '/api/customers?limit=20&include=coverage&search=Kayit', 'bulk-'],
          ['policies', '/api/policies?pageSize=20&sort=end_date_asc&includeLabels=true', 'bp-'],
          ['customers', '/api/customers?limit=20&include=coverage', 'bulk-'],
          [
            'customer-prefix',
            '/api/customers?limit=20&include=coverage&search=Sentetik17',
            'bulk-',
          ],
        ] as const;
        for (const [route, base, prefix] of probes) {
          const read = async (cookie: string, i: number) => {
            const id = size - i;
            const lookup = route.endsWith('search');
            const path =
              base + (lookup ? String(id).padStart(route === 'policy-search' ? 6 : 1, '0') : '');
            const start = performance.now();
            const res = await runtime.dispatchFetch(origin + path, { headers: { cookie } });
            const body = (await res.json()) as {
              data: {
                items: {
                  id: string;
                  coverage?: { available: boolean };
                  policy?: { endDate: string };
                }[];
              };
            };
            const ms = performance.now() - start;
            expect(res.status, route).toBe(200);
            expect(body.data.items.length, route).toBe(lookup ? 1 : 20);
            expect(new Set(body.data.items.map((row) => row.id)).size).toBe(body.data.items.length);
            if (route.startsWith('customer'))
              expect(body.data.items.every((row) => row.coverage?.available)).toBe(true);
            if (route === 'near')
              expect(
                body.data.items.every(
                  ({ policy }) =>
                    policy && policy.endDate >= '2026-12-12' && policy.endDate <= '2026-12-19',
                ),
              ).toBe(true);
            if (lookup) expect(body.data.items[0]?.id, route).toBe(prefix + id);
            return Math.round(ms);
          };
          await read(cookies[0]!, 0);
          const times: number[] = [];
          const users = 20;
          for (let round = 0; round < 3; round++) {
            times.push(
              ...(await Promise.all(
                cookies.slice(0, users).map((cookie, i) => read(cookie, round * users + i)),
              )),
            );
          }
          times.sort((a, b) => a - b);
          const row = {
            size,
            route,
            users,
            n: times.length,
            p50: times[Math.ceil(times.length / 2) - 1]!,
            p95: times[Math.ceil(times.length * 0.95) - 1]!,
            max: times.at(-1)!,
          };
          results.push(row);
          console.info('PORTFOLIO', JSON.stringify(row));
        }
      }
      await writeFile(dir + '/workerd.json', JSON.stringify(results, null, 2));
    } finally {
      await runtime.dispose();
    }
  },
  600000,
);
