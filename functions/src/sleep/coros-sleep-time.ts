import { z } from 'zod';
import { SLEEP_PROVIDERS } from '../../../shared/sleep';
import type { CorosSleepTiming } from '../../../shared/coros-sleep-time';

const COROS_SLEEP_TIMING_SCHEMA = z.object({
    source: z.object({ provider: z.literal(SLEEP_PROVIDERS.COROSAPI), sourceSessionKey: z.string(), receivedAtMs: z.number().int().safe().nullable().optional() }),
    sleepDate: z.string(), startTimeMs: z.number().int().safe(), endTimeMs: z.number().int().safe(),
    timezoneOffsetSeconds: z.number().nullable().optional(), isNap: z.boolean(),
});

/** Parse only the internal timing fields needed for current-day interpretation and the repair preview. */
export function parseCorosSleepTiming(data: Parameters<typeof COROS_SLEEP_TIMING_SCHEMA.safeParse>[0]): CorosSleepTiming | null {
    const parsed = COROS_SLEEP_TIMING_SCHEMA.safeParse(data);

    return parsed.success ? parsed.data : null;
}
