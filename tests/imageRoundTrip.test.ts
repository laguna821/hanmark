import assert from "node:assert/strict";
import { describe, it } from "node:test";
import JSZip from "jszip";
import { parse, validateHwpx } from "kordoc";
import type { App } from "obsidian";
import { generateValidatedHwpx } from "../src/io/kordocEngine";
import { prepareSelfContainedHtmlMarkdown } from "../src/io/htmlExportService";
import { writeDocx } from "../src/io/docxWriter";
import { createDefaultWordTemplate } from "../src/legacy-port/defaultWordTemplate";
import { persistImportedImages } from "../src/io/importImages";
import { kordocParseOptions } from "../src/io/importOptions";
import { createImageLoader, type ImageLoaderHost } from "../src/io/imageLoaderCore";
import type { ImageLoader } from "../src/io/imageAssets";
import { bitmapWmf, HEIC_HEADER, PNG_1X1, SVG_TEXT, TIFF_HEADER, vectorEmf, vectorWmf, WEBP_HEADER } from "./helpers/imageFixtures";

/** A Vault in memory that HanMark's import writes into and the export loader reads from. */
function memoryVault(): { app: App; files: Map<string, Uint8Array>; loader: (notePath: string) => ImageLoader } {
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>();
  const app = {
    vault: {
      configDir: ".obsidian",
      getAbstractFileByPath: (path: string) => (files.has(path) || folders.has(path) ? { path } : null),
      createFolder: async (path: string) => {
        folders.add(path);
      },
      createBinary: async (path: string, data: ArrayBuffer) => {
        files.set(path, new Uint8Array(data));
        return { path };
      }
    },
    fileManager: {
      getAvailablePathForAttachment: async (name: string) => `attachments/${name}`
    }
  } as unknown as App;
  const loader = (notePath: string): ImageLoader => {
    const entry = (path: string) => (files.has(path) ? { path, mtime: 1, size: files.get(path)!.byteLength } : null);
    const host: ImageLoaderHost = {
      notePath,
      windows: false,
      caseInsensitive: false,
      linkFile: (linkpath) => entry(linkpath),
      vaultFile: entry,
      readVaultFile: async (path) => files.get(path)!,
      fetchRemote: async () => {
        throw new Error("offline");
      },
      rasterize: async () => ({ data: PNG_1X1, mime: "image/png" })
    };
    return createImageLoader(host);
  };
  return { app, files, loader };
}

/** A loader that hands the bytes over exactly as stored, the way a metafile sits in a Vault. */
function rawLoader(map: Record<string, Uint8Array>): ImageLoader {
  return async (source) => {
    const data = map[source];
    if (!data) throw new Error(`missing ${source}`);
    return { data };
  };
}

async function binParts(data: ArrayBuffer): Promise<{ names: string[]; manifest: string }> {
  const zip = await JSZip.loadAsync(data);
  return {
    names: Object.values(zip.files).filter((entry) => !entry.dir && entry.name.startsWith("BinData/")).map((entry) => entry.name).sort(),
    manifest: await zip.file("Contents/content.hpf")!.async("string")
  };
}

