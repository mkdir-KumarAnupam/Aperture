"use client";

import React, { createContext, useContext } from "react";

const SettingsEnabledContext = createContext<boolean>(true);

export function AppCapabilitiesProvider({
  settingsEnabled,
  children,
}: {
  settingsEnabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <SettingsEnabledContext.Provider value={settingsEnabled}>
      {children}
    </SettingsEnabledContext.Provider>
  );
}

export function useSettingsEnabled(): boolean {
  return useContext(SettingsEnabledContext);
}
