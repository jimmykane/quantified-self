import type { OriginalFileMetaData } from './app-event.interface';
import { googleHealthSport } from './google-health-sport';
import { isPrivateWorkoutPath } from './private-workout';

/** Sports Lib rounds samples to seconds and can derive distance from a position.
 * Drop incomplete pairs from the parsing DOM before different times can collapse
 * into one slot. Keep other readings, including altitude nested under Position.
 */
export function prepareGoogleHealthTcx(xml: Document, exerciseType?: string): Document {
  // Resolve the sport before Sports Lib computes laps, pace and other derived data.
  if (exerciseType) {
    const activities = xml.getElementsByTagNameNS('*', 'Activity');
    const activity = activities.length === 1 ? activities.item(0) : null;

    if (activity) {
      const sport = googleHealthSport(exerciseType, activity.getAttribute('Sport'));

      if (sport) activity.setAttribute('Sport', sport);
    }
  }

  for (const position of Array.from(xml.getElementsByTagNameNS('*', 'Position'))) {
    const latitude = position.getElementsByTagNameNS('*', 'LatitudeDegrees').item(0);
    const longitude = position.getElementsByTagNameNS('*', 'LongitudeDegrees').item(0);
    const lat = Number(latitude?.textContent?.trim() || NaN);
    const lon = Number(longitude?.textContent?.trim() || NaN);

    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) continue;
    latitude?.parentNode?.removeChild(latitude);
    longitude?.parentNode?.removeChild(longitude);
  }

  return xml;
}

export type OriginalTcxSource = Pick<OriginalFileMetaData, 'path' | 'googleHealthExerciseType'>;

export function prepareOriginalTcx(xml: Document, file: OriginalTcxSource): Document {
  return isPrivateWorkoutPath(file.path) ? prepareGoogleHealthTcx(xml, file.googleHealthExerciseType) : xml;
}
