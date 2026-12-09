import DOMPurify from "dompurify";
import { marked } from "marked";
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { stripLeadingChrome } from "../../../src/search/page-chrome";
import type { ReaderAnnotation } from "../types/api";
import { highlightCodeBlocks } from "./code-highlight";

function copyCode(button: HTMLElement) {
  const code = button.closest(".code-block")?.querySelector("pre")?.textContent ?? "";
  void navigator.clipboard?.writeText(code).then(() => {
    button.dataset.copied = "";
    window.setTimeout(() => delete button.dataset.copied, 1500);
  });
}

export function sanitizedMarkdown(markdown: string): string {
  return DOMPurify.sanitize(marked.parse(markdown, { async: false }), {
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ["audio", "video", "source", "iframe", "form", "input", "button", "style", "svg"],
    FORBID_ATTR: ["style", "id", "name", "srcset"],
  });
}

function textSpans(body: HTMLElement) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const spans: { node: Text; start: number; end: number }[] = [];
  let position = 0;
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text;
    spans.push({ node, start: position, end: position + node.length });
    position += node.length;
  }
  return spans;
}

function markQuote(body: HTMLElement, annotation: ReaderAnnotation): void {
  const spans = textSpans(body);
  const combined = spans.map(({ node }) => node.data).join("");
  const fragment = document.createElement("template");
  fragment.innerHTML = sanitizedMarkdown(annotation.quote);
  const quote = combined.includes(annotation.quote) ? annotation.quote : (fragment.content.textContent ?? "").trim();
  const start = quote ? combined.indexOf(quote) : -1;
  if (start < 0) return;
  const end = start + quote.length;
  let first = true;
  for (const span of spans.filter((entry) => entry.end > start && entry.start < end)) {
    if (span.node.parentElement?.closest("mark[data-annotation]")) continue;
    const range = document.createRange();
    range.setStart(span.node, Math.max(start - span.start, 0));
    range.setEnd(span.node, Math.min(end - span.start, span.node.length));
    const mark = document.createElement("mark");
    mark.dataset.annotation = annotation.id;
    if (first) {
      mark.setAttribute("role", "button");
      mark.setAttribute("aria-label", "打开批注 " + annotation.title);
      mark.tabIndex = 0;
      first = false;
    }
    range.surroundContents(mark);
  }
}

function imageLink(image: HTMLImageElement, href: string) {
  const link = document.createElement("a");
  link.setAttribute("href", href);
  link.textContent = image.alt || "［原文图片］";
  return link;
}

function setSourceLinks(body: ParentNode, sourceUrl?: string) {
  for (const image of body.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    let url: URL | undefined;
    try { url = new URL(src, sourceUrl); } catch { /* Unresolvable images fall back to a link. */ }
    if (url?.protocol !== "https:") { image.replaceWith(imageLink(image, src)); continue; }
    image.src = url.href;
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => {
      const link = imageLink(image, url.href);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      image.replaceWith(link);
    }, { once: true });
  }
  for (const link of body.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = link.getAttribute("href") ?? "";
    try {
      if (!href) throw new Error();
      const url = new URL(href, sourceUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } catch {
      link.removeAttribute("href");
    }
  }
}

export function MarkdownReader({ markdown, title, sourceUrl, annotations, activeAnnotation, onAnnotation, onHighlight, onAsk, onRendered, exhibit }: {
  markdown: string; title: string; sourceUrl?: string; annotations: readonly ReaderAnnotation[]; activeAnnotation: string | null;
  onAnnotation: (id: string) => void; onHighlight: (quote: string) => void; onAsk: (quote: string) => void;
  onRendered?: (body: HTMLElement) => void; exhibit?: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [selection, setSelection] = useState<{ quote: string; top: number } | null>(null);
  const hasExhibit = !!exhibit;
  const rendered = useRef(onRendered);
  rendered.current = onRendered;
  useLayoutEffect(() => {
    const body = content.current!;
    const fragment = document.createElement("template");
    fragment.innerHTML = sanitizedMarkdown(stripLeadingChrome(markdown));
    setSourceLinks(fragment.content, sourceUrl);
    highlightCodeBlocks(fragment.content);
    const first = fragment.content.firstElementChild;
    if (first?.tagName === "H1" && first.textContent?.trim() === title) {
      first.classList.add("sr-only");
      first.setAttribute("aria-hidden", "true");
    }
    body.replaceChildren(fragment.content);
    for (const annotation of annotations) markQuote(body, annotation);
    setSelection(null);
    rendered.current?.(body);
    if (!hasExhibit) { setSlot(null); return; }
    const mount = document.createElement("div");
    const anchor = [...body.children].find((child, index) => index >= 1 && /^(P|PRE|UL|OL|BLOCKQUOTE)$/u.test(child.tagName));
    if (anchor) anchor.after(mount);
    else body.append(mount);
    setSlot(mount);
  }, [markdown, title, sourceUrl, annotations, hasExhibit]);

  useLayoutEffect(() => {
    const marks = content.current?.querySelectorAll<HTMLElement>("mark[data-annotation]") ?? [];
    for (const mark of marks) mark.classList.toggle("annotation-active", mark.dataset.annotation === activeAnnotation);
  }, [activeAnnotation, markdown, annotations]);

  function annotationAt(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>("mark[data-annotation]")?.dataset.annotation : undefined;
  }
  function captureSelection() {
    const selected = window.getSelection();
    const quote = selected?.toString().trim() ?? "";
    if (!selected?.rangeCount || !quote || !content.current?.contains(selected.getRangeAt(0).commonAncestorContainer)) {
      setSelection(null);
      return;
    }
    const top = selected.getRangeAt(0).getBoundingClientRect().bottom - content.current.getBoundingClientRect().top + 6;
    setSelection({ quote, top });
  }
  function useSelection(action: (quote: string) => void) {
    if (!selection) return;
    action(selection.quote);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  }
  return <div className="markdown-wrap">
    <div ref={content} className="editorial-prose" onPointerUp={captureSelection} onKeyUp={captureSelection}
      onClick={event => {
        const copy = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-copy]") : null;
        if (copy) { copyCode(copy); return; }
        const id = annotationAt(event.target);
        if (id && !window.getSelection()?.toString()) onAnnotation(id);
      }}
      onKeyDown={event => {
        const id = annotationAt(event.target);
        if (id && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onAnnotation(id); }
      }} />
    {slot && exhibit && createPortal(exhibit, slot)}
    {selection && <div className="selection-tools" style={{ top: selection.top }} role="group" aria-label="选中原文"
      onMouseDown={event => event.preventDefault()}>
      <button onClick={() => useSelection(onHighlight)}>收入高亮</button>
      <button onClick={() => useSelection(onAsk)}>就这段提问</button>
      <button aria-label="关闭选区操作" onClick={() => setSelection(null)}>关闭</button>
    </div>}
  </div>;
}
