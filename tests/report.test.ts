import { mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { renderDigest, writeDigest, type DigestData } from "../src/report/index.js";

const created = "2026-12-07T08:05:24.123Z";
const source = "https://example.org/article?q=1&lang=zh";
const fixture: DigestData = {
  topic: { id: "topic-1", name: "检索质量 <提升>", domain_type: "OPEN_TECH", user_background: null, created_at: created },
  node: {
    id: "node-1", topic_id: "topic-1", code: "L3-01", title: "基线评测", stage: "L3", deliverable: "生成评测报告",
    prerequisite_ids: [], search_hints: [], status: "active", order_index: 0,
  },
  run: {
    id: "run-1", topic_id: "topic-1", node_id: "node-1", total_fetched: 5, total_passed: 3,
    search_api_calls: 1, prompt_tokens: 270, completion_tokens: 70, estimated_cost_cny: null,
    duration_ms: 2100, created_at: created, finished_at: created, notices: ["本轮运行提示"],
    api_calls: [
      {
        kind: "chat", provider: "chat-api", model: "extract-model", stage: "stage4", ok: true,
        prompt_tokens: 240, completion_tokens: 70, estimated_cost_cny: 0.12, duration_ms: 750,
      },
      {
        kind: "embedding", provider: "embed-api", model: "embed-model", stage: "stage3_l2_embedding", ok: true,
        prompt_tokens: 30, completion_tokens: null, estimated_cost_cny: 0, duration_ms: 150,
      },
      {
        kind: "search", provider: "tavily", stage: "acquisition", model: null, ok: false,
        prompt_tokens: null, completion_tokens: null, estimated_cost_cny: null, duration_ms: 150,
      },
    ],
    stage_timings_ms: { stage2_search: 212, stage4: 840, stage5_report: 4 },
  },
  items: [],
  attempts: [{
    id: 1, raw_doc_id: "raw-1", run_id: "run-1", node_id: "node-1", canonical_url: source,
    title: "运行回放", source_adapter: "tavily", published_at: null, raw_markdown: "正文", simhash: null,
    funnel_status: "PASSED", reject_reason: null, folded_into_item_id: null,
    is_original: true, is_duplicate: false, created_at: created,
  }, {
    id: 2, raw_doc_id: "raw-2", run_id: "run-1", node_id: "node-1", canonical_url: "https://example.org/blog",
    title: "延迟评估的权衡", source_adapter: "tavily", published_at: null, raw_markdown: "正文", simhash: null,
    funnel_status: "PASSED", reject_reason: null, folded_into_item_id: null,
    is_original: true, is_duplicate: false, created_at: created,
  }, {
    id: 3, raw_doc_id: "raw-3", run_id: "run-1", node_id: "node-1", canonical_url: "https://example.org/case",
    title: "线上延迟复盘", source_adapter: "tavily", published_at: null, raw_markdown: "正文", simhash: null,
    funnel_status: "PASSED", reject_reason: null, folded_into_item_id: null,
    is_original: true, is_duplicate: false, created_at: created,
  }, {
    id: 4, raw_doc_id: "raw-failed", run_id: "run-1", node_id: "node-1", canonical_url: "https://example.org/rejected",
    title: "相似结果", source_adapter: "tavily", published_at: null, raw_markdown: null, simhash: null,
    funnel_status: "REJECT_L2_SIMILAR", reject_reason: "余弦相似度 0.9", folded_into_item_id: "item-case",
    is_original: true, is_duplicate: false, created_at: created,
  }, {
    id: 5, raw_doc_id: "raw-fetch", run_id: "run-1", node_id: "node-1", canonical_url: "javascript:alert(1)",
    title: "403", source_adapter: "tavily", published_at: null, raw_markdown: null, simhash: null,
    funnel_status: "PROCESSING_FAILED", reject_reason: "<script>unexpected()</script>", folded_into_item_id: null,
    is_original: true, is_duplicate: false, created_at: created,
  }],
  claims: [{
    id: "claim-1", node_id: "node-1", claim_text: "回放应记录 P95", source_item_id: "item-case",
    confirmed_by_user: false, confirmed_at: null, created_at: created,
  }],
  deadLetters: [{
    id: 2, run_id: "run-1", raw_doc_id: "raw-fetch", raw_attempt_id: 5, stage: "stage3_l2",
    error: "<script>unexpected()</script>", response_text: "长响应无需写入报告", attempts: 2, created_at: created,
  }, {
    id: 3, run_id: "run-1", raw_doc_id: null, raw_attempt_id: null, stage: "stage1_discovery",
    error: "检索服务临时不可用", response_text: null, attempts: 1, created_at: created,
  }],
};

const itemFields = {
  topic_id: "topic-1", node_id: "node-1",
  source_url: source, related_urls: ["https://example.org/copy"], one_line_summary: "小规模基线评测",
  knowledge_delta: "分层观察尾部延迟", candidate_claims: ["回放应记录 P95"], evidence_quotes: ["尾部延迟下降 12%"],
  scores: { total: 8.4, specificity: 9, novelty: 8, timeliness: 8, anti_ad: 9 },
  created_at: created, embedding: null, user_rating: "unrated",
} as const;
fixture.items = [
  {
    ...itemFields, related_urls: [...itemFields.related_urls], candidate_claims: [...itemFields.candidate_claims],
    evidence_quotes: [...itemFields.evidence_quotes], id: "item-tutorial", item_type: "TUTORIAL", title: "运行回放",
    raw_doc_id: "raw-1", raw_attempt_id: 1,
    payload: {
      target_stage: "L3", prerequisites: ["准备查询集"], core_concepts: [{ term: "回放", plain_explanation: "固定输入重复运行" }],
      estimated_read_mins: 8, actionable_steps: [{ step_no: 1, action: "保存一次基线运行", pitfall_warning: "固定版本" }],
      verification_task: "提交基线回放日志",
    },
  },
  {
    ...itemFields, related_urls: [], candidate_claims: [...itemFields.candidate_claims], evidence_quotes: [...itemFields.evidence_quotes],
    id: "item-blog", item_type: "BLOG", title: "延迟评估的权衡",
    raw_doc_id: "raw-2", raw_attempt_id: 2,
    payload: { core_thesis: "应审查延迟分布", key_tradeoffs: [], counter_intuitive_points: [], applicable_scenarios: [], limitations_or_bias: "仅限单集群" },
  },
  {
    ...itemFields, related_urls: [], candidate_claims: [...itemFields.candidate_claims], evidence_quotes: [...itemFields.evidence_quotes],
    id: "item-case", item_type: "CASE_STUDY", title: "线上延迟复盘",
    raw_doc_id: "raw-3", raw_attempt_id: 3,
    payload: {
      background_context: "流量固定为基准水平", tools_and_stack: ["Prometheus", "SQLite"],
      quantified_metrics: ["尾部延迟下降 12%"], workflow_steps: [
        { phase: "采样", detail: "截取一小时日志" }, { phase: "拆分", detail: "按意图拆分样本" }, { phase: "评估", detail: "比较 P50 和 P95" },
      ],
      mermaid_diagram: "flowchart TD\nA[流量截取] -->|离线回放| B[离线样本]\nA -->|实时对照| C[线上样本]\nB --> D[对比]\nC --> D",
      adaptation_hint: "选一组近期数据先跑",
    },
  },
];

describe("offline digest", () => {
  it("renders four native tabs, three distinct card layouts, a real chart and a branching diagram", () => {
    const dom = new JSDOM(renderDigest(fixture));
    const { document } = dom.window;
    expect(document.querySelector(".hero-count")?.textContent).toMatch(/本轮采集\s*5\s*本轮保留\s*3/u);
    const labels = [...document.querySelectorAll(".tab-list label")];
    expect(labels.map((label) => label.firstElementChild?.textContent)).toEqual(["知识卡片", "审计记录", "认知账本", "成本与耗时"]);
    expect(labels.map((label) => label.querySelector(".tab-count")?.textContent)).toEqual(["3", "3", "1", "3"]);
    expect(document.querySelector("#tab-audit .tab-note")?.textContent).toBe("拒绝 1 · 异常 2");
    expect(document.querySelectorAll("input[type=radio][name=report-tab]")).toHaveLength(4);
    expect(document.querySelectorAll("main section.panel")).toHaveLength(4);
    expect(document.querySelector("input[checked]")?.getAttribute("aria-controls")).toBe("feed");
    expect(document.querySelector('[data-item-type="TUTORIAL"] ol li')?.textContent).toContain("保存一次基线运行");
    expect(document.querySelector('[data-item-type="TUTORIAL"]')?.textContent).toContain("提交基线回放日志");
    for (const card of document.querySelectorAll<HTMLElement>(".card")) {
      expect(card.querySelector("header > .score-list")?.querySelectorAll("dd")).toHaveLength(4);
      expect(card.querySelector("details.score-details[open]")).toBeNull();
      expect(card.querySelector("details.score-details svg .radar-value")).toBeTruthy();
    }
    expect(document.querySelector('[data-item-type="CASE_STUDY"] .flow-graph')?.getAttribute("aria-label"))
      .toContain("流量截取 → 线上样本（实时对照）");
    expect([...document.querySelectorAll(".flow-edge-label")].map((label) => label.textContent)).toEqual(["离线回放", "实时对照"]);
    expect(document.querySelector('[data-item-type="CASE_STUDY"]')?.textContent).toContain("尾部延迟下降 12%");
    expect(document.querySelector("script, iframe, link, img[src]")).toBeNull();
    const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");
    expect(policy).toContain("script-src 'none'");
    expect(policy).toContain("connect-src 'none'");
    dom.window.close();
  });

  it("shows per-run rejection details, claim approval, ratings, timings and unknown cost data", () => {
    const dom = new JSDOM(renderDigest(fixture));
    const { document } = dom.window;
    expect(document.querySelector("#audit")?.textContent).toContain("L2 · 语义折叠");
    expect(document.querySelector("#audit")?.textContent).toContain("余弦相似度 0.9");
    const rejections = document.querySelector('table[aria-labelledby="audit-rejections"]');
    const failures = document.querySelector('table[aria-labelledby="audit-failures"]');
    expect([...rejections!.querySelectorAll('thead th[scope="col"]')].map((heading) => heading.textContent))
      .toEqual(["层级", "标题", "来源 / URL", "拒因"]);
    expect(rejections?.querySelector('tbody th[scope="row"]')?.textContent).toBe("相似结果");
    expect(rejections?.querySelector("tbody a")?.getAttribute("href")).toBe("https://example.org/rejected");
    expect(rejections?.textContent).not.toContain("PROCESSING_FAILED");
    expect(failures?.textContent).toContain("PROCESSING_FAILED");
    expect(failures?.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(document.querySelector("#audit")?.textContent?.split("<script>unexpected()</script>")).toHaveLength(2);
    expect(document.querySelector("#audit")?.textContent).toContain("检索服务临时不可用");
    expect(document.querySelector("#audit")?.textContent).not.toContain("长响应无需写入报告");
    expect(document.querySelector("#claims")?.textContent).toContain("kengine feedback --approve-claims item-case");
    expect(document.querySelector("#claims")?.textContent).toContain("线上延迟复盘");
    expect(document.querySelector("#feed")?.textContent).toContain("kengine feedback --rate item-case=useful");
    const telemetry = document.querySelector("#telemetry");
    const kpis = telemetry?.querySelector(".run-kpis");
    expect(kpis?.querySelectorAll("dt")).toHaveLength(8);
    expect(kpis?.textContent).toMatch(/本轮采集\s*5\s*本轮提纯通过\s*3/u);
    expect(kpis?.textContent).toMatch(/内容拒绝\s*1\s*系统异常\s*2/u);
    expect(kpis?.textContent).toMatch(/搜索 API 调用\s*1\s*已记录全部请求\s*3/u);
    expect(kpis?.textContent).toMatch(/已知费用小计\s*¥0\.12/u);
    expect(kpis?.textContent).toMatch(/费用未知请求\s*1/u);
    expect(kpis?.textContent).toMatch(/管道及报告准备耗时\s*2\.1 秒/u);
    expect(kpis?.textContent).toMatch(/已记录输入 \/ 输出令牌\s*270 \/ 70/u);
    expect(telemetry?.textContent).toContain("报告数据准备");
    expect(telemetry?.textContent).toContain("阶段耗时");
    expect(telemetry?.textContent).toContain("本轮运行提示");
    expect(telemetry?.querySelectorAll("table")).toHaveLength(2);
    expect(telemetry?.querySelector('[aria-label="模型消耗"]')?.textContent).toContain("extract-model");
    expect(telemetry?.querySelector('[aria-label="逐次请求"]')?.textContent).toContain("tavily");
    dom.window.close();
  });

  it("distinguishes a supplied clip from its reference page and discloses the L3 scores and gates", () => {
    const data = structuredClone(fixture);
    const item = data.items[0];
    data.attempts = [{ ...data.attempts[0], id: item.raw_attempt_id, raw_doc_id: item.raw_doc_id,
      source_adapter: "manual", canonical_url: item.source_url, raw_markdown: item.evidence_quotes.join("\n"),
      funnel_status: "PASSED", reject_reason: null }];
    data.run = { ...data.run, total_fetched: 1, search_api_calls: 0,
      notices: ["L2 使用本地词法向量，支持近重复折叠，无嵌入 API 调用。"] };
    const { document } = new JSDOM(renderDigest(data)).window;
    expect(document.querySelector(".run-coverage")?.textContent)
      .toBe("手动剪藏 1 篇 · 搜索 API 0 次 · L2 本地词法向量");
    const card = document.querySelector('[data-item-type="TUTORIAL"]')!;
    expect(card.querySelector("header .meta")?.textContent).toContain("手动剪藏 · 参考页面");
    expect(card.querySelector("header a")?.getAttribute("href")).toBe(source);
    expect(card.querySelector(".evidence summary")?.textContent).toBe("剪藏证据（1 条）");
    expect(card.querySelector(".evidence .meta")?.textContent).toContain("本次入库的剪藏正文");
    expect(card.querySelector(".evidence blockquote")?.textContent).toBe(item.evidence_quotes[0]);
    expect(card.querySelector("header")?.textContent).toMatch(/总分 ≥ 7\.0 · 认知增量 ≥ 6\.0/u);
    expect([...card.querySelectorAll(".score-list dd")].map((score) => score.textContent)).toEqual(["9", "8", "8", "9"]);
    data.run.api_calls.push({ kind: "fetch", provider: "http", stage: "acquisition", ok: true });
    const fetched = new JSDOM(renderDigest(data));
    try {
      expect(fetched.window.document.querySelector(".card header .meta")?.textContent).toContain("剪藏来源");
      expect(fetched.window.document.querySelector(".card header .meta")?.textContent).not.toContain("参考页面");
    } finally {
      fetched.window.close();
      document.defaultView?.close();
    }
  });

  it("shows the source publication date separately and treats exact tutorial action quotes as step evidence", () => {
    const data = structuredClone(fixture);
    const item = data.items.find((card) => card.item_type === "TUTORIAL")!;
    const { action } = item.payload.actionable_steps[0];
    const contextQuote = `${action}，以便比较后续回放结果。`;
    item.evidence_quotes = [action, action, contextQuote];
    const tutorialAttempt = data.attempts.find((attempt) => attempt.id === item.raw_attempt_id);
    if (!tutorialAttempt) throw new Error("missing tutorial attempt");
    tutorialAttempt.published_at = "2026-01-09T18:00:00-08:00";
    tutorialAttempt.funnel_status = "PASSED";
    tutorialAttempt.reject_reason = null;
    const dom = new JSDOM(renderDigest(data));
    try {
      const { document } = dom.window;
      const card = document.querySelector('[data-item-type="TUTORIAL"]')!;
      expect(card.querySelector("header .meta")?.textContent).toContain("发布 2026-01-10 · 入库 2026-12-07");
      expect(card.querySelector("ol li .step-evidence")?.textContent).toBe("步骤依据");
      expect(card.querySelector(".evidence summary")?.textContent).toBe("正文证据（另 1 条）");
      expect([...card.querySelectorAll("blockquote")].map((quote) => quote.textContent)).toEqual([contextQuote]);
      expect(item.evidence_quotes).toEqual([action, action, contextQuote]);
    } finally {
      dom.window.close();
    }
    tutorialAttempt.published_at = "未知";
    const unknown = new JSDOM(renderDigest(data));
    try {
      expect(unknown.window.document.querySelector(".card header .meta")?.textContent)
        .toContain("发布日期未记录 · 入库 2026-12-07");
    } finally {
      unknown.window.close();
    }
  });

  it("groups claims by card with one bulk confirmation command and marks the pending count", () => {
    const original = fixture.claims[0];
    const dom = new JSDOM(renderDigest({ ...fixture, claims: [original,
      { ...original, id: "claim-2", claim_text: "保留复跑记录" },
      { ...original, id: "claim-3", claim_text: "确认评分规则", confirmed_by_user: true },
      { ...original, id: "claim-4", claim_text: "离线历史论断", source_item_id: null },
    ] }));
    try {
      const { document } = dom.window;
      const groups = document.querySelectorAll(".claim-group");
      expect(groups).toHaveLength(2);
      expect(groups[0].querySelectorAll("code")).toHaveLength(1);
      expect(groups[0].querySelector(".claim-approval")?.textContent).toContain("全部 2 条待确认论断");
      expect(groups[0].querySelectorAll('[data-confirmed="true"]')).toHaveLength(1);
      expect(groups[1].querySelector("code")).toBeNull();
      expect(document.querySelector("#tab-claims .tab-count")?.textContent).toBe("3");
      expect(document.querySelector("#tab-claims .tab-note")?.textContent).toBe("待确认");
    } finally {
      dom.window.close();
    }
  });

  it("keeps the feed scoped to the current run and drops foreign-run cards", () => {
    const data = structuredClone(fixture);
    data.nodeItemCount = 4;
    data.run.total_passed = 1;
    data.items.push({
      ...data.items[0],
      id: "foreign-item",
      raw_doc_id: "raw-foreign",
      raw_attempt_id: 99,
      title: "另一轮残留卡片",
    });
    data.attempts.push({
      ...data.attempts[0],
      id: 99,
      run_id: "run-other",
      raw_doc_id: "raw-foreign",
      title: "另一轮残留卡片",
    });
    const dom = new JSDOM(renderDigest(data));
    try {
      const { document } = dom.window;
      expect(document.querySelectorAll(".card")).toHaveLength(3);
      expect(document.querySelector("#tab-feed .tab-count")?.textContent).toBe("3");
      expect(document.querySelector(".hero-count")?.textContent).toMatch(/本轮保留\s*3/u);
      expect(document.querySelector(".run-coverage")?.textContent).toContain("节点累计入库 4 篇");
      expect(document.querySelector(".run-kpis")?.textContent).toMatch(/本轮提纯通过\s*3/u);
      expect(document.body.textContent).not.toContain("另一轮残留卡片");
    } finally {
      dom.window.close();
    }
  });

  it("opens audit for an empty feed and expresses a 32 ms stage against a 47 ms run in Shanghai time", () => {
    const dom = new JSDOM(renderDigest({
      ...fixture, items: [], run: { ...fixture.run, total_passed: 0, duration_ms: 47, stage_timings_ms: { stage3_l0_l1: 32 } },
    }));
    try {
      const { document } = dom.window;
      expect(document.querySelector("input[checked]")?.getAttribute("aria-controls")).toBe("audit");
      expect(document.querySelector("#feed .audit-shortcut")?.getAttribute("for")).toBe("view-audit");
      const meter = document.querySelector("meter")!;
      expect(meter.max).toBe(47);
      expect(meter.value).toBe(32);
      expect(meter.parentElement?.textContent).toContain("68.1%");
      expect(document.querySelector(".hero .meta")?.textContent).toBe("2026-12-07 16:05:24 北京时间");
    } finally {
      dom.window.close();
    }
  });

  it("shows old and new quota skips separately from content rejections", () => {
    const data = structuredClone(fixture);
    const rejected = data.attempts[3];
    const l0 = { ...rejected, funnel_status: "REJECT_L0_SPAM" as const, folded_into_item_id: null };
    data.attempts.push({
      ...l0, id: 6, canonical_url: "https://www.example.org/legacy", title: "旧配额记录",
      reject_reason: "单域名候选超限（上限 2 篇）",
    }, {
      ...l0, id: 7, canonical_url: "https://developers.weixin.qq.com/miniprogram/dev/framework/config.html", title: "新配额记录",
      reject_reason: "来源配额跳过（developers.weixin.qq.com，上限 4 篇）",
    }, {
      ...l0, id: 8, canonical_url: "https://spam.example.org/blog", title: "命中硬广",
      reject_reason: "标题硬广特征（招生简章）",
    });
    const dom = new JSDOM(renderDigest(data));
    try {
      const { document } = dom.window;
      const quotas = document.querySelector('table[aria-labelledby="audit-quota"]');
      expect(quotas?.querySelectorAll("tbody tr")).toHaveLength(2);
      expect(quotas?.textContent).toContain("来源配额跳过（example.org，上限 2 篇）");
      expect(quotas?.textContent).toContain("来源配额跳过（developers.weixin.qq.com，上限 4 篇）");
      expect(quotas?.textContent).not.toContain("REJECT_L0_SPAM");
      const content = document.querySelector('table[aria-labelledby="audit-rejections"]');
      expect(content?.querySelectorAll("tbody tr")).toHaveLength(2);
      expect(content?.textContent).toContain("标题硬广特征（招生简章）");
      expect(document.querySelector("#tab-audit .tab-count")?.textContent).toBe("6");
      expect(document.querySelector("#tab-audit .tab-note")?.textContent).toBe("拒绝 2 · 配额跳过 2 · 异常 2");
      expect(document.querySelector(".run-kpis")?.textContent).toMatch(/来源配额跳过\s*2/u);
    } finally {
      dom.window.close();
    }
  });

  it("keeps complete error text under a native disclosure and preserves occurrences in separate roles", () => {
    const data = structuredClone(fixture);
    const message = "开头：" + "模型字段的详细校验失败记录，保留换行。\n".repeat(18) + "唯一尾部";
    data.attempts[1].reject_reason = message;
    data.deadLetters[0].error = message;
    data.deadLetters.push({ ...data.deadLetters[0], id: 40, stage: "stage4" });
    const dom = new JSDOM(renderDigest(data));
    try {
      const row = dom.window.document.querySelector('table[aria-labelledby="audit-failures"] tbody tr');
      const expanded = [...row!.querySelectorAll(".audit-detail .audit-text")];
      expect(expanded.map((entry) => entry.textContent)).toEqual([message, message]);
      expect(row?.textContent).toContain("L2 向量处理");
      expect(row?.textContent).toContain("结构化抽取");
      expect(row?.textContent?.split("唯一尾部")).toHaveLength(3);
    } finally {
      dom.window.close();
    }
  });

  it.each([{ duration: 0, max: 1, value: 0 }, { duration: 10, max: 10, value: 10 }])(
    "bounds the stage meter when the run duration is $duration", ({ duration, max, value }) => {
      const run = { ...fixture.run, duration_ms: duration, stage_timings_ms: { stage4: 99 } };
      const dom = new JSDOM(renderDigest({ ...fixture, run }));
      try {
        const meter = dom.window.document.querySelector("meter")!;
        expect(meter.max).toBe(max);
        expect(meter.value).toBe(value);
        expect(meter.parentElement?.textContent).toContain("99 ms");
      } finally {
        dom.window.close();
      }
    },
  );

  it("escapes untrusted data, credential-bearing links and unsupported graph syntax", () => {
    const data = structuredClone(fixture);
    data.topic.name = "</title><script>bad()</script>";
    const tutorial = data.items[0];
    tutorial.source_url = "https://user:password@example.org/";
    tutorial.id = "item$(bad)";
    const blog = data.items[1];
    blog.source_url = "https://example.org/private?access_token=secret";
    const caseStudy = data.items[2];
    if (caseStudy.item_type !== "CASE_STUDY") throw new Error("Expected case-study fixture");
    caseStudy.payload.mermaid_diagram = "flowchart TD\nA[步骤]-->B[结束]\nclick A \"javascript:bad()\"\n<script>bad()</script>";
    const html = renderDigest(data);
    const dom = new JSDOM(html);
    const { document } = dom.window;
    expect(document.querySelectorAll("script")).toHaveLength(0);
    expect(document.querySelectorAll('a[href^="javascript:"], a[href*="password"], a[href*="access_token"]')).toHaveLength(0);
    expect(html).not.toContain("item$(bad)=");
    expect(html).not.toContain("access_token=secret");
    expect(document.querySelector(".workflow .flow-steps")?.textContent).toContain("采样");
    expect(document.querySelector(".workflow pre")?.textContent).toContain("<script>bad()</script>");
    expect(document.querySelector("#audit")?.textContent).toContain("<script>unexpected()</script>");
    dom.window.close();
  });

  it("writes unique Windows-safe filenames for simultaneous reports", async () => {
    const output = await mkdtemp(join(tmpdir(), "kengine-digest-"));
    const data = { ...fixture, topic: { ...fixture.topic, name: "..\\CON:审查/<改动>?*|" } };
    const reports: string[] = [];
    try {
      await Promise.all([writeDigest(output, data), writeDigest(output, data)].map(async (pending) => reports.push(await pending)));
      expect(new Set(reports).size).toBe(2);
      for (const path of reports) {
        expect(dirname(path)).toBe(output);
        expect(basename(path)).toMatch(/^digest-.+-20261207T080524123Z(?:-2)?\.html$/u);
        expect(basename(path)).not.toMatch(/[<>:"/\\|?*]/u);
        expect(await readFile(path, "utf8")).toBe(renderDigest(data));
      }
    } finally {
      await Promise.all(reports.map((path) => unlink(path)));
      await rmdir(output);
    }
  });
});
