import assert from 'node:assert/strict';
import { crc32, inflateSync } from 'node:zlib';

const COLOR_FORMATS = new Map([
  [0, { channels: 1, bitDepths: [1, 2, 4, 8, 16] }],
  [2, { channels: 3, bitDepths: [8, 16] }],
  [3, { channels: 1, bitDepths: [1, 2, 4, 8] }],
  [4, { channels: 2, bitDepths: [8, 16] }],
  [6, { channels: 4, bitDepths: [8, 16] }],
]);

// Adam7 pass origins and strides, in transmission order.
const ADAM7_PASSES = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

function readHeader(data) {
  assert.equal(data.length, 13, 'Public plugin PNG must have a complete IHDR chunk.');
  const width = data.readUInt32BE(0);
  const height = data.readUInt32BE(4);
  assert.ok(width === height && width >= 256 && width <= 4096, 'Public plugin icon must be square and at least 256 px.');
  const [bitDepth, colorType, compression, filter, interlace] = data.subarray(8);
  const format = COLOR_FORMATS.get(colorType);
  assert.ok(format?.bitDepths.includes(bitDepth), 'Public plugin PNG has an invalid color format.');
  assert.ok(compression === 0 && filter === 0 && [0, 1].includes(interlace), 'Public plugin PNG uses an invalid compression, filter or interlace method.');

  return { width, height, bitDepth, colorType, interlace, channels: format.channels };
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);

  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) {
    return left;
  }

  if (aboveDistance <= upperLeftDistance) {
    return above;
  }

  return upperLeft;
}

function validateIndexedRow(row, previous, filter, width, bitDepth, paletteEntries) {
  // Indexed scanlines use one byte per filter pixel, including packed samples.
  for (let index = 0; index < row.length; index += 1) {
    const left = index === 0 ? 0 : row[index - 1];
    const above = previous[index];
    const upperLeft = index === 0 ? 0 : previous[index - 1];
    let predictor = 0;

    switch (filter) {
      case 1:
        predictor = left;
        break;
      case 2:
        predictor = above;
        break;
      case 3:
        predictor = Math.floor((left + above) / 2);
        break;
      case 4:
        predictor = paeth(left, above, upperLeft);
        break;
    }

    row[index] = (row[index] + predictor) & 255;
  }

  const mask = (1 << bitDepth) - 1;

  for (let pixel = 0; pixel < width; pixel += 1) {
    const bitOffset = pixel * bitDepth;
    const paletteIndex = (row[Math.floor(bitOffset / 8)] >> (8 - bitDepth - bitOffset % 8)) & mask;
    assert.ok(paletteIndex < paletteEntries, 'Public plugin PNG contains a pixel outside its color palette.');
  }
}

function validateImageData(header, chunks, paletteEntries) {
  const { width, height, bitDepth, channels, colorType, interlace } = header;
  const passes = interlace === 1 ? ADAM7_PASSES : [[0, 0, 1, 1]];

  const scanlines = passes.map(([startX, startY, stepX, stepY]) => {
    const passWidth = Math.max(0, Math.ceil((width - startX) / stepX));
    const passHeight = Math.max(0, Math.ceil((height - startY) / stepY));

    return { width: passWidth, height: passHeight, rowBytes: Math.ceil(passWidth * channels * bitDepth / 8) };
  }).filter(pass => pass.width > 0 && pass.height > 0);

  const byteCount = scanlines.reduce((total, pass) => total + (pass.rowBytes + 1) * pass.height, 0);
  const compressed = Buffer.concat(chunks);
  let inflated;

  try {
    inflated = inflateSync(compressed, { maxOutputLength: byteCount, info: true });
  } catch (error) {
    throw new Error('Public plugin PNG contains invalid compressed image data.', { cause: error });
  }

  const { buffer: pixels, engine } = inflated;
  assert.equal(engine.bytesWritten, compressed.length, 'Public plugin PNG has trailing compressed image data.');
  assert.equal(pixels.length, byteCount, 'Public plugin PNG image data does not match its dimensions.');
  let offset = 0;

  for (const pass of scanlines) {
    let previous = Buffer.alloc(pass.rowBytes);

    for (let y = 0; y < pass.height; y += 1) {
      const filter = pixels[offset];
      assert.ok(filter <= 4, 'Public plugin PNG has an invalid scanline filter.');
      const row = pixels.subarray(offset + 1, offset + 1 + pass.rowBytes);

      if (colorType === 3 && paletteEntries < 2 ** bitDepth) {
        validateIndexedRow(row, previous, filter, pass.width, bitDepth, paletteEntries);
        previous = row;
      }

      offset += pass.rowBytes + 1;
    }
  }
}

