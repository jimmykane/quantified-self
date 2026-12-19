import { isPrivateWorkoutPath } from './private-workout';

/** Sports Lib rounds samples to seconds and can derive distance from a position.
 * Drop incomplete pairs from the parsing DOM before different times can collapse
 * into one slot. Keep other readings, including altitude nested under Position.
 */
export function prepareGoogleHealthTcx(xml: Document): Document {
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

export function prepareOriginalTcx(xml: Document, path: string): Document {
  return isPrivateWorkoutPath(path) ? prepareGoogleHealthTcx(xml) : xml;
}
