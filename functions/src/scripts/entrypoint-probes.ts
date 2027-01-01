import { availableParallelism } from 'node:os';

// Each probe still starts a fresh Node process. Keep CI within its two-worker budget.
export const PROBE_LIMIT = Math.min(availableParallelism(), process.env.CI ? 2 : 4);

export async function runProbes(
  targets: readonly string[],
  check: (target: string) => Promise<void>,
): Promise<void> {
  const pending = targets.values();
  let stopped = false;

  async function worker(): Promise<void> {
    while (!stopped) {
      const item = pending.next();

      if (item.done) return;

      try {
        await check(item.value);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }

  // Drain in-flight children before the caller cleans up the temporary compile cache.
  const results = await Promise.allSettled(Array.from({ length: Math.min(PROBE_LIMIT, targets.length) }, worker));

  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}
