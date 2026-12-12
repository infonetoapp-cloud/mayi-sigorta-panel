import { z } from 'zod';
import type { AuthenticatedUserContext } from '../auth/identity';
import { customerAuthority, CustomerNoteError } from './notes';

const viewEvent = z.strictObject({ action: z.enum(['watch', 'leave']), view: z.uuid() });

// Each tab owns its temporary row. Only the names of other active members leave the server.
export async function customerPresence(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  body: unknown,
) {
  const parsed = viewEvent.safeParse(body);
  if (!parsed.success || !/^[A-Za-z0-9_.:-]{1,128}$/.test(customerId)) return null;
  const auth = await customerAuthority(db, context, customerId, false);
  if (auth.archived) throw new CustomerNoteError('NOT_FOUND', 404);
  const { agencyId, membershipId } = auth;
  const allowed = auth.sql + ' AND c.archived_at IS NULL';
  const key = [agencyId, customerId, membershipId, parsed.data.view];
  const now = Date.now();
  const leaving = parsed.data.action === 'leave';
  const update = leaving
    ? db
        .prepare(
          `DELETE FROM customer_presence WHERE agency_id=? AND customer_id=? AND membership_id=? AND view_id=? AND EXISTS(${allowed})`,
        )
        .bind(...key, ...auth.bindings)
    : db
        .prepare(
          `INSERT INTO customer_presence(agency_id,customer_id,membership_id,view_id,view_until)
    SELECT ?,?,?,?,? WHERE EXISTS(${allowed})
    ON CONFLICT(agency_id,customer_id,membership_id,view_id) DO UPDATE SET view_until=excluded.view_until
    WHERE view_until<=?`,
        )
        .bind(...key, now + 35000, ...auth.bindings, now + 15000);
  const batch = [
    db.prepare(allowed).bind(...auth.bindings),
    update,
    db
      .prepare('DELETE FROM customer_presence WHERE agency_id=? AND view_until<=?')
      .bind(agencyId, now),
  ];
  if (!leaving)
    batch.push(
      db
        .prepare(
          `
    SELECT COALESCE(NULLIF(trim(u.display_name),''),'Bir çalışan') AS name
    FROM customer_presence p
    JOIN agency_memberships m ON m.agency_id=p.agency_id AND m.id=p.membership_id AND m.status='ACTIVE'
    JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
    WHERE p.agency_id=? AND p.customer_id=? AND p.membership_id<>? AND p.view_until>?
      AND EXISTS(${allowed})
    GROUP BY m.id,u.display_name ORDER BY name,m.id`,
        )
        .bind(agencyId, customerId, membershipId, now, ...auth.bindings),
    );
  const result = await db.batch<{ name: string }>(batch);
  if (!result[0]?.results.length) throw new CustomerNoteError('NOT_FOUND', 404);
  return { viewers: leaving ? [] : result.at(-1)!.results.map((row) => row.name) };
}
