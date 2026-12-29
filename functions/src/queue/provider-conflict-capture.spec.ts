import { ServiceNames } from '@sports-alliance/sports-lib';
import { ActivityIdentityConflictError, POSSIBLE_DUPLICATE_SUMMARY, POSSIBLE_DUPLICATE_SUMMARY_MESSAGE } from '../shared/activity-identity-conflict';
import { syntheticProviderFit, syntheticProviderTcx } from '../../test-utils/provider-summary-recording';
import { authorizeProviderConflictToken, createProviderConflictReview } from './provider-conflict-capture';
import type { QueueItemInterface } from './queue-item.interface';

const mocks = vi.hoisted(() => ({
  save: vi.fn(), file: vi.fn(), bucket: vi.fn(), snapshot: vi.fn(), warn: vi.fn(),
  runTransaction: vi.fn(), tokenRoot: vi.fn(),
}));

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    runTransaction: mocks.runTransaction,
    collection: (segment: string) => ({ doc: (id: string) => ({ path: `${segment}/${id}` }) }),
  }),
  storage: () => ({ bucket: mocks.bucket }),
}));

vi.mock('../service-token-store', async importOriginal => ({
  ...await importOriginal<typeof import('../service-token-store')>(),
  getServiceTokenRootDocumentRef: mocks.tokenRoot,
}));

vi.mock('firebase-functions/logger', () => ({ warn: mocks.warn }));

