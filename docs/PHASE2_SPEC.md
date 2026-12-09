# Kengine Phase 2（本地个人研学与精读工作台 `kengine serve`）—— 开发规格书

**文档版本**：v2.0（基于 Phase 1 实测验收与融合版原型定稿）  
**架构原则**：Local-First（单机运行、零云端强依赖）、向后兼容 Phase 1 全部 CLI 命令与 SQLite 7 张核心表、一条 `kengine serve` 命令拉起本地前后端一体化工作台。

---

## 0. 前置收尾：修复 Phase 1 真实跑批暴露的 3 个工程 Bug（Milestone 0）

在启动 Web 工作台开发前，必须先修掉 Phase 1 真实脏数据报告（`小红书起号与推广` 与 `AI Agent 开发`）中暴露的 3 个具体问题，确保底座彻底干净：

1. **黑名单与单域名上限必须前移至截取 `limit` 之前**
   * **现象**：在小红书跑批中，黑名单域名 `php.cn` 虽被拦截，但仍占掉了 20 个名额中的 11 个，导致有效候选被“饿死”。
   * **修复**：
     * 调整采集管道顺序：`多源搜索原始合并` → `域名黑名单/硬广特征预过滤` → `单域名上限（默认 2 篇）` → `再截取 --limit 数量进入正文抓取`；
     * 在 `HIGH_NOISE_OPS` 路由调用 Bocha 时，Query 自动追加 `-site:php.cn` 等低质聚合站排除词；
     * 给 Jina Reader 熔断器加并发状态锁（确保并发抓取下连续失败达到 2 次即立刻短路其余等待任务，不出现实际跑满 3 次才熔断）。
2. **统一「本轮新增」与「节点累计」统计口径**
   * **现象**：单文件报告顶部 Hero 仅统计 `run_id` 本轮新增（1 篇），下方卡片列表却按 `node_id` 捞出累计（3 篇），导致口径打架。
   * **修复**：在 Repository 与统计层明确拆分 `runItems`（严格按 `run_id`）和 `nodeItems`（按 `node_id` 累计），CLI 报告与后续 Web API 均显式区分两个维度。
3. **英文技术站代码块提取防重影 & 教程步骤清洗**
   * **现象**：部分技术博客高亮组件含隐藏行号/复制 DOM，Readability 提取后出现双倍重复代码；部分教程抽取为了迎合“逐字匹配”，把 `# comment` 代码注释当成操作步骤。
   * **修复**：
     * 在 Readability 提取前清理常见代码块冗余 DOM（`.copy-button`, `.line-numbers`, `[aria-hidden="true"]`, `.sr-only`）；
     * 更新 Stage 4 抽取 Prompt：明确 `actionable_steps[].action` 必须是人类可读的完整操作指令，逐字原文校验只针对 `evidence_quotes[]` 执行。

---

## 1. 产品定位、信息架构与视觉规范（严格对齐定稿原型）

### 1.1 核心产品形态（01 主干 + 03 读中补充 + 02 读后补充）

* **日常主线（01 杂志精读 + 随身书童）**：
  * **「今日刊物」**：暖纸出版物版式，顶部展示路线点亮进度条与一键增量巡检；主体为 1 篇 Cover Essay（含“相比已知新增”高亮条）+ 两栏次条精选；底部一行静默展示本轮采集/过滤/耗时/费用遥测。
  * **「沉浸精读」**：左栏为 `660px` 黄金行宽的**完整一手长文**（直接渲染 `raw_documents.raw_markdown`，绝不用短摘要替代原文），右侧为 Sticky **随身书童**（3 个子页签：`批注追问` / `零 JS SVG 结构图解` / `原文证据`）。
* **读中交互吃透难点（03 补充）**：
  * 长文内部按需嵌入**数据驱动的交互实验微件**（见 3.2 节，绝不强行编造）；
  * 文末附带 1 道**实战场景判断（Comprehension Check）**，以及**核心论断一键入账面板**——勾选确认 `known_claims` 后自动点亮所属知识图谱节点，并完成从“阅读”到“更新引擎去重基线”的闭环。
