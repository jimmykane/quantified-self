export const BENCHMARK_REPORT_PATH = 'user/:userID/event/:eventID/benchmark';
export const BENCHMARK_ANALYSIS_PATH = `${BENCHMARK_REPORT_PATH}/analysis`;

export function benchmarkReportCommands(ownerID: string, eventID: string, analysis = false): string[] {
  return ['/user', ownerID, 'event', eventID, 'benchmark', ...(analysis ? ['analysis'] : [])];
}
