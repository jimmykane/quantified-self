import { z } from 'zod';
import { GOOGLE_HEALTH_IMPORT_ENABLED, GOOGLE_HEALTH_WEBHOOK_ENABLED } from '../../../shared/google-health';

export const googleHealthLiveEnabled = () => GOOGLE_HEALTH_IMPORT_ENABLED && GOOGLE_HEALTH_WEBHOOK_ENABLED;

export const googleExerciseTypeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/);
export const GOOGLE_WORKOUT_LEASE_MS = 10 * 60_000;
export const GOOGLE_HEALTH_WORKOUT_QUEUE = 'googleHealthAPIWorkoutQueue';
export const GOOGLE_HEALTH_INGRESS = 'googleHealthWebhookIngress';
export const GOOGLE_HEALTH_TOKENS = 'googleHealthAPIAccessTokens';
