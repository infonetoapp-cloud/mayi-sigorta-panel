import type { RenewalStateCode } from './types';
import type { PolicyVehicle } from './vehicles';
export const renewalStateLabels: Record<RenewalStateCode, string> = {
  CONTACT_PENDING: 'Açık',
  CONTACTED: 'Görüşüldü',
  QUOTE_PREPARING: 'Teklif hazırlanıyor',
  QUOTE_SENT: 'Teklif gönderildi',
  AWAITING_RESPONSE: 'Yanıt bekleniyor',
  WON: 'Yenilendi',
  LOST: 'Yenilenmedi',
  VOIDED: 'Geçersiz',
};
export interface RenewalBrowseItem {
  readonly id: string;
  readonly state: RenewalStateCode;
  readonly version: number;
  readonly closedAt: string | null;
  readonly customer: { id: string; displayName: string };
  readonly policy: {
    id: string;
    number: string;
    vehicleLabel?: string;
    vehicleIssue?: import('./vehicle-review').VehicleIssue;
    startDate: string;
    endDate: string;
    insurerName: string;
    branchName: string;
    grossPremiumMinor: number;
    currency: string;
    status: 'ACTIVE' | 'CANCELLED' | 'VOIDED';
  };
  readonly isOpen: boolean;
  readonly parentArchived: boolean;
  readonly renewalAvailableOn?: string;
  /** Agency opportunity, independent of the employee's private call schedule. */
  readonly opportunity?: {
    caseId: string;
    cycleDate: string | null;
    dateBasis: 'KNOWN_END_DATE' | 'MANUAL';
  };
  readonly nextFollowup?: {
    dueAt: string;
    caseId: string;
    cycleDate: string | null;
    dateBasis: 'KNOWN_END_DATE' | 'MANUAL';
  };
  /** Open renewal follow-up the reader may see. */
  readonly followupDueAt?: string;
  /** True when the reader sees every follow-up, so a missing followupDueAt means none is planned. */
  readonly followupKnown?: boolean;
}
export interface RenewalBrowseDetail extends RenewalBrowseItem {
  readonly issuedPolicyId?: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly referenceName: string | null;
  readonly insurerCustomerNumber: string | null;
  readonly vehicle: PolicyVehicle | null;
  /** Who closed the renewal and, for a loss, why. Present only on closed renewals. */
  readonly closure?: {
    readonly reason: string | null;
    readonly note: string | null;
    readonly closedByName: string | null;
  };
}
export interface RenewalBrowsePage {
  readonly previews?: readonly Pick<
    RenewalBrowseItem,
    'customer' | 'policy' | 'renewalAvailableOn'
  >[];
  readonly tracking?: readonly import('./sales').TrackingItem[];
  readonly items: readonly RenewalBrowseItem[];
  readonly nextCursor: string | null;
}
