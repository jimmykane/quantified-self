import { describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { ServiceNames } from '@sports-alliance/sports-lib';

vi.mock('firebase-admin', () => ({
    apps: [{}],
    initializeApp: vi.fn(),
    firestore: vi.fn(() => ({})),
}));

vi.mock('../OAuth2', () => ({
    deauthorizeServiceForUser: vi.fn(),
}));

import { COLLECTION_GROUPS, DEAUTH_CONFIG } from './cleanup-firestore';

describe('cleanup-firestore provider coverage', () => {
    it('includes Google Health authorization cleanup without adding a workout queue', () => {
        expect(COLLECTION_GROUPS).toContain('googleHealthAPIAccessTokens');
        expect(DEAUTH_CONFIG.googleHealthAPIAccessTokens.service).toBe(ServiceNames.GoogleHealthAPI);
        expect(COLLECTION_GROUPS).not.toContain('googleHealthAPIWorkoutQueue');
    });

    it('includes Wahoo token, queue, and remote deauthorization cleanup', () => {
        expect(COLLECTION_GROUPS).toEqual(expect.arrayContaining([
            'wahooAPIAccessTokens',
            'wahooAPIWorkoutQueue',
        ]));
        expect(DEAUTH_CONFIG.wahooAPIAccessTokens).toMatchObject({
            service: ServiceNames.WahooAPI,
        });
    });
});
