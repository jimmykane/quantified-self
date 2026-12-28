import isObjectLike from 'lodash-es/isObjectLike.js';
import isString from 'lodash-es/isString.js';

export function readPrimitiveString(value) {
  return !isObjectLike(value) && isString(value) ? value : undefined;
}

export function validateTarget(project, channel) {
  const projectId = readPrimitiveString(project);

  if (projectId === undefined || projectId !== projectId.trim()
      || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error('Explicit valid project ID required.');

  if (channel !== undefined) {
    const match = /^projects\/([a-z][a-z0-9-]*)\/notificationChannels\/([0-9]+)$/.exec(channel);

    if (!match || match[0] !== channel || match[1] !== projectId) throw new Error('Select an existing notification channel in the same project.');
  }
}
