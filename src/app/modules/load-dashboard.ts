export function loadDashboard() {
  return import('./dashboard.module').then(({ DashboardModule }) => DashboardModule);
}
