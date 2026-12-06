import { createContext, useContext, useRef, type ReactNode } from 'react';
export interface CustomerListFilters {
  search: string;
  type: string;
  reference: string;
  referenceMembershipId: string;
  occupation: string;
  age: { mode: string; min: string; max: string };
}
interface CustomerListContext extends CustomerListFilters {
  filter: CustomerListFilters;
  cursors: Array<string | null>;
}
type Memory = { current: CustomerListContext | null; entries: Map<string, CustomerListContext> };
const Context = createContext<Memory | null>(null);
/** Lives under the authenticated provider; no DTO cache, URL or browser storage. */
export function CustomerListContextProvider({ children }: { children: ReactNode }) {
  const memory = useRef<Memory>({ current: null, entries: new Map() });
  return <Context.Provider value={memory.current}>{children}</Context.Provider>;
}
export function useCustomerListContext() {
  return useContext(Context);
}

export function customerListReturnState(key: unknown) {
  return typeof key === 'string' ? { listPositionKey: key } : undefined;
}
