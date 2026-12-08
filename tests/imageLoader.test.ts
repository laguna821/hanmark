import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractMetafileBitmap, metafileSize, sniffImageFormat } from "../src/io/imageFormat";
import { normalizeImageBytes } from "../src/io/imageNormalize";
import { createImageLoader, type ImageLoaderHost } from "../src/io/imageLoaderCore";
import { fileUrlFromPath } from "../src/io/imageSource";
import {
  AVIF_HEADER,
  bitmapEmf,
  bitmapWmf,
  HEIC_HEADER,
  HTML_PAGE,
  ICO_HEADER,
  JPEG_1X1,
  PNG_1X1,
  SVG_TEXT,
  TIFF_HEADER,
  vectorEmf,
  vectorWmf,
  WEBP_HEADER
} from "./helpers/imageFixtures";

const VAULT = String.raw`C:\Users\사용자 이름\Dropbox\Vault`;

/** A Vault and a disk in memory, with Obsidian's link rule reduced to "the name anywhere in the Vault". */
function host(options: {
  vault?: Record<string, Uint8Array>;
  disk?: Record<string, Uint8Array>;
  remote?: Record<string, Uint8Array>;
  notePath?: string;
  basePath?: string;
  readLocal?: boolean;
  rasterized?: string[];
  diskErrors?: Record<string, string>;
}): ImageLoaderHost {
  const vault = options.vault ?? {};
  const disk = new Map(Object.entries(options.disk ?? {}).map(([path, data]) => [path.toLowerCase(), data]));
  const file = (path: string) => (vault[path] ? { path, mtime: 1, size: vault[path].byteLength } : null);
  return {
    notePath: options.notePath ?? "01. Inbox/보고서.md",
    basePath: options.basePath ?? VAULT,
    windows: true,
    caseInsensitive: true,
    linkFile: (linkpath) => {
      if (vault[linkpath]) return file(linkpath);
      const name = linkpath.split("/").pop();
      const found = Object.keys(vault).find((path) => path.split("/").pop() === name && !linkpath.includes("/"));
      return found ? file(found) : null;
    },
    vaultFile: file,
    readVaultFile: async (path) => vault[path],
    readLocalFile: options.readLocal === false ? undefined : async (path) => {
      const failure = options.diskErrors?.[path];
      if (failure) throw Object.assign(new Error(failure), { code: failure });
      const data = disk.get(path.toLowerCase());
      if (!data) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
      return data;
    },
    fetchRemote: async (url) => {
      const data = options.remote?.[url];
      if (!data) throw new Error("HTTP 404");
      return { data };
    },
    rasterize: async (_data, format) => {
      options.rasterized?.push(format);
      return { data: PNG_1X1, mime: "image/png" };
    }
  };
}

function bytes(value: Uint8Array | ArrayBuffer): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

describe("image formats (R-038)", () => {
  it("reads the format from the bytes, not from a name", () => {
    assert.equal(sniffImageFormat(PNG_1X1), "png");
    assert.equal(sniffImageFormat(JPEG_1X1), "jpeg");
    assert.equal(sniffImageFormat(WEBP_HEADER), "webp");
    assert.equal(sniffImageFormat(AVIF_HEADER), "avif");
    assert.equal(sniffImageFormat(HEIC_HEADER), "heic");
    assert.equal(sniffImageFormat(TIFF_HEADER), "tiff");
    assert.equal(sniffImageFormat(SVG_TEXT), "svg");
    assert.equal(sniffImageFormat(ICO_HEADER), "ico");
    assert.equal(sniffImageFormat(vectorWmf()), "wmf");
    assert.equal(sniffImageFormat(bitmapWmf()), "wmf");
    assert.equal(sniffImageFormat(vectorEmf()), "emf");
    assert.equal(sniffImageFormat(HTML_PAGE), null);
  });

  it("measures metafiles: placeable WMF box, EMF frame, plain WMF window shape", () => {
    assert.deepEqual(metafileSize(vectorWmf(2, 1)), { width: 192, height: 96 });
    assert.deepEqual(metafileSize(vectorEmf(50, 25)), { width: 189, height: 94 });
    const plain = metafileSize(bitmapWmf(16, 12));
    assert.deepEqual(plain, { width: 600, height: 450 });
  });

  it("takes the bitmap out of a WMF or EMF that wraps one, and nothing out of a drawing", () => {
    const fromWmf = extractMetafileBitmap(bitmapWmf(16, 12));
    assert.ok(fromWmf);
    assert.equal(sniffImageFormat(fromWmf), "bmp");
    const view = new DataView(fromWmf.buffer, fromWmf.byteOffset);
    assert.deepEqual([view.getInt32(18, true), view.getInt32(22, true), view.getUint16(28, true)], [16, 12, 24]);
    assert.equal(view.getUint32(2, true), fromWmf.byteLength);
    const fromEmf = extractMetafileBitmap(bitmapEmf(16, 12));
    assert.ok(fromEmf);
    assert.equal(sniffImageFormat(fromEmf), "bmp");
    assert.equal(extractMetafileBitmap(vectorWmf()), null);
    assert.equal(extractMetafileBitmap(vectorEmf()), null);
  });

  it("normalizes every format a note or an import can carry, or says what to do", async () => {
    const drawn: string[] = [];
    const rasterize = async (_data: Uint8Array, format: string) => {
      drawn.push(format);
      return { data: PNG_1X1, mime: "image/png" };
    };
    assert.equal((await normalizeImageBytes({ data: PNG_1X1 }, rasterize)).contentType, "image/png");
    assert.equal((await normalizeImageBytes({ data: JPEG_1X1 }, rasterize)).contentType, "image/jpeg");
    for (const source of [WEBP_HEADER, AVIF_HEADER, SVG_TEXT, ICO_HEADER]) {
      assert.equal((await normalizeImageBytes({ data: source }, rasterize)).contentType, "image/png");
    }
    assert.deepEqual(drawn, ["webp", "avif", "svg", "ico"]);
    // A metafile that wraps a bitmap gives the bitmap (drawn into PNG when that is smaller).
    const wrapped = await normalizeImageBytes({ data: bitmapWmf(16, 12) }, rasterize);
    assert.equal(wrapped.contentType, "image/png");
    const wrappedBmp = await normalizeImageBytes({ data: bitmapEmf(16, 12) });
    assert.equal(wrappedBmp.contentType, "image/bmp");
    // A drawing stays a metafile for HWPX and DOCX.
    assert.equal((await normalizeImageBytes({ data: vectorWmf() }, rasterize)).contentType, "image/wmf");
    assert.equal((await normalizeImageBytes({ data: vectorEmf() }, rasterize)).contentType, "image/emf");
    await assert.rejects(() => normalizeImageBytes({ data: TIFF_HEADER }, rasterize), /TIFF/u);
    await assert.rejects(() => normalizeImageBytes({ data: HEIC_HEADER }, rasterize), /HEIC/u);
    await assert.rejects(() => normalizeImageBytes({ data: HTML_PAGE }, rasterize), /웹 페이지|web page/u);
    await assert.rejects(() => normalizeImageBytes({ data: WEBP_HEADER }), /WebP/u);
    await assert.rejects(() => normalizeImageBytes({ data: new Uint8Array() }, rasterize));
  });
});

