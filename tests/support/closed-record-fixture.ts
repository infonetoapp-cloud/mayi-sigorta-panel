/** Reproduces records closed before the archive commands were retired. */
export async function seedClosedRecord(
  db: D1Database,
  table: 'customers' | 'policies',
  id: string,
) {
  const reasonColumn = table === 'customers' ? 'archive_reason_code' : 'archive_reason';
  await db
    .prepare(
      `UPDATE ${table}
       SET archived_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           archived_by_membership_id=(
             SELECT id FROM agency_memberships
             WHERE agency_id=${table}.agency_id AND type='OWNER'
             ORDER BY id LIMIT 1
           ),
           ${reasonColumn}='HISTORICAL_RECORD',
           version=version+1,
           updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id=? AND archived_at IS NULL`,
    )
    .bind(id)
    .run();
}
