import { createContext, useContext, type ReactNode } from 'react';

interface Access {
  owner: boolean;
  /** Member permission codes; null when unknown, in which case nothing is hidden. */
  permissions: readonly string[] | null;
}

const AccessContext = createContext<Access>({ owner: false, permissions: null });

/** Shares the signed-in person's permissions so screens can hide actions they cannot use. */
export function AccessProvider({ owner, permissions, children }: Access & { children: ReactNode }) {
  return <AccessContext.Provider value={{ owner, permissions }}>{children}</AccessContext.Provider>;
}

/**
 * True when the person may use an action guarded by `code`. Only hides controls: the server
 * still checks every request.
 */
export function useCan(code: string): boolean {
  const { owner, permissions } = useContext(AccessContext);
  return owner || permissions === null || permissions.includes(code);
}
