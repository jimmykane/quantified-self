import { moonPhaseAt } from './moon-phase.helper';
import coordinates from './time-zone-coordinates.json';

// IANA tzdb 2026f zone.tab and links, in decimal degrees. Keep the principal
// location of each country even when multiple zones share the same clock.
const locations: Readonly<Record<string, readonly number[]>> = coordinates;
const radians = Math.PI / 180;
const horizon = -0.833 * radians;
const epoch = Date.UTC(2000, 0, 1, 12);
const clamp = (value: number) => Math.min(1, Math.max(0, value));

// US Naval Observatory approximate solar coordinates and equation of time.
// https://aa.usno.navy.mil/faq/sun_approx
function solarPosition(now: Date, latitude: number, longitude: number) {
  const days = (now.getTime() - epoch) / 86_400_000;
  const anomaly = (357.529 + 0.98560028 * days) * radians;
  const mean = (280.459 + 0.98564736 * days) * radians;
  const ecliptic = mean + radians * (1.915 * Math.sin(anomaly) + 0.020 * Math.sin(2 * anomaly));
  const tilt = (23.439 - 0.00000036 * days) * radians;
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic));
  const declination = Math.asin(Math.sin(tilt) * Math.sin(ecliptic));

  // Measure from solar noon in UTC. Civil midnight and daylight saving
  // transitions must not restart the arc or apply a second offset.
  const angle = 2 * Math.PI * days + longitude * radians + mean - ascension;
  const hourAngle = Math.atan2(Math.sin(angle), Math.cos(angle));
  const base = Math.sin(latitude * radians) * Math.sin(declination);
  const amplitude = Math.cos(latitude * radians) * Math.cos(declination);
  const elevation = Math.asin(base + amplitude * Math.cos(hourAngle));
  const sunsetCosine = (Math.sin(horizon) - base) / amplitude;
  const moon = elevation < horizon;

  // Without a horizon crossing, trace a continuous path on the same side of the horizon.
  if (Math.abs(sunsetCosine) >= 1) {
    const direction = moon ? -1 : 1;

    return { moon, elevation, phase: 0.5 + direction * 0.5 * Math.sin(hourAngle),
      drop: 0.35 * (1 - direction * Math.cos(hourAngle)) };
  }

  const sunset = Math.acos(sunsetCosine);

  const phase = moon
    ? ((hourAngle < 0 ? hourAngle + 2 * Math.PI : hourAngle) - sunset) / (2 * (Math.PI - sunset))
    : 0.5 + hourAngle / (2 * sunset);

  return { moon, elevation, phase, drop: (1 - 2 * phase) ** 2 };
}

export function todayHorizonAt(now: Date, timeZone: string) {
  const horizon = daylightAt(now, timeZone);
  const lunar = horizon.moon ? moonPhaseAt(now) : null;

  // Keep the reflection visible for a crescent and let it fade at new moon.
  return { ...horizon, lunar, moonlight: lunar ? Math.sqrt(lunar.illumination) : 1 };
}

function daylightAt(now: Date, timeZone: string) {
  const point = Object.hasOwn(locations, timeZone) ? locations[timeZone] : undefined;

  if (!point) {
    // Preserve the clock-only scene for UTC, fixed offsets and unknown identifiers.
    const hour = now.getHours() + now.getMinutes() / 60;
    const phase = ((hour + 6) % 12) / 12;
    const edge = Math.min(hour - 6, 18 - hour);

    return scene(phase, (1 - 2 * phase) ** 2, hour < 6 || hour >= 18,
      clamp(1 - Math.abs(edge) / 3), clamp((0.5 - edge) / 1.75));
  }

  const { phase, drop, moon, elevation } = solarPosition(now, point[0], point[1]);
  const degrees = elevation / radians;
  // Warm the lake as the sun approaches the horizon, then fade through civil twilight.
  const dusk = clamp(1 - Math.abs(degrees) / 10);
  const night = clamp(-degrees / 6);

  return scene(phase, drop, moon, dusk, night);
}

function scene(phase: number, drop: number, moon: boolean, dusk: number, night: number) {
  // Keep the glow at the sunset edge as the moon enters from the opposite side.
  const acrossSky = (progress: number) => 62 + 31 * progress;
  const x = acrossSky(phase);
  const sunX = moon ? acrossSky(1 - phase) : x;
  const y = 38 + drop * (55 + 22 * phase);

  return { moon, phase, drop, x, sunX, y: 100 * y / 168, dusk: dusk * 100, night: night * 100, reflection: clamp((x - 67) / 10) };
}
