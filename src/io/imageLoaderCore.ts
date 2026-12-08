import { t } from "../i18n";
import { errorMessage } from "../utils/errors";
import type { ImageLoader, LoadedImage } from "./imageAssets";
import { normalizeImageBytes, type ImageRasterizer, type RawImage } from "./imageNormalize";
import { describeImageSource, imageLookups, parseImageSource } from "./imageSource";

/** A Vault file as the loader needs it: its path and what identifies its contents. */
export interface VaultImageFile {
  path: string;
  mtime: number;
  size: number;
}

/**
 * What the loader may use (R-038). Obsidian supplies it in obsidianImageLoader.ts;
 * tests supply a Vault and a disk in memory, so the whole resolution order runs on
 * every OS without Obsidian.
 */
export interface ImageLoaderHost {
  notePath: string;
  /** The Vault folder on this computer; absent for a Vault that is not on a local disk. */
  basePath?: string;
  windows: boolean;
  caseInsensitive: boolean;
  linkFile(linkpath: string, notePath: string): VaultImageFile | null;
  vaultFile(path: string): VaultImageFile | null;
  readVaultFile(path: string): Promise<ArrayBuffer | Uint8Array>;
  /** Reads a file anywhere on this computer; absent where that is not possible. */
  readLocalFile?: (path: string) => Promise<ArrayBuffer | Uint8Array>;
  fetchRemote(url: string): Promise<RawImage>;
  /** Shares results between exports (a memory cache); called with a stable key. */
  cached?: (key: string, load: () => Promise<LoadedImage>) => Promise<LoadedImage>;
  rasterize?: ImageRasterizer;
}

function decodeDataUri(source: string): RawImage {
  const match = /^data:([^;,]+)?((?:;[^;,]*)*?)(;base64)?,(.*)$/isu.exec(source.trim());
  if (!match) throw new Error(t("imageLoader.invalidDataUri"));
  const payload = match[4];
  const data = match[3]
    ? Uint8Array.from(Buffer.from(payload.replace(/\s+/gu, ""), "base64"))
    : Uint8Array.from(Buffer.from(decodeURIComponent(payload), "utf8"));
  return { data, contentType: match[1] || undefined };
}

/** A file that is not there, as opposed to one that could not be read. */
function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return ["ENOENT", "ENOTDIR", "EISDIR", "EINVAL", "ENAMETOOLONG"].includes(code);
  return /ENOENT|ENOTDIR|EISDIR|no such file|not found/iu.test(errorMessage(error));
}

export function createImageLoader(host: ImageLoaderHost): ImageLoader {
  const cached = host.cached ?? ((_key: string, load: () => Promise<LoadedImage>) => load());
  const normalize = async (raw: RawImage): Promise<LoadedImage> => normalizeImageBytes(raw, host.rasterize);
  const context = {
    notePath: host.notePath,
    basePath: host.basePath,
    windows: host.windows,
    caseInsensitive: host.caseInsensitive
  };

  return async (rawSource: string): Promise<LoadedImage> => {
    const source = parseImageSource(rawSource);
    if (source.kind === "data") return cached(`data:${source.uri}`, async () => normalize(decodeDataUri(source.uri)));
    if (source.kind === "remote") return cached(`remote:${source.url}`, async () => normalize(await host.fetchRemote(source.url)));
    if (source.kind === "unsupported") throw new Error(t("imageLoader.unsupportedScheme", { scheme: source.scheme }));

    let unreadable: { path: string; detail: string } | null = null;
    let noDisk = false;
    for (const lookup of imageLookups(source, context)) {
      if (lookup.kind !== "file") {
        const file = lookup.kind === "link" ? host.linkFile(lookup.linkpath, host.notePath) : host.vaultFile(lookup.path);
        if (!file) continue;
        return cached(`vault:${file.path}:${file.mtime}:${file.size}`, async () => normalize({ data: await host.readVaultFile(file.path) }));
      }
      if (!host.readLocalFile) {
        noDisk = true;
        continue;
      }
      let data: ArrayBuffer | Uint8Array;
      try {
        data = await host.readLocalFile(lookup.path);
      } catch (error: unknown) {
        if (!isMissing(error)) unreadable ??= { path: lookup.path, detail: errorMessage(error) };
        continue;
      }
      return normalize({ data });
    }
    if (unreadable) throw new Error(t("imageLoader.readFailed", unreadable));
    const shown = describeImageSource(source, rawSource);
    if (noDisk && source.kind === "file") throw new Error(t("imageLoader.localUnavailable", { path: shown }));
    throw new Error(t("imageLoader.notFound", { path: shown }));
  };
}
