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

function smoothStep(value: number) {
  const t = clamp(value);

  return t * t * (3 - 2 * t);
}

function clockPosition(now: Date) {
  // Keep the 06:00–18:00 arc in zones without coordinates. Approximate the
  // light near the horizon using the time to the nearest end of daylight.
  const hour = now.getHours() + now.getMinutes() / 60;
  const phase = ((hour + 6) % 12) / 12;
  const edge = Math.min(hour - 6, 18 - hour);

  return { phase, drop: (1 - 2 * phase) ** 2, moon: hour < 6 || hour >= 18, elevation: edge * 4 * radians };
}

export function todayHorizonAt(now: Date, timeZone: string) {
  const point = Object.hasOwn(locations, timeZone) ? locations[timeZone] : undefined;

  const { phase, drop, moon, elevation } = point
    ? solarPosition(now, point[0], point[1])
    : clockPosition(now);

  const degrees = elevation / radians;

  // Use the same light on both sides of the sun/moon swap. The terrain
  // starts dimming at 6° and reaches its night palette at −8°.
  const lunar = degrees < 6 ? moonPhaseAt(now) : null;
  const moonlight = Math.sqrt(lunar?.illumination ?? 0);
  const twilight = smoothStep((2 - degrees) / 9);
  const dusk = smoothStep(1 - Math.abs(degrees) / 11) * (1 - 0.86 * twilight);

  // Fine lines lose at most 38% opacity. A full moon restores about a third
  // of that light. The sky and filled layers can shift all the way to night.
  const dimming = 0.38 * smoothStep((6 - degrees) / 14) * (1 - 0.36 * moonlight);
  const shade = clamp(0.37 * twilight + 1.72 * dimming);

  // Keep the glow at the sunset edge as the moon enters from the opposite side.
  const sunPhase = moon ? 1 - phase : phase;
  const x = 62 + 31 * phase;
  const sunX = 62 + 31 * sunPhase;
  const y = 38 + drop * (55 + 22 * phase);

  // The ridgeline artwork has a narrower opening above the lake.
  const ridgeX = (progress: number) => 72 + 7 * progress;

  return {
    moon, phase, drop, x, sunX, y: 100 * y / 168, reflection: clamp((x - 67) / 10),
    ridgeline: { x: ridgeX(phase), y: 25 + 18 * drop, sunX: ridgeX(sunPhase) },
    lunar: moon ? lunar : null, moonlight: moon ? moonlight : 1,
    dusk: dusk * 100, night: clamp(-degrees / 6) * 100, shade: shade * 100, dimming: dimming * 100,
  };
}
