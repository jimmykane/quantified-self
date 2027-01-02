export interface MoonPhase {
  /** Fraction of the visible disc in sunlight, from 0 (new) to 1 (full). */
  illumination: number;
  waxing: boolean;
}

const radians = Math.PI / 180;
const j2000 = Date.UTC(2000, 0, 1, 12);
const sinDegrees = (angle: number) => Math.sin(angle * radians);

/** Approximate lunar phase at an instant, independent of the observer's time zone. */
export function moonPhaseAt(instant: Date): MoonPhase {
  // Meeus, Astronomical Algorithms, ch. 48. Keep the signed angle to distinguish
  // the two crescents. UTC is sufficiently precise for an illustration.
  const centuries = (instant.getTime() - j2000) / (36_525 * 86_400_000);
  const elongation = 297.8501921 + 445267.1114034 * centuries;
  const sunAnomaly = 357.5291092 + 35999.0502909 * centuries;
  const moonAnomaly = 134.9633964 + 477198.8675055 * centuries;

  const angle = radians * (elongation
    + 6.289 * sinDegrees(moonAnomaly)
    - 2.100 * sinDegrees(sunAnomaly)
    + 1.274 * sinDegrees(2 * elongation - moonAnomaly)
    + 0.658 * sinDegrees(2 * elongation)
    + 0.214 * sinDegrees(2 * moonAnomaly)
    + 0.110 * sinDegrees(elongation));

  return { illumination: (1 - Math.cos(angle)) / 2, waxing: Math.sin(angle) > 0 };
}