export function validateIcon(icon) {
  assert.ok(icon.length >= 24 && icon.length <= 5 * 1024 * 1024, 'Public plugin icon must be a complete PNG file of at most 5 MiB.');
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Public plugin icon must be PNG.');
  let header;
  let paletteEntries = 0;
  let seenTransparency = false;
  let imageDataEnded = false;
  let finished = false;
  const imageChunks = [];
  let offset = 8;

  while (offset < icon.length) {
    assert.ok(offset + 12 <= icon.length, 'Public plugin PNG contains a truncated chunk.');
    const length = icon.readUInt32BE(offset);
    const end = offset + length + 12;
    assert.ok(end <= icon.length, 'Public plugin PNG contains a truncated chunk.');
    const type = icon.toString('latin1', offset + 4, offset + 8);
    assert.match(type, /^[A-Za-z]{4}$/, 'Public plugin PNG contains an invalid chunk type.');
    assert.equal(crc32(icon.subarray(offset + 4, end - 4)), icon.readUInt32BE(end - 4), `Public plugin PNG has a bad ${type} checksum.`);
    const data = icon.subarray(offset + 8, end - 4);

    if (offset === 8) {
      assert.equal(type, 'IHDR', 'Public plugin PNG must start with IHDR.');
    }

    if (imageChunks.length > 0 && type !== 'IDAT') {
      imageDataEnded = true;
    }

    switch (type) {
      case 'IHDR':
        assert.equal(offset, 8, 'Public plugin PNG contains more than one IHDR chunk.');
        header = readHeader(data);
        break;
      case 'PLTE':
        assert.ok(!paletteEntries && !seenTransparency && imageChunks.length === 0, 'Public plugin PNG palette is repeated or out of order.');
        assert.ok([2, 3, 6].includes(header.colorType) && length > 0 && length <= 768 && length % 3 === 0, 'Public plugin PNG has an invalid palette.');
        paletteEntries = length / 3;
        assert.ok(header.colorType !== 3 || paletteEntries <= 2 ** header.bitDepth, 'Public plugin PNG palette exceeds its bit depth.');
        break;
      case 'tRNS':
        assert.ok(!seenTransparency && imageChunks.length === 0, 'Public plugin PNG transparency is repeated or out of order.');
        assert.ok((header.colorType === 0 && length === 2)
          || (header.colorType === 2 && length === 6)
          || (header.colorType === 3 && length > 0 && length <= paletteEntries), 'Public plugin PNG has invalid transparency.');
        seenTransparency = true;
        break;
      case 'IDAT':
        assert.ok(!imageDataEnded, 'Public plugin PNG image data chunks must be consecutive.');
        assert.ok(header.colorType !== 3 || paletteEntries > 0, 'Public plugin PNG is missing its indexed color palette.');
        imageChunks.push(data);
        break;
      case 'IEND':
        assert.ok(length === 0 && imageChunks.length > 0 && end === icon.length, 'Public plugin PNG has an invalid image trailer.');
        finished = true;
        break;
      default:
        assert.match(type, /^[a-z]/, `Public plugin PNG has an unsupported critical chunk ${type}.`);
    }

    offset = end;
  }

  assert.ok(finished, 'Public plugin PNG is missing its IEND chunk.');

  validateImageData(header, imageChunks, paletteEntries);
}
