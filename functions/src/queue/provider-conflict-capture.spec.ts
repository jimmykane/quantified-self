import { ServiceNames } from '@sports-alliance/sports-lib';
import { ActivityIdentityConflictError, POSSIBLE_DUPLICATE_SUMMARY, POSSIBLE_DUPLICATE_SUMMARY_MESSAGE } from '../shared/activity-identity-conflict';
import { syntheticProviderFit, syntheticProviderTcx } from '../../test-utils/provider-summary-recording';
import { authorizeIndependentRecording, authorizeProviderConflictToken, createProviderConflictReview } from './provider-conflict-capture';
import type { QueueItemInterface, SuuntoAppWorkoutQueueItemInterface } from './queue-item.interface';
import { buildSuuntoHealthWebhookAccountBinding, getSuuntoHealthWebhookAccountBindingRef, SUUNTO_WEBHOOK_BINDING_AUTHORIZATION_SOURCES } from '../suunto/health-webhook-binding';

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

  describe('Suunto accounts with distinct lifecycle generations', () => {
    const suuntoRoot = { path: 'suuntoAppAccessTokens/owner' };
    const tokenRef = { path: `${suuntoRoot.path}/tokens/account`, parent: { path: `${suuntoRoot.path}/tokens` } };
    const suuntoMeta = { path: `users/owner/meta/${ServiceNames.SuuntoApp}` };
    const suuntoToken = { serviceName: ServiceNames.SuuntoApp, userName: 'account', tokenCredentialGeneration: 'token-generation' };

    const firestore = {
      doc: (path: string) => ({ path }),
      collection: (segment: string) => ({ doc: (id: string) => ({ path: `${segment}/${id}` }) }),
    };

    // SAFETY: This Firestore stub implements the document-reference builders used by the guard.
    const db = firestore as Parameters<typeof getSuuntoHealthWebhookAccountBindingRef>[0];
    const bindingRef = getSuuntoHealthWebhookAccountBindingRef(db, 'account', 'owner');

    const binding = buildSuuntoHealthWebhookAccountBinding('owner', 'account', 'token-generation',
      SUUNTO_WEBHOOK_BINDING_AUTHORIZATION_SOURCES.ProviderRefresh);

    beforeEach(() => {
      mocks.tokenRoot.mockReturnValue({
        ...suuntoRoot, collection: (segment: string) => ({ path: `${suuntoRoot.path}/${segment}` }), firestore,
      });
      results.set(suuntoRoot.path, { activeOAuthCredentialGeneration: 'root-generation' });
      results.set(tokenRef.path, { ...suuntoToken });
      results.set(suuntoMeta.path, { connectionState: 'connected', connectionAccounts: [{ providerUserId: 'account' }] });
      results.set(bindingRef.path, { ...binding });
    });

    function authorizeSuunto() {
      return authorizeProviderConflictToken('owner', ServiceNames.SuuntoApp, 'account', 'userName',
        // SAFETY: The guard only consumes the snapshot ID, reference path and credential data.
        { id: 'account', ref: tokenRef, data: () => suuntoToken } as Parameters<typeof authorizeProviderConflictToken>[4]);
    }

    it('permits a current verified binding for independent recording authorization and conflict capture', async () => {
      const live = { id: 'synthetic-job', firebaseUserID: 'owner', dateCreated: 1_000, processed: false,
        retryCount: 0, dispatchedToCloudTask: null, userName: 'account', workoutID: 'workout' } satisfies SuuntoAppWorkoutQueueItemInterface;

      const suuntoQueueRef = { path: 'suuntoAppWorkoutQueue/synthetic-job' };
      results.set(suuntoQueueRef.path, live);

      // SAFETY: The mock transaction only needs the reference path to resolve the queued payload.
      const authorize = authorizeIndependentRecording({ ...live, ref: suuntoQueueRef as QueueItemInterface['ref'] }, 'owner', authorizeSuunto(),
        current => current.userName === live.userName && current.workoutID === live.workoutID);

      await expect(mocks.runTransaction(tx => authorize(db, tx))).resolves.toBeUndefined();
      results.delete(suuntoQueueRef.path);
      const { capture } = prepare('fit', vi.fn(authorizeSuunto()));
      await capture();
      expect(mocks.save).toHaveBeenCalledOnce();
    });

    it.each([
      'missing binding', 'stale binding', 'foreign binding owner', 'wrong binding provider', 'invalid binding schema',
      'missing root', 'malformed root generation', 'replaced token', 'missing token', 'disconnected account',
      'wrong projected account', 'disconnect pending', 'explicit disconnect',
    ])('denies a mismatched root and token with %s', async scenario => {
      if (scenario === 'missing binding') results.delete(bindingRef.path);

      if (scenario === 'stale binding') results.get(bindingRef.path)!.tokenCredentialGeneration = 'older-token';

      if (scenario === 'foreign binding owner') results.get(bindingRef.path)!.userID = 'other-owner';

      if (scenario === 'wrong binding provider') results.set(bindingRef.path, {
        ...buildSuuntoHealthWebhookAccountBinding('owner', 'another-account', 'token-generation',
          SUUNTO_WEBHOOK_BINDING_AUTHORIZATION_SOURCES.ProviderRefresh),
      });

      if (scenario === 'invalid binding schema') results.get(bindingRef.path)!.schemaVersion = 2;

      if (scenario === 'missing root') results.delete(suuntoRoot.path);

      if (scenario === 'malformed root generation') results.get(suuntoRoot.path)!.activeOAuthCredentialGeneration = ' ';

      if (scenario === 'replaced token') results.get(tokenRef.path)!.tokenCredentialGeneration = 'other-token';

      if (scenario === 'missing token') results.delete(tokenRef.path);

      if (scenario === 'disconnected account') results.get(suuntoMeta.path)!.connectionState = 'reconnect_required';

      if (scenario === 'wrong projected account') results.get(suuntoMeta.path)!.connectionAccounts = [{ providerUserId: 'other-account' }];

      if (scenario === 'disconnect pending') results.get(suuntoRoot.path)!.disconnectState = 'disconnect_pending';

      if (scenario === 'explicit disconnect') results.get(suuntoRoot.path)!.disconnectOperationGeneration = 'operation';

      await expect(mocks.runTransaction(authorizeSuunto())).resolves.toBe(false);
    });

    it('keeps the existing matched-generation authorization path without an extra binding read', async () => {
      results.set(suuntoRoot.path, { activeOAuthCredentialGeneration: suuntoToken.tokenCredentialGeneration });
      results.delete(bindingRef.path);
      await expect(mocks.runTransaction(authorizeSuunto())).resolves.toBe(true);
      expect(mocks.snapshot).not.toHaveBeenCalledWith(bindingRef);
    });
  });

  it.each([ServiceNames.GarminAPI, ServiceNames.COROSAPI])('requires matching root and token generations for %s', async service => {
    const providerField = service === ServiceNames.GarminAPI ? 'userID' : 'openId';
    const providerToken = { serviceName: service, [providerField]: 'account', tokenCredentialGeneration: 'token-generation' };
    results.set(root.path, { activeOAuthCredentialGeneration: 'other-generation' });
    results.set(accountRef.path, providerToken);
    results.set(`users/owner/meta/${service}`, { connectionState: 'connected', providerUserId: 'account' });

    const authorize = authorizeProviderConflictToken('owner', service, 'account', providerField,
      // SAFETY: The mismatch guard uses only the snapshot reference path and credential data.
      { ref: accountRef, data: () => providerToken } as Parameters<typeof authorizeProviderConflictToken>[4]);

    await expect(mocks.runTransaction(authorize)).resolves.toBe(false);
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
