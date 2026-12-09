// @vitest-environment jsdom
import { expect, it } from "vitest";
import { sanitizedMarkdown } from "./MarkdownReader";

it("sanitizes the whole article and keeps content past the model excerpt limit", () => {
  const markdown = "# 原文\n\n" + "这里是完整的评测材料。\n\n".repeat(820)
    + "\n<a href=\"javascript:example()\" onclick=\"example()\">有害链接</a>\n\n<script>unsafe()</script>\n\n原文最后一段。";
  expect(markdown.length).toBeGreaterThan(8_000);
  const rendered = sanitizedMarkdown(markdown);
  expect(rendered).toContain("<h1>原文</h1>");
  expect(rendered).toContain("原文最后一段。");
  expect(rendered).not.toMatch(/<script|onclick=|javascript:/u);
});
