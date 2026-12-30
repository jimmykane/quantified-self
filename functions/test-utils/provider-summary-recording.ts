import { FitBaseType, FitEncoder } from 'fit-file-parser';

export const SYNTHETIC_START = 1_700_000_000_000;

/** Generated entirely in memory. Sampled variants include only a heart-rate sensor, with no GPS. */
export function syntheticProviderFit(options: {
  sampled?: boolean;
  startMs?: number;
  sessions?: number;
  sport?: number;
  subSport?: number;
  distanceMeters?: number;
  unknownMessage?: boolean;
  manufacturer?: number;
  product?: number;
  serial?: number;
  creatorManufacturer?: number;
  sensorManufacturer?: number;
  heartRate?: number;
  sampleCount?: number;
  sessionTimestampOffsetSeconds?: number;
  sessionElapsedMs?: number | null;
} = {}): Buffer {
  const { sampled = false, startMs = SYNTHETIC_START, sessions = 1, sport = sampled ? 4 : 0,
    subSport = sport === 4 ? 15 : 0, distanceMeters = 0, unknownMessage = false, manufacturer = 23,
    product, serial, creatorManufacturer, sensorManufacturer, heartRate = 126, sampleCount } = options;

  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(new Date(startMs));
  const duration = Math.max(3600, sampleCount ?? 0);
  const elapsedMs = options.sessionElapsedMs === undefined ? duration * 1000 : options.sessionElapsedMs;
  const field = (number: number, size: number, baseType: FitBaseType, value: number) => ({ number, size, baseType, value });
  const time = (number: number, value: number) => field(number, 4, FitBaseType.Uint32, value);
  encoder.writeMessage(0, [field(0, 1, FitBaseType.Enum, 4), field(1, 2, FitBaseType.Uint16, manufacturer),
    ...(product === undefined ? [] : [field(2, 2, FitBaseType.Uint16, product)]),
    ...(serial === undefined ? [] : [field(3, 4, FitBaseType.Uint32z, serial)]), time(4, start)]);

  for (const [index, brand] of [creatorManufacturer, sensorManufacturer].entries()) {
    if (brand !== undefined) encoder.writeMessage(23, [field(0, 1, FitBaseType.Uint8, index),
      field(2, 2, FitBaseType.Uint16, brand), time(253, start)]);
  }

  if (sampleCount !== undefined) {
    for (let second = 0; second < sampleCount; second++) {
      encoder.writeMessage(20, [time(253, start + second), field(3, 1, FitBaseType.Uint8, heartRate)]);
    }
  } else if (sampled) {
    for (const second of [0, 1, 3599]) {
      encoder.writeMessage(20, [time(253, start + second), field(3, 1, FitBaseType.Uint8, heartRate)]);
    }
  }
  if (unknownMessage) encoder.writeMessage(65285, [field(0, 1, FitBaseType.Uint8, 42)]);
  for (let index = 0; index < sessions; index++) {
    const legStart = start + index * duration;
    encoder.writeMessage(18, [
      time(253, legStart + (options.sessionTimestampOffsetSeconds ?? duration)), time(2, legStart),
      ...(elapsedMs === null ? [] : [time(7, elapsedMs)]), time(8, duration * 1000),
      ...(distanceMeters ? [time(9, distanceMeters * 100)] : []),
      field(5, 1, FitBaseType.Enum, sport), field(6, 1, FitBaseType.Enum, subSport),
    ]);
  }
  encoder.writeMessage(34, [
    time(253, start + duration * sessions), time(0, duration * 1000 * sessions),
    field(1, 2, FitBaseType.Uint16, sessions), field(2, 1, FitBaseType.Enum, 0),
  ]);
  return Buffer.from(encoder.close());
}

export function syntheticProviderTcx(track = ''): Buffer {
  const iso = new Date(SYNTHETIC_START).toISOString();
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities><Activity Sport="Other"><Id>${iso}</Id><Lap StartTime="${iso}">
    <TotalTimeSeconds>3600</TotalTimeSeconds><DistanceMeters>0</DistanceMeters>
    <Calories>80</Calories><AverageHeartRateBpm><Value>120</Value></AverageHeartRateBpm>
    <Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>${track}
  </Lap></Activity></Activities>
</TrainingCenterDatabase>`);
}
