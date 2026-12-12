export const vehicleIssues = ['MISSING', 'CHANGED', 'INACTIVE'] as const;
export type VehicleIssue = (typeof vehicleIssues)[number];
export const vehicleIssueLabels: Record<VehicleIssue, string> = {
  MISSING: 'Araç bağlı değil',
  CHANGED: 'Araç bilgisi değişti',
  INACTIVE: 'Bağlı araç pasif',
};
