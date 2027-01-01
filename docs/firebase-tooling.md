# Firebase CLI pin

`.firebase-tools-version` is the shared exact version for local deployments, emulators and CI. The current pin is
**15.34.2**. Firebase Tools is installed globally in the selected Node environment, outside the application's
dependency tree. The repository wrapper refuses a missing or mismatched executable before running a Firebase command.

## Install and run

From the repository root:

```bash
nvm use 22
npm run firebase:tools
npm run firebase -- --version
npm run emulators:local -- emulators:start --only auth,functions,firestore,storage
```

NVM keeps global packages per Node installation. After switching Node versions, run `npm run firebase:tools` again
if the wrapper reports a mismatch. CI uses the same bootstrap after selecting its job's Node version. Installing
root application dependencies alone does not install the CLI. Avoid bare `firebase`, unversioned `npx firebase`
and ad hoc `npm install -g firebase-tools` commands for repository operations.

Package deployment and emulator scripts use this entry point. For an explicitly approved deployment, run:

```bash
npm run firebase -- deploy --only functions --project quantified-self-io
```

Select the approved target and scope explicitly. See [Function deployment verification](function-secret-management.md#complete-production-deployment)
for preflight and post-deployment checks. Tool installation does not authorize deployment or IAM changes.

## Selective Functions deployments

Use this path only when the previous deployed state is known. In a clean checkout of the reviewed
commit, install the pinned dependencies and supply the full SHA of the verified deployed baseline.
A merge or a successful Hosting workflow alone tells you nothing about which Functions are live.
If previous partial releases or rollbacks leave the baseline uncertain, reconcile live revisions first.

```bash
npm run --silent functions:scope -- "$DEPLOYED_COMMIT"
```

The command is local and read-only. It prints a sorted Firebase `--only` argument by following
the isolated owner registry and transitive local imports. A module with several handlers selects
all of them. The planner supports modifications to existing Functions TypeScript modules.
Changes to the registry, global configuration, shared sources, dependencies, added or removed files,
unresolved imports and unknown owners require manual review. A failed or empty plan never authorizes
a full deployment. Review non-code dependencies such as secret rotation, queue destinations, related
triggers and coordinated cutovers separately.

For an approved selective release, set `APPROVED_TARGETS` to the reviewed output. Use the same
project, targets and options for both commands. Run the second command only with deployment approval.

```bash
npm run firebase -- deploy --only "$APPROVED_TARGETS" --dry-run --project quantified-self-io
npm run firebase -- deploy --only "$APPROVED_TARGETS" --project quantified-self-io
```

The manual workflow accepts the same baseline as `deployed_commit` and the exact list as
`approved_targets`. It checks the tested commit against the baseline before Google authentication
and stops on a mismatch. For an explicitly approved full deployment leave the baseline empty and
select `functions`. Follow the [release checks](function-secret-management.md#complete-production-deployment)
for the approved scope, including verification of active revisions and traffic.

## Local entrypoint verification

Every deploy builds Functions, scans for forbidden files and checks secret bindings. Each startup
probe runs in a separate process, with at most four concurrent probes locally and two on CI.
The compiler cache is temporary and private to one check. The independent CI shards always run.

After a successful local dry run, the pinned launcher can reuse the complete entrypoint result
once for up to 15 minutes. It stores a digest in a private OS temporary directory outside the
upload. It checks the checkout, CLI arguments except `--dry-run`, Node runtime, environment,
configuration, source, templates, compiled output, lockfiles and installed dependency file metadata.
A failed dry run, changed input, missing or expired result, unsupported layout or custom Firebase
config requires fresh probes. To force a full check, run another dry run or use
`npm --prefix functions run entrypoint:check` directly. No result authorizes a live command.

## Update the pin

Review the upstream release notes, edit `.firebase-tools-version` to one exact version, then run:

```bash
npm run firebase:tools
npm run test:firebase-cli
npm run test:workflows
npm run test:rules
npm run test:functions-emulators -- lifecycle
```

Verify affected emulator workflows when changing CLI behavior. Keep CI's install and command steps routed through
the shared scripts; do not introduce separate version literals. `test:firebase-cli` checks version enforcement,
argument forwarding, failure propagation and the private task-queue IAM regression without calling cloud APIs.

## Private task-queue IAM crash

Firebase Tools 15.31.0 assumed every existing queue IAM policy contained `bindings`. A private queue may validly
omit that field, causing `setEnqueuer` to throw and the deployment to report a misleading invoker/IAM failure.
Firebase fixed this in [15.32.1](https://github.com/firebase/firebase-tools/releases/tag/v15.32.1); the fix is included
in [15.34.2](https://github.com/firebase/firebase-tools/releases/tag/v15.34.2).

Check the pinned CLI and the underlying error before changing permissions. This crash does not require granting
public invoker access or expanding IAM roles. Other deployment errors still require their own diagnosis.
