import { FitBaseType as T, FitEncoder } from 'fit-file-parser/encoder';

export interface Original {
  name: string;
  extension: 'gpx' | 'fit' | 'tcx';
  bytes: Buffer;
}

// Fictional loops in the Bois de Vincennes. Vary radius, not the athlete's address.
function location(angle: number, radius: number) {
  return {
    lat: (48.826 + radius * Math.cos(angle) / 111_200).toFixed(6),
    lon: (2.445 + radius * Math.sin(angle) / 73_200).toFixed(6),
    altitude: Math.round(47 + 4 * Math.sin(2 * angle)),
  };
}

export function parkRoute(index: number, date: number): Original {
  const name = 'Demo park loop ' + (index + 1);

  const points = Array.from({ length: 181 }, (_, i) => {
    const p = location(i * Math.PI / 90, 380 + index * 95);

    return `<rtept lat="${p.lat}" lon="${p.lon}"><ele>${p.altitude}</ele></rtept>`;
  });

  return { name, extension: 'gpx', bytes: Buffer.from(
    `<gpx version="1.1" creator="QS Demo" xmlns="http://www.topografix.com/GPX/1/1"><metadata><time>${new Date(date).toISOString()}</time></metadata><rte><name>${name}</name>${points.join('')}</rte></gpx>`) };
}

export interface Session {
  start: number;
  minutes: number;
  cycling: boolean;
  hard: boolean;
  indoor: boolean;
  phase: number;
}

function track(session: Session) {
  const { minutes, cycling, hard, phase } = session;
  let distance = 0;
  let hr = 90;

  return Array.from({ length: minutes * 12 + 1 }, (_, index) => {
    const seconds = index * 5;
    const wave = Math.sin(seconds / 26 + phase);
    const interval = hard && seconds > 480 && seconds < minutes * 60 - 300 && seconds % 360 < 210;
    const effort = Math.min(1, 0.6 + seconds / 600) * (interval ? 1.32 : 1) + wave * 0.025;
    const speed = (cycling ? 7.7 : 2.85) * effort;

    if (index) distance += speed * 5;
    hr += ((50 + effort * 87 + seconds / 600) - hr) / 7;

    return { seconds, distance, speed, hr: Math.round(hr), watts: Math.round(166 * effort ** 1.7 + 7 * wave),
      cadence: Math.round((cycling ? 83 : 86) + 10 * (effort - 1) + 2 * wave), ...location(distance / 570, 570) };
  });
}

function tcx(session: Session): Buffer {
  const points = track(session);
  const start = new Date(session.start).toISOString();

  const body = points.map(p => `<Trackpoint><Time>${new Date(session.start + p.seconds * 1000).toISOString()}</Time>
<Position><LatitudeDegrees>${p.lat}</LatitudeDegrees><LongitudeDegrees>${p.lon}</LongitudeDegrees></Position>
<AltitudeMeters>${p.altitude}</AltitudeMeters><DistanceMeters>${p.distance.toFixed(2)}</DistanceMeters>
<HeartRateBpm><Value>${p.hr}</Value></HeartRateBpm><Cadence>${p.cadence}</Cadence></Trackpoint>`).join('');

  return Buffer.from(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>
<Activity Sport="Running"><Id>${start}</Id><Lap StartTime="${start}"><TotalTimeSeconds>${session.minutes * 60}</TotalTimeSeconds>
<DistanceMeters>${points[points.length - 1].distance.toFixed(2)}</DistanceMeters><Calories>${session.minutes * 10}</Calories>
<Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>${body}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`);
}

function fit(session: Session): Buffer {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(new Date(session.start));

  const field = (number: number, value: number, baseType: number = T.Uint32) => ({
    number, value, baseType, size: baseType === T.Uint16 ? 2 : baseType === T.Uint8 || baseType === T.Enum ? 1 : 4,
  });

  const points = track(session);
  const last = points[points.length - 1];
  const sport = session.cycling ? 2 : 1;
  encoder.writeMessage(0, [field(0, 4, T.Enum), field(1, 255, T.Uint16), field(4, start)]);
  // Independent athlete settings travel with the source. Normal import computes stress from the trace.
  encoder.writeMessage(3, [field(8, 49, T.Uint8)], 4);
  encoder.writeMessage(7, [field(1, 191, T.Uint8), field(2, 167, T.Uint8)], 5);

  for (const p of points) {
    encoder.writeMessage(20, [field(253, start + p.seconds), field(3, p.hr, T.Uint8), field(4, p.cadence, T.Uint8),
      field(5, Math.round(p.distance * 100)), field(6, Math.round(p.speed * 1000), T.Uint16),
      ...(session.cycling ? [field(7, p.watts, T.Uint16)] : []),
      ...(session.indoor ? [] : [field(0, Math.round(+p.lat * 2 ** 31 / 180), T.Sint32),
        field(1, Math.round(+p.lon * 2 ** 31 / 180), T.Sint32), field(2, (500 + p.altitude) * 5, T.Uint16)])], 1);
  }

  const summary = [field(253, start + last.seconds), field(2, start), field(7, last.seconds * 1000),
    field(8, last.seconds * 1000), field(9, Math.round(last.distance * 100))];

  encoder.writeMessage(19, [...summary, field(25, sport, T.Enum)], 2);
  encoder.writeMessage(18, [...summary, field(5, sport, T.Enum), field(6, session.indoor ? 6 : 0, T.Enum),
    field(25, 0, T.Uint16), field(26, 1, T.Uint16),
    ...(session.cycling ? [field(45, 245, T.Uint16)] : [])], 3);

  return Buffer.from(encoder.close());
}

export function recording(session: Session, useTcx = false): Original & { start: number } {
  const sport = session.cycling ? (session.indoor ? 'trainer' : 'ride') : 'run';
  const name = 'Demo ' + (session.hard ? 'interval ' : 'aerobic ') + sport;

  return { name, start: session.start, extension: useTcx ? 'tcx' : 'fit', bytes: useTcx ? tcx(session) : fit(session) };
}