* **读后连网与跨文综合（02 补充）**：
  * **「路线与图谱」**：左 8 列为暖纸点阵背景的 **L1–L4 可拖拽空间知识图谱**（SVG 贝塞尔连线、支持贴个人便签、坐标持久化，顶部可切至「我的高亮笔记」）；右 4 列为 **多源对比研读台**，支持勾选多篇已入库文章发起横向对比问答，并在回答中附带可点击跳转精读的 `[1] [2]` 出处编号。
* **幕后引擎闭环（克制收敛至顶栏右侧）**：
  * **`+ 投喂剪藏` 弹窗**（一等公民入口，承接公众号、小红书、B 站字幕等围墙花园干货）：支持粘贴正文或链接，通过 SSE 实时展示 `清洗 → L0/L1 防重 → L2 折叠 → L3 裁判 → 抽取` 全流程进度；
  * **`雷达审计` 右侧抽屉**：展示最近跑批 KPI、按层级筛选的「被拒回收站」、一键 **「误杀捞回」**（跳过 L3 强制送入 Stage 4 入刊）与一键 **「永久拉黑域名」**。

### 1.2 视觉 Design Tokens（禁止 AI 套壳模板味）

必须严格遵守以下视觉纪律：**零 Emoji、零浮夸渐变、零重投影、零无意义边框盒子堆砌**。

| Token | 色值 / 规格 | 用途 |
| :--- | :--- | :--- |
| `--paper` | `#FAF9F5` | 全局主画布暖纸底色 |
| `--parchment` | `#F3F1EA` | 辅助区块、交互实验盒、书童聚焦卡片底色 |
| `--surface` | `#FFFFFF` | 独立卡片、输入框、表格容器 |
| `--ink` | `#141311` | 主标题、主按钮、分割强线 |
| `--body` | `#2C2A26` | 精读长文正文（`16.5px / 1.92` 行高） |
| `--muted` | `#6F6C64` | 辅助元数据、时间戳、次级提示 |
| `--hairline` | `#E5E1D6` | `1px` 极细边框与分割线 |
| `--forest` | `#1B5E46`（浅底 `#E9F2EE`） | 主强调色：阅读进度、已点亮节点、新增知识高亮、正确反馈 |
| `--terracotta` | `#B54534`（浅底 `#FDF2F0`） | 警示与拦截色：高危风险、L0/L3 拒因、错误选项 |
| `--highlight` | `#F4E9A8`（下划线 `#C9B146`） | 荧光笔段落高亮 |
| 字体阶梯 | 标题：`Newsreader, "Noto Serif SC", Georgia, serif`<br>正文：`Inter, -apple-system, "PingFang SC", sans-serif`<br>数据/代码：`"JetBrains Mono", Consolas, monospace` | 所有评分、费用、耗时、Token、出处编号强制开启 `font-variant-numeric: tabular-nums` |

---

## 2. 数据库增量迁移设计（向后兼容 Phase 1）

保持 Phase 1 的 7 张表结构与 CLI 行为完全兼容，通过幂等启动迁移脚本（`src/db/migrate-phase2.ts`）执行以下增量扩展：

~~~sql
-- 1. 扩展 curriculum_nodes：支持空间图谱拖拽坐标持久化 + 用户自建个人便签
ALTER TABLE curriculum_nodes ADD COLUMN pos_x REAL;
ALTER TABLE curriculum_nodes ADD COLUMN pos_y REAL;
ALTER TABLE curriculum_nodes ADD COLUMN node_kind TEXT DEFAULT 'CURRICULUM'
  CHECK(node_kind IN ('CURRICULUM', 'NOTE'));

-- 2. 扩展 knowledge_items：支持阅读状态、书童预设批注、嵌入式交互微件、文末检验题
ALTER TABLE knowledge_items ADD COLUMN is_read BOOLEAN DEFAULT 0;
ALTER TABLE knowledge_items ADD COLUMN read_at DATETIME;
ALTER TABLE knowledge_items ADD COLUMN annotations_json TEXT DEFAULT '[]';
ALTER TABLE knowledge_items ADD COLUMN interactive_exhibit_json TEXT;
ALTER TABLE knowledge_items ADD COLUMN quiz_json TEXT;

