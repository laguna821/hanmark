import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assembleNote, type AssemblyHost } from "../src/io/noteAssembly";
import { adaptMarkdownForKordoc } from "../src/io/markdownAdapter";
import { normalizeObsidianRasterImageEmbeds } from "../src/io/htmlExportService";
import { effectivePdfTableWidth, normalizeEditorialPdfLayout } from "../src/io/editorialPdfLayout";
import { fileUrlToPath } from "../src/io/imageSource";
import { displayableLocalImageLinks } from "../src/io/localImageLinks";

function host(files: Record<string, string>, disk?: string): AssemblyHost {
  const paths = Object.keys(files);
  return {
    resolve(linkpath) {
      const found = paths.find((path) => {
        const name = path.split("/").pop();
        return path === linkpath || path === `${linkpath}.md` || name === linkpath || name === `${linkpath}.md`;
      });
      return found ? { path: found, extension: found.split(".").pop() ?? "" } : null;
    },
    async read(path) {
      return files[path];
    },
    ...(disk ? { diskFolder: (folder: string) => (folder ? `${disk}/${folder}` : disk) } : {})
  };
}

describe("pictures in embedded notes (R-038)", () => {
  it("rewrites an embedded note's picture to its Vault path, also with parentheses in the name", async () => {
    const files = {
      "Projects/Report.md": "![차트](<images/chart (final).png>)\n![표](images/table(1).png)",
      "Projects/images/chart (final).png": "",
      "Projects/images/table(1).png": ""
    };
    const result = await assembleNote(host(files), "![[Report]]", "Root.md", { locale: "ko" });
    assert.match(result.markdown, /!\[차트\]\(<Projects\/images\/chart \(final\)\.png>\)/u);
    assert.match(result.markdown, /!\[표\]\(<Projects\/images\/table\(1\)\.png>\)/u);
  });

  it("points an embedded note's picture outside the Vault at the file beside that note on disk", async () => {
    const files = { "Projects/2026/Report.md": "![사진](../../../Pictures/사진 1.png)" };
    const result = await assembleNote(host(files, "C:/Users/me/Vault"), "![[Report]]", "Inbox/Root.md", { locale: "ko" });
    const url = /!\[사진\]\(<([^>]+)>\)/u.exec(result.markdown)?.[1];
    assert.ok(url, result.markdown);
    assert.equal(fileUrlToPath(url), "C:/Users/me/Pictures/사진 1.png");
  });

  it("leaves local paths and web addresses of embedded notes as they are", async () => {
    const files = { "Report.md": "![a](C:/Users/me/a.png)\n![b](https://example.com/b.png)\n![c](file:///C:/c.png)" };
    const result = await assembleNote(host(files, "C:/Users/me/Vault"), "![[Report]]", "Root.md", { locale: "ko" });
    assert.match(result.markdown, /!\[a\]\(C:\/Users\/me\/a\.png\)/u);
    assert.match(result.markdown, /!\[b\]\(https:\/\/example\.com\/b\.png\)/u);
    assert.match(result.markdown, /!\[c\]\(file:\/\/\/C:\/c\.png\)/u);
  });
});

describe("picture embeds and their size suffix (R-038)", () => {
  it("treats every picture type as an image in HWPX, and a size suffix as a size, not a caption", () => {
    const adapted = adaptMarkdownForKordoc("![[photo.webp|300]]\n\n![[logo.svg|로고]]\n\n![[chart.emf]]\n\n![[scan.heic|200x100]]\n");
    assert.equal(adapted.imageCount, 4);
    assert.match(adapted.markdown, /!\[photo\]\(photo\.webp\)/u);
    assert.match(adapted.markdown, /!\[로고\]\(logo\.svg\)/u);
    assert.match(adapted.markdown, /!\[chart\]\(chart\.emf\)/u);
    assert.match(adapted.markdown, /!\[scan\]\(scan\.heic\)/u);
  });

  it("turns every picture embed into an image token for HTML, PDF and DOCX", () => {
    const normalized = normalizeObsidianRasterImageEmbeds("![[a.webp]] ![[b.svg|120]] ![[c.wmf]] ![[note]] ![[d.pdf]]", "ko");
    assert.equal(normalized, "![a.webp](<a.webp>) ![b.svg](<b.svg>) ![c.wmf](<c.wmf>) ![[note]] ![[d.pdf]]");
  });
});

describe("local image links Obsidian can draw (R-038)", () => {
  it("changes pasted local paths to file:/// links and leaves every other link alone", () => {
    const markdown = [
      "![사진](C:\\Users\\사용자 이름\\Desktop\\사진 1.png)",
      "![꺾쇠](<D:/자료/그림 (최종).jpg>)",
      "![서버](\\\\nas\\share\\a.png)",
      "![이미 됨](file:///C:/Users/me/a.png)",
      "![두 슬래시](file://C:/Users/me/b.png)",
      "![볼트](attachments/c.png)",
      "![[위키.png]]",
      "![웹](https://example.com/d.png)",
      "```",
      "![코드](C:\\in\\code.png)",
      "```"
    ].join("\n");
    const result = displayableLocalImageLinks(markdown);
    assert.equal(result.changed, 3);
    const lines = result.markdown.split("\n");
    assert.equal(lines[0], "![사진](file:///C:/Users/%EC%82%AC%EC%9A%A9%EC%9E%90%20%EC%9D%B4%EB%A6%84/Desktop/%EC%82%AC%EC%A7%84%201.png)");
    assert.equal(lines[1], "![꺾쇠](file:///D:/%EC%9E%90%EB%A3%8C/%EA%B7%B8%EB%A6%BC%20(%EC%B5%9C%EC%A2%85).jpg)");
    assert.equal(lines[2], "![서버](file://nas/share/a.png)");
    assert.deepEqual(lines.slice(3), markdown.split("\n").slice(3));
    assert.equal(fileUrlToPath(/\(([^)]*)\)$/u.exec(lines[0])![1]), "C:/Users/사용자 이름/Desktop/사진 1.png");
    assert.deepEqual(displayableLocalImageLinks(result.markdown), { markdown: result.markdown, changed: 0 });
  });
});

describe("two-column layout B keeps tables in one column (R-038)", () => {
  it("uses one column for automatic tables in B, keeps A's automatic choice and every explicit choice", () => {
    const layout = (mode: string, tableWidth: string) => normalizeEditorialPdfLayout({ mode, tableWidth });
    assert.equal(effectivePdfTableWidth(layout("two-column-b", "auto")), "column");
    assert.equal(effectivePdfTableWidth(layout("two-column-b", "column")), "column");
    assert.equal(effectivePdfTableWidth(layout("two-column-b", "full")), "full");
    assert.equal(effectivePdfTableWidth(layout("two-column-a", "auto")), "auto");
    assert.equal(effectivePdfTableWidth(layout("two-column-a", "full")), "full");
    assert.equal(effectivePdfTableWidth(layout("single", "auto")), "auto");
  });
});
