/** Resolve a meaningful recording name for display without changing stored metadata. */
export function resolveEventDisplayName(value: string | null | undefined, startDate?: Date): string | null {
  const label = value?.trim();

  if (!label || /^new event$/i.test(label)) return null;

  if (startDate instanceof Date && Number.isFinite(startDate.getTime()) && value === startDate.toISOString()) return null;

  return value ?? null;
}