describe("pictures through every exporter (R-038)", () => {
  it("HWPX keeps a vector WMF or EMF as a metafile part with Hancom's media type", async () => {
    const generated = await generateValidatedHwpx("# 문서\n\n![로고](logo.wmf)\n\n![도형](shape.emf)\n", {
      images: { loader: rawLoader({ "logo.wmf": vectorWmf(), "shape.emf": vectorEmf() }) }
    });
    assert.equal(generated.embeddedImageCount, 2);
    assert.deepEqual(generated.imageFailures, []);
    const { names, manifest } = await binParts(generated.data);
    assert.deepEqual(names, ["BinData/hanmark_image_001.wmf", "BinData/hanmark_image_002.emf"]);
    assert.match(manifest, /id="hanmark_image_001"[^>]*href="BinData\/hanmark_image_001\.wmf"[^>]*media-type="image\/wmf"/u);
    assert.match(manifest, /href="BinData\/hanmark_image_002\.emf"[^>]*media-type="image\/emf"/u);
    assert.doesNotMatch(manifest, /hanmark_image_00[12]\.png/u);
    assert.equal((await validateHwpx(generated.data)).ok, true);
    const zip = await JSZip.loadAsync(generated.data);
    assert.deepEqual(await zip.file("BinData/hanmark_image_001.wmf")!.async("uint8array"), vectorWmf());
  });

  it("HWPX places pictures written with <angle brackets>, wiki embeds with spaces, escapes and titles", async () => {
    // Obsidian names pasted pictures "Pasted image 20261208….png": the space made the
    // adapter write <…>, which Kordoc does not read, so such pictures were left out.
    const markdown = [
      "# 그림",
      "![꺾쇠](<C:/Users/My Name/a.png>)",
      "![[Pasted image 20261208.png]]",
      "![괄호](folder/a\\(b\\).png \"제목\")",
      "![공백 경로](C:\\Users\\My Name\\b.png)"
    ].join("\n\n");
    const generated = await generateValidatedHwpx(markdown, {
      images: { loader: async () => ({ data: PNG_1X1 }) }
    });
    assert.deepEqual(generated.imageFailures, []);
    assert.equal(generated.embeddedImageCount, 4);
    assert.equal(generated.embeddedImageOccurrences, 4);
    assert.doesNotMatch(generated.adaptedMarkdown, /<hanmark_image/u);
  });

  it("HTML and PDF report a vector metafile on its own and still embed every other picture", async () => {
    const prepared = await prepareSelfContainedHtmlMarkdown("![사진](a.png)\n\n![로고](logo.wmf)\n", {
      loader: rawLoader({ "a.png": PNG_1X1, "logo.wmf": vectorWmf() })
    });
    assert.equal(prepared.embeddedCount, 1);
    assert.equal(prepared.failures.length, 1);
    assert.match(prepared.failures[0].message, /WMF/u);
    assert.equal(prepared.failures[0].permanent, true, "Trying again cannot put a drawn WMF into a PDF");
    assert.match(prepared.markdown, /!\[사진\]\(data:image\/png;base64,/u);
    assert.match(prepared.markdown, /\[이미지 누락: 로고\]/u);
  });

  it("DOCX keeps a vector metafile that Word draws itself", async () => {
    const prepared = await prepareSelfContainedHtmlMarkdown("![로고](logo.wmf)\n\n![도형](shape.emf)\n", {
      loader: rawLoader({ "logo.wmf": vectorWmf(), "shape.emf": vectorEmf() }),
      metafiles: "embed"
    });
    assert.deepEqual(prepared.failures, []);
    assert.match(prepared.markdown, /data:image\/x-wmf;base64,/u);
    const written = await writeDocx(prepared.markdown, { template: createDefaultWordTemplate(), title: "메타파일" });
    const zip = await JSZip.loadAsync(written.bytes);
    const media = Object.values(zip.files).filter((entry) => !entry.dir && entry.name.startsWith("word/media/")).map((entry) => entry.name).sort();
    assert.deepEqual(media, ["word/media/image1.wmf", "word/media/image2.emf"]);
    const types = await zip.file("[Content_Types].xml")!.async("string");
    assert.match(types, /Extension="wmf" ContentType="image\/x-wmf"/u);
    assert.match(types, /Extension="emf" ContentType="image\/x-emf"/u);
  });

  it("resolves Obsidian embeds of every picture type in HTML, each embedded or reported with its reason", async () => {
    const requested: string[] = [];
    const vault = memoryVault();
    for (const [path, data] of Object.entries({
      "attachments/photo.webp": WEBP_HEADER,
      "attachments/logo.svg": SVG_TEXT,
      "attachments/scan.tif": TIFF_HEADER,
      "attachments/phone.heic": HEIC_HEADER
    })) vault.files.set(path, data);
    const loader = vault.loader("note.md");
    const prepared = await prepareSelfContainedHtmlMarkdown(
      "![[attachments/photo.webp]]\n\n![[attachments/logo.svg|200]]\n\n![[attachments/scan.tif]]\n\n![[attachments/phone.heic]]\n",
      { loader: async (source) => (requested.push(source), loader(source)) }
    );
    assert.deepEqual(requested, ["attachments/photo.webp", "attachments/logo.svg", "attachments/scan.tif", "attachments/phone.heic"]);
    assert.equal(prepared.embeddedCount, 2);
    assert.deepEqual(prepared.failures.map((failure) => failure.message.match(/TIFF|HEIC/u)?.[0]), ["TIFF", "HEIC"]);
    assert.ok(prepared.failures.every((failure) => failure.permanent === true));
    assert.doesNotMatch(prepared.markdown, /!\[\[/u);
  });

  it("round trip through Kordoc: an HWPX with a vector WMF and a PNG, imported into a note, exports both again", async () => {
    // 1. A Hangul document with a logo drawn as a WMF and a photo.
    const original = await generateValidatedHwpx("# 사업계획서\n\n![로고](logo.wmf)\n\n본문\n\n![사진](photo.png)\n", {
      images: { loader: rawLoader({ "logo.wmf": vectorWmf(), "photo.png": PNG_1X1 }) }
    });
    assert.deepEqual((await binParts(original.data)).names, ["BinData/hanmark_image_001.wmf", "BinData/hanmark_image_002.png"]);

    // 2. HanMark's import: Kordoc parses it (the WMF comes back as it is) and the pictures go into the Vault.
    const parsed = await parse(original.data, kordocParseOptions({ images: true }));
    assert.equal(parsed.success, true);
    if (!parsed.success) return;
    assert.deepEqual((parsed.images ?? []).map((image) => image.filename.split(".").pop()).sort(), ["png", "wmf"]);
    const vault = memoryVault();
    const persisted = await persistImportedImages(vault.app, "Imported/사업계획서.md", parsed.markdown, parsed.images);
    assert.equal(persisted.saved, 2);
    assert.match(persisted.markdown, /!\[\[attachments\/[^\]]+\.wmf\]\]/u);

    // 3. The imported note exports again: HWPX and DOCX carry both; HTML embeds the photo
    //    and says why the drawn logo cannot go into a web page.
    const loader = vault.loader("Imported/사업계획서.md");
    const hwpx = await generateValidatedHwpx(persisted.markdown, { images: { loader } });
    assert.deepEqual(hwpx.imageFailures, []);
    assert.equal(hwpx.embeddedImageCount, 2);
    assert.deepEqual((await binParts(hwpx.data)).names, ["BinData/hanmark_image_001.wmf", "BinData/hanmark_image_002.png"]);
    const docx = await prepareSelfContainedHtmlMarkdown(persisted.markdown, { loader, metafiles: "embed" });
    assert.deepEqual(docx.failures, []);
    assert.equal(docx.embeddedCount, 2);
    const html = await prepareSelfContainedHtmlMarkdown(persisted.markdown, { loader });
    assert.equal(html.embeddedCount, 1);
    assert.equal(html.failures.length, 1);
    assert.match(html.failures[0].message, /WMF/u);
  });

  it("round trip of a Hangul form whose picture Kordoc returns as a WMF wrapping a bitmap: every exporter shows the bitmap", async () => {
    // What Kordoc 4.25.0 returns for such a form (observed on a public application form):
    // the WMF as it is, referenced as image_001.wmf.
    const vault = memoryVault();
    const persisted = await persistImportedImages(vault.app, "Imported/양식.md", "# 양식\n\n![image](image_001.wmf)\n", [
      { filename: "image_001.wmf", mimeType: "image/wmf", data: bitmapWmf(32, 24) }
    ]);
    assert.equal(persisted.saved, 1);
    const loader = vault.loader("Imported/양식.md");
    const hwpx = await generateValidatedHwpx(persisted.markdown, { images: { loader } });
    assert.deepEqual(hwpx.imageFailures, []);
    // The test rasterizer draws everything as PNG; in Obsidian the bitmap is drawn the same way.
    assert.deepEqual((await binParts(hwpx.data)).names, ["BinData/hanmark_image_001.png"]);
    for (const metafiles of ["report", "embed"] as const) {
      const prepared = await prepareSelfContainedHtmlMarkdown(persisted.markdown, { loader, metafiles });
      assert.deepEqual(prepared.failures, []);
      assert.match(prepared.markdown, /data:image\/png;base64,/u);
    }
  });
});
