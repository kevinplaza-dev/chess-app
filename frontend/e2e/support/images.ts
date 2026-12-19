import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An 8-bit truecolour PNG built in memory, so no binary fixture lives in the repo. */
function rgbPng(size: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit depth, truecolour, default compression/filter/interlace.
  const rows: number[] = [];
  for (let y = 0; y < size; y++) {
    rows.push(0); // Filter type "none" for each scanline.
    for (let x = 0; x < size; x++) rows.push(...pixel(x, y));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A valid 64×64 gradient PNG (the server needs at least 32×32). */
export function gradientPng(): Buffer {
  return rgbPng(64, (x, y) => [x * 4, y * 4, 160]);
}

/** A colourful 256×256 PNG (diagonal rainbow with a light disc). */
export function rainbowPng(size = 256): Buffer {
  return rgbPng(size, (x, y) => {
    const hue = ((x + y) / (2 * size)) * 6;
    const channel = (offset: number) =>
      Math.round(255 * Math.min(1, Math.max(0, Math.abs(((hue + offset) % 6) - 3) - 1)));
    const disc = Math.hypot(x - size * 0.62, y - size * 0.38) < size * 0.2;
    return disc ? [255, 246, 214] : [channel(0), channel(4), channel(2)];
  });
}

export const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
);
