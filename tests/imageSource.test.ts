import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appResourceUrlToPath,
  fileUrlFromPath,
  fileUrlToPath,
  imageLookups,
  nativeFilePath,
  normalizeFilePath,
  parseImageSource,
  vaultPathOf,
  type ImageLookup
} from "../src/io/imageSource";

const WINDOWS = {
  notePath: "01. Inbox/보고서.md",
  basePath: String.raw`C:\Users\사용자 이름\Dropbox\Vault`,
  windows: true,
  caseInsensitive: true
};
const MAC = { notePath: "notes/report.md", basePath: "/Users/me/Vault", windows: false, caseInsensitive: true };

function firstFile(lookups: ImageLookup[]): string | undefined {
  for (const lookup of lookups) if (lookup.kind === "file") return lookup.path;
  return undefined;
}

function shown(lookups: ImageLookup[]): string[] {
  return lookups.map((lookup) => `${lookup.kind}:${lookup.kind === "link" ? lookup.linkpath : lookup.path}`);
}

describe("image sources (R-038)", () => {
  it("reads every spelling of a local file people write or paste", () => {
    const cases: Array<[string, string]> = [
      // Obsidian's own drag-and-drop link and the two-slash form browsers also accept.
      ["file:///C:/Users/me/My%20Pictures/a.png", "C:/Users/me/My Pictures/a.png"],
      ["file://C:/Users/%EC%82%AC%EC%9A%A9%EC%9E%90/Desktop/b.jpg", "C:/Users/사용자/Desktop/b.jpg"],
      ["file:/C:/x/c.png", "C:/x/c.png"],
      ["file://localhost/C:/x/d.png", "C:/x/d.png"],
      ["file:///C|/x/e.png", "C:/x/e.png"],
      ["file://nas/share/f.png", "//nas/share/f.png"],
      ["file:////nas/share/g.png", "//nas/share/g.png"],
      ["file:///Users/me/Pictures/h.png", "/Users/me/Pictures/h.png"],
      ["file:///C:/x/i.png?raw=1#top", "C:/x/i.png"],
      [String.raw`C:\Users\me\Pictures\j.png`, "C:/Users/me/Pictures/j.png"],
      ["C:/Users/me/k.png", "C:/Users/me/k.png"],
      ["c:/users/me/l.png", "C:/users/me/l.png"],
      [String.raw`<C:\Users\me\My Pictures\m.png>`, "C:/Users/me/My Pictures/m.png"],
      [String.raw`"C:\Users\me\n.png"`, "C:/Users/me/n.png"],
      [String.raw`\\nas\share\o.png`, "//nas/share/o.png"],
      [String.raw`\\?\C:\very\long\p.png`, "C:/very/long/p.png"],
      [String.raw`\\?\UNC\nas\share\q.png`, "//nas/share/q.png"],
      ["app://4c1d2e/C:/Users/me/r.png?1733700000000", "C:/Users/me/r.png"],
      ["app://4c1d2e/Users/me/s.png?1733700000000", "/Users/me/s.png"],
      ["C:/Users/me/./x/../t.png", "C:/Users/me/t.png"]
    ];
    for (const [input, expected] of cases) {
      const source = parseImageSource(input);
      assert.equal(source.kind, "file", input);
      assert.equal(source.kind === "file" ? source.paths[0] : null, expected, input);
    }
  });

  it("keeps a literal percent sign in a Windows path and also tries the decoded spelling", () => {
    const literal = parseImageSource(String.raw`C:\100%\a.png`);
    assert.deepEqual(literal, { kind: "file", paths: ["C:/100%/a.png"] });
    const encoded = parseImageSource("C:/Users/%EC%95%88/a.png");
    assert.deepEqual(encoded, { kind: "file", paths: ["C:/Users/%EC%95%88/a.png", "C:/Users/안/a.png"] });
  });

  it("classifies web addresses, data URIs and addresses no exporter can read", () => {
    assert.deepEqual(parseImageSource("https://pub-1.r2.dev/1-a.png"), { kind: "remote", url: "https://pub-1.r2.dev/1-a.png" });
    assert.deepEqual(parseImageSource("//cdn.example.com/a.png"), { kind: "remote", url: "https://cdn.example.com/a.png" });
    assert.equal(parseImageSource("data:image/png;base64,AAAA").kind, "data");
    assert.deepEqual(parseImageSource("blob:https://x/1"), { kind: "unsupported", scheme: "blob" });
    assert.deepEqual(parseImageSource("ftp://x/a.png"), { kind: "unsupported", scheme: "ftp" });
  });

  it("turns an obsidian:// link into the Vault file it names", () => {
    assert.deepEqual(parseImageSource("obsidian://open?vault=V&file=att%2Fp.png"), { kind: "reference", variants: ["att/p.png"] });
    assert.deepEqual(parseImageSource("obsidian://open?path=%2FUsers%2Fme%2Fq.png"), { kind: "file", paths: ["/Users/me/q.png"] });
  });

  it("reads a file inside the Vault through the Vault first, then from disk", () => {
    const lookups = imageLookups(parseImageSource(String.raw`C:\Users\사용자 이름\Dropbox\Vault\att\a.png`), WINDOWS);
    assert.deepEqual(shown(lookups).slice(0, 2), [
      "vault:att/a.png",
      String.raw`file:C:\Users\사용자 이름\Dropbox\Vault\att\a.png`
    ]);
    // A different case on a Windows disk is still the Vault folder.
    const folded = imageLookups(parseImageSource(String.raw`c:\users\사용자 이름\dropbox\vault\Att\B.png`), WINDOWS);
    assert.equal(shown(folded)[0], "vault:Att/B.png");
  });

  it("finds a relative picture beside the note, and one that leaves the Vault on disk", () => {
    const beside = shown(imageLookups(parseImageSource("./images/a%20b.png"), WINDOWS));
    assert.deepEqual(beside.slice(0, 2), ["vault:01. Inbox/images/a b.png", "vault:01. Inbox/images/a%20b.png"]);
    const outside = imageLookups(parseImageSource("../../Pictures/c.png"), WINDOWS);
    assert.equal(firstFile(outside), String.raw`C:\Users\사용자 이름\Dropbox\Pictures\c.png`);
    const mac = imageLookups(parseImageSource("../../Desktop/d.png"), MAC);
    assert.equal(firstFile(mac), "/Users/me/Desktop/d.png");
  });

  it("uses Obsidian link resolution first for a plain reference, then exact and note-relative paths", () => {
    const lookups = shown(imageLookups(parseImageSource(String.raw`images\win.png`), WINDOWS));
    assert.deepEqual(lookups.slice(0, 3), ["link:images/win.png", "vault:images/win.png", "vault:01. Inbox/images/win.png"]);
    assert.ok(lookups.includes(String.raw`file:C:\Users\사용자 이름\Dropbox\Vault\images\win.png`));
  });

  it("tries a rooted path in the Vault and, on macOS and Linux, on disk", () => {
    assert.deepEqual(shown(imageLookups(parseImageSource("/Users/me/Pictures/x.png"), MAC)), [
      "vault:Users/me/Pictures/x.png",
      "file:/Users/me/Pictures/x.png"
    ]);
    assert.deepEqual(shown(imageLookups(parseImageSource("/attachments/x.png"), WINDOWS)), ["vault:attachments/x.png"]);
  });

  it("tries the name without #fragment or ?query and with composed and decomposed Korean", () => {
    const lookups = shown(imageLookups(parseImageSource("그림.png#center"), { ...WINDOWS, basePath: undefined }));
    assert.ok(lookups.includes("link:그림.png"));
    const decomposed = "그림.png".normalize("NFD");
    assert.ok(lookups.includes(`link:${decomposed}`));
    assert.ok(lookups.includes("link:그림.png#center"));
  });

  it("spells files the way the platform reader expects", () => {
    assert.equal(nativeFilePath("C:/a/b.png", true), String.raw`C:\a\b.png`);
    assert.equal(nativeFilePath("//nas/share/b.png", true), String.raw`\\nas\share\b.png`);
    assert.equal(nativeFilePath("/Users/me/b.png", false), "/Users/me/b.png");
  });

  it("writes file URLs that read back to the same path", () => {
    for (const path of ["C:/Users/사용자 이름/a #1?.png", "//nas/share/b c.png", "/Users/me/사진/c.png"]) {
      const url = fileUrlFromPath(path);
      assert.match(url, /^file:/u);
      assert.doesNotMatch(url, /[ #?]/u);
      assert.equal(fileUrlToPath(url), normalizeFilePath(path), url);
    }
  });

  it("maps absolute paths to Vault paths only inside the Vault folder", () => {
    assert.equal(vaultPathOf("C:/Users/사용자 이름/Dropbox/Vault/a/b.png", WINDOWS), "a/b.png");
    assert.equal(vaultPathOf("C:/Users/사용자 이름/Dropbox/Vault2/b.png", WINDOWS), null);
    assert.equal(vaultPathOf("/Users/me/Vault/x.png", { basePath: "/Users/me/Vault", caseInsensitive: false }), "x.png");
    assert.equal(vaultPathOf("/users/me/vault/x.png", { basePath: "/Users/me/Vault", caseInsensitive: false }), null);
  });

  it("reads Obsidian resource addresses", () => {
    assert.equal(appResourceUrlToPath("app://abc/C:/Users/%ED%95%9C/a.png?123"), "C:/Users/한/a.png");
    assert.equal(appResourceUrlToPath("app://abc//Users/me/a.png"), "/Users/me/a.png");
  });
});
