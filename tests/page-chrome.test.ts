import { expect, it } from "vitest";
import { stripLeadingChrome } from "../src/search/page-chrome.js";

it("drops navigation, share bars and modal headings before the article title", () => {
  const markdown = [
    "[Skip to content](#main-content)",
    "Navigation menu [![DEV Community](https://example.com/logo.png)](/)",
    "[Log in](/enter) [Create account](/enter?state=new-user)",
    "## DEV Community",
    "Close",
    "Jump to Comments Save Boost",
    "[Share to X](https://twitter.com/intent/tweet)",
    "[![Cover image for A Timeout Is Not a Failure in TypeScript](https://cdn.example.com/cover.png)](https://cdn.example.com/dynamic/image/width=1000/cover.png)",
    "Posted on Oct 4",
    "# A Timeout Is Not a Failure",
    "",
    "An agent calls a tool, the tool times out, and the agent retries without knowing what the server did.",
  ].join("\n");
  expect(stripLeadingChrome(markdown)).toBe([
    "# A Timeout Is Not a Failure",
    "",
    "An agent calls a tool, the tool times out, and the agent retries without knowing what the server did.",
  ].join("\n"));
});

it("drops a documentation sidebar before the page heading", () => {
  const markdown = ["[小程序](/doc/)", "* [指南](/framework/)", "  + [云开发](/cloud/)", "[起步](/quickstart/)/开始", "# 开始", "进入注册页填写资料。"].join("\n");
  expect(stripLeadingChrome(markdown)).toBe("# 开始\n进入注册页填写资料。");
});

it("keeps articles whose opening paragraph is prose", () => {
  const markdown = "11 月平台风控全面升级，私信导流、AI 批量内容、虚假种草、广告软植入、评论区引流全部收紧，这一篇把处罚梯度讲透。\n\n## 红线行为\n\n正文";
  expect(stripLeadingChrome(markdown)).toBe(markdown);
});

it("drops code-widget labels left behind by copy and fullscreen buttons", () => {
  const markdown = "开头的正文段落足够长，描述了这篇文章要讲的内容，并且说明了下面的代码块会怎么使用这些工具。\n\n```ts\nconst a = 1;\n```\n\nEnter fullscreen mode Exit fullscreen mode\n\n下一段";
  expect(stripLeadingChrome(markdown)).toBe("开头的正文段落足够长，描述了这篇文章要讲的内容，并且说明了下面的代码块会怎么使用这些工具。\n\n```ts\nconst a = 1;\n```\n\n\n下一段");
});

it("keeps a leading section heading and drops bare link rows without headings", () => {
  expect(stripLeadingChrome("## 摘要\n\n正文")).toBe("## 摘要\n\n正文");
  expect(stripLeadingChrome("[首页](/) | [博客](/blog)\n\n这是一段足够长的正文内容，用来说明没有标题时只去掉纯链接行，其余内容保持原样不动。"))
    .toBe("这是一段足够长的正文内容，用来说明没有标题时只去掉纯链接行，其余内容保持原样不动。");
});
