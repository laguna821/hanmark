import {
  resolveOutputLocale,
  t,
  tOut,
  type LanguagePreference,
  type Locale
} from "../i18n";
import {
  resolveMarkdownImages,
  type ImageFailure,
  type ImageLoader,
  type ImageProgress,
  type ImageReference,
  type ResolvedImageAsset
} from "./imageAssets";
import { transformMarkdownImageTokens } from "./markdownImageTokens";
import { IMAGE_FILE_NAME } from "./imageFormat";
import { UnembeddableImageError } from "./imageNormalize";
import { errorMessage } from "../utils/errors";

export const HTML_EXPORT_IMAGE_LIMITS = Object.freeze({
  maxImages: 100,
  maxImageBytes: 20 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
  concurrency: 4
});

export interface HtmlExportImageOptions {
  loader: ImageLoader;
  onProgress?: (progress: ImageProgress) => void;
  /**
   * Language of labels written into the document (missing-image placeholders,
   * default alt text). "auto" (default) reads the note itself.
   */
  outputLanguage?: LanguagePreference;
  /**
   * "embed": a WMF or EMF drawn with lines and shapes stays a metafile (DOCX takes
   * it). Otherwise (HTML, Editorial PDF) such a picture is reported, because a
   * browser cannot draw it (R-038).
   */
  metafiles?: "embed" | "report";
}

export interface HtmlExportImageResult {
  markdown: string;
  references: ImageReference[];
  failures: ImageFailure[];
  embeddedCount: number;
  embeddedOccurrences: number;
}