-- 3. 新增：用户划词高亮与个人笔记表
CREATE TABLE IF NOT EXISTS user_highlights (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES topics(id),
  item_id TEXT NOT NULL REFERENCES knowledge_items(id),
  quote_text TEXT NOT NULL,
  note_text TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 4. 新增：随身书童 & 多源对比研读台对话历史表
CREATE TABLE IF NOT EXISTS study_chats (
  id TEXT PRIMARY KEY,
  scope_type TEXT NOT NULL CHECK(scope_type IN ('COMPANION', 'SYNTHESIS')),
  topic_id TEXT NOT NULL REFERENCES topics(id),
  item_id TEXT,                             -- COMPANION 模式关联单篇文章 ID
  source_item_ids_json TEXT DEFAULT '[]',   -- SYNTHESIS 模式勾选的多篇文章 ID
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  citations_json TEXT DEFAULT '[]',         -- [{ index: 1, itemId: '...', title: '...' }]
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
~~~

> **坐标冷启动回退规则**：若旧节点的 `pos_x / pos_y` 为 `NULL`，后端在 `GET /api/topics/:id/map` 时按 `stage`（L1→L4 从左到右分列、`order_index` 从上到下排布）自动计算默认无重叠坐标并回填。

---

## 3. 嵌入式互动微件与阅读增强的通用化 Schema（03 补充落地）

在通用跨领域引擎中，不能为每篇文章硬编码 JS 交互组件。Stage 4 结构化抽取增加 3 个轻量可选字段（通过 Zod 严格校验，**若原文不适合则允许为 `null`，绝不强行编造**）：

### 3.1 `annotations_json`（随身书童预置 2～3 个高亮拆解）
~~~ts
interface ReaderAnnotation {
  id: string;
  quote: string;      // 必须能在 raw_markdown 中精准定位匹配的原文片段
  title: string;      // 简短拆解标题
  explain: string;    // 结合工程/业务上下文的通俗解释
  action: string;     // 一句话可落地建议
}
~~~

### 3.2 `interactive_exhibit_json`（3 种确定性通用交互模板）
前端只实现 3 个通用数据驱动微件，可覆盖所有技术、运营与创意领域：
~~~ts
type InteractiveExhibit =
  | {
      kind: 'comparison_toggle';   // 双视角/前后对照切换器（如：文本裁判 vs 执行断言）
      eyebrow: string;
      title: string;
      modes: Array<{
        id: string;
        label: string;
        snippet: string;           // 代码/日志/话术对照块
        verdict: string;           // 切换后的判定结论
        tone: 'neutral' | 'good' | 'risk';
      }>;
    }
  | {
      kind: 'checklist_simulator'; // 发前/上线自检模拟器（如：小红书风控自检、发版核对）
      eyebrow: string;
      title: string;
      checks: Array<{
        id: string;
        label: string;
        riskHint: string;          // 未勾选时的风险说明
        defaultChecked: boolean;
      }>;
      passMessage: string;
    }
  | {
      kind: 'metric_breakdown';    // 量化对照实验条（如：改前 vs 改后 CTR / pass^3 对比）
      eyebrow: string;
      title: string;
      rows: Array<{
        metric: string;
        beforeLabel: string;
        afterLabel: string;
        beforePct: number;         // 0-100 用于比例条渲染
        afterPct: number;
      }>;
      takeaway: string;
    };
~~~

### 3.3 `quiz_json`（文末 1 题实战场景检验）
~~~ts
interface ComprehensionQuiz {
  prompt: string;
  options: Array<{ id: 'A' | 'B' | 'C'; text: string; feedback: string }>;
  correctId: 'A' | 'B' | 'C';
}
~~~

---

## 4. 本地后端服务架构（`kengine serve`）与 API 契约

使用轻量、原生 TypeScript 友好的 **Hono**（`hono` + `@hono/node-server`）作为薄 API 层，直接调用现有 `src/` 核心管道与 SQLite Repository，**严禁重复拷贝业务逻辑**。

### 4.1 CLI 启动入口
* 新增命令：`kengine serve [--port 3456] [--host 127.0.0.1] [--no-open]`
* 生产模式：自动托管 `web/dist` 构建产物，非 `/api/*` 路由回退至 `index.html`；启动成功后输出访问地址并按需自动打开浏览器。
* 开发模式：支持 `npm run dev:web`（Vite 代理 `/api` 至本地 Hono 端口）与 `npm run dev:server` 并行热重载。

### 4.2 REST 与 SSE 接口契约

| 分类 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **主题与路线** | `GET /api/topics` | 获取所有主题列表及各主题节点完成率 |
| | `POST /api/topics` | 创建新主题并触发 Stage 0 路线锚定生成 |
| | `GET /api/topics/:topicId/issue` | 获取「今日刊物」聚合数据（按推荐度/入库时间排序的完整刊物列表、进度统计、最近一次 `pipeline_runs` 遥测摘要） |
| | `GET /api/topics/:topicId/map` | 获取空间图谱节点（含自动回填的 `pos_x, pos_y`）、边列表（由 `prerequisite_ids` 派生）、关联文章索引 |
| | `PATCH /api/nodes/:nodeId` | 更新节点状态（`mastered / active / locked`）、拖拽坐标（`pos_x, pos_y`）或便签文案 |
| | `POST /api/topics/:topicId/notes` | 在知识图谱上新增一张个人便签节点（`node_kind = 'NOTE'`） |
| | `DELETE /api/nodes/:nodeId` | 仅允许删除用户自建 `NOTE` 便签节点 |
| **精读与闭环** | `GET /api/items/:itemId` | 获取完整精读载荷：关联 `raw_documents.raw_markdown`（一手原文）、`payload_json`、`scores_json`、`evidence_quotes`、`annotations`、`interactive_exhibit`、`quiz`、以及该卡片关联的待确认/已确认 `known_claims` |
| | `PATCH /api/items/:itemId/rating` | 更新人工评价（`useful / meh / trash`），可选顺带将来源域名加入黑名单 |
| | `POST /api/items/:itemId/commit-claims` | **核心闭环接口**：接收用户勾选（及可选编辑）后的 `claims[]`，批量确认写入 `known_claims`（`confirmed_by_user = 1`），标记文章 `is_read = 1`，并自动将所属节点标记为 `mastered` |
| **书童与多源对比** | `GET /api/items/:itemId/companion/history` | 获取当前文章的随身书童历史对话 |
| | `POST /api/items/:itemId/companion/chat` | 基于当前文章 `raw_markdown` + `evidence_quotes`（+ 可选聚焦高亮句）调用模型回答，持久化至 `study_chats` |
| | `GET /api/topics/:topicId/synthesis/history` | 获取多源对比研读台历史对话 |
| | `POST /api/topics/:topicId/synthesis/chat` | 传入 `itemIds[]` 与问题，聚合所选文章的 `payload + evidence_quotes + claims` 作为上下文，强制模型在回答中输出 `[1][2]` 引用标记并返回 `citations[]` 映射表 |
| | `GET/POST/DELETE /api/highlights` | 读写用户的划词高亮与笔记（按 `topicId` 查询） |
| **采集与剪藏（SSE）** | `POST /api/topics/:topicId/radar/stream` | 触发增量或全量雷达扫描（参数：`nodeId`, `limit`, `incremental`, `adapters?`），以 **Server-Sent Events** 实时推送 `stage`、`progress`、`cost_cny` 与最终结果摘要 |
| | `POST /api/topics/:topicId/clip/stream` | 手动投喂剪藏（参数：`nodeId`, `title?`, `url?`, `content?`），走同一条清洗/去重/L3/抽取管道并 SSE 推送结果；命中 L0/L1/L3 拦截时明确返回层级与拒因 |
| **审计与捞回** | `GET /api/topics/:topicId/runs` | 获取历史跑批记录列表（`pipeline_runs`） |
| | `GET /api/runs/:runId/audit` | 获取单次跑批完整遥测 KPI、阶段耗时、模型账单、`raw_documents` 被拒记录与系统异常 |
| | `POST /api/audit/:rawDocId/rescue` | **误杀捞回**：读取 `raw_documents.raw_markdown`，跳过 L3 分数门槛强制运行 Stage 4 抽取，生成新 `knowledge_items` 入刊并更新状态 |
| | `POST /api/blacklist` | 将指定域名写入本地 `domain_blacklist.json` 并立即生效 |

---

## 5. 前端工程结构（`web/` 目录）

在项目根目录新增独立 `web/` 子工程（React 18 + TypeScript + Vite + Tailwind CSS），构建产物输出至 `web/dist/` 由 `kengine serve` 直接托管：

~~~text
web/
├── index.html                   # 加载字体与暖纸底色配置
├── vite.config.ts               # 开发态 /api 代理至 localhost:3456
├── tailwind.config.ts           # 精确配置第 1.2 节全部 Design Tokens
└── src/
    ├── main.tsx
    ├── App.tsx                  # 极简顶栏 + 3 主视图切换 + 全局 ClipModal / AuditDrawer
    ├── api/
    │   ├── client.ts            # 类型安全 REST 封装
    │   └── sse.ts               # ReadableStream SSE 客户端（支持 POST 流式进度）
    ├── types/
    │   └── api.ts               # 与后端对齐的严格 TS 类型定义
    ├── components/
    │   ├── TopBar.tsx           # 领域下拉 + 今日刊物/沉浸精读/路线与图谱 + 投喂/审计按钮
    │   ├── MarkdownReader.tsx   # marked + DOMPurify 安全渲染 + 段落高亮注入 + 划词收藏浮条
    │   ├── InteractiveExhibit.tsx # 渲染 comparison_toggle / checklist_simulator / metric_breakdown
    │   ├── FlowDiagramSvg.tsx   # 复用/移植零 JS SVG 流程图与四维雷达图渲染器
    │   ├── CompanionPanel.tsx   # 右栏随身书童（批注追问 / 结构图解 / 原文证据）
    │   ├── SpatialMapCanvas.tsx # 可拖拽暖纸点阵图谱 + SVG 贝塞尔连线 + 坐标防抖持久化
    │   ├── SynthesisPanel.tsx   # 多源勾选对比台 + [1][2] 出处点击跳转精读
    │   ├── ClipModal.tsx        # 围墙花园剪藏投喂弹窗 + SSE 实时漏斗状态条
    │   └── AuditDrawer.tsx      # 雷达遥测 + 分层过滤被拒回收站 + 误杀捞回 + 域名拉黑
    └── views/
        ├── IssueView.tsx        # 01 今日刊物视图
        ├── ReaderView.tsx       # 01+03 双栏沉浸精读视图
        └── MapSynthesisView.tsx # 02 路线图谱与多源研读视图
~~~

### 关键前端工程细节要求
1. **长文安全渲染与高亮联动**：`MarkdownReader` 必须使用 `DOMPurify` 清洗渲染后的 HTML 防止 XSS；对 `annotations` 里的 `quote` 做安全的文本节点匹配包裹高亮标记，点击后同步激活右侧 `CompanionPanel`；同时监听 `window.getSelection()`，选中任意正文句子时弹出轻巧浮条「收入高亮」或「问书童」。
2. **拖拽防抖持久化**：`SpatialMapCanvas` 拖拽节点时直接操作局部状态/DOM 保证 60fps 流畅度，松手（`mouseup` / `touchend`）后再发一次 `PATCH /api/nodes/:nodeId` 持久化 `pos_x, pos_y`；同时兼容鼠标与触控事件。
3. **优雅的空状态与单点容错**：新建空主题尚未跑过雷达时，「今日刊物」提供一键「运行首次雷达扫描」与「粘贴第一篇剪藏」引导；任意后端 API 异常统一通过底部轻提示（Toast）反馈，**严禁使用浏览器原生 `alert()` / `confirm()`**。

---

## 6. 分阶段开发与验收里程碑

每完成一个里程碑，必须执行 `npm run typecheck`、`npm test` 及前端构建校验，确保零类型错误后再进入下一阶段：

* **Milestone 0：Phase 1 底座收尾修复**
  * 修复黑名单前置过滤 + 单域名上限顺序 + Jina 并发熔断锁；统一 `run_id` / `node_id` 统计口径；修复代码块 DOM 清理与教程步骤 Prompt；补全对应 `vitest` 单测。
* **Milestone 1：数据库增量迁移 + `kengine serve` 后端 API 与 SSE**
  * 完成 `migrate-phase2.ts`；扩展 Stage 4 抽取（可选 `annotations` / `interactive_exhibit` / `quiz`）；实现全部 Hono REST + SSE 接口（含 `rescue` 误杀捞回与 `commit-claims` 闭环）；补充 API 集成测试。
* **Milestone 2：React 前端骨架 + 「今日刊物」+ 「沉浸精读（含书童与交互微件）」**
  * 搭建 `web/` 工程与严格暖纸 Design Tokens；跑通 `IssueView`、`ReaderView`、`MarkdownReader`、`InteractiveExhibit`、`CompanionPanel` 与文末 `commit-claims` 闭环。
* **Milestone 3：「路线与图谱」+ 「多源对比台」+ 「投喂剪藏」+ 「雷达审计抽屉」**
  * 完成 `SpatialMapCanvas`（拖拽持久化 + 贴便签 + 高亮列表）、`SynthesisPanel`（多源 `[1][2]` 溯源跳转）、`ClipModal`（SSE 进度）、`AuditDrawer`（误杀捞回 + 域名拉黑）；打通 `npm run build` 全量打包与 `kengine serve` 一键启动端到端验收。

---

## 7. 直接发给 Grok Build / Codex 的执行提示词

把本文件保存至项目根目录 `PHASE2_SPEC.md` 后，直接复制下方提示词发给 Grok Build 或 Codex：

~~~markdown
# 开发指令：基于 `PHASE2_SPEC.md` 实现 Kengine Phase 2 本地 Web 工作台（`kengine serve`）

请先完整阅读项目根目录下的 `./PHASE2_SPEC.md`，并先扫描现有 `src/` 目录结构、SQLite Repository、Stage 1–4 管道与现有测试，不要凭猜测修改代码。

## 核心目标与约束
1. **严格向后兼容**：不得破坏现有 CLI 命令（`init / run / clip / feedback`）与既有 SQLite 数据。数据库变更全部通过幂等增量迁移脚本实现。
2. **先修底座再盖楼**：严格按照 `PHASE2_SPEC.md` 的 **Milestone 0 → Milestone 1 → Milestone 2 → Milestone 3** 顺序推进。每完成一个 Milestone 必须运行 `npm run typecheck` 和 `npm test` 验证通过后再进入下一阶段。
3. **死守出版物视觉美学（非常重要）**：
   * 本产品以 **Stripe Press × Readwise Reader 暖纸杂志精读** 为主视觉，融合嵌入式数据驱动微件与暖纸化空间知识图谱。
   * 严格使用 `PHASE2_SPEC.md` 第 1.2 节的 Design Tokens（`#FAF9F5` / `#F3F1EA` / `#141311` / `#1B5E46` / `#B54534`），**严禁在 UI 中使用任何 Emoji、浮夸渐变、厚重阴影或 `alert()`/`confirm()`**。
   * 精读页必须展示关联的**完整一手原文（`raw_documents.raw_markdown`）**，并用 `DOMPurify` 做安全清洗；不得只用简短摘要敷衍替代长文阅读。
4. **全真实实现，禁止 Mock 占位**：
   * `POST /api/topics/:topicId/radar/stream` 与 `/clip/stream` 必须真实复用现有管道并走 SSE 流式推送阶段进度；
   * `POST /api/audit/:rawDocId/rescue` 必须真实读取原文跳过 L3 走 Stage 4 抽取落库；
   * `POST /api/items/:itemId/commit-claims` 必须真实写入 `known_claims` 并点亮对应 `curriculum_nodes` 节点；
   * 空间图谱拖拽坐标必须持久化回 SQLite，多源对比台必须真实基于所选文章生成带 `[1][2]` 可点击溯源跳转的回答。

现在请先读取 `./PHASE2_SPEC.md` 与现有代码库，简要输出 **Milestone 0 的改动文件清单与技术方案**，确认无误后直接开始执行 **Milestone 0**。
~~~