describe("image loader (R-038)", () => {
  const desktop = String.raw`C:\Users\사용자 이름\Desktop\보고서\images\chart-13.jpg`;

  it("loads the picture of every local spelling of the same file outside the Vault", async () => {
    const loader = createImageLoader(host({ disk: { [desktop]: JPEG_1X1 } }));
    const spellings = [
      "file://C:/Users/%EC%82%AC%EC%9A%A9%EC%9E%90%20%EC%9D%B4%EB%A6%84/Desktop/%EB%B3%B4%EA%B3%A0%EC%84%9C/images/chart-13.jpg",
      fileUrlFromPath("C:/Users/사용자 이름/Desktop/보고서/images/chart-13.jpg"),
      desktop,
      "C:/Users/사용자 이름/Desktop/보고서/images/chart-13.jpg",
      `<${desktop}>`,
      "../../../Desktop/보고서/images/chart-13.jpg"
    ];
    for (const spelling of spellings) {
      const loaded = await loader(spelling);
      assert.deepEqual(bytes(loaded.data), JPEG_1X1, spelling);
      assert.equal(loaded.contentType, "image/jpeg", spelling);
    }
  });

  it("prefers the Vault file, follows Obsidian links, and finds a file the Vault index misses on disk", async () => {
    const vault = { "attachments/그림.png": PNG_1X1, "01. Inbox/images/옆 그림.png": PNG_1X1 };
    const loader = createImageLoader(host({ vault, disk: { [`${VAULT}\\.hidden\\a.png`]: PNG_1X1 } }));
    for (const spelling of [
      "그림.png",
      "attachments/그림.png",
      "/attachments/그림.png",
      "attachments/%EA%B7%B8%EB%A6%BC.png",
      "attachments/그림.png".normalize("NFD"),
      "./images/옆%20그림.png",
      "images/옆 그림.png",
      `${VAULT}\\attachments\\그림.png`,
      ".hidden/a.png"
    ]) {
      assert.deepEqual(bytes((await loader(spelling)).data), PNG_1X1, spelling);
    }
  });

  it("names the file it could not find, the reason it could not read one, and an address it cannot use", async () => {
    const loader = createImageLoader(host({ diskErrors: { [String.raw`C:\locked\a.png`]: "EACCES" } }));
    await assert.rejects(() => loader(String.raw`C:\nowhere\a.png`), /C:\/nowhere\/a\.png/u);
    await assert.rejects(() => loader("file:///C:/locked/a.png"), /EACCES/u);
    await assert.rejects(() => loader("blob:https://example.com/1"), /blob:/u);
    const noDisk = createImageLoader(host({ readLocal: false }));
    await assert.rejects(() => noDisk("file:///C:/x/a.png"), /볼트 밖|outside the vault/u);
  });

  it("draws WebP from a cloud address and SVG from the Vault into PNG", async () => {
    const rasterized: string[] = [];
    const url = "https://pub-example.r2.dev/1793762686716-example.webp";
    const loader = createImageLoader(host({ remote: { [url]: WEBP_HEADER }, vault: { "diagram.svg": SVG_TEXT }, rasterized }));
    assert.equal((await loader(url)).contentType, "image/png");
    assert.equal((await loader("diagram.svg")).contentType, "image/png");
    assert.deepEqual(rasterized, ["webp", "svg"]);
  });

  it("decodes data URIs, including percent-encoded SVG", async () => {
    const loader = createImageLoader(host({}));
    const png = await loader(`data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`);
    assert.deepEqual(bytes(png.data), PNG_1X1);
    const svg = await loader(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(new TextDecoder().decode(SVG_TEXT))}`);
    assert.equal(svg.contentType, "image/png");
  });
});
