import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const languages = { bash, css, diff, go, java, javascript, json, markdown, python, rust, shell, sql, typescript, xml, yaml };
for (const [name, language] of Object.entries(languages)) hljs.registerLanguage(name, language);

const labels: Record<string, string> = {
  bash: "Bash", css: "CSS", diff: "Diff", go: "Go", java: "Java", javascript: "JavaScript", json: "JSON", markdown: "Markdown",
  python: "Python", rust: "Rust", shell: "Shell", sql: "SQL", typescript: "TypeScript", xml: "HTML", yaml: "YAML",
};

export function highlightCodeBlocks(body: ParentNode): void {
  for (const code of body.querySelectorAll<HTMLElement>("pre > code")) {
    const text = code.textContent ?? "";
    const declared = /(?:^|\s)language-([\w+-]+)/u.exec(code.className)?.[1]?.toLowerCase();
    let language = declared && hljs.getLanguage(declared) ? declared : undefined;
    let html: string | undefined;
    if (language) html = hljs.highlight(text, { language, ignoreIllegals: true }).value;
    else if (text.length < 20_000) {
      const guess = hljs.highlightAuto(text);
      if (guess.language && guess.relevance >= 5) { language = guess.language; html = guess.value; }
    }
    if (html) { code.innerHTML = html; code.classList.add("hljs"); }
    const name = language ? hljs.getLanguage(language)?.name?.toLowerCase() : undefined;
    const label = language ? labels[language] ?? labels[name ?? ""] ?? language : declared || "代码";
    const pre = code.parentElement!;
    const head = document.createElement("div");
    head.className = "code-head";
    head.dataset.lang = label;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "code-copy";
    copy.dataset.copy = "";
    copy.setAttribute("aria-label", "复制代码");
    head.append(copy);
    const frame = document.createElement("div");
    frame.className = "code-block";
    pre.replaceWith(frame);
    frame.append(head, pre);
  }
}
