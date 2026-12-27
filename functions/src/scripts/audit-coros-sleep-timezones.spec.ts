import { describe, expect, it } from 'vitest';
import { parseCorosSleepTimezoneAuditOptions, summarizeCorosSleepTimezoneAudit } from './audit-coros-sleep-timezones';
import { mapCorosDailySleep } from '../sleep/provider-mappers';

describe('COROS sleep timezone repair preview', () => {
    it('requires an explicit single date and confirmed timezone and prohibits mutation flags', () => {
        const args = ['--project=demo-test', '--uid=owner', '--date=2026-05-17', '--time-zone=Africa/Johannesburg'];
        expect(parseCorosSleepTimezoneAuditOptions(args)).toMatchObject({ date: '2026-05-17', timeZone: 'Africa/Johannesburg' });
        expect(() => parseCorosSleepTimezoneAuditOptions([...args, '--execute'])).toThrow();
        expect(() => parseCorosSleepTimezoneAuditOptions(args.slice(0, 3))).toThrow();
        expect(() => parseCorosSleepTimezoneAuditOptions([...args.slice(0, 2), '--date=2026-02-31', args[3]])).toThrow();
    });

    it('counts resolvable records and linked Health references while retaining identities and original times', () => {
        const mapped = mapCorosDailySleep({ happenDay: 20260517, sleepStartTime: '2026-05-16 22:30:00',
            sleepEndTime: '2026-05-17 05:45:00' }, 'account', Date.parse('2026-05-17T04:10:00Z'))!;

        const session = mapped.session;
        const already = { ...session, timezoneOffsetSeconds: 7200 };
        const records = [{ id: 'preserved', data: session }, { id: 'resolved', data: already }];
        const health = [{ metrics: [{ kind: 'sleep_reference', reference: { documentId: 'preserved' } }] }];
        expect(summarizeCorosSleepTimezoneAudit(records, health, 'Africa/Johannesburg')).toEqual({
            proposedCorrections: 1, alreadyResolved: 1, unresolved: 0, linkedHealthRecords: 1,
        });
        expect(session.endTimeMs).toBe(Date.parse('2026-05-17T05:45:00Z'));
        expect(records[0].id).toBe('preserved');
    });
});
