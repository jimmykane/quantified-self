export const demoProfiles = {
  multisport: 'Alex · Multisport',
  runner: 'Sam · Runner',
  cyclist: 'Jamie · Cyclist',
} as const;

export const demoHistoryDays = [28, 56, 112, 140] as const;
export const demoDurations = [7, 14, 30] as const;

export const demoActions = {
  populate: 'Mark as demo and populate',
  refresh: 'Refresh history',
  verify: 'Verify data',
  extend: 'Extend access',
  expire: 'Expire now',
  reset: 'Reset and populate',
  remove: 'Remove demo and synthetic data',
  retry: 'Retry',
} as const;

export type DemoAction = keyof typeof demoActions;

export interface DemoConfig {
  profile: keyof typeof demoProfiles;
  history: typeof demoHistoryDays[number];
  activities: boolean;
  recovery: boolean;
  plans: boolean;
  routes: boolean;
}

export const defaultDemoConfig: DemoConfig = {
  profile: 'multisport', history: 112, activities: true, recovery: true, plans: true, routes: true,
};

export interface DemoCounts {
  events: number;
  routes: number;
  nights: number;
  sessions: number;
  days: number;
  measurements: number;
  workouts: number;
}

export interface DemoAccount {
  config: DemoConfig;
  counts: DemoCounts;
  anchor: number;
  through: number;
  expires: number;
  state: 'queued' | 'writing' | 'ready' | 'failed' | 'expired';
  phase: string;
  completedFiles: number;
  action: DemoAction;
  updated: number;
  verified: number | null;
}

export interface DemoRow {
  uid: string;
  email: string;
  demo: DemoAccount;
}

export interface DemoSelection {
  uid: string;
  action: DemoAction;
  duration: typeof demoDurations[number];
  config: DemoConfig;
}

export interface DemoPreview {
  email: string;
  token: string;
  demo: DemoAccount;
}

export type DemoRequest = { mode: 'list'; after?: string }
  | { mode: 'preview'; selection: DemoSelection }
  | { mode: 'confirm'; selection: DemoSelection; token: string };

export type DemoResponse = { rows: DemoRow[]; next: string | null } | DemoPreview;
