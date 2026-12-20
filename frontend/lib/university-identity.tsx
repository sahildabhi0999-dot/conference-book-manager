"use client";

import { createContext, useContext } from "react";
import { MeResponse } from "./admin-api";
import { canDeleteContent, canEditBooks, canManageStaff } from "./roles";

export type UniversityIdentity = {
  user: MeResponse;
  canEdit: boolean;
  canDelete: boolean;
  canManageStaff: boolean;
};

const UniversityIdentityContext = createContext<UniversityIdentity | null>(null);

export function UniversityIdentityProvider({
  user,
  children,
}: {
  user: MeResponse;
  children: React.ReactNode;
}) {
  return (
    <UniversityIdentityContext.Provider value={{
        user,
        canEdit: canEditBooks(user.role),
        canDelete: canDeleteContent(user.role),
        canManageStaff: canManageStaff(user.role),
      }}>
      {children}
    </UniversityIdentityContext.Provider>
  );
}

export function useUniversityIdentity(): UniversityIdentity {
  const value = useContext(UniversityIdentityContext);
  if (!value) throw new Error("useUniversityIdentity must be used inside UniversityShell.");
  return value;
}
