import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { getBinaryResponse } from '../request-helper';

const KEYSET = 'https://www.gstatic.com/googlehealthapi/webhooks/webhooks_public_keyset.json';

const keys = z.object({ key: z.array(z.object({
  keyId: z.uint32(), status: z.string(), outputPrefixType: z.string(),
  keyData: z.object({ typeUrl: z.string(), keyMaterialType: z.string(), value: z.base64() }).optional(),
})).max(128) });

// Google's Tink EcdsaPublicKey v0 has a six-byte params message (SHA256 = 3,
// P256 = 2, DER = 2), then fields 3 and 4 with unsigned big-endian coordinates.
// Accept only this wire layout. Each coordinate may have one leading sign byte.
function publicPoint(value: string) {
  const bytes = Buffer.from(value, 'base64');
  const params = Buffer.from([0x12, 6, 8, 3, 16, 2, 24, 2]);
  let offset = bytes[0] === 8 && bytes[1] === 0 ? 2 : 0;

  if (!bytes.subarray(offset, offset + params.length).equals(params)) throw new Error('Unsupported key parameters');
  offset += params.length;

  function coordinate(tag: number) {
    if (bytes[offset++] !== tag) throw new Error('Unsupported coordinate field');
    const size = bytes[offset++];

    if (size === 33 && bytes[offset] === 0) offset++;
    else if (size !== 32) throw new Error('Unsupported coordinate size');
    const start = offset;
    offset += 32;

    return bytes.subarray(start, offset).toString('base64url');
  }

  const x = coordinate(0x1a);
  const y = coordinate(0x22);

  if (offset !== bytes.length) throw new Error('Invalid public key length');

  return { x, y };
}

let cache = new Map<number, KeyObject>();
let expiresAt = 0;
let loading: Promise<void> | undefined;

async function refreshKeys() {
  const { body, statusCode } = await getBinaryResponse({ url: KEYSET, redirect: 'error', timeout: 4000, maxResponseBytes: 64 * 1024 });

  if (statusCode !== 200) throw new Error('Public keyset unavailable');
  const next = new Map<number, KeyObject>();

  for (const { keyId, status, outputPrefixType, keyData } of keys.parse(JSON.parse(body.toString())).key) {
    if (status !== 'ENABLED' || outputPrefixType !== 'TINK' || keyData?.keyMaterialType !== 'ASYMMETRIC_PUBLIC'
      || keyData.typeUrl !== 'type.googleapis.com/google.crypto.tink.EcdsaPublicKey') continue;
    const { x, y } = publicPoint(keyData.value);
    next.set(keyId, createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x, y } }));
  }

  if (!next.size) throw new Error('No supported public keys');
  cache = next;
  expiresAt = Date.now() + 3600000;
}

export async function verifyGoogleSignature(raw: Buffer, signature: string) {
  if (!z.base64().max(128).safeParse(signature).success) return false;
  const bytes = Buffer.from(signature, 'base64');

  if (bytes.length <= 5 || bytes[0] !== 1) return false;
  const id = bytes.readUInt32BE(1);

  if (Date.now() >= expiresAt || !cache.has(id)) {
    loading ??= refreshKeys().finally(() => { loading = undefined; });
    await loading;
  }

  const key = cache.get(id);

  return !!key && verify('sha256', raw, key, bytes.subarray(5));
}
