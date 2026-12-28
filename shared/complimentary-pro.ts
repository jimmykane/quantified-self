export interface ComplimentaryProStatus {
    complimentaryProUntil?: unknown;
    basicRetirementCompleted?: unknown;
}

export function complimentaryProExpiry(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function hasComplimentaryPro(status: ComplimentaryProStatus | null | undefined, now = Date.now()): boolean {
    const expiry = complimentaryProExpiry(status?.complimentaryProUntil);

    return expiry !== undefined && expiry > now;
}

export function withoutRetiredBasicRole<Role>(role: Role): Role | 'free' {
    return role === 'basic' ? 'free' : role;
}

export function roleWithComplimentaryPro<Role>(role: Role, status: ComplimentaryProStatus | null | undefined, now = Date.now()): Role | 'pro' | 'free' {
    if (hasComplimentaryPro(status, now)) return 'pro';

    return withoutRetiredBasicRole(role);
}

export function basicRetirementExpiry(migrationTime: number, accessEnd: number): number {
    const date = new Date(Math.max(migrationTime, accessEnd));
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 3);
    const lastDay = new Date(date.getTime());
    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
    date.setUTCDate(Math.min(day, lastDay.getUTCDate()));

    return date.getTime();
}
