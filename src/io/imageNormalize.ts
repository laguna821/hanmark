import { t } from "../i18n";
import { errorMessage } from "../utils/errors";
import {
  DRAWABLE_FORMATS,
  EMBEDDABLE_FORMATS,
  extractMetafileBitmap,
  FORMAT_MIME,
  looksLikeHtml,
  METAFILE_FORMATS,
  sniffImageFormat,
  type ImageFormat
} from "./imageFormat";

/**
 * A picture in a format an exporter can never carry (TIFF, HEIC; a drawn WMF or EMF
 * in HTML and PDF). Trying again cannot help, so exports that otherwise only offer
 * "try again" may continue with a visible missing-image label (R-038).
 */
export class UnembeddableImageError extends Error {
  readonly permanent = true;
  constructor(message: string) {
    super(message);
    this.name = "UnembeddableImageError";
  }
}

/** Bytes as read, before any change (a loader result). */
export interface RawImage {
  data: Uint8Array | ArrayBuffer;
  contentType?: string;
}

/** Draws a picture the exporters cannot take into PNG or JPEG (the window does this). */
export type ImageRasterizer = (data: Uint8Array, format: ImageFormat) => Promise<{ data: Uint8Array; mime: string }>;

const FORMAT_LABEL: Readonly<Record<ImageFormat, string>> = Object.freeze({
  png: "PNG", jpeg: "JPEG", gif: "GIF", bmp: "BMP", webp: "WebP", avif: "AVIF", svg: "SVG",
  ico: "ICO", tiff: "TIFF", heic: "HEIC", emf: "EMF", wmf: "WMF"
});

export function imageFormatLabel(format: ImageFormat): string {
  return FORMAT_LABEL[format];
}

function toBytes(value: Uint8Array | ArrayBuffer): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

/**
 * Turns whatever a note points at into bytes every exporter can embed (R-038):
 * PNG, JPEG, GIF and BMP stay as they are; WebP, AVIF, SVG and icons are drawn into
 * PNG; a metafile that wraps a bitmap gives that bitmap. A metafile drawn only with
 * lines and shapes is returned as it is: HWPX and DOCX take it, HTML and PDF say why
 * they cannot. Everything else fails with a reason the person can act on.
 */
export async function normalizeImageBytes(image: RawImage, rasterize?: ImageRasterizer): Promise<{ data: Uint8Array; contentType: string }> {
  const data = toBytes(image.data);
  if (!data.byteLength) throw new Error(t("image.empty"));
  const format = sniffImageFormat(data);
  if (format && EMBEDDABLE_FORMATS.has(format)) return { data, contentType: FORMAT_MIME[format] };
  if (format && METAFILE_FORMATS.has(format)) {
    const bitmap = extractMetafileBitmap(data);
    if (!bitmap) return { data, contentType: FORMAT_MIME[format] };
    const inner = sniffImageFormat(bitmap) ?? "bmp";
    if (inner === "bmp" && rasterize) {
      // A drawn PNG is far smaller than the uncompressed bitmap and shows the same picture.
      try {
        const drawn = await rasterize(bitmap, "bmp");
        if (drawn.data.byteLength && drawn.data.byteLength < bitmap.byteLength) return { data: drawn.data, contentType: drawn.mime };
      } catch {
        // The BMP itself is still a picture every exporter takes.
      }
    }
    return { data: bitmap, contentType: FORMAT_MIME[inner] };
  }
  if (format && DRAWABLE_FORMATS.has(format)) {
    if (!rasterize) throw new Error(t("image.format.drawFailed", { format: FORMAT_LABEL[format], detail: t("image.format.noWindow") }));
    let drawn: { data: Uint8Array; mime: string };
    try {
      drawn = await rasterize(data, format);
    } catch (error: unknown) {
      throw new Error(t("image.format.drawFailed", { format: FORMAT_LABEL[format], detail: errorMessage(error) }));
    }
    if (!drawn.data.byteLength) throw new Error(t("image.format.drawFailed", { format: FORMAT_LABEL[format], detail: t("image.empty") }));
    return { data: drawn.data, contentType: drawn.mime };
  }
  if (format === "tiff") throw new UnembeddableImageError(t("image.format.tiff"));
  if (format === "heic") throw new UnembeddableImageError(t("image.format.heic"));
  if (looksLikeHtml(data)) throw new Error(t("image.format.html"));
  throw new Error(t("image.unsupported"));
}
