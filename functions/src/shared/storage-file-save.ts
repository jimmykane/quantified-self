import type { File } from '@google-cloud/storage';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';

/** Different source bytes must never overwrite another import's retained original. */
export function getContentAddressedOriginalPath(path: string, data: Buffer | Uint8Array | string): string {
    const digest = createHash('sha256').update(data).digest('hex');

    return `${posix.dirname(path)}/sources/${digest}/${posix.basename(path)}`;
}

/**
 * Validate the exact retained bytes on the server before committing an object,
 * as well as checking the returned checksum on the client.
 */
export async function saveChecksummedStorageFile(
    file: Pick<File, 'save'>,
    data: Buffer | Uint8Array | string,
    createOnly = false,
): Promise<void> {
    // Keep Storage lazy: shared callers also serve functions which never upload.
    const { CRC32C } = await import('@google-cloud/storage');

    const bytes = typeof data === 'string'
        ? Buffer.from(data, 'utf8')
        : Buffer.isBuffer(data) ? data : Buffer.from(data);

    const checksum = new CRC32C();
    checksum.update(bytes);

    const options: import('@google-cloud/storage').SaveOptions = {
        validation: 'crc32c',
        metadata: { crc32c: checksum.toString() },
    };

    if (createOnly) options.preconditionOpts = { ifGenerationMatch: 0 };

    await file.save(bytes, options);
}
