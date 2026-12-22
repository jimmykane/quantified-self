/** This prefix never inherits public-event access. The owner SDK reads bytes through Storage Rules. */
export function privateWorkoutPrefix(uid: string, eventID: string): string {
  return `users/${uid}/private-workouts/${eventID}/`;
}

export function isPrivateWorkoutPath(path: string | undefined): boolean {
  return !!path && /^users\/[^/]+\/private-workouts\/[^/]+\//.test(path);
}

interface WorkoutSource { path?: string }

interface WorkoutPrivacy {
  privateWorkout?: boolean;
  originalFile?: WorkoutSource;
  originalFiles?: readonly WorkoutSource[];
}

export function isPrivateWorkout(event: WorkoutPrivacy): boolean {
  const sources = Array.isArray(event.originalFiles) ? event.originalFiles : [];

  return event.privateWorkout === true || [event.originalFile, ...sources].some(source => isPrivateWorkoutPath(source?.path));
}