describe('provider conflict capture', () => {
  const queueRef = { path: 'garminAPIActivityQueue/synthetic-job', parent: { id: 'garminAPIActivityQueue' } };
  const failedRef = { path: 'failed_jobs/synthetic-job' };
  const row = { firebaseUserID: 'owner' } as QueueItemInterface;
  const error = new ActivityIdentityConflictError(POSSIBLE_DUPLICATE_SUMMARY);
  const root = { path: 'garminAPITokens/owner' };
  const accountRef = { path: `${root.path}/tokens/account`, parent: { path: `${root.path}/tokens` } };
  const meta = { path: `users/owner/meta/${ServiceNames.GarminAPI}` };
  const credential = { serviceName: ServiceNames.GarminAPI, userID: 'account', tokenCredentialGeneration: 'generation-1' };
  const results = new Map<string, Record<string, unknown>>();

  beforeEach(() => {
    vi.resetAllMocks();
    results.clear();
    results.set('users/owner', {});
    mocks.snapshot.mockImplementation(ref => ({ exists: results.has(ref.path), data: () => results.get(ref.path) }));
    mocks.runTransaction.mockImplementation(async fn => fn({
      get: async (ref: { path: string }) => mocks.snapshot(ref),
      getAll: async (...refs: Array<{ path: string }>) => refs.map(ref => mocks.snapshot(ref)),
    }));
    mocks.tokenRoot.mockReturnValue({
      ...root, collection: (segment: string) => ({ path: `${root.path}/${segment}` }),
      firestore: { doc: (path: string) => ({ path }) },
    });
    mocks.bucket.mockReturnValue({ file: mocks.file });
    mocks.file.mockReturnValue({ save: mocks.save });
  });

  function prepare(format: 'fit' | 'tcx' = 'fit', authorize = vi.fn().mockResolvedValue(true)) {
    const bytes = format === 'fit' ? syntheticProviderFit() : Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), syntheticProviderTcx()]);
    const review = createProviderConflictReview(error, { bytes, format }, row, 'owner', authorize)!;
    results.set(failedRef.path, {
      ...review.fields, firebaseUserID: row.firebaseUserID, originalCollection: queueRef.parent.id, context: error.code,
    });
    const capture = () => review.capture(queueRef as Parameters<typeof review.capture>[0], failedRef as Parameters<typeof review.capture>[1]);

    return { review, bytes, capture, authorize };
  }

  it.each(['fit', 'tcx'] as const)('saves the exact %s file under an opaque key with create-if-absent protection', async format => {
    const { review, bytes, capture, authorize } = prepare(format);
    await capture();
    expect(review.fields).toEqual({ reviewReason: POSSIBLE_DUPLICATE_SUMMARY, error: POSSIBLE_DUPLICATE_SUMMARY_MESSAGE,
      reviewCaptureId: expect.stringMatching(/^[a-f0-9-]{36}$/), reviewCaptureFormat: format });
    expect(authorize).toHaveBeenCalledOnce();
    expect(mocks.bucket).toHaveBeenCalledExactlyOnceWith('quantified-self-io-debug-files');
    expect(mocks.file).toHaveBeenCalledExactlyOnceWith(`activityIdentityConflict/${review.fields.reviewCaptureId}.${format}`);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(bytes, expect.objectContaining({
      preconditionOpts: { ifGenerationMatch: 0 }, metadata: { metadata: { ownerUid: 'owner' } },
    }));
  });

  it.each(['live job', 'replaced failed job', 'foreign failed job', 'missing account', 'deletion tombstone', 'failed job removed'])(
    'does not upload with a %s', async scenario => {
      const { review, capture, authorize } = prepare();

      if (scenario === 'live job') results.set(queueRef.path, {});

      if (scenario === 'replaced failed job') results.get(failedRef.path)!.reviewCaptureId = 'different-revision';

      if (scenario === 'foreign failed job') results.get(failedRef.path)!.firebaseUserID = 'other-owner';

      if (scenario === 'missing account') results.delete('users/owner');

      if (scenario === 'deletion tombstone') results.set('userDeletionTombstones/owner', {});

      if (scenario === 'failed job removed') results.delete(failedRef.path);
      await capture();
      expect(authorize).not.toHaveBeenCalled();
      expect(mocks.save).not.toHaveBeenCalled();
      expect(review.fields.reviewReason).toBe(POSSIBLE_DUPLICATE_SUMMARY);
    });

  it('refuses unowned, mismatched and ordinary conflict attempts without any extra reads', () => {
    const source = { bytes: syntheticProviderFit(), format: 'fit' } as const;
    const authorize = vi.fn();
    expect(createProviderConflictReview(error, source, {} as QueueItemInterface, 'owner', authorize)).toBeUndefined();
    expect(createProviderConflictReview(error, source, row, 'other-owner', authorize)).toBeUndefined();
    expect(createProviderConflictReview(new ActivityIdentityConflictError(), source, row, 'owner', authorize)).toBeUndefined();
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it.each(['active', 'active projected account', 'replacement', 'disconnect pending', 'explicit disconnect',
    'expired explicit disconnect', 'removed projected account', 'different projected account',
    'unavailable connection', 'wrong account', 'missing token'])(
    'revalidates the download token immediately before capture for an %s', async scenario => {
      results.set(root.path, { activeOAuthCredentialGeneration: 'generation-1' });
      results.set(accountRef.path, { ...credential });
      results.set(meta.path, { connectionState: 'connected', providerUserId: 'account' });

      if (scenario === 'replacement') {
        results.get(root.path)!.activeOAuthCredentialGeneration = 'generation-2';
        results.get(accountRef.path)!.tokenCredentialGeneration = 'generation-2';
      }

      if (scenario === 'disconnect pending') results.get(root.path)!.disconnectState = 'disconnect_pending';

      if (scenario === 'explicit disconnect' || scenario === 'expired explicit disconnect') {
        Object.assign(results.get(root.path)!, { disconnectOperationGeneration: 'operation',
          disconnectOperationLeaseExpiresAt: Date.now() + (scenario === 'explicit disconnect' ? 60_000 : -60_000) });
      }

      if (scenario === 'active projected account') results.get(meta.path)!.connectionAccounts = [{ providerUserId: 'account' }];

      if (scenario === 'removed projected account') results.get(meta.path)!.connectionAccounts = [];

      if (scenario === 'different projected account') results.get(meta.path)!.connectionAccounts = [{ providerUserId: 'another-account' }];

      if (scenario === 'unavailable connection') results.get(meta.path)!.connectionState = 'reconnect_required';

      if (scenario === 'wrong account') results.get(meta.path)!.providerUserId = 'another-account';

      if (scenario === 'missing token') results.delete(accountRef.path);

      const authorize = authorizeProviderConflictToken('owner', ServiceNames.GarminAPI, 'account', 'userID',
        { ref: accountRef, data: () => credential } as Parameters<typeof authorizeProviderConflictToken>[4]);

      const { capture } = prepare('fit', vi.fn(authorize));
      await capture();
      expect(mocks.save).toHaveBeenCalledTimes(scenario === 'active' || scenario === 'active projected account' ? 1 : 0);
    });

  it('absorbs duplicate creation and keeps a storage failure separate from the durable review', async () => {
    const { capture, review } = prepare();
    mocks.save.mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 412 });
    await Promise.all([capture(), capture()]);
    expect(mocks.file.mock.calls[0]).toEqual(mocks.file.mock.calls[1]);
    expect(mocks.warn).not.toHaveBeenCalled();
    mocks.save.mockRejectedValueOnce(new Error('private storage response'));
    await expect(capture()).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('[DebugUpload] Provider identity conflict capture unavailable.');
    expect(results.get(failedRef.path)).toMatchObject(review.fields);
  });
});
