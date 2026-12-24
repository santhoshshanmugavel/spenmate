import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Builds apps/web/app/favicon.ico from the exported Spenmate PNG set.
 *
 * The 16px entry uses a simplified S-only artwork because the full mark is not
 * legible at that size; every other size uses the full mark. Entries are
 * PNG-compressed (supported by every current browser), which keeps the legacy
 * favicon small instead of embedding an uncompressed 256px bitmap.
 */

const here = dirname(fileURLToPath(import.meta.url));
const brandDir = resolve(here, "../public/images/brand");
const target = resolve(here, "../app/favicon.ico");

const entries = [
  { file: "icon-256.png", size: 256 },
  { file: "icon-48.png", size: 48 },
  { file: "icon-32.png", size: 32 },
  { file: "icon-16-s-only.png", size: 16 },
].map(({ file, size }) => ({ size, data: readFileSync(resolve(brandDir, file)) }));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(entries.length, 4);

let offset = header.length + entries.length * 16;
const directory = entries.map(({ size, data }) => {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size === 256 ? 0 : size, 0); // 0 means 256
  entry.writeUInt8(size === 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2); // palette colours
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += data.length;
  return entry;
});

writeFileSync(target, Buffer.concat([header, ...directory, ...entries.map((e) => e.data)]));
console.log(`favicon.ico: ${entries.map((e) => `${e.size}px`).join(", ")} (${offset} bytes)`);
