/**
 * Where an image reference in a note points (R-038).
 *
 * Every exporter (HWPX and its preview, HTML, Editorial PDF, DOCX) reads pictures
 * through one loader, and the loader asks this module where to look. The spellings
 * people actually write are all accepted: Vault links and paths (relative, rooted,
 * percent-encoded, decomposed Korean from macOS), local files outside the Vault
 * (`file:///C:/…`, `file://C:/…`, `C:\…`, `\\server\share\…`, `/Users/…`, `../…`),
 * Obsidian resource addresses (`app://…`, `obsidian://open?…`), web addresses and
 * data URIs.
 *
 * Pure: no Obsidian, no file access, so every spelling is tested on every OS.
 */

export type ImageSource =
  | { kind: "data"; uri: string }
  | { kind: "remote"; url: string }
  /** A file on this computer; `paths` are spellings of it, most likely first. */
  | { kind: "file"; paths: string[] }
  | { kind: "reference"; variants: string[] }
  | { kind: "unsupported"; scheme: string };

/** One place to try, in order. */
export type ImageLookup =
  | { kind: "link"; linkpath: string }
  | { kind: "vault"; path: string }
  | { kind: "file"; path: string };

export interface ImageLookupContext {
  /** The note the reference was written in (a Vault path). */
  notePath: string;
  /** The Vault folder on this computer, when the Vault is on a local disk. */
  basePath?: string;
  /** Windows paths: drive letters, backslashes, case-insensitive names. */
  windows: boolean;
  /** Names differ only in case on this disk (Windows, macOS). */
  caseInsensitive: boolean;
}

