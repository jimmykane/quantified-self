import { describe, expect, it } from 'vitest';
import { PROBE_LIMIT, runProbes } from './entrypoint-probes';

describe('entrypoint probe scheduling', () => {
  it('covers every target exactly once within the worker budget', async () => {
    const targets = Array.from({ length: 12 }, (_, i) => String(i));
    const seen: string[] = [];
    let active = 0;
    let peak = 0;
    await runProbes(targets, async target => {
      seen.push(target);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
    });

    expect(seen).toEqual(targets);
    expect(peak).toBe(PROBE_LIMIT);
    expect(peak).toBeLessThanOrEqual(process.env.CI ? 2 : 4);
    expect(active).toBe(0);
  });

  it('stops scheduling on error, waits for started probes and fails the check', async () => {
    const finished: string[] = [];
    const targets = Array.from({ length: PROBE_LIMIT + 2 }, (_, i) => String(i));
    await expect(runProbes(targets, async target => {
      if (target === '0') throw new Error('bad endpoint');

      await Promise.resolve();
      finished.push(target);
    })).rejects.toThrow('bad endpoint');
    expect(finished).toEqual(targets.slice(1, PROBE_LIMIT));
  });
});
