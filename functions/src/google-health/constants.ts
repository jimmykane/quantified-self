import { z } from 'zod';

export const googleExerciseTypeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/);
export const GOOGLE_HEALTH_WORKOUT_QUEUE = 'googleHealthAPIWorkoutQueue';
export const GOOGLE_HEALTH_TOKENS = 'googleHealthAPIAccessTokens';
