export function hasGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function concatenateUint8ArrayChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const result = new Uint8Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return result;
}

export async function decompressGzipForHash(
  bytes: Uint8Array<ArrayBuffer>,
  maxPayloadForHashBytes: number,
): Promise<Uint8Array | null> {
  if (!globalThis.DecompressionStream || !globalThis.ReadableStream) {
    return null;
  }

  try {
    const compressedStream = new ReadableStream<BufferSource>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });

    const stream = compressedStream.pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      totalLength += value.byteLength;

      if (totalLength > maxPayloadForHashBytes) {
        await reader.cancel().catch(() => undefined);

        return null;
      }

      chunks.push(value);
    }

    return concatenateUint8ArrayChunks(chunks, totalLength);
  } catch {
    return null;
  }
}

export async function sha256Hex(parts: ReadonlyArray<string | Uint8Array>): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) return null;

  const textEncoder = new TextEncoder();
  const encodedParts = parts.map(part => part instanceof Uint8Array ? part : textEncoder.encode(part));
  const totalLength = encodedParts.reduce((sum, part) => sum + part.byteLength, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;

  for (const part of encodedParts) {
    combined.set(part, offset);
    offset += part.byteLength;
  }

  const digest = await subtle.digest('SHA-256', combined);

  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}
