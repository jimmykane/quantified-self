import { describe, expect, it } from 'vitest';
import { basicRetirementExpiry, roleWithComplimentaryPro } from '../../../shared/complimentary-pro';

describe('complimentary Pro entitlement', () => {
    it.each([
        ['2026-01-01T10:00:00Z', '2026-05-01T11:00:00Z', '2026-08-01T11:00:00Z'],
        ['2026-01-31T10:00:00Z', '2026-01-01T11:00:00Z', '2026-04-30T10:00:00Z'],
        ['2027-11-30T09:30:00Z', '2027-11-30T10:30:00Z', '2028-02-29T10:30:00Z'],
    ])('adds three UTC calendar months to the later instant', (migration, accessEnd, expected) => {
        expect(basicRetirementExpiry(Date.parse(migration), Date.parse(accessEnd))).toBe(Date.parse(expected));
    });

    it('grants full Pro only until the expiry and retains independently paid Pro', () => {
        const status = { complimentaryProUntil: 1000, basicRetirementCompleted: true };
        expect(roleWithComplimentaryPro('free', status, 999)).toBe('pro');
        expect(roleWithComplimentaryPro('basic', status, 1000)).toBe('free');
        expect(roleWithComplimentaryPro('pro', status, 1000)).toBe('pro');
        expect(roleWithComplimentaryPro('basic', {}, 1000)).toBe('basic');
        expect(roleWithComplimentaryPro('free', { complimentaryProUntil: '5000' }, 1000)).toBe('free');
    });
});
