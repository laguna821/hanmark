/**
 * Small pictures built in code for the R-038 image tests: every format a note or a
 * Kordoc import can point at, without any personal file in the repository.
 */

export const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64")
);

/** A 1×1 JPEG (baseline, SOF0). */
export const JPEG_1X1 = Uint8Array.from(
  Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64"
  )
);

function words(...values: number[]): number[] {
  return values.flatMap((value) => [value & 0xff, (value >> 8) & 0xff]);
}

function dwords(...values: number[]): number[] {
  return values.flatMap((value) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

/** A bottom-up 24-bit DIB (BITMAPINFOHEADER + rows) filled with one colour. */
export function dib24(width: number, height: number, rgb: [number, number, number] = [0, 107, 115]): { header: number[]; bits: number[] } {
  const stride = Math.ceil((width * 24) / 32) * 4;
  const header = [
    ...dwords(40, width, height),
    ...words(1, 24),
    ...dwords(0, 0, 2835, 2835, 0, 0)
  ];
  const bits: number[] = [];
  for (let row = 0; row < height; row++) {
    const line: number[] = [];
    for (let column = 0; column < width; column++) line.push(rgb[2], rgb[1], rgb[0]);
    while (line.length < stride) line.push(0);
    bits.push(...line);
  }
  return { header, bits };
}

function wmfHeader(totalWords: number, maxRecordWords: number): number[] {
  return [...words(1, 9, 0x0300), ...dwords(totalWords), ...words(0), ...dwords(maxRecordWords), ...words(0)];
}

const WMF_EOF = [...dwords(3), ...words(0)];

/** A placeable WMF that draws one rectangle (no bitmap): `inches` wide and tall at 1440 units per inch. */
export function vectorWmf(widthInches = 2, heightInches = 1): Uint8Array {
  const right = Math.round(widthInches * 1440);
  const bottom = Math.round(heightInches * 1440);
  const placeable = [...dwords(0x9ac6cdd7), ...words(0, 0, 0, right, bottom, 1440), ...dwords(0)];
  let checksum = 0;
  for (let index = 0; index < 20; index += 2) checksum ^= placeable[index] | (placeable[index + 1] << 8);
  placeable.push(...words(checksum));
  // META_SETWINDOWEXT, META_RECTANGLE.
  const records = [
    ...dwords(5), ...words(0x020c, bottom, right),
    ...dwords(7), ...words(0x041b, bottom, right, 0, 0)
  ];
  const totalWords = (18 + records.length + WMF_EOF.length) / 2;
  return Uint8Array.from([...placeable, ...wmfHeader(totalWords, 7), ...records, ...WMF_EOF]);
}

/** A plain WMF (no placeable header) whose only picture is a bitmap in META_STRETCHDIB. */
export function bitmapWmf(width = 16, height = 12): Uint8Array {
  const { header, bits } = dib24(width, height);
  const params = [...dwords(0x00cc0020), ...words(0, height, width, 0, 0, height, width, 0, 0)];
  const recordBytes = 6 + params.length + header.length + bits.length;
  const record = [...dwords(recordBytes / 2), ...words(0x0f43), ...params, ...header, ...bits];
  const extent = [...dwords(5), ...words(0x020c, height, width)];
  const totalWords = (18 + extent.length + record.length + WMF_EOF.length) / 2;
  return Uint8Array.from([...wmfHeader(totalWords, recordBytes / 2), ...extent, ...record, ...WMF_EOF]);
}

function emfHeader(totalBytes: number, records: number, frameHundredthsMm: [number, number]): number[] {
  return [
    ...dwords(1, 88),
    ...dwords(0, 0, 99, 74),
    ...dwords(0, 0, frameHundredthsMm[0], frameHundredthsMm[1]),
    ...dwords(0x464d4520, 0x10000, totalBytes, records),
    ...words(1, 0),
    ...dwords(0, 0, 0),
    ...dwords(1920, 1080, 508, 286)
  ];
}

const EMF_EOF = dwords(14, 20, 0, 16, 20);

/** An EMF that only says how big it is (drawn with nothing but its frame). */
export function vectorEmf(widthMm = 50, heightMm = 25): Uint8Array {
  const total = 88 + EMF_EOF.length;
  return Uint8Array.from([...emfHeader(total, 2, [widthMm * 100, heightMm * 100]), ...EMF_EOF]);
}

/** An EMF whose picture is a bitmap in EMR_STRETCHDIBITS. */
export function bitmapEmf(width = 16, height = 12): Uint8Array {
  const { header, bits } = dib24(width, height, [180, 0, 32]);
  const fixed = 80;
  const size = fixed + header.length + bits.length;
  const record = [
    ...dwords(81, size),
    ...dwords(0, 0, width - 1, height - 1),
    ...dwords(0, 0, 0, 0, width, height),
    ...dwords(fixed, header.length, fixed + header.length, bits.length),
    ...dwords(0, 0x00cc0020, width, height),
    ...header,
    ...bits
  ];
  const total = 88 + record.length + EMF_EOF.length;
  return Uint8Array.from([...emfHeader(total, 3, [width * 26, height * 26]), ...record, ...EMF_EOF]);
}

export const WEBP_HEADER = Uint8Array.from([...Buffer.from("RIFF"), 26, 0, 0, 0, ...Buffer.from("WEBPVP8L"), 13, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
export const TIFF_HEADER = Uint8Array.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0, 0]);
export const HEIC_HEADER = Uint8Array.from([0, 0, 0, 24, ...Buffer.from("ftypheic"), 0, 0, 0, 0, ...Buffer.from("mif1heic")]);
export const AVIF_HEADER = Uint8Array.from([0, 0, 0, 20, ...Buffer.from("ftypavif"), 0, 0, 0, 0, ...Buffer.from("mif1")]);
export const SVG_TEXT = new TextEncoder().encode("<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 40 20\"><rect width=\"40\" height=\"20\" fill=\"#006b73\"/></svg>");
export const HTML_PAGE = new TextEncoder().encode("<!DOCTYPE html><html><head><title>Sign in</title></head><body></body></html>");
export const ICO_HEADER = Uint8Array.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
