import { t } from "../i18n";
import { FORMAT_MIME, type ImageFormat } from "./imageFormat";
import type { ImageRasterizer } from "./imageNormalize";

/**
 * Draws a picture the exporters cannot embed (WebP, AVIF, SVG, icons, the bitmap
 * inside a metafile) into PNG in the window, the way cover logos and diagrams are
 * drawn (R-038). Nothing leaves the computer.
 */
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
/** Long side of a drawn SVG: crisp at the full width of an A4 page. */
const SVG_SIDE = 1600;
/** Largest picture drawn as it is; bigger ones are scaled down to this many pixels. */
const MAX_PIXELS = 40_000_000;
const MAX_SIDE = 16_000;
/** Above this size an opaque picture is stored as JPEG instead of PNG. */
const PNG_BUDGET_BYTES = 8 * 1024 * 1024;

function createElement<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K): HTMLElementTagNameMap[K] {
  return doc.createElementNS(HTML_NAMESPACE, tag) as HTMLElementTagNameMap[K];
}

/** The SVG with a pixel size on its root, drawn at `side` pixels on its long edge. */
export function svgWithPixelSize(text: string, side = SVG_SIDE): { svg: string; width: number; height: number } {
  const root = /<svg\b[^>]*>/iu.exec(text);
  if (!root) throw new Error(t("image.unsupported"));
  const viewBox = /\bviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)\s*["']/iu.exec(root[0]);
  const attr = (name: string): number =>
    Number(new RegExp(`\\b${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, "u").exec(root[0])?.[1] ?? Number.NaN);
  let width = attr("width");
  let height = attr("height");
  if (!(width > 0 && height > 0) && viewBox) {
    width = Number(viewBox[1]);
    height = Number(viewBox[2]);
  }
  if (!(width > 0 && height > 0)) {
    width = 4;
    height = 3;
  }
  const scale = side / Math.max(width, height);
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const open = root[0]
    .replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gu, "")
    .replace(/^<svg\b/iu, `<svg width="${pixelWidth}" height="${pixelHeight}"`);
  // Without a viewBox the drawing keeps its own coordinates; give it one so it scales.
  const withViewBox = viewBox || !(attr("width") > 0 && attr("height") > 0)
    ? open
    : open.replace(/^<svg\b/iu, `<svg viewBox="0 0 ${attr("width")} ${attr("height")}"`);
  return { svg: text.replace(root[0], withViewBox), width: pixelWidth, height: pixelHeight };
}

function base64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

async function loadImage(doc: Document, src: string): Promise<HTMLImageElement> {
  const image = createElement(doc, "img");
  image.decoding = "sync";
  image.src = src;
  await image.decode();
  if (!image.naturalWidth || !image.naturalHeight) throw new Error(t("image.noDimensions"));
  return image;
}

async function encode(canvas: HTMLCanvasElement, mime: "image/png" | "image/jpeg"): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.92));
  if (!blob) throw new Error(t("image.empty"));
  return new Uint8Array(await blob.arrayBuffer());
}

function opaque(context: CanvasRenderingContext2D, width: number, height: number): boolean {
  const pixels = context.getImageData(0, 0, width, height).data;
  for (let index = 3; index < pixels.length; index += 4) if (pixels[index] !== 255) return false;
  return true;
}

export async function rasterizeImage(doc: Document, data: Uint8Array, format: ImageFormat): Promise<{ data: Uint8Array; mime: "image/png" | "image/jpeg" }> {
  let source: string;
  let width: number;
  let height: number;
  if (format === "svg") {
    const sized = svgWithPixelSize(new TextDecoder("utf-8").decode(data));
    source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized.svg)}`;
    const image = await loadImage(doc, source);
    ({ width, height } = sized);
    return draw(doc, image, width, height, true);
  }
  source = `data:${FORMAT_MIME[format]};base64,${base64(data)}`;
  const image = await loadImage(doc, source);
  width = image.naturalWidth;
  height = image.naturalHeight;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return draw(doc, image, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), format === "ico");
}

async function draw(
  doc: Document,
  image: HTMLImageElement,
  width: number,
  height: number,
  keepPng: boolean
): Promise<{ data: Uint8Array; mime: "image/png" | "image/jpeg" }> {
  const canvas = createElement(doc, "canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error(t("image.empty"));
  context.drawImage(image, 0, 0, width, height);
  const png = await encode(canvas, "image/png");
  if (keepPng || png.byteLength <= PNG_BUDGET_BYTES || !opaque(context, width, height)) return { data: png, mime: "image/png" };
  return { data: await encode(canvas, "image/jpeg"), mime: "image/jpeg" };
}

/** The rasterizer exporters use: drawn in the window the person works in. */
export function windowRasterizer(doc: () => Document): ImageRasterizer {
  return (data, format) => rasterizeImage(doc(), data, format);
}
