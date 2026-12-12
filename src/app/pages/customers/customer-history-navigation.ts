import { isRecoveryAnalysisLocation } from '../../../shared/renewal-analysis';

function profileSource(state: unknown) {
  if (!state || typeof state !== 'object') return {};
  const source = state as Record<string, unknown>;
  return {
    renewalList: renewalListReturn(source)?.to,
    renewalOrigin: source.renewalOrigin,
    analysisCustomerList: isRecoveryAnalysisLocation(source.analysisCustomerList)
      ? source.analysisCustomerList
      : undefined,
  };
}

function profileReturn(
  state: unknown,
  customerId: string | undefined,
  section: 'history' | 'policies' | 'management',
) {
  if (!customerId || !state || typeof state !== 'object') return;
  const path = `/customers/${encodeURIComponent(customerId)}`;
  const key = section === 'history' ? 'customerHistoryUrl' : 'customerProfileUrl';
  const to = (state as Record<string, unknown>)[key];
  if (typeof to !== 'string') return;
  if (
    section === 'management' ? to !== path + '/advanced' : to !== path && !to.startsWith(path + '?')
  )
    return;
  if (section === 'policies' && new URLSearchParams(to.split('?')[1]).get('section') !== 'policies')
    return;
  if (!('listPositionKey' in state) || typeof state.listPositionKey !== 'string') return;
  return {
    to,
    state: {
      ...profileSource(state),
      listPositionKey: state.listPositionKey,
      customerProfileListPositionKey:
        'customerProfileListPositionKey' in state &&
        typeof state.customerProfileListPositionKey === 'string'
          ? state.customerProfileListPositionKey
          : null,
      workReturn:
        'workReturn' in state && typeof state.workReturn === 'string'
          ? state.workReturn
          : undefined,
    },
  };
}

export function customerHistoryReturn(state: unknown, customerId: string | undefined) {
  const origin = profileReturn(state, customerId, 'history');
  if (!origin) return;
  const entry: unknown = (state as Record<string, unknown>).customerHistoryEntry;
  return {
    ...origin,
    state: {
      ...origin.state,
      ...(typeof entry === 'string' ? { customerHistoryEntry: entry } : {}),
    },
  };
}

export function customerPoliciesReturn(state: unknown, customerId: string | undefined) {
  return profileReturn(state, customerId, 'policies');
}

export function customerPolicyFormReturn(state: unknown, customerId: string | undefined) {
  return customerPoliciesReturn(state, customerId) ?? customerHistoryReturn(state, customerId);
}

export function customerPoliciesUrl(customerId: string) {
  return `/customers/${encodeURIComponent(customerId)}?section=policies`;
}

export function customerManagementReturn(state: unknown, customerId: string | undefined) {
  return profileReturn(state, customerId, 'management');
}

export function renewalListReturn(
  state: { renewalList?: unknown; listPositionKey?: unknown } | null,
) {
  const to = state?.renewalList;
  if (typeof to !== 'string' || !/^\/renewals(?:\?[^#]*)?$/.test(to)) return;
  return {
    to,
    state: {
      listPositionKey:
        typeof state?.listPositionKey === 'string' ? state.listPositionKey : undefined,
    },
  };
}

export function renewalProfileReturn(state: unknown, customerId: string | undefined) {
  return renewalRecordReturn(state, customerId, 'customerId');
}

export function renewalRecordReturn(
  state: unknown,
  id: string | undefined,
  kind: 'customerId' | 'policyId',
) {
  if (!id || !state || typeof state !== 'object' || !('renewalOrigin' in state)) return;
  const origin = state.renewalOrigin;
  if (!origin || typeof origin !== 'object' || (origin as Record<string, unknown>)[kind] !== id)
    return;
  if (!('to' in origin) || typeof origin.to !== 'string') return;
  if (!/^\/renewals\/[\w.%:-]+(?:\?[^#]*)?$/.test(origin.to)) return;
  if (!('state' in origin) || !origin.state || typeof origin.state !== 'object') return;
  return { to: origin.to, state: origin.state as Record<string, unknown> };
}

export function customerProfileLinkState(
  state: {
    customerProfileListPositionKey?: string | null;
    renewalList?: string;
    renewalOrigin?: unknown;
    analysisCustomerList?: string;
    listPositionKey?: string;
    workReturn?: string;
  } | null,
  listUrl: string,
  listPositionKey: string,
) {
  return {
    ...profileSource(state),
    customerProfileUrl: listUrl,
    listPositionKey,
    customerProfileListPositionKey:
      state?.customerProfileListPositionKey === undefined
        ? (state?.listPositionKey ?? null)
        : state.customerProfileListPositionKey,
    workReturn: state?.workReturn,
  };
}

export function customerHistoryLinkState(
  state: Parameters<typeof customerProfileLinkState>[0],
  listUrl: string,
  listPositionKey: string,
) {
  const { customerProfileUrl, ...origin } = customerProfileLinkState(
    state,
    listUrl,
    listPositionKey,
  );
  return { ...origin, customerHistoryUrl: customerProfileUrl };
}
