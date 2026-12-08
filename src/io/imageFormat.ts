/**
 * Picture formats read from the bytes, never from a file name (R-038).
 *
 * HWPX, HTML, Editorial PDF and DOCX take PNG, JPEG, GIF and BMP as they are. Other
 * pictures a note can point at (WebP from a cloud upload, SVG, AVIF, icons) are drawn
 * into PNG or JPEG in the window first. Windows metafiles (WMF, EMF), which Hangul
 * documents carry and Kordoc imports as they are, usually wrap a bitmap: that bitmap is
 * taken out so every format shows the same picture. A metafile drawn only with lines
 * and shapes goes into HWPX and DOCX as it is.
 *
 * Pure: no Obsidian, no DOM, so every branch is tested on every OS.
 */

export type ImageFormat =
  | "png" | "jpeg" | "gif" | "bmp"
  | "webp" | "avif" | "svg" | "ico"
  | "tiff" | "heic"
  | "emf" | "wmf";

/** Formats every exporter embeds without changing a byte. */
export const EMBEDDABLE_FORMATS: ReadonlySet<ImageFormat> = new Set(["png", "jpeg", "gif", "bmp"]);
/** Formats the window can draw into PNG or JPEG. */
export const DRAWABLE_FORMATS: ReadonlySet<ImageFormat> = new Set(["webp", "avif", "svg", "ico"]);
export const METAFILE_FORMATS: ReadonlySet<ImageFormat> = new Set(["emf", "wmf"]);

export const FORMAT_MIME: Readonly<Record<ImageFormat, string>> = Object.freeze({
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  tiff: "image/tiff",
  heic: "image/heic",
  // The media types Hancom Office writes into an HWPX manifest.
  emf: "image/emf",
  wmf: "image/wmf"
});

/**
 * File name endings treated as pictures by every exporter: Obsidian embeds
 * (`![[name.ext]]`) with these endings are resolved and embedded, or reported.
 */
