import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const files = ['package-lock.json', 'package.json'];
const releaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const commitSha = /^[0-9a-f]{40}$/;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function isVersionIncrease(previous, next) {
  if (!releaseVersion.test(previous) || !releaseVersion.test(next)) return false;
  const oldParts = previous.split('.').map(BigInt);
  const newParts = next.split('.').map(BigInt);

  for (const [index, part] of newParts.entries()) {
    if (part !== oldParts[index]) return part > oldParts[index];
  }

  return false;
}

export function isVersionOnly(cwd, base, head) {
  if (!commitSha.test(base) || !commitSha.test(head)) throw new Error('Expected exact commit SHAs');
  const changes = git(cwd, 'diff', '--raw', '--no-renames', '-z', base, head, '--').split('\0');

  if (changes.length !== 5 || changes[4] !== '') return false;

  if (!/^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(changes[0]) ||
      !/^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(changes[2])) return false;

  if (changes[1] !== files[0] || changes[3] !== files[1]) return false;

  const previousManifestText = git(cwd, 'show', `${base}:package.json`);
  const previousLockText = git(cwd, 'show', `${base}:package-lock.json`);
  const manifestText = git(cwd, 'show', `${head}:package.json`);
  const lockText = git(cwd, 'show', `${head}:package-lock.json`);

  try {
    const manifest = JSON.parse(previousManifestText);
    const lock = JSON.parse(previousLockText);
    const nextVersion = JSON.parse(manifestText).version;

    if (manifest.version !== String(manifest.version) || nextVersion !== String(nextVersion) ||
        !isVersionIncrease(manifest.version, nextVersion) ||
        lock.version !== manifest.version || lock.packages?.['']?.version !== manifest.version) return false;

    // Reconstruct exactly the npm version edit. This also rejects duplicate JSON
    // keys, formatting changes, dependency edits, and changes to other versions.
    if (previousManifestText !== JSON.stringify(manifest, null, 2) + '\n' ||
        previousLockText !== JSON.stringify(lock, null, 2) + '\n') return false;
    manifest.version = nextVersion;
    lock.version = nextVersion;
    lock.packages[''].version = nextVersion;

    return manifestText === JSON.stringify(manifest, null, 2) + '\n' &&
      lockText === JSON.stringify(lock, null, 2) + '\n';
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

export function classify(cwd, eventName, event, checkout) {
  // The head-parent comparison is immutable across push and PR events. It only
  // routes a potential bump to the PR, where the complete diff determines CI.
  const pr = event.pull_request;
  const head = eventName === 'pull_request' ? pr.head.sha : checkout;

  if (!commitSha.test(head)) throw new Error('Expected exact head SHA');
  const parents = git(cwd, 'rev-list', '--parents', '-n', '1', head).trim().split(' ').slice(1);
  const candidate = parents.some(parent => isVersionOnly(cwd, parent, head));

  if (eventName === 'push') {
    return { candidate, version_only: false, route: candidate ? 'covered' : 'full' };
  }

  if (eventName !== 'pull_request') return { candidate: false, version_only: false, route: 'full' };

  const base = pr.base.sha;

  if (!commitSha.test(base) || !commitSha.test(checkout)) throw new Error('Expected exact PR SHAs');
  const mergeBases = git(cwd, 'merge-base', '--all', base, head).trim().split('\n');
  const mergeParents = git(cwd, 'rev-list', '--parents', '-n', '1', checkout).trim().split(' ').slice(1);

  const versionOnly = mergeBases.length === 1 && mergeParents.length === 2 &&
    mergeParents[0] === base && mergeParents[1] === head &&
    isVersionOnly(cwd, mergeBases[0], head) && isVersionOnly(cwd, base, checkout);

  const internal = pr.head.repo.full_name === pr.base.repo.full_name;
  const metadataEdit = event.action === 'edited' && !event.changes?.base;
  const route = metadataEdit || (internal && !candidate) ? 'covered' : versionOnly ? 'version' : 'full';

  return { candidate, version_only: versionOnly, route };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = classify(process.cwd(), process.env.GITHUB_EVENT_NAME,
    JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')), process.env.GITHUB_SHA);

  if (process.argv.includes('--require-version-only')) {
    if (!result.version_only) throw new Error('PR is not a verified version-only change');
    console.log('Verified package version bump across the complete PR diff and merge result.');
  } else {
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join(''));
    console.log(result);
  }
}