const DATA_URI_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/bmp"]);
/** Metafile media types as Word packages name them. */
const DOCX_METAFILE_TYPES: Readonly<Record<string, string>> = { "image/emf": "image/x-emf", "image/wmf": "image/x-wmf" };
const FENCE = /^\s*(`{3,}|~{3,})/;

function encodeBase64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

function toDataUri(asset: ResolvedImageAsset, metafiles: "embed" | "report"): string {
  const metafile = DOCX_METAFILE_TYPES[asset.mimeType];
  if (metafile) {
    if (metafiles === "embed") return `data:${metafile};base64,${encodeBase64(asset.data)}`;
    throw new UnembeddableImageError(t("image.format.vectorMetafile", { format: asset.mimeType === "image/emf" ? "EMF" : "WMF" }));
  }
  if (!DATA_URI_MIME_TYPES.has(asset.mimeType)) {
    throw new Error(t("exportFlow.html.unsupportedImageType", { type: asset.mimeType }));
  }
  return `data:${asset.mimeType};base64,${encodeBase64(asset.data)}`;
}

function asDataUriAsset(asset: ResolvedImageAsset, metafiles: "embed" | "report"): ResolvedImageAsset {
  return {
    ...asset,
    safeName: toDataUri(asset, metafiles)
  };
}

interface HtmlImageToken {
  source: string;
  alt: string;
  raw: string;
}

function cleanLabel(value: string, fallback: string): string {
  return (value || fallback)
    .replace(/\[|\]/g, " ")
    .replace(/[\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim() || fallback;
}

function fallbackLabel(source: string, locale: Locale): string {
  const withoutQuery = source.split(/[?#]/, 1)[0];
  return withoutQuery.split(/[\\/]/).pop() || tOut(locale, "image.output.defaultAlt");
}

function missingLabel(token: Pick<HtmlImageToken, "source" | "alt">, locale: Locale): string {
  return tOut(locale, "image.output.missing", {
    name: cleanLabel(token.alt, fallbackLabel(token.source, locale))
  });
}

function transformOutsideFences(markdown: string, transform: (line: string) => string): string {
  const output: string[] = [];
  let fenceMarker = "";
  for (const originalLine of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const fence = originalLine.match(FENCE)?.[1] ?? "";
    if (fence) {
      if (!fenceMarker) fenceMarker = fence[0];
      else if (fence[0] === fenceMarker) fenceMarker = "";
      output.push(originalLine);
      continue;
    }
    output.push(fenceMarker ? originalLine : transform(originalLine));
  }
  return output.join("\n");
}

/**
 * Converts Obsidian picture embeds (PNG, JPEG, GIF, BMP, WebP, AVIF, SVG, icons,
 * TIFF, HEIC, WMF, EMF) into standard Markdown image tokens, so each one is embedded
 * or reported (R-038). Note, canvas, PDF and other embed types remain unchanged.
 * `locale` names an image without a file name; without one, the document itself
 * decides ("auto").
 */
export function normalizeObsidianRasterImageEmbeds(
  markdown: string,
  locale: Locale = resolveOutputLocale("auto", markdown)
): string {
  return transformOutsideFences(markdown, (line) =>
    line.replace(/!\[\[([^\]\r\n]+)\]\]/g, (raw, body: string) => {
      const separator = body.indexOf("|");
      const source = (separator >= 0 ? body.slice(0, separator) : body).trim();
      if (!source || !IMAGE_FILE_NAME.test(source)) return raw;
      const requestedAlt = separator >= 0 ? body.slice(separator + 1).trim() : "";
      const alt = /^\d+(?:x\d+)?$/i.test(requestedAlt)
        ? fallbackLabel(source, locale)
        : cleanLabel(requestedAlt, fallbackLabel(source, locale));
      return `![${alt}](<${source.replace(/[<>]/g, "")}>)`;
    })
  );
}

function rewriteImageTokens(
  markdown: string,
  assets: ResolvedImageAsset[],
  knownFailures: Map<string, ImageFailure>,
  locale: Locale
): { markdown: string; defensiveFailures: ImageFailure[] } {
  const bySource = new Map(assets.map((asset) => [asset.source, asset]));
  const defensiveFailures: ImageFailure[] = [];
  const rewritten = transformOutsideFences(markdown, (line) => {
    const replace = (token: HtmlImageToken): string => {
      const asset = bySource.get(token.source);
      if (asset) {
        return `![${cleanLabel(token.alt, fallbackLabel(token.source, locale))}](${asset.safeName})`;
      }
      if (!knownFailures.has(token.source)) {
        const failure: ImageFailure = {
          source: token.source,
          alt: token.alt,
          occurrences: 1,
          stage: "resolve",
          message: t("exportFlow.html.imageNotConverted")
        };
        defensiveFailures.push(failure);
        knownFailures.set(token.source, failure);
      }
      return missingLabel(token, locale);
    };

    let output = transformMarkdownImageTokens(
      line,
      ({ raw, alt, source }) => replace({ raw, alt, source })
    );
    output = output.replace(/<img\b[^>]*>/gi, (raw) => {
      const source = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(raw)?.[1];
      if (!source) return raw;
      const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(raw)?.[1] || fallbackLabel(source, locale);
      return replace({ raw, alt, source });
    });
    return output;
  });
  return { markdown: rewritten, defensiveFailures };
}

/**
 * Resolves every active Markdown/HTML image reference and prepares Markdown for
 * a script-free, self-contained HTML export.
 *
 * Callers can discard the result to cancel, invoke this function again to
 * retry, or explicitly continue with `markdown`. Continuing never preserves a
 * failed external image reference: each failure is replaced by a visible
 * missing-image label in the document's language (`[이미지 누락: ...]` in Korean).
 */
export async function prepareSelfContainedHtmlMarkdown(
  markdown: string,
  options: HtmlExportImageOptions
): Promise<HtmlExportImageResult> {
  const locale = resolveOutputLocale(options.outputLanguage, markdown);
  const normalizedMarkdown = normalizeObsidianRasterImageEmbeds(markdown, locale);
  const resolution = await resolveMarkdownImages(normalizedMarkdown, {
    loader: options.loader,
    onProgress: options.onProgress,
    ...HTML_EXPORT_IMAGE_LIMITS
  });
  // One picture this format cannot carry is reported on its own; it never stops
  // the export of the others (R-038).
  const dataUriAssets: ResolvedImageAsset[] = [];
  const conversionFailures: ImageFailure[] = [];
  for (const asset of resolution.assets) {
    try {
      dataUriAssets.push(asDataUriAsset(asset, options.metafiles ?? "report"));
    } catch (error: unknown) {
      conversionFailures.push({
        source: asset.source,
        alt: asset.alt,
        occurrences: asset.occurrences,
        stage: "resolve",
        message: errorMessage(error),
        ...(error instanceof UnembeddableImageError ? { permanent: true as const } : {})
      });
    }
  }
  const failures = [...resolution.failures, ...conversionFailures];
  const knownFailures = new Map(failures.map((failure) => [failure.source, failure]));
  const rewritten = rewriteImageTokens(normalizedMarkdown, dataUriAssets, knownFailures, locale);

  return {
    markdown: rewritten.markdown,
    references: resolution.references,
    failures: [...failures, ...rewritten.defensiveFailures],
    embeddedCount: dataUriAssets.length,
    embeddedOccurrences: dataUriAssets.reduce((sum, asset) => sum + asset.occurrences, 0)
  };
}