export const IMAGE_FILE_NAME = /\.(?:avif|bmp|emf|gif|heic|heif|ico|jfif|jpe?g|png|svg|tiff?|webp|wmf)(?:[?#].*)?$/iu;

function ascii(data: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let index = start; index < start + length && index < data.length; index++) out += String.fromCharCode(data[index]);
  return out;
}

function view(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function looksLikeSvg(data: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(data.subarray(0, Math.min(data.length, 4096)));
  const text = head.replace(/^\uFEFF/u, "").trimStart();
  if (!text.startsWith("<")) return false;
  return /<svg[\s>/]/iu.test(text) && !/^<!doctype\s+html|^<html[\s>]/iu.test(text);
}

/** HTML returned where a picture was expected (a sign-in page, a share page). */
export function looksLikeHtml(data: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(data.subarray(0, Math.min(data.length, 1024)));
  return /^\s*(?:\uFEFF)?(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/iu.test(head);
}

function isoBrand(data: Uint8Array): ImageFormat | null {
  if (data.length < 16 || ascii(data, 4, 4) !== "ftyp") return null;
  const boxSize = Math.min(view(data).getUint32(0), data.length);
  const brands: string[] = [ascii(data, 8, 4)];
  for (let offset = 16; offset + 4 <= boxSize; offset += 4) brands.push(ascii(data, offset, 4));
  if (brands.some((brand) => brand === "avif" || brand === "avis")) return "avif";
  if (brands.some((brand) => ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand))) return "heic";
  return null;
}

export function sniffImageFormat(data: Uint8Array): ImageFormat | null {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpeg";
  if (data.length >= 6 && ascii(data, 0, 4) === "GIF8") return "gif";
  if (data.length >= 26 && data[0] === 0x42 && data[1] === 0x4d) return "bmp";
  if (data.length >= 12 && ascii(data, 0, 4) === "RIFF" && ascii(data, 8, 4) === "WEBP") return "webp";
  if (data.length >= 8 && (ascii(data, 0, 4) === "II*\0" || ascii(data, 0, 4) === "MM\0*")) return "tiff";
  if (data.length >= 44 && data[0] === 1 && data[1] === 0 && data[2] === 0 && data[3] === 0 && ascii(data, 40, 4) === " EMF") return "emf";
  if (data.length >= 22 && data[0] === 0xd7 && data[1] === 0xcd && data[2] === 0xc6 && data[3] === 0x9a) return "wmf";
  // A plain WMF header: type 1 or 2, nine header words, version 0x0100 or 0x0300.
  if (data.length >= 18 && (data[0] === 1 || data[0] === 2) && data[1] === 0 && data[2] === 9 && data[3] === 0 &&
      data[4] === 0 && (data[5] === 1 || data[5] === 3)) return "wmf";
  const brand = isoBrand(data);
  if (brand) return brand;
  if (data.length >= 6 && data[0] === 0 && data[1] === 0 && (data[2] === 1 || data[2] === 2) && data[3] === 0 &&
      (data[4] | (data[5] << 8)) > 0) return "ico";
  if (looksLikeSvg(data)) return "svg";
  return null;
}

const PX_PER_INCH = 96;
const MM_PER_INCH = 25.4;

/**
 * Size of a metafile in CSS pixels at 96 dpi: the EMF frame (hundredths of a
 * millimetre), the placeable WMF box, or the window extent of a plain WMF (a shape
 * only; its pixel size is then a sensible width for a document picture).
 */
export function metafileSize(data: Uint8Array): { width: number; height: number } | null {
  const format = sniffImageFormat(data);
  const dv = view(data);
  if (format === "emf") {
    const frame = [24, 28, 32, 36].map((offset) => dv.getInt32(offset, true));
    let width = ((frame[2] - frame[0]) / 100) * (PX_PER_INCH / MM_PER_INCH);
    let height = ((frame[3] - frame[1]) / 100) * (PX_PER_INCH / MM_PER_INCH);
    if (!(width > 0 && height > 0)) {
      const bounds = [8, 12, 16, 20].map((offset) => dv.getInt32(offset, true));
      width = bounds[2] - bounds[0] + 1;
      height = bounds[3] - bounds[1] + 1;
    }
    return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : null;
  }
  if (format !== "wmf") return null;
  if (data[0] === 0xd7) {
    const left = dv.getInt16(6, true), top = dv.getInt16(8, true), right = dv.getInt16(10, true), bottom = dv.getInt16(12, true);
    const unitsPerInch = dv.getUint16(14, true) || 1440;
    const width = (Math.abs(right - left) * PX_PER_INCH) / unitsPerInch;
    const height = (Math.abs(bottom - top) * PX_PER_INCH) / unitsPerInch;
    return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : null;
  }
  let extent: { x: number; y: number } | null = null;
  for (const record of wmfRecords(data, 0)) {
    if (record.func === 0x020c && record.size >= 10) {
      extent = { y: Math.abs(dv.getInt16(record.offset + 6, true)), x: Math.abs(dv.getInt16(record.offset + 8, true)) };
      break;
    }
  }
  if (!extent || !(extent.x > 0 && extent.y > 0)) return null;
  const width = 600;
  return { width, height: Math.max(1, Math.round((width * extent.y) / extent.x)) };
}

interface WmfRecord { offset: number; size: number; func: number }

function* wmfRecords(data: Uint8Array, start: number): Generator<WmfRecord> {
  const dv = view(data);
  const base = data[0] === 0xd7 ? start + 22 : start;
  if (base + 18 > data.length) return;
  const headerWords = dv.getUint16(base + 2, true);
  let offset = base + headerWords * 2;
  for (let count = 0; offset + 6 <= data.length && count < 2_000_000; count++) {
    const words = dv.getUint32(offset, true);
    const func = dv.getUint16(offset + 4, true);
    const size = words * 2;
    if (words < 3 || offset + size > data.length) return;
    yield { offset, size, func };
    if (func === 0) return;
    offset += size;
  }
}

interface DibLayout {
  headerSize: number;
  paletteBytes: number;
  /** Bytes of pixel data; 0 when the header leaves it to the container (compressed rows). */
  imageBytes: number;
  width: number;
  height: number;
  compression: number;
  bitCount: number;
}

/** Bytes in a DIB of the given header, palette and pixel rows, or null when it is not a DIB. */
function dibLayout(data: Uint8Array, at: number, limit: number): DibLayout | null {
  if (at + 12 > limit) return null;
  const dv = view(data);
  const headerSize = dv.getUint32(at, true);
  if (headerSize === 12) {
    const width = dv.getUint16(at + 4, true), height = dv.getUint16(at + 6, true);
    const planes = dv.getUint16(at + 8, true), bitCount = dv.getUint16(at + 10, true);
    if (planes !== 1 || ![1, 4, 8, 24].includes(bitCount) || !width || !height) return null;
    const paletteBytes = bitCount <= 8 ? 3 * (1 << bitCount) : 0;
    const imageBytes = Math.ceil((width * bitCount) / 32) * 4 * height;
    return { headerSize, paletteBytes, imageBytes, width, height, compression: 0, bitCount };
  }
  if (![40, 52, 56, 64, 108, 124].includes(headerSize) || at + headerSize > limit) return null;
  const width = dv.getInt32(at + 4, true), rawHeight = dv.getInt32(at + 8, true);
  const planes = dv.getUint16(at + 12, true), bitCount = dv.getUint16(at + 14, true);
  const compression = dv.getUint32(at + 16, true), sizeImage = dv.getUint32(at + 20, true);
  const used = dv.getUint32(at + 32, true);
  const height = Math.abs(rawHeight);
  if (planes !== 1 || width <= 0 || height <= 0 || width > 50_000 || height > 50_000) return null;
  if (![0, 1, 4, 8, 16, 24, 32].includes(bitCount) || compression > 6) return null;
  const colours = bitCount <= 8 && bitCount > 0 ? (used > 0 && used <= 1 << bitCount ? used : 1 << bitCount) : used;
  const masks = headerSize === 40 && (compression === 3 || compression === 6) ? (compression === 6 ? 16 : 12) : 0;
  const paletteBytes = masks + colours * 4;
  const raw = Math.ceil((width * bitCount) / 32) * 4 * height;
  const imageBytes = compression === 0 || compression === 3 || compression === 6 ? (sizeImage || raw) : sizeImage;
  return { headerSize, paletteBytes, imageBytes, width, height, compression, bitCount };
}

/** A complete BMP file around a DIB, or the JPEG/PNG stream a DIB may carry. */
function dibToImage(data: Uint8Array, header: number, headerAndPalette: number, bits: number, layout: DibLayout): Uint8Array | null {
  if (!layout.imageBytes || bits + layout.imageBytes > data.length || header + headerAndPalette > data.length) return null;
  if (layout.compression === 4 || layout.compression === 5) {
    const stream = data.slice(bits, bits + layout.imageBytes);
    const format = sniffImageFormat(stream);
    return format === "jpeg" || format === "png" ? stream : null;
  }
  const headerBytes = data.subarray(header, header + headerAndPalette);
  const pixelBytes = data.subarray(bits, bits + layout.imageBytes);
  const file = new Uint8Array(14 + headerBytes.length + pixelBytes.length);
  const dv = new DataView(file.buffer);
  file[0] = 0x42; file[1] = 0x4d;
  dv.setUint32(2, file.length, true);
  dv.setUint32(10, 14 + headerBytes.length, true);
  file.set(headerBytes, 14);
  file.set(pixelBytes, 14 + headerBytes.length);
  return file;
}

interface Candidate { image: Uint8Array; pixels: number }

function wmfBitmaps(data: Uint8Array): Candidate[] {
  const found: Candidate[] = [];
  // META_DIBBITBLT, META_DIBSTRETCHBLT, META_STRETCHDIB, META_SETDIBTODEV.
  const bitmapRecords = new Set([0x0940, 0x0b41, 0x0f43, 0x0d33]);
  for (const record of wmfRecords(data, 0)) {
    if (!bitmapRecords.has(record.func)) continue;
    const end = record.offset + record.size;
    // The DIB follows a few fixed parameters whose count differs per record and
    // variant; look for a well-formed header in that window.
    for (let at = record.offset + 6; at <= record.offset + 40 && at + 12 <= end; at += 2) {
      const header = dibLayout(data, at, end);
      if (!header) continue;
      const bits = at + header.headerSize + header.paletteBytes;
      // Compressed rows without a size in the header run to the end of the record.
      const layout = { ...header, imageBytes: header.imageBytes || end - bits };
      if (layout.imageBytes <= 0 || bits + layout.imageBytes > end) continue;
      const image = dibToImage(data, at, layout.headerSize + layout.paletteBytes, bits, layout);
      if (image) found.push({ image, pixels: layout.width * layout.height });
      break;
    }
  }
  return found;
}

function emfBitmaps(data: Uint8Array): Candidate[] {
  const found: Candidate[] = [];
  const dv = view(data);
  // Offsets of offBmiSrc in EMR_BITBLT/STRETCHBLT/ALPHABLEND/TRANSPARENTBLT and in
  // EMR_STRETCHDIBITS/SETDIBITSTODEVICE (MS-EMF 2.3.1).
  const bitmapOffset: Record<number, number> = { 76: 84, 77: 84, 114: 84, 116: 84, 80: 48, 81: 48 };
  let offset = 0;
  for (let count = 0; offset + 8 <= data.length && count < 2_000_000; count++) {
    const type = dv.getUint32(offset, true);
    const size = dv.getUint32(offset + 4, true);
    if (size < 8 || size % 4 !== 0 || offset + size > data.length) break;
    const field = bitmapOffset[type];
    if (field !== undefined && size >= field + 16) {
      const offBmi = dv.getUint32(offset + field, true), cbBmi = dv.getUint32(offset + field + 4, true);
      const offBits = dv.getUint32(offset + field + 8, true), cbBits = dv.getUint32(offset + field + 12, true);
      const usage = type === 80 || type === 81 ? dv.getUint32(offset + 64, true) : dv.getUint32(offset + 80, true);
      if (cbBmi && cbBits && usage === 0 && offBmi + cbBmi <= size && offBits + cbBits <= size) {
        const layout = dibLayout(data, offset + offBmi, offset + offBmi + cbBmi);
        if (layout) {
          // The record states the pixel bytes itself; the header may leave them at 0.
          const image = dibToImage(data, offset + offBmi, cbBmi, offset + offBits, { ...layout, imageBytes: cbBits });
          if (image) found.push({ image, pixels: layout.width * layout.height });
        }
      }
    }
    if (type === 14) break; // EMR_EOF
    offset += size;
  }
  return found;
}

/**
 * The largest bitmap a metafile draws, as BMP, PNG or JPEG bytes; null for a
 * metafile drawn only with lines, shapes and text.
 */
export function extractMetafileBitmap(data: Uint8Array): Uint8Array | null {
  const format = sniffImageFormat(data);
  const candidates = format === "emf" ? emfBitmaps(data) : format === "wmf" ? wmfBitmaps(data) : [];
  let best: Candidate | null = null;
  for (const candidate of candidates) if (!best || candidate.pixels > best.pixels) best = candidate;
  // A bitmap of a few pixels is a brush or a mask, not the picture.
  return best && best.pixels >= 64 ? best.image : null;
}
