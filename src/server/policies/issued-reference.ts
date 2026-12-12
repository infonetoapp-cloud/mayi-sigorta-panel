import { evaluateAuthorization } from '../auth/authorization';
import type { AuthenticatedUserContext } from '../auth/identity';

// Only a unique, current result can be the single shortcut. Never guess from the
// customer's latest policy, or expose a different policyholder's record.
export async function issuedPolicyReference(
  db: D1Database,
  context: AuthenticatedUserContext,
  customerId: string,
  source: { renewalId: string } | { caseId: string; version: number },
): Promise<{ issuedPolicyId?: string }> {
  const agencyId = context.memberships[0]?.agencyId;
  if (!agencyId) return {};
  const renewal = 'renewalId' in source;
  const target = renewal
    ? `SELECT l.new_policy_id AS id FROM renewal_policy_links l
       JOIN renewal_opportunities r ON r.id=l.renewal_id AND r.agency_id=l.agency_id
       WHERE l.agency_id=? AND l.renewal_id=? AND l.status='ACTIVE' AND r.state='WON'`
    : `SELECT w.policy_id AS id FROM sales_case_policy_results w
       JOIN sales_cases s ON s.agency_id=w.agency_id AND s.id=w.case_id AND s.version=w.case_version
       WHERE w.agency_id=? AND w.case_id=? AND w.case_version=? AND s.result='WON'`;
  const args = renewal ? [source.renewalId] : [source.caseId, source.version];
  const row = await db
    .prepare(
      `WITH target AS (${target})
    SELECT p.id,p.branch_id,p.assignee_membership_id,c.assignee_membership_id AS customer_assignee,b.data_classification
    FROM policies p
    JOIN customers c ON c.agency_id=p.agency_id AND c.id=p.customer_id
    JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id
    WHERE p.agency_id=? AND p.customer_id=? AND p.id=(SELECT min(id) FROM target HAVING count(*)=1)`,
    )
    .bind(agencyId, ...args, agencyId, customerId)
    .first<{
      id: string;
      branch_id: string;
      assignee_membership_id: string;
      customer_assignee: string;
      data_classification: string;
    }>();
  if (!row) return {};
  const permission = await evaluateAuthorization(db, {
    context,
    action: row.data_classification === 'HEALTH' ? 'policy.health.read' : 'policy.read',
    resource: {
      agencyId,
      branchId: row.branch_id,
      assigneeMembershipId: row.assignee_membership_id,
      customerAssigneeMembershipId: row.customer_assignee,
    },
  });
  return permission.decision === 'ALLOW' ? { issuedPolicyId: row.id } : {};
}
