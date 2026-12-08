import { App, FileSystemAdapter, Platform, TFile, requestUrl } from "obsidian";
import { t } from "../i18n";
import type { ImageLoader, LoadedImage } from "./imageAssets";
import { createImageLoader, type ImageLoaderHost } from "./imageLoaderCore";
import { windowRasterizer } from "./imageRaster";

const MAX_CACHE_BYTES = 96 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const cache = new Map<string, LoadedImage>();
const inflight = new Map<string, Promise<LoadedImage>>();
let cacheBytes = 0;

function byteLength(value: LoadedImage): number {
  return value.data instanceof Uint8Array ? value.data.byteLength : value.data.byteLength;
}

function cacheGet(key: string): LoadedImage | undefined {
  const value = cache.get(key);
  if (!value) return undefined;
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function cacheSet(key: string, value: LoadedImage): void {
  const bytes = byteLength(value);
  if (bytes > MAX_CACHE_BYTES) return;
  const previous = cache.get(key);
  if (previous) cacheBytes -= byteLength(previous);
  cache.delete(key);
  cache.set(key, value);
  cacheBytes += bytes;
  while (cacheBytes > MAX_CACHE_BYTES && cache.size > 1) {
    const oldest: unknown = cache.keys().next().value;
    if (typeof oldest !== "string") break;
    const removed = cache.get(oldest);
    cache.delete(oldest);
    if (removed) cacheBytes -= byteLength(removed);
  }
}

async function cachedLoad(key: string, load: () => Promise<LoadedImage>): Promise<LoadedImage> {
  const cached = cacheGet(key);
  if (cached) return cached;
  const pending = inflight.get(key);
  if (pending !== undefined) return pending;
  const promise = load()
    .then((value) => {
      cacheSet(key, value);
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

function header(headers: Record<string, string>, name: string): string | undefined {
  const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found?.[1];
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = window.setTimeout(() => reject(new Error(t("imageLoader.timeout", { seconds: Math.round(ms / 1000) }))), ms);
      })
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

/**
 * Obsidian-aware picture loader for every exporter (R-038): web addresses, data URIs,
 * Vault files, and files anywhere on this computer (`file:` URLs, drive and UNC paths,
 * paths that leave the Vault). Files outside the Vault are read with Obsidian's own
 * `FileSystemAdapter.readLocalFile`; Node's file system is not used. Pictures the
 * exporters cannot embed as they are come back as PNG, drawn in the window.
 */
export function createObsidianImageLoader(app: App, sourceFile: TFile): ImageLoader {
  const adapter = app.vault.adapter;
  const disk = adapter instanceof FileSystemAdapter ? adapter : null;
  const host: ImageLoaderHost = {
    notePath: sourceFile.path,
    basePath: disk?.getBasePath(),
    windows: Platform.isWin,
    caseInsensitive: Platform.isWin || Platform.isMacOS,
    linkFile: (linkpath, notePath) => {
      const file = app.metadataCache.getFirstLinkpathDest(linkpath, notePath);
      return file instanceof TFile ? { path: file.path, mtime: file.stat.mtime, size: file.stat.size } : null;
    },
    vaultFile: (path) => {
      const file = app.vault.getAbstractFileByPath(path);
      return file instanceof TFile ? { path: file.path, mtime: file.stat.mtime, size: file.stat.size } : null;
    },
    readVaultFile: async (path) => {
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error(t("imageLoader.notFound", { path }));
      return app.vault.readBinary(file);
    },
    readLocalFile: disk ? (path) => FileSystemAdapter.readLocalFile(path) : undefined,
    fetchRemote: async (url) => {
      const response = await withTimeout(requestUrl({ url, method: "GET", throw: false }), REQUEST_TIMEOUT_MS);
      if (response.status < 200 || response.status >= 300) throw new Error(t("imageLoader.httpFailed", { status: response.status }));
      return { data: new Uint8Array(response.arrayBuffer), contentType: header(response.headers, "content-type") };
    },
    cached: cachedLoad,
    rasterize: windowRasterizer(() => activeDocument)
  };
  return createImageLoader(host);
}

export function clearImageMemoryCache(): void {
  cache.clear();
  inflight.clear();
  cacheBytes = 0;
}
