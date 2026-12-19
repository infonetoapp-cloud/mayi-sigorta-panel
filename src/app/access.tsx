import { createContext, useContext, type ReactNode } from 'react';

interface Access {
  owner: boolean;
  /** Background collaboration requires an active signed-in workspace. */
  activeSession?: boolean;
  documentsEnabled?: boolean;
  /** Member permission codes; null when unknown, in which case nothing is hidden. */
  permissions: readonly string[] | null;
}

const AccessContext = createContext<Access>({ owner: false, permissions: null });
export function useDocumentAccess() {
  const { activeSession, documentsEnabled, owner, permissions } = useContext(AccessContext);
  const has = (code: string) => owner || !!permissions?.includes(code);
  const read = !!activeSession && documentsEnabled === true && has('document.read');
  const upload = read && has('document.upload');
  return {
    read,
    upload,
    identity: upload && has('sensitive.identity.read') && has('sensitive.identity.write'),
    health: upload && has('sensitive.health.read') && has('sensitive.health.write'),
  };
}

// Sensitive identity permissions are explicit for owners as well as staff.
export function useCustomerIdentityEntry() {
  const { activeSession, owner, permissions } = useContext(AccessContext);
  return (
    !!activeSession &&
    !!permissions?.includes('sensitive.identity.read') &&
    permissions.includes('sensitive.identity.write') &&
    (owner || (permissions.includes('customer.read') && permissions.includes('customer.update')))
  );
}

export function useFinanceAccess() {
  const { activeSession, owner, permissions } = useContext(AccessContext);
  return (
    !!activeSession &&
    (owner ||
      ['customer.read', 'policy.read', 'finance.read'].every((code) => permissions?.includes(code)))
  );
}

export function usePresenceEnabled() {
  const { activeSession, owner, permissions } = useContext(AccessContext);
  return !!activeSession && (owner || !!permissions?.includes('customer.read'));
}

/** Shares the signed-in person's permissions so screens can hide actions they cannot use. */
export function AccessProvider({
  owner,
  permissions,
  activeSession,
  documentsEnabled,
  children,
}: Access & { children: ReactNode }) {
  return (
    <AccessContext.Provider value={{ owner, permissions, activeSession, documentsEnabled }}>
      {children}
    </AccessContext.Provider>
  );
}

/**
 * True when the person may use an action guarded by `code`. Only hides controls: the server
 * still checks every request.
 */
export function useCan(code: string): boolean {
  const { owner, permissions } = useContext(AccessContext);
  return owner || permissions === null || permissions.includes(code);
}
