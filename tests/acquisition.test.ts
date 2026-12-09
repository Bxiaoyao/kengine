import type { LookupAddress } from "node:dns";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import type { RawCandidate } from "../src/schemas/index.js";
import { createSearchAdapters, JinaCircuitBreaker, ManualClipAdapter, acquireDocument, truncateForModel } from "../src/search/index.js";
import { Telemetry } from "../src/telemetry.js";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn<() => Promise<LookupAddress[]>>() }));
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

const articleUrl = "https://example.org/article";
const articleText = "每次评测对同一组请求分别记录输入令牌和首个响应耗时，随后按实验分组计算百分位数。".repeat(12);
const candidate: RawCandidate = { url: articleUrl, title: "评测笔记", snippet: "", source_adapter: "test" };
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  lookupMock.mockReset();
  lookupMock.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
});

afterEach(() => vi.unstubAllGlobals());

describe("search adapters", () => {
  it("reports missing credentials once and does not issue requests", () => {
    const log = vi.fn();
    expect(createSearchAdapters(parseConfig({}), new Telemetry(), log)).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("GITHUB_TOKEN"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps Tavily Markdown but treats Bocha summaries as snippets", async () => {
    const config = parseConfig({ TAVILY_API_KEY: "test-tavily", BOCHA_API_KEY: "test-bocha", SERPER_API_KEY: "test-serper" });
    const telemetry = new Telemetry();
    const adapters = createSearchAdapters(config, telemetry, vi.fn());
    expect(adapters.map(({ name }) => name)).toEqual(["tavily", "bocha"]);
    fetchMock
      .mockResolvedValueOnce(Response.json({
        results: [
          { url: articleUrl, title: "评测笔记", content: "摘要", raw_content: articleText, published_date: "2026-01-22" },
          { url: "http://127.0.0.1", title: "忽略本地地址" },
        ],
      }))
      .mockResolvedValueOnce(Response.json({
        code: 200,
        data: { webPages: { value: [{ url: articleUrl, name: "评测笔记", summary: "长摘要", datePublished: "2026-01-22" }] } },
      }));

    const input = { query: "离线评测 -培训 after:2026-01-01", after: "2026-01-01", limit: 3, stage: "stage0" };
    const tavily = await adapters[0].search(input);
    const bocha = await adapters[1].search(input);
    expect(tavily).toEqual([expect.objectContaining({
      title: "评测笔记", raw_content: articleText, published_at: "2026-01-22T00:00:00.000Z",
    })]);
    expect(bocha).toEqual([expect.objectContaining({ snippet: "长摘要" })]);
    expect(bocha[0].raw_content).toBeUndefined();
    const [tavilyCall, bochaCall] = fetchMock.mock.calls;
    expect(tavilyCall[1]?.redirect).toBe("error");
    expect(new Headers(tavilyCall[1]?.headers).get("authorization")).toBe("Bearer test-tavily");
    expect(JSON.parse(String(tavilyCall[1]?.body))).toMatchObject({
      query: "离线评测 -培训", max_results: 3, include_raw_content: "markdown", start_date: "2026-01-01",
    });
    expect(JSON.parse(String(bochaCall[1]?.body))).toMatchObject({
      query: "离线评测 -培训 -site:php.cn",
      exclude: "php.cn",
      freshness: expect.stringMatching(/^2026-01-01\.\.\d{4}-\d{2}-\d{2}$/u),
    });
    expect(telemetry.totals(2, 0).api_calls).toEqual([
      expect.objectContaining({ provider: "tavily", stage: "stage0", ok: true }),
      expect.objectContaining({ provider: "bocha", stage: "stage0", ok: true }),
    ]);
  });

  it("uses Serper as the configured Chinese search alternative", async () => {
    const [adapter] = createSearchAdapters(parseConfig({ SERPER_API_KEY: "test-serper" }), new Telemetry(), vi.fn());
    fetchMock.mockResolvedValueOnce(Response.json({ organic: [{ link: articleUrl, title: "复盘", snippet: "结果" }] }));
    expect(await adapter.search({ query: "采样复盘", limit: 1 })).toEqual([{
      url: articleUrl, title: "复盘", snippet: "结果", source_adapter: "serper", published_at: undefined,
    }]);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("x-api-key")).toBe("test-serper");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ q: "采样复盘", tbs: "qdr:y" });
  });

  it("enables secondary web providers only on request and respects an explicit allow-list", () => {
    const config = parseConfig({
      TAVILY_API_KEY: "test-tavily",
      BOCHA_API_KEY: "test-bocha",
      SERPER_API_KEY: "test-serper",
      GITHUB_TOKEN: "test-github",
    });
    const options = { domainType: "HIGH_NOISE_OPS" } as const;
    const telemetry = new Telemetry();
    const log = vi.fn();
    expect(createSearchAdapters(config, telemetry, log, options).map(({ name }) => name)).toEqual(["bocha"]);
    expect(createSearchAdapters(config, telemetry, log, {
      ...options, includeSecondaryWeb: true,
    }).map(({ name }) => name)).toEqual(["tavily", "bocha", "serper"]);
    expect(createSearchAdapters(config, telemetry, log, {
      ...options, includeSecondaryWeb: true, allow: [" BOCHA ", "SERPER"],
    }).map(({ name }) => name)).toEqual(["bocha", "serper"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalizes domain filters and searches the full date range with each web provider", async () => {
    const config = parseConfig({ TAVILY_API_KEY: "test-tavily", BOCHA_API_KEY: "test-bocha", SERPER_API_KEY: "test-serper" });
    const adapters = createSearchAdapters(config, new Telemetry(), vi.fn(), { includeSecondaryWeb: true });
    fetchMock.mockResolvedValueOnce(Response.json({ results: [] }))
      .mockResolvedValueOnce(Response.json({ code: 200 }))
      .mockResolvedValueOnce(Response.json({ organic: [] }));

    for (const adapter of adapters) {
      await adapter.search({
        query: "官方指南 after:2026-01-01",
        limit: 4,
        after: "2026-01-01",
        anyTime: true,
        includeDomains: [" Help.Example.ORG. ", "help.example.org", "docs.example.org", "escape.example.org OR bad.example.org"],
        excludeDomains: ["blog.example.org", "https://invalid.example.org", "unknown.example.org|other.example.org"],
      });
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [tavily, bocha, serper] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(tavily).toMatchObject({
      query: "官方指南",
      include_domains: ["help.example.org", "docs.example.org"],
      exclude_domains: ["blog.example.org"],
    });
    expect(tavily).not.toHaveProperty("start_date");
    expect(tavily).not.toHaveProperty("time_range");
    expect(bocha).toMatchObject({
      query: "官方指南 -site:php.cn -site:blog.example.org",
      include: "help.example.org|docs.example.org",
      exclude: "php.cn|blog.example.org",
      freshness: "noLimit",
    });
    expect(serper).toMatchObject({
      q: "官方指南 -site:blog.example.org site:help.example.org OR 官方指南 -site:blog.example.org site:docs.example.org",
    });
    expect(serper).not.toHaveProperty("tbs");
  });

  it("does not run an unrestricted search when all requested inclusions are invalid", async () => {
    const config = parseConfig({ TAVILY_API_KEY: "test-tavily", BOCHA_API_KEY: "test-bocha", SERPER_API_KEY: "test-serper" });
    const adapters = createSearchAdapters(config, new Telemetry(), vi.fn(), { includeSecondaryWeb: true });
    const input = { query: "官方指南", limit: 4, includeDomains: ["https://docs.example.org", "192.0.2.1", "*.docs.example.org"] };
    for (const adapter of adapters) await expect(adapter.search(input)).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches READMEs for public case-study results only", async () => {
    const telemetry = new Telemetry();
    const [adapter] = createSearchAdapters(parseConfig({ GITHUB_TOKEN: "test-github" }), telemetry, vi.fn());
    const input = { query: "评测 is:private", limit: 3, after: "2026-01-01" };
    expect(await adapter.search({ ...input, intent: "TUTORIAL" })).toEqual([]);
    fetchMock.mockResolvedValueOnce(Response.json({
      items: [
        {
          full_name: "example/eval",
          html_url: "https://github.com/example/eval",
          private: false,
          stargazers_count: 281,
          updated_at: "2026-01-22T02:00:00Z",
        },
        {
          full_name: "example/private-repo",
          html_url: "https://github.com/example/private-repo",
          private: true,
        },
      ],
    })).mockResolvedValueOnce(new Response(`# 评测\n\n${articleText}`));
    expect(await adapter.search({ ...input, intent: "CASE_STUDY" })).toEqual([expect.objectContaining({
      title: "example/eval",
      raw_content: expect.stringContaining(articleText),
      metadata: { stars: 281, updated_at: "2026-01-22T02:00:00.000Z" },
    })]);
    const [searchCall, readmeCall] = fetchMock.mock.calls;
    expect(new URL(String(searchCall[0])).searchParams.get("q")).toBe("评测 is:public archived:false pushed:>=2026-01-01");
    expect(readmeCall[0]).toBe("https://api.github.com/repos/example/eval/readme");
    expect(readmeCall[1]?.redirect).toBe("error");
    expect(telemetry.totals(1, 0).search_api_calls).toBe(1);
  });
});

describe("article acquisition", () => {
  it("prefers a substantive short clip even with a public attribution URL", async () => {
    const markdown = "先固定封面变量，分组记录曝光和点击表现。".repeat(13);
    const clip = await new ManualClipAdapter().read({ url: articleUrl, text: markdown });
    await expect(acquireDocument(clip, parseConfig({}), new Telemetry())).resolves.toMatchObject({ ok: true, markdown });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("uses the public fallback for a too-short attributed clip and keeps all failure reasons", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }))
      .mockResolvedValueOnce(new Response("", { status: 502 }));
    const adapter = new ManualClipAdapter();
    const standalone = await adapter.read({ text: "短" });
    const attributed = await adapter.read({ url: articleUrl, text: "短" });
    await expect(acquireDocument(standalone, parseConfig({}), new Telemetry())).resolves.toMatchObject({
      ok: false, reason: expect.stringContaining("200 字"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(acquireDocument(attributed, parseConfig({}), new Telemetry())).resolves.toMatchObject({
      ok: false, reason: expect.stringMatching(/200 字.*HTTP 403.*HTTP 502/u),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reuses complete search text without network calls", async () => {
    const markdown = `## 评测\n\n${articleText}`;
    expect(await acquireDocument({
      ...candidate, raw_content: markdown, published_at: "2026-02-01",
    }, parseConfig({}), new Telemetry())).toEqual({ ok: true, markdown, publishedAt: "2026-02-01T00:00:00.000Z" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("extracts article headings, code and the tail from HTML without running scripts", async () => {
    const html = `<!doctype html><html><head>
      <title>评测笔记</title>
      <meta property="article:published_time" content="2026-02-18T09:00:00+08:00">
      </head><body><nav>这里是导航</nav><article>
      <h1>评测笔记</h1>
      <h2>采集延迟</h2><p>${articleText}</p>
      <pre><code>rounds = 80;</code></pre>
      <h2>尾部结论</h2><p>完整保留这一条实验结论。 ${articleText}</p>
      <script>document.body.textContent = "不应执行";</script>
      </article></body></html>`;
    fetchMock.mockResolvedValueOnce(new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }));
    const telemetry = new Telemetry();
    const result = await acquireDocument(candidate, parseConfig({}), telemetry);
    expect(result).toMatchObject({ ok: true, publishedAt: "2026-02-18T01:00:00.000Z" });
    if (!result.ok) throw new Error(result.reason);
    expect(result.markdown).toContain("## 采集延迟");
    expect(result.markdown).toContain("rounds = 80;");
    expect(result.markdown).toContain("## 尾部结论");
    expect(result.markdown).toContain("完整保留这一条实验结论。");
    expect(result.markdown).not.toContain("这里是导航");
    expect(result.markdown).not.toContain("不应执行");
    expect(telemetry.totals(1, 1).api_calls).toEqual([expect.objectContaining({ kind: "fetch", ok: true })]);
  });

  it("dedupes mirrored highlighter code blocks and strips hidden line-number nodes", async () => {
    const mirrored = "npx promptfoo@latest init\nprompts:\n  - summarize";
    const authoredBranch = "first = true;\nsecond = false;\n";
    const html = `<!doctype html><html><body><article>
      <h1>评测笔记</h1><p>${articleText}</p>
      <div class="highlight"><button class="copy-button">Copy</button>
      <pre class="line-numbers"><code><span>${mirrored}</span><span aria-hidden="true">12</span><span>${mirrored}</span></code>
      <span class="sr-only">镜像控件文字</span><span class="line-numbers-rows">123</span></pre></div>
      <pre><code>print("first")<br>  print("second")<br>print("first")<br>  print("second")</code></pre>
      <pre><code><span>${authoredBranch}</span><span>${authoredBranch}</span></code></pre>
      <p>${articleText}<span class="sr-only">代码块外的辅助说明。</span></p>
      </article></body></html>`;
    fetchMock.mockResolvedValueOnce(new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }));
    const result = await acquireDocument(candidate, parseConfig({}), new Telemetry());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.markdown).toContain(mirrored);
    expect(result.markdown.match(/npx promptfoo@latest init/gu)).toHaveLength(1);
    expect(result.markdown).toContain('print("first")\n  print("second")\nprint("first")\n  print("second")');
    expect(result.markdown).toContain(`${authoredBranch}${authoredBranch.trimEnd()}`);
    expect(result.markdown).toContain("代码块外的辅助说明。");
    expect(result.markdown).not.toContain("镜像控件文字");
    expect(result.markdown).not.toContain("123");
    expect(result.markdown).not.toContain("Copy");
  });

  it("preserves intentionally repeated fenced code in original Markdown", async () => {
    const markdown = `${articleText}\n\n\`\`\`sh\necho alpha\n  echo beta\necho alpha\n  echo beta\n\`\`\``;
    await expect(acquireDocument({ ...candidate, raw_content: markdown }, parseConfig({}), new Telemetry()))
      .resolves.toMatchObject({ ok: true, markdown });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits for healthy Reader slots and resets the failure streak after a valid short response", async () => {
    const config = parseConfig({});
    const circuit = new JinaCircuitBreaker();
    const telemetry = new Telemetry();
    const readerFinishes: Array<(response: Response) => void> = [];
    const source = (index: number) => ({ ...candidate, url: `${articleUrl}/${index}` });
    fetchMock.mockImplementation((url) => String(url) === "https://r.jina.ai/"
      ? new Promise((resolve) => readerFinishes.push(resolve))
      : Promise.resolve(new Response(null, { status: 403 })));
    const pending = Array.from({ length: 5 }, (_, index) => acquireDocument(source(index), config, telemetry, circuit));

    await vi.waitFor(() => expect(readerFinishes).toHaveLength(2));
    readerFinishes[0](new Response(null, { status: 502 }));
    await vi.waitFor(() => expect(telemetry.totals(5, 0).api_calls?.filter(({ kind }) => kind === "reader")).toHaveLength(1));
    expect(readerFinishes).toHaveLength(2);
    readerFinishes[1](Response.json({ data: { content: "太短" } }));
    await vi.waitFor(() => expect(readerFinishes).toHaveLength(4));
    readerFinishes[2](new Response(null, { status: 502 }));
    await vi.waitFor(() => expect(telemetry.totals(5, 0).api_calls?.filter(({ kind }) => kind === "reader")).toHaveLength(3));
    expect(circuit.tripped).toBe(false);
    readerFinishes[3](Response.json({ data: { content: articleText } }));
    await vi.waitFor(() => expect(readerFinishes).toHaveLength(5));
    readerFinishes[4](Response.json({ data: { content: articleText } }));

    const results = await Promise.all(pending);
    expect(results.filter(({ ok }) => ok)).toHaveLength(2);
    expect(results.some((result) => !result.ok && result.reason.includes("未取得有效正文"))).toBe(true);
    expect(circuit.tripped).toBe(false);
  });

  it("keeps source DNS failures out of the Reader service failure streak", async () => {
    const circuit = new JinaCircuitBreaker();
    const config = parseConfig({});
    lookupMock.mockRejectedValue(new Error("getaddrinfo ENOTFOUND example.org"));
    for (let index = 0; index < 2; index++) {
      await expect(acquireDocument(candidate, config, new Telemetry(), circuit)).resolves.toMatchObject({
        ok: false, reason: expect.stringContaining("ENOTFOUND"),
      });
    }
    expect(circuit.tripped).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    lookupMock.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ data: { content: articleText } }));
    await expect(acquireDocument(candidate, config, new Telemetry(), circuit)).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back after a 403 and retains the Reader's publish date", async () => {
    const markdown = `## 访问服务降级后取得正文\n\n${articleText}`;
    fetchMock
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }))
      .mockResolvedValueOnce(Response.json({ data: { content: markdown, publishedTime: "2026-01-02" } }));
    const telemetry = new Telemetry();
    const result = await acquireDocument(candidate, parseConfig({ JINA_CNY_PER_1K_REQUESTS: "7" }), telemetry);
    expect(result).toEqual({ ok: true, markdown, publishedAt: "2026-01-02T00:00:00.000Z" });
    const [jinaEndpoint, init] = fetchMock.mock.calls[1];
    expect(jinaEndpoint).toBe("https://r.jina.ai/");
    expect(JSON.parse(String(init?.body))).toEqual({ url: articleUrl });
    expect(telemetry.totals(1, 1)).toMatchObject({
      estimated_cost_cny: 0.007,
      api_calls: [expect.objectContaining({ ok: false }), expect.objectContaining({ kind: "reader", ok: true })],
    });
  });

  it("returns a failure when the direct fetch times out and the Reader returns a login shell", async () => {
    fetchMock
      .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }))
      .mockResolvedValueOnce(Response.json({ data: { title: "Sign in to continue", content: articleText } }));
    const result = await acquireDocument(candidate, parseConfig({ KENGINE_FETCH_TIMEOUT_MS: "15" }), new Telemetry());
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/本地抓取.*Jina Reader/u) });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects oversized response bodies before reading", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(articleText, { headers: { "content-length": "2097153" } }))
      .mockResolvedValueOnce(Response.json({ data: { content: "太短" } }));
    const result = await acquireDocument(candidate, parseConfig({}), new Telemetry());
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/超过大小限制/u) });
  });

  it.each(["http://localhost/secret", "http://0x7f000001/secret", "http://[::ffff:127.0.0.1]/secret"])(
    "rejects a nonpublic origin before any request (%s)",
    async (url) => {
      const result = await acquireDocument({ ...candidate, url }, parseConfig({}), new Telemetry());
      expect(result).toMatchObject({ ok: false });
      expect(lookupMock).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("stops a redirect to a host that DNS resolves to a private address", async () => {
    const privateHost = "https://redirect.example.org/path";
    lookupMock.mockResolvedValueOnce([{ address: "1.1.1.1", family: 4 }])
      .mockResolvedValueOnce([{ address: "192.168.1.4", family: 4 }]);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: privateHost } }));
    const result = await acquireDocument(candidate, parseConfig({}), new Telemetry());
    expect(result).toEqual({ ok: false, reason: "来源 DNS 指向非公开网络地址" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.redirect).toBe("manual");
  });

  it("accepts a text file or inline clip, preserves source attribution and avoids fetching pasted content", async () => {
    const adapter = new ManualClipAdapter();
    const directory = await mkdtemp(join(tmpdir(), "kengine-clip-"));
    const path = join(directory, "clip.md");
    const markdown = `## 复盘\n\n${articleText}`;
    try {
      await writeFile(path, markdown.replace(/\n/gu, "\r\n"));
      const file = await adapter.read({ file: path });
      expect(file).toMatchObject({ url: expect.stringMatching(/^clip:sha256:[\da-f]{64}$/u), title: "clip.md" });
      expect((await adapter.read({ text: markdown })).url).toBe(file.url);
      expect(await adapter.read({ url: articleUrl })).toMatchObject({ url: articleUrl, raw_content: undefined });
      const attributed = await adapter.read({ url: articleUrl, text: markdown });
      expect(attributed.url).toBe(articleUrl);
      expect(await acquireDocument(attributed, parseConfig({}), new Telemetry())).toMatchObject({ ok: true, markdown });
      const dated = await adapter.read({ text: markdown, publishedAt: "2024-02-29" });
      expect(dated.published_at).toBe("2024-02-29T00:00:00.000Z");
      await expect(adapter.read({ text: markdown, publishedAt: "2025-02-29" })).rejects.toThrow("有效的发布日期");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await unlink(path);
      await rmdir(directory);
    }
  });

  it("keeps the start, middle headings and end within an 8,000 character excerpt", () => {
    const document = `# 开头\n\n${"😀".repeat(4_000)}\n\n## 回放方案\n\n${"实验".repeat(4_000)}\n\n## 完整结尾`;
    const excerpt = truncateForModel(document);
    expect(excerpt.length).toBeLessThanOrEqual(8_000);
    expect(excerpt).toMatch(/^# 开头/u);
    expect(excerpt).toContain("## 回放方案");
    expect(excerpt).toMatch(/## 完整结尾$/u);
    expect(excerpt).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(truncateForModel("😀😀", 3)).toBe("😀");
  });
});
