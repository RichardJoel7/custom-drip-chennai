/**
 * Print files for the Halftone Studio, written row by row so even a large 600 DPI print never has
 * to sit in memory as one image: PNGs that carry their DPI (so they open at the right print size),
 * and a plain ZIP for a set of films. Uses the browser's own CompressionStream for deflate.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, crc = 0xffffffff) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}
const crcDone = (c: number) => (c ^ 0xffffffff) >>> 0;

function u32(value: number) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0);
  return out;
}

function chunk(type: string, data: Uint8Array) {
  const head = new Uint8Array(8);
  const view = new DataView(head.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
  const crc = crcDone(crc32(data, crc32(head.subarray(4))));
  return [head, data, u32(crc)];
}

export interface PngSpec {
  width: number;
  height: number;
  /** rgba: 8-bit colour with transparency (DTF). bw: 1 bit a pixel, 0 = black (films). */
  format: "rgba" | "bw";
  dpi: number;
  /** Fills one row (without PNG's filter byte): width×4 bytes for rgba, ⌈width/8⌉ for bw. */
  row: (y: number, out: Uint8Array) => void;
  onProgress?: (fraction: number) => void;
}

/** A PNG, deflated as it's written. */
export async function encodePng(spec: PngSpec): Promise<Blob> {
  const { width, height, format, dpi } = spec;
  const rowBytes = format === "rgba" ? width * 4 : Math.ceil(width / 8);

  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header[8] = format === "rgba" ? 8 : 1; // bit depth
  header[9] = format === "rgba" ? 6 : 0; // colour type: RGBA / greyscale
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering (each row says "none")
  header[12] = 0; // not interlaced

  // pixels per metre, so the file opens at its real print size
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(9);
  const pv = new DataView(phys.buffer);
  pv.setUint32(0, ppm);
  pv.setUint32(4, ppm);
  phys[8] = 1;

  const compressor = new CompressionStream("deflate");
  const writer = compressor.writable.getWriter();
  const compressed: Uint8Array[] = [];
  const reading = (async () => {
    const reader = compressor.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      compressed.push(value);
    }
  })();

  const rowsPerBatch = Math.max(1, Math.floor((1 << 20) / (rowBytes + 1)));
  const row = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y += rowsPerBatch) {
    const rows = Math.min(rowsPerBatch, height - y);
    const batch = new Uint8Array(rows * (rowBytes + 1));
    for (let r = 0; r < rows; r++) {
      spec.row(y + r, row);
      batch.set(row, r * (rowBytes + 1) + 1); // filter byte 0 (none) stays 0
    }
    await writer.ready;
    await writer.write(batch);
    spec.onProgress?.((y + rows) / height);
  }
  await writer.close();
  await reading;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts: Uint8Array[] = [signature, ...chunk("IHDR", header), ...chunk("pHYs", phys)];
  for (const data of compressed) parts.push(...chunk("IDAT", data));
  parts.push(...chunk("IEND", new Uint8Array(0)));
  return new Blob(parts as BlobPart[], { type: "image/png" });
}

/** A ZIP of finished files (stored as they are: PNGs are compressed already). */
export async function zipFiles(files: { name: string; blob: Blob }[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // 1 Jan 2026, 00:00 in DOS date/time
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = new Uint8Array(await file.blob.arrayBuffer());
    const crc = crcDone(crc32(data));

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);

    const entry = new Uint8Array(46 + name.length);
    const cv = new DataView(entry.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    entry.set(name, 46);

    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }

  const centralSize = central.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end] as BlobPart[], { type: "application/zip" });
}
