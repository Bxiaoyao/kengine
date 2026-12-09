const linkOrImage = /!?\[([^\]\n]*)\]\([^)\n]*\)/gu;
const skipLink = /^\W*skip to (?:main )?content\b|^\W*跳(?:转|到)(?:至)?(?:主要)?(?:内容|正文)/iu;
const searchLimit = 80;
const proseResidual = 40;

function residualText(line: string): string {
  let text = line;
  for (let previous = ""; previous !== text;) {
    previous = text;
    text = text.replace(linkOrImage, "");
  }
  return text.replace(/https?:\/\/\S+/gu, "").replace(/[\s|·•›»/\\\-–—_*#>]+/gu, " ").trim();
}

function isChromeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (skipLink.test(trimmed)) return true;
  return [...residualText(trimmed).matchAll(/[\p{L}\p{N}]/gu)].length <= proseResidual;
}

function isLinkOnly(line: string): boolean {
  const trimmed = line.trim();
  return !trimmed || skipLink.test(trimmed) || ![...residualText(trimmed).matchAll(/[\p{L}\p{N}]/gu)].length;
}

const widgetLine = /^(?:enter fullscreen mode\s+exit fullscreen mode|copy code|复制代码)$/iu;

/** Drops site navigation that precedes the article body (skip links, menus, breadcrumbs) and code-widget labels. */
export function stripLeadingChrome(markdown: string): string {
  const lines = markdown.split("\n").filter(line => !widgetLine.test(line.trim()));
  const candidates: { index: number; level: number }[] = [];
  for (let index = 0; index < Math.min(lines.length, searchLimit); index++) {
    const level = /^(#{1,6})\s+\S/u.exec(lines[index].trim())?.[1].length;
    if (level) candidates.push({ index, level });
    else if (!isChromeLine(lines[index])) break;
  }
  const heading = candidates.find(({ level }) => level === 1) ?? candidates[0];
  if (heading && heading.index > 0) return lines.slice(heading.index).join("\n").trim();
  let start = 0;
  while (start < Math.min(lines.length, searchLimit) && isLinkOnly(lines[start])) start++;
  return lines.slice(start).join("\n").trim();
}