function safeDecode(value: string, decode: (text: string) => string = decodeURIComponent): string {
  try {
    return decode(value);
  } catch {
    // A lone "%" or a broken escape: decode what can be decoded, keep the rest.
    return value.replace(/(?:%[0-9a-f]{2})+/giu, (run) => {
      try {
        return decode(run);
      } catch {
        return run;
      }
    });
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

/** Strips the wrappers a pasted path often carries: <…>, "…", '…', spaces. */
function unwrap(raw: string): string {
  let value = raw.trim();
  for (let pass = 0; pass < 2; pass++) {
    if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
    if (value.length >= 2 && (value[0] === "\"" || value[0] === "'") && value[value.length - 1] === value[0]) {
      value = value.slice(1, -1).trim();
    }
  }
  return value;
}

/** Forward slashes, no "." or ".." segments; keeps a leading "//" (UNC) or "/" (POSIX). */
export function normalizeFilePath(path: string): string {
  let value = path.replace(/\\/gu, "/");
  let prefix = "";
  const unc = /^\/\/(?!\/)/u.test(value);
  const drive = /^[a-z]:/iu.exec(value)?.[0];
  if (unc) {
    prefix = "//";
    value = value.slice(2);
  } else if (drive) {
    prefix = `${drive.toUpperCase()}/`;
    value = value.slice(2);
  } else if (value.startsWith("/")) {
    prefix = "/";
  }
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!prefix) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  return prefix + parts.join("/");
}

/** The local path a `file:` URL names, or null when it is not a file URL. */
export function fileUrlToPath(url: string): string | null {
  const match = /^file:(.*)$/isu.exec(url.trim());
  if (!match) return null;
  let rest = match[1].replace(/[?#].*$/su, "").replace(/\\/gu, "/");
  let path: string;
  if (rest.startsWith("//")) {
    rest = rest.slice(2);
    const slash = rest.indexOf("/");
    const host = slash < 0 ? rest : rest.slice(0, slash);
    const tail = slash < 0 ? "" : rest.slice(slash);
    if (!host || host.toLowerCase() === "localhost") path = tail;
    // file://C:/… — the drive written where the host belongs. Browsers and Obsidian accept it.
    else if (/^[a-z][:|]$/iu.test(host)) path = `${host[0]}:${tail}`;
    else path = `//${host}${tail}`;
  } else {
    path = rest;
  }
  path = safeDecode(path);
  if (/^\/[a-z][:|]/iu.test(path)) path = path.slice(1);
  path = path.replace(/^([a-z])\|/iu, "$1:");
  if (/^\/{3,}/u.test(path)) path = `//${path.replace(/^\/+/u, "")}`;
  return path ? normalizeFilePath(path) : null;
}

/** A `file:` URL for a local path; fileUrlToPath reads it back to the same path. */
export function fileUrlFromPath(path: string): string {
  const normalized = normalizeFilePath(path);
  const encoded = encodeURI(normalized).replace(/#/gu, "%23").replace(/\?/gu, "%3F");
  if (normalized.startsWith("//")) return `file:${encoded}`;
  if (/^[a-z]:\//iu.test(normalized)) return `file:///${encoded}`;
  return `file://${encoded}`;
}

/** The local path behind an Obsidian resource address (`app://…/C:/…?123`). */
export function appResourceUrlToPath(url: string): string | null {
  const match = /^app:\/\/[^/]*(\/[^?#]*)/iu.exec(url.trim());
  if (!match) return null;
  let path = safeDecode(match[1]);
  if (/^\/[a-z]:/iu.test(path)) path = path.slice(1);
  else path = `/${path.replace(/^\/+/u, "")}`;
  return normalizeFilePath(path);
}

/** Splits a reference into an image source. Nothing is read. */
export function parseImageSource(raw: string): ImageSource {
  const value = unwrap(raw);
  if (/^data:/iu.test(value)) return { kind: "data", uri: value };
  if (/^https?:\/\//iu.test(value)) return { kind: "remote", url: value };
  // A protocol-relative address (//host/path) is a web address, as in browsers.
  if (/^\/\/[^/\\]/u.test(value)) return { kind: "remote", url: `https:${value}` };
  if (/^file:/iu.test(value)) {
    const path = fileUrlToPath(value);
    return path ? { kind: "file", paths: [path] } : { kind: "unsupported", scheme: "file" };
  }
  if (/^app:\/\//iu.test(value)) {
    const path = appResourceUrlToPath(value);
    return path ? { kind: "file", paths: [path] } : { kind: "unsupported", scheme: "app" };
  }
  // Windows extended-length (\\?\C:\…) and UNC (\\server\share\…) paths.
  const extended = /^\\\\\?\\(?:UNC\\)?/iu.exec(value);
  if (extended) {
    const rest = value.slice(extended[0].length);
    return { kind: "file", paths: [normalizeFilePath(/unc/iu.test(extended[0]) ? `//${rest}` : rest)] };
  }
  if (/^\\\\[^\\]/u.test(value)) return { kind: "file", paths: [normalizeFilePath(value)] };
  // A drive letter is a path, not a URL scheme: C:\… and C:/…, as written or percent-encoded.
  if (/^[a-z]:[\\/]/iu.test(value)) {
    return { kind: "file", paths: unique([normalizeFilePath(value), normalizeFilePath(safeDecode(value))]) };
  }
  const obsidian = /^obsidian:\/\/(?:open|vault)\/?\?(.*)$/iu.exec(value);
  if (obsidian) {
    const params = new URLSearchParams(obsidian[1]);
    const file = params.get("file") ?? params.get("path");
    if (file) {
      const path = /^[a-z]:[\\/]|^\//iu.test(file) ? normalizeFilePath(file) : null;
      return path && params.has("path") ? { kind: "file", paths: [path] } : { kind: "reference", variants: unique([file]) };
    }
    return { kind: "unsupported", scheme: "obsidian" };
  }
  const scheme = /^([a-z][a-z0-9+.-]+):/iu.exec(value)?.[1];
  if (scheme) return { kind: "unsupported", scheme: scheme.toLowerCase() };

  const slashed = value.replace(/\\/gu, "/");
  const variants = [
    safeDecode(slashed),
    safeDecode(slashed, decodeURI),
    slashed
  ];
  // "image.png#center", "image.png?raw=1": also try the name without the suffix.
  for (const variant of [...variants]) {
    const bare = variant.replace(/[?#].*$/su, "");
    if (bare !== variant) variants.push(bare);
  }
  return { kind: "reference", variants: unique(variants) };
}

function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

/** A Vault path for `relative` seen from `folder`, or null when it leaves the Vault. */
function joinInsideVault(folder: string, relative: string): string | null {
  const parts = folder ? folder.split("/") : [];
  for (const part of relative.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function joinFile(base: string, ...parts: string[]): string {
  return normalizeFilePath([base.replace(/[\\/]+$/u, ""), ...parts.filter(Boolean)].join("/"));
}

/** The Vault path of an absolute file inside the Vault folder, or null. */
export function vaultPathOf(file: string, context: Pick<ImageLookupContext, "basePath" | "caseInsensitive">): string | null {
  if (!context.basePath) return null;
  const base = normalizeFilePath(context.basePath).replace(/\/+$/u, "");
  const target = normalizeFilePath(file);
  const fold = (text: string) => (context.caseInsensitive ? text.toLowerCase() : text);
  if (!base || !fold(target).startsWith(`${fold(base)}/`)) return null;
  return target.slice(base.length + 1);
}

/** The native spelling Obsidian's file reader expects on this computer. */
export function nativeFilePath(path: string, windows: boolean): string {
  return windows && /^(?:[a-z]:\/|\/\/)/iu.test(path) ? path.replace(/\//gu, "\\") : path;
}

/** The spellings Obsidian may have stored a name under: as written, composed or decomposed Korean (macOS), plain spaces. */
function forms(path: string): string[] {
  const spaced = path.replace(/[\u00A0\u202F]/gu, " ");
  return unique([path, spaced, path.normalize("NFC"), spaced.normalize("NFC"), path.normalize("NFD")]);
}

/**
 * The places to look for an image, most specific first: Obsidian's own link
 * resolution, then Vault paths, then the file on disk. Duplicates are removed.
 */
export function imageLookups(source: ImageSource, context: ImageLookupContext): ImageLookup[] {
  const lookups: ImageLookup[] = [];
  const seen = new Set<string>();
  const add = (lookup: ImageLookup): void => {
    const key = `${lookup.kind}:${lookup.kind === "link" ? lookup.linkpath : lookup.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    lookups.push(lookup);
  };
  const addVault = (path: string): void => {
    for (const form of forms(path.replace(/^\/+/u, ""))) if (form) add({ kind: "vault", path: form });
  };
  const addFile = (path: string): void => {
    const vaultPath = vaultPathOf(path, context);
    if (vaultPath !== null) addVault(vaultPath);
    for (const form of forms(normalizeFilePath(path))) add({ kind: "file", path: nativeFilePath(form, context.windows) });
  };

  if (source.kind === "file") {
    for (const path of source.paths) addFile(path);
    return lookups;
  }
  if (source.kind !== "reference") return lookups;

  const folder = parentFolder(context.notePath);
  for (const variant of source.variants) {
    if (/^\.\.?\//u.test(variant) || variant === "." || variant === "..") {
      const inside = joinInsideVault(folder, variant);
      if (inside !== null) addVault(inside);
      // "../.." beyond the Vault folder: the file next to the Vault on disk.
      else if (context.basePath) addFile(joinFile(context.basePath, folder, variant));
      continue;
    }
    if (variant.startsWith("/")) {
      addVault(variant);
      // On macOS and Linux "/Users/…" is a file on disk.
      if (!context.windows) addFile(variant);
      continue;
    }
    for (const form of forms(variant)) add({ kind: "link", linkpath: form });
    addVault(variant);
    const besideNote = joinInsideVault(folder, variant);
    if (besideNote !== null) addVault(besideNote);
  }
  // Last: the same names on disk, where the disk ignores case or Obsidian has not
  // indexed the file (a hidden folder, a file excluded from the Vault index).
  if (context.basePath) {
    for (const variant of source.variants) {
      if (/^\.\.?\//u.test(variant) || variant.startsWith("/")) continue;
      for (const form of forms(variant)) {
        add({ kind: "file", path: nativeFilePath(joinFile(context.basePath, form), context.windows) });
        if (folder) add({ kind: "file", path: nativeFilePath(joinFile(context.basePath, folder, form), context.windows) });
      }
    }
  }
  return lookups;
}

/** A short spelling of a source for messages: the path tried, not the whole URL. */
export function describeImageSource(source: ImageSource, raw: string): string {
  if (source.kind === "file") return source.paths[0] ?? raw;
  if (source.kind === "reference") return source.variants[0] ?? raw;
  return raw;
}
