import { literalTurkishSearch } from '../db/literal-search';
import { normalizePlate } from '../../shared/vehicles';
import { normalizePolicyNumber } from '../policies/validation';
import {
  customerIdsMatchingSql,
  customerSearchTokens,
  CustomerSearchTermError,
  prefixUpperBound,
} from './search-terms';

export function searchCustomers(agencyId: string, text: string) {
  try {
    return customerIdsMatchingSql(agencyId, customerSearchTokens(text));
  } catch (e) {
    if (e instanceof CustomerSearchTermError) return null;
    throw e;
  }
}

// Use the plate recorded for that period. Never attribute the vehicle's current plate to an older policy.
export function plateSql(column: string) {
  return `upper(replace(replace(replace(replace(replace(replace(${column},' ',''),'-',''),'.',''),'/',''),'ı','I'),'İ','I'))`;
}
export function identifiers(agencyId: string, text: string) {
  const selects: string[] = [],
    params: string[] = [];
  let number: string;
  try {
    number = normalizePolicyNumber(text);
  } catch {
    return { selects, params };
  }
  if (number.length < 2) return { selects, params };
  selects.push(
    'SELECT sp.id FROM policies sp WHERE sp.agency_id=? AND sp.normalized_policy_number>=? AND sp.normalized_policy_number<?',
  );
  params.push(agencyId, number, prefixUpperBound(number));
  const plate = normalizePlate(text);
  if (plate && /^[0-9]{2}[A-Z]{1,3}[0-9]{0,5}$/.test(plate)) {
    selects.push(
      `SELECT v.policy_id FROM policy_vehicle_snapshots v WHERE v.agency_id=? AND ${plateSql("json_extract(v.details_json,'$.plate')")} LIKE ?`,
    );
    params.push(agencyId, plate + '%');
  }
  return { selects, params };
}

/** Apply only to rows already authorized for both customer and policy. */
export function portfolioMatch(
  agencyId: string,
  text: string,
  options: { customerOnly?: boolean; claim?: boolean } = {},
) {
  const compact = text.replace(/\s+/gu, '');
  const fields = ['c.display_name'];
  if (!options.customerOnly) {
    fields.push(
      'p.policy_number',
      "coalesce((SELECT json_extract(v.details_json,'$.plate') FROM policy_vehicle_snapshots v WHERE v.agency_id=p.agency_id AND v.policy_id=p.id),'')",
    );
  }
  if (options.claim) fields.push("coalesce(r.file_number,'')");
  const literal = literalTurkishSearch(`replace(${fields.join('||char(31)||')},' ','')`, compact);
  const predicates = [literal.predicate],
    params = [literal.needle];
  // Keep punctuation literal. The index truncates words at 64 characters.
  const match =
    /^[\p{L}\d\s()+.-]+$/u.test(text) && Array.from(text).length <= 64
      ? searchCustomers(agencyId, text)
      : null;
  if (match) {
    predicates.push(`c.id IN (${match.sql})`);
    params.push(...match.params);
  }
  const identifier = normalizePlate(text);
  if (!options.customerOnly && identifier && /[0-9]/.test(identifier)) {
    predicates.push('instr(p.normalized_policy_number,?)>0', `instr(${plateSql(fields[2]!)},?)>0`);
    params.push(identifier, identifier);
  }
  return { predicate: '(' + predicates.join(' OR ') + ')', params };
}
