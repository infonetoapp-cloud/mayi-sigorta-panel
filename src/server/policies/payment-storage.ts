/** Keep the historical 2–36 column and its CHECK compatible with existing references. */
export function policyInstallmentStorage(count: number | null) {
  return count === 1 ? ([null, 1] as const) : ([count, null] as const);
}
