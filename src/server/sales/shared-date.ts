// Keep the creation and loss commitments intact for replay. Corrections are
// versioned case events, independent of any personal Task rescheduling.
export function sharedDate(alias: 'n' | 's', basis = false) {
  return `coalesce((SELECT h.${basis ? 'reason_code' : 'notes'} FROM sales_case_history h WHERE h.agency_id=${alias}.agency_id AND h.case_id=${alias}.id AND h.event_code='SHARED_DATE' ORDER BY h.case_version DESC LIMIT 1),${alias}.${basis ? 'date_basis' : 'cycle_date'})`;
}
