// Makes the grain tile in src/motion.css: `bun tools/grain.ts --write` puts it there, without the flag it is printed.
//
// Four tones (black and white, each strong and weak), drawn from a seeded generator. Taking each dot's surroundings
// away from it before sorting the dots into tones leaves no clumps, so the eye finds no repeat, and doing that around
// the edges leaves no seam.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIDE = 96;
const TONES = [
  { gray: 0, alpha: 200 },
  { gray: 0, alpha: 70 },
  { gray: 255, alpha: 70 },
  { gray: 255, alpha: 200 },
];
const TILE = /url\("data:image\/png;base64,[^"]*"\)/;

function noise(): number[] {
  let state = 6479;
  return Array.from({ length: SIDE * SIDE }, () => {
    state = (state * 48_271) % (2 ** 31 - 1);
    return state / (2 ** 31 - 1);
  });
}

function withoutClumps(field: number[]): number[] {
  const at = (x: number, y: number) => field[((y + SIDE) % SIDE) * SIDE + ((x + SIDE) % SIDE)]!;
  return field.map((value, i) => {
    const x = i % SIDE;
    const y = Math.floor(i / SIDE);
    let around = 0;
    for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) around += at(x + dx, y + dy);
    return value - around / 9;
  });
}

/** The tile's rows as PNG stores them: a filter byte, then two bits a dot. */
export function grainRows(): Buffer {
  const field = withoutClumps(noise());
  const order = field.map((_, i) => i).sort((a, b) => field[a]! - field[b]!);
  const tone = new Uint8Array(field.length);
  order.forEach((dot, rank) => (tone[dot] = Math.floor((rank * TONES.length) / order.length)));
  const width = 1 + SIDE / 4;
  const rows = Buffer.alloc(width * SIDE);
  tone.forEach((value, i) => {
    const x = i % SIDE;
    const byte = Math.floor(i / SIDE) * width + 1 + Math.floor(x / 4);
    rows[byte] = rows[byte]! | (value << (6 - 2 * (x % 4)));
  });
  return rows;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function grainPng(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIDE, 0);
  header.writeUInt32BE(SIDE, 4);
  header.set([2, 3, 0, 0, 0], 8); // two bits a dot, colors from a palette
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("PLTE", Buffer.from(TONES.flatMap(({ gray }) => [gray, gray, gray]))),
    chunk("tRNS", Buffer.from(TONES.map(({ alpha }) => alpha))),
    chunk("IDAT", deflateSync(grainRows(), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The rows inside a PNG with one IDAT chunk. Compression may differ between machines; the rows may not. */
export function readRows(png: Buffer): Buffer {
  const start = png.indexOf("IDAT");
  return Buffer.from(inflateSync(png.subarray(start + 4, start + 4 + png.readUInt32BE(start - 4))));
}

if (import.meta.main) {
  const tile = `url("data:image/png;base64,${grainPng().toString("base64")}")`;
  if (process.argv.includes("--write")) {
    const sheet = path.resolve(import.meta.dir, "../src/motion.css");
    const css = readFileSync(sheet, "utf8");
    if (!TILE.test(css)) throw new Error(`no grain tile to replace in ${sheet}`);
    writeFileSync(sheet, css.replace(TILE, tile));
  } else {
    console.log(tile);
  }
}
