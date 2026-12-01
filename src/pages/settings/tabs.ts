export const settingsTabs = {
  profile: () => import("./profile"),
  appearance: () => import("./appearance"),
  privacy: () => import("./privacy"),
  notifications: () => import("./notifications"),
  account: () => import("./account"),
  applications: () => import("./applications"),
  data: () => import("./data"),
};

export type SettingsTab = keyof typeof settingsTabs;

export const isSettingsTab = (tab: string): tab is SettingsTab => Object.hasOwn(settingsTabs, tab);
