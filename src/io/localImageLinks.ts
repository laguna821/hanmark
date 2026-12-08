import { transformMarkdownImageTokens } from "./markdownImageTokens";
import { fileUrlFromPath, parseImageSource } from "./imageSource";

const FENCE = /^\s*(`{3,}|~{3,})/u;

/**
 * Rewrites picture links to files on this computer that Obsidian's own editor and
 * reading view do not draw (a path pasted from Explorer such as C:\Users\…\a.png,
 * \\server\share\…, app://…) into file:/// links, which Obsidian shows and every
 * HanMark export reads (R-038). Links that already are file: URLs, Vault links and
 * paths, and web addresses stay exactly as they are. Pure, for the editor command.
 */
export function displayableLocalImageLinks(markdown: string): { markdown: string; changed: number } {
  let changed = 0;
  let fence = "";
  const lines = markdown.split("\n").map((line) => {
    const marker = FENCE.exec(line)?.[1] ?? "";
    if (marker) {
      if (!fence) fence = marker[0];
      else if (marker[0] === fence) fence = "";
      return line;
    }
    if (fence) return line;
    return transformMarkdownImageTokens(line, (token) => {
      if (/^file:/iu.test(token.source.trim())) return token.raw;
      const source = parseImageSource(token.source);
      if (source.kind !== "file" || !source.paths[0]) return token.raw;
      changed += 1;
      const alt = token.alt.replace(/([\\\]])/gu, "\\$1");
      return `![${alt}](${fileUrlFromPath(source.paths[0])})`;
    });
  });
  return { markdown: lines.join("\n"), changed };
}
