# 跨领域个人知识发现与提纯引擎（Headless MVP）—— 需求与架构验证文档

**文档版本**：v0.1-Alpha（引擎验证阶段）

**核心定位**：无重型前端 UI 的本地 CLI / 自动化数据管道，用于验证“跨领域学习路线生成、多源低噪检索、三级认知去重、多态结构化抽取”在真实脏数据环境下的可行性与单位经济性。

**验证周期**：5 个工作日（碎片时间落地）

**技术约束**：Local-First（纯本地运行，零公司敏感数据依赖），单机 SQLite 存储，纯静态 HTML / Markdown 作为人工盲测验收产物。

---

## 1. 验证目标、范围边界与 Go/No-Go 门禁

引擎验证阶段不追求代码优雅或界面美观，只回答一个生死问题：**这套管道能否在不依赖人工挑拣的前提下，持续吐出“让你真正愿意读、能学到新东西、且成本可控”的结构化知识？**

### 1.1 本期范围与明确不做（Non-Goals）

| 本期必须落地（In Scope）                      | 本期明确不做（Out of Scope）                  |
| --------------------------------------------- | --------------------------------------------- |
| 单主题 4 阶学习路线生成与基准锚定             | 交互式前端 Web 应用、登录鉴权、多租户         |
| 面向“开放技术”与“高噪非标”双领域的搜索抓取    | 针对小红书/公众号的高对抗自动化逆向爬虫       |
| 抓取端前沿推进 + 入库端四层过滤/去重漏斗      | 复杂的定时任务调度平台（本期用手动 CLI 触发） |
| 严格 JSON Schema 驱动的三类知识抽取与自愈校验 | FSRS 间隔重复算法与费曼语音/多轮对话考官      |
| 单文件本地 HTML 验收报告（含“被拒日志”审计）  | 云端部署与商业化支付系统                      |

### 1.2 核心验收指标（Go / No-Go 门禁）

只有当双对照测试集（**对照组：`AI Agent 开发**` + **高压组：`小红书起号与推广`或`AI 短视频工作流\*\*`）同时通过以下 5 项指标，才允许进入正式产品原型设计阶段：

| 指标维度                        | 量化定义                                                            | 通过标准（Pass Gate）                         |
| ------------------------------- | ------------------------------------------------------------------- | --------------------------------------------- |
| **1. 最终信噪比（SNR）**        | 人工盲审最终保留条目，标记为“有增量价值/愿精读”的比例               | 对照组 $\ge 75\%$；高压组 $\ge 60\%$          |
| **2. 误杀率（False Negative）** | 抽检被漏斗拦截的“回收站日志”，本应保留却被误杀的优质内容占比        | $\le 15\%$                                    |
| **3. 跨轮次防重率**             | 同一主题换相近问法连续跑 2 轮，第 2 轮出现重复搬运/换壳水文的比例   | $\le 10\%$                                    |
| **4. Schema 一次合规率**        | LLM 抽取输出通过严格 Schema 校验（含证据溯源字段）的比例            | $\ge 95\%$（含最多 1 次自动修复重试）         |
| **5. 单位成本与耗时**           | 单主题跑完一轮（拉取 20 篇原始源 → 提纯 5~8 篇）的总 API 费用与耗时 | 成本 $\le ¥1.0$ / 轮；端到端耗时 $\le 120$ 秒 |

---

## 2. 核心业务场景与对抗性边界设计

真实的互联网数据极其肮脏。本引擎必须从设计第一天就直面以下 **6 类高频真实场景与对抗性陷阱**：

### 场景 1：冷启动——从“模糊兴趣”到“可信学习路线”

- **用户动作**：输入一个宽泛兴趣词（如 `AI 短视频`），以及自身前置背景（如 `9年开发背景，熟悉基础 Prompt，零剪辑经验`）。
- **核心挑战**：裸问大模型生成的路线容易“假大空”或停留在 2024 年旧工具链。
- **系统行为**：

1. 先触发外部搜索抓取该领域近 12 个月的高赞路线/实操复盘作为**事实锚点（Ground Truth）**；
2. 将知识强制映射到标准的 **L1（认知破冰）→ L2（最小闭环）→ L3（变量调优）→ L4（体系复利）** 四阶 DAG 结构；
3. 每个节点必须附带**可验证交付物（Deliverable）**和**检索种子词（Query Seeds）**，严禁出现“了解 XX 原理”这类不可验收节点；
4. 结合用户背景自动标记可能已掌握的 L1 节点，允许用户在 CLI/配置文件中勾选跳过。

### 场景 2：精准深挖——针对特定节点穿透“新手水文墙”

- **用户动作**：选定 L3 节点（例如小红书的 `封面点击率(CTR)与前3秒留存优化`，或 AI 开发的 `Hybrid RAG 与 RRF 重排评测`）触发单次扫描。
- **核心挑战**：常规搜索前 20 条里 70% 是“保姆级入门”“一文看懂”，且充斥卖课引流贴。
- **系统行为**：
- 自动构造**进阶检索矩阵**（组合：核心机制词 + 实操信号词如 `复盘/压测/数据/避坑/benchmark` + 负面排除词 `-培训 -训练营 -零基础 -加微` + 时间窗过滤）；
- 抓取正文后先过 **L0 反水文启发式规则**，再进入去重与深度裁判，确保吐出的不是入门科普。

### 场景 3：多轮增量巡检——防搬运、防洗稿、防“车轱辘话”

- **用户动作**：间隔一周，对同一节点再次触发扫描；或切换了相近关键词重新搜索。
- **核心挑战**：

1. 同一篇知乎/掘金文章被 CSDN、简书、个人博客转载 10 遍（URL 不同，正文 95% 相同）；
2. 两个完全不同的博主写了同一套基础观点（字面不同，语义高度重合）；
3. 某篇新文章写得很长很专业，但核心知识点你上周已经在另一篇里学过了（**零认知增量**）。

- **系统行为**：通过 **L1（规范化 URL + SimHash）→ L2（本地向量相似度折叠）→ L3（对照节点“已知论断账本 `known_claims`”计算认知增量 Delta）** 三层漏斗精准拦截，并在保留卡片顶部明确标注：**“相比你已知的，这篇新在哪”**。

### 场景 4：围墙花园兜底——人工剪藏无缝合流

- **用户动作**：平时在手机刷到一篇优质公众号文章、小红书干货长图/文字、或 B 站深度视频链接，执行 CLI 命令 `ingest --topic xhs --file ./clip.txt`（或直接传入 URL / 粘贴文本）。
- **核心挑战**：国内运营和短视频的顶级干货大量存在于反爬严密的封闭 App 内，不能因爬不到就放弃这部分高质量数据源。
- **系统行为**：跳过网络搜索层，直接进入**正文清洗 → 三级去重 → 自动归类挂靠到对应技能树节点 → 结构化抽取**的同一条下游管道，并同步反哺更新该节点的 `known_claims`。

### 场景 5：对抗性污染防御（中文互联网特有脏数据）

系统必须显式处理以下 5 种“伪干货”污染源：

| 污染类型            | 典型特征                                                                       | 引擎防御机制                                                                                    |
| ------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| **卖课/引流软文**   | 开头制造焦虑，中间空谈大词，结尾引导“回复 666 / 加微领 SOP / 报名训练营”       | L0 关键词密度惩罚 + LLM 抽取强制要求提供 `evidence_quotes`（无具体步骤/数据直接判低分丢弃）     |
| **过时技术僵尸文**  | 2022–2024 年的旧版框架用法（如废弃 API、已淘汰模型参数），被 SEO 顶在前排      | 检索层强制附带时效窗口；正文解析提取发布日期，对 AI/平台规则类内容实施**时效衰减扣分**          |
| **纯工具商软广**    | 标题写“深度评测 5 款 AI 视频工具”，实则通篇吹捧自家某一款产品                  | 评分裁判加入“独立客观性”维度，检测单一产品高频软推且无缺点/竞品横向量化对比者降权               |
| **AI 批量生成水文** | 结构极其工整（总-分-总、“综上所述”），但全篇无具体参数、无真实踩坑细节、无反例 | 要求裁判打分时重点考核“第一手实操痕迹（Specificity）”——有无具体报错、耗时、真实数据、反常识教训 |
| **采集故障/反爬页** | 返回 403、Cloudflare 盾、登录墙、正文长度 `< 300` 字的残缺页面                 | 采集层状态机识别，支持降级切换 Reader 服务，仍失败则记录 `FETCH_FAILED` 而不喂给 LLM 浪费 Token |

### 场景 6：人类反馈闭环——让引擎“越跑越懂你”

- **用户动作**：在每次跑完生成的静态 HTML 报告里，看到某篇内容觉得“不错已学会”或“这是垃圾别再推这类源”。
- **系统行为**：
- **标记已掌握**：该条目的核心论断自动合并写入对应节点的 `known_claims`，下一轮扫描自动提高门槛，不再推送同类基础内容；
- **标记垃圾源**：一键将该域名加入本地 `domain_blacklist.json`（如特定采集站），后续 L0 层直接毫秒级拦截。

---

## 3. 端到端系统管道架构（6 阶段数据流）

核心工程设计原则：**确定性代码做粗筛（便宜、极速） → 轻量模型做路由与抽取 → 强推理模型只花在“路线锚定”和“认知增量裁判”两个刀刃上。**

```text
[CLI 输入: topic / node / manual_clip]
                  │
                  ▼
┌──────────────────────────────────────────────────────────┐
│ Stage 0: 路线生成与锚定器 (Curriculum Grounder)           │
│ 仅首次或手动升级触发：外部检索基准 → 生成 L1-L4 技能树 DAG │
└──────────────────────────────────────────────────────────┘
                  │  读取当前活跃节点 + 历史 Search Frontier
                  ▼
┌──────────────────────────────────────────────────────────┐
│ Stage 1: 自适应检索规划器 (Query Planner)                 │
│ 针对不同类型(教程/博客/案例)生成差异化 Query + 排除词 + 时间窗│
└──────────────────────────────────────────────────────────┘
                  │  并发调用多源适配器
                  ▼
┌──────────────────────────────────────────────────────────┐
│ Stage 2: 多源采集与正文清洗层 (Acquisition & Parser)      │
│ Search API (Tavily/Exa/博查) + GitHub/RSS + 正文提取降级链 │
└──────────────────────────────────────────────────────────┘
                  │  输出标准化 RawDocument[]
                  ▼
┌──────────────────────────────────────────────────────────┐
│ Stage 3: 四层过滤与去重漏斗 (Dedup & Anti-Spam Funnel)    │
│ L0 启发式黑名单/长度/广告词 ─▶ L1 URL规范化 + SimHash     │
│ ─▶ L2 本地向量余弦折叠 ─▶ L3 认知增量裁判 (vs known_claims) │
└──────────────────────────────────────────────────────────┘
                  │  仅放行高增量文档 (同时记录全部被拒原因)
                  ▼
┌──────────────────────────────────────────────────────────┐
│ Stage 4: 多态路由与结构化抽取 (Router & Schema Extractor) │
│ 分类(TUTORIAL/BLOG/CASE_STUDY) → 强 JSON 校验 + 自动修复  │
└──────────────────────────────────────────────────────────┘
                  │  写入 SQLite (本地唯一事实源)
                  ▼
┌──────────────────────────────────────────────────────────┐
│ Stage 5: 验收报告与遥测导出 (Digest & Audit Exporter)     │
│ 生成单文件 digest.html (多态卡片 + 被拒回收站 + 成本耗时钟)│
└──────────────────────────────────────────────────────────┘

```

---

### 各阶段详细规格说明

#### Stage 0：路线生成与基准锚定（Curriculum Grounder）

- **输入**：`topic_name`、`user_profile`（已有技术背景/目标）。
- **执行逻辑**：

1. 发起 2 ～ 3 次基准检索（英文技术锚定 roadmap / official docs / awesome list；中文实操锚定近 1 年系统复盘）；
2. 生成 8 ～ 14 个技能树节点，分布在 L1 ～ L4，包含依赖关系 `prerequisite_ids`、验收标准 `deliverable`、以及每个节点专属的 `search_hints`；
3. 落库后以 YAML/JSON 暴露给用户，支持手动增删或标记 `status = mastered`。

#### Stage 1：自适应检索规划器（Query Planner）

- 不允许把 topic 原词直接扔给搜索引擎。系统必须按“三类知识诉求”生成 **3 组意图隔离的查询词**（每轮默认 4 ～ 6 条 Query）：
- **教程向（Tutorial Intent）**：侧重系统框架、最佳实践、完整指南；
- **观点/深度博客向（Blog Intent）**：侧重原理拆解、架构权衡、benchmark、踩坑实录；
- **实战案例向（Case Study Intent）**：侧重具体项目、增长复盘、数据前后对比、开源实现（技术类附带 GitHub 检索）。

- **前沿推进机制（Search Frontier）**：持久化记录每次执行的 `query_hash`、`executed_at`、`result_count`。同一节点下次扫描时，强制切换未探索的子角度或追加 `after:last_run_date` 时间窗，杜绝原地打转。

#### Stage 2：多源采集与正文清洗层（Acquisition & Parser）

- **插件化 Adapter 接口**：统一输出 `RawCandidate { url, title, snippet, published_at, source_adapter }`。
- `BochaAdapter` / `SerperAdapter`：主攻中文互联网（小红书衍生复盘、知乎、掘金、少数派、人人都是产品经理）；
- `TavilyAdapter` / `ExaAdapter`：主攻英文高质量技术源与 AI 前沿博客；
- `GitHubAdapter`：拉取高增速可借鉴仓库的 `README.md` 与 `stars/updated_at`（专门补齐技术类 `CASE_STUDY`）；
- `ManualClipAdapter`：读取本地粘贴的文本/Markdown 文件，直接跳过抓取。

- **正文抓取降级链（Graceful Fallback）**：

1. 若 Search API 已返回完整清洗正文（如 Tavily raw_content / Exa text），直接复用（0 额外耗时）；
2. 否则先用本地 `fetch + Mozilla Readability` 极速提取；
3. 若遇 SPA 空壳页或轻度反爬，降级调用 `Jina Reader API (r.jina.ai)` 获取干净 Markdown；
4. 依然失败或字数 `< 300` 字，标记 `FETCH_FAILED` 记录日志并跳过，**绝不阻塞主管道**。

#### Stage 3：四层过滤与去重漏斗（核心壁垒）

| 层级                | 执行机制                         | 判定规则与动作                                                                                                                                         | 成本 |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| **L0 启发式粗筛**   | 纯代码规则                       | 命中域名黑名单（采集站/文库/下载站）、有效正文 `< 300` 字、硬广引导词（“扫码领资料/训练营”）占比超标 → 直接拦截，记录 `REJECT_L0_SPAM`                 | 0    |
| **L1 物理防重**     | URL 规范化 + 64-bit SimHash      | 去除 `utm_*`/`spm` 等追踪参数查重；计算正文 SimHash，海明距离 $\le 3$ 判定为搬运转载 → 直接拦截，记录 `REJECT_L1_DUPLICATE`                            | 0    |
| **L2 语义折叠**     | 本地/轻量 Embedding + 余弦相似度 | 对“标题 + 前 1000 字核心段”生成向量，检索同主题历史库。相似度 $\ge 0.86$ → 判定为同质洗稿，不推送新卡片，仅将 URL 折叠追加至旧条目的 `related_urls` 中 | 极低 |
| **L3 认知增量裁判** | LLM-as-a-Judge（核心）           | 读取当前节点的 **`known_claims` 账本**（控制在 30 条原子论断以内，极省 Token），让裁判评估新文档的 4 个维度：<br>                                      |

<br>1. `specificity`（实操细节/数据密度，0–10）<br>

<br>2. `novelty`（相对 `known_claims` 的认知增量，0–10）<br>

<br>3. `timeliness`（时效有效性，0–10）<br>

<br>4. `anti_ad`（独立客观无卖课软广度，0–10）<br>

<br>加权总分 $< 7.0$ 或 `novelty < 6.0` → 拦截并落盘 `reject_reason` | 中（仅处理幸存的少数文章） |

> **关键设计：原子论断账本（Claim Ledger）**
> 绝不能把历史 50 篇全文塞进上下文做增量比对。系统为每个技能树节点维护一张精炼的 `known_claims` 表，每条是一句高密度陈述（例如：_“RRF 融合公式 $1/(k+rank)$ 中 $k=60$ 是工业界常用默认值，能平滑不同检索源的分数分布差异”_）。L3 裁判只需读取这 20 ～ 30 句话，就能以极低 Token 成本精准判断新文章到底有没有“新干货”。

#### Stage 4：多态路由与结构化抽取（Schema-Driven Extraction）

通过 L3 的高价值文档，进入严格 JSON Schema 抽取（使用 Structured Outputs / Zod 校验）：

1. **强制三选一分类**：`TUTORIAL`（进阶教程）、`BLOG`（深度观点/评测）、`CASE_STUDY`（可复现实战案例）；
2. **强制证据锚定（Anti-Hallucination）**：任何宣称的“量化指标”或“核心方法”，必须附带原文逐字摘录 `evidence_quotes[]`，杜绝大模型自己脑补案例数据；
3. **自动降级机制**：如果一篇文档被归为 `CASE_STUDY`，但无法抽出至少 3 个可执行步骤或任何真实效果/结果描述，校验器自动将其降级为 `BLOG` 或触发重评；
4. **校验失败自愈**：若 JSON 解析或 Zod 校验报错，将具体错误信息回传模型进行最多 **1 次**自愈重试；仍失败则存入 `dead_letter` 表供人工排查。

#### Stage 5：单文件验收报告与遥测看板（Digest Exporter）

每次跑完 CLI，在 `./output/` 自动生成一份不依赖任何后端服务的自包含 HTML 报告 `digest-{topic}-{timestamp}.html`，包含 4 个 Tab：

1. **多态知识卡片流**：严格按 `TUTORIAL`（步骤清单+验收项）、`BLOG`（四维雷达分+认知增量高亮）、`CASE_STUDY`（工具标签+Mermaid 流程图+复现步骤）渲染，提前直观验证展示形态；
2. **被拒回收站（Audit Log）**：列出本轮在 L0/L1/L2/L3 被拦截的每一篇文档标题、链接、拦截层级及 LLM 给出的具体拒因——**这是调优搜索引擎信噪比最值钱的面板**；
3. **认知账本变更预览**：展示本轮新提炼出的候选 `known_claims`，供用户决定是否采纳写入正式账本；
4. **成本与耗时遥测**：精确展示本轮 Search API 调用次数、各模型 Input/Output Token 消耗、折合人民币费用、以及每个阶段的耗时占比。

---

## 4. 核心数据模型与接口契约

### 4.1 SQLite 核心表结构（7 张表支撑完整状态机）

```sql
-- 1. 兴趣领域表
CREATE TABLE topics (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain_type TEXT CHECK(domain_type IN ('OPEN_TECH', 'HIGH_NOISE_OPS', 'CREATIVE_WORKFLOW')),
  user_background TEXT,               -- 用户已有基础描述
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. 4阶技能树节点表
CREATE TABLE curriculum_nodes (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES topics(id),
  stage TEXT CHECK(stage IN ('L1', 'L2', 'L3', 'L4')),
  title TEXT NOT NULL,
  deliverable TEXT NOT NULL,          -- 可验证交付物
  prerequisite_ids TEXT DEFAULT '[]', -- JSON array
  search_hints TEXT DEFAULT '[]',     -- JSON array of seed keywords
  status TEXT DEFAULT 'active' CHECK(status IN ('locked', 'active', 'mastered')),
  order_index INTEGER NOT NULL
);

-- 3. 原子认知账本（L3 认知增量去重核心）
CREATE TABLE known_claims (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES curriculum_nodes(id),
  claim_text TEXT NOT NULL,           -- 高密度原子知识点陈述
  source_item_id TEXT,                -- 来源条目
  confirmed_by_user BOOLEAN DEFAULT 0,-- 0=候选, 1=用户确认已掌握
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 4. 原始抓取与漏斗审计表（含所有被拒记录，防止重复抓取）
CREATE TABLE raw_documents (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  canonical_url TEXT UNIQUE NOT NULL,
  simhash TEXT,                       -- 64-bit hex
  title TEXT,
  source_adapter TEXT,
  published_at TEXT,
  raw_markdown TEXT,
  funnel_status TEXT CHECK(funnel_status IN (
    'PASSED', 'FETCH_FAILED', 'REJECT_L0_SPAM',
    'REJECT_L1_DUPLICATE', 'REJECT_L2_SIMILAR', 'REJECT_L3_LOW_DELTA'
  )),
  reject_reason TEXT,                 -- 具体拒因，用于人工审计误杀率
  folded_into_item_id TEXT,           -- L2 折叠目标 ID
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 5. 结构化多态知识成品表
CREATE TABLE knowledge_items (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  raw_doc_id TEXT NOT NULL REFERENCES raw_documents(id),
  item_type TEXT CHECK(item_type IN ('TUTORIAL', 'BLOG', 'CASE_STUDY')),
  title TEXT NOT NULL,
  source_url TEXT NOT NULL,
  related_urls TEXT DEFAULT '[]',     -- 被 L2 折叠进来的同质链接
  scores_json TEXT NOT NULL,          -- { specificity, novelty, timeliness, anti_ad, total }
  knowledge_delta TEXT NOT NULL,      -- 一句话高亮：相比已知，这篇新在哪
  payload_json TEXT NOT NULL,         -- 严格符合对应 item_type 的多态 JSON
  user_rating TEXT CHECK(user_rating IN ('unrated', 'useful', 'meh', 'trash')) DEFAULT 'unrated',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 6. 检索前沿推进记录表
CREATE TABLE search_frontiers (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  query_text TEXT NOT NULL,
  intent_type TEXT CHECK(intent_type IN ('TUTORIAL', 'BLOG', 'CASE_STUDY')),
  adapter_name TEXT NOT NULL,
  results_fetched INTEGER DEFAULT 0,
  results_passed INTEGER DEFAULT 0,
  executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 7. 运行遥测与成本账单表
CREATE TABLE pipeline_runs (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL,
  node_id TEXT,
  total_fetched INTEGER,
  total_passed INTEGER,
  search_api_calls INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  estimated_cost_cny REAL,
  duration_ms INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

```

_(向量索引可直接使用 `sqlite-vec` 扩展表，或在验证阶段用轻量的本地余弦相似度内存计算 + JSON 持久化，确保零 C++ 编译环境踩坑。)_

### 4.2 多态输出严格 Schema（TypeScript / Zod 契约）

三类内容共享统一外壳，但 `payload` 强隔离，天然约束信息密度：

```ts
// 统一评分与增量外壳
interface KnowledgeEnvelope<T extends 'TUTORIAL' | 'BLOG' | 'CASE_STUDY', P> {
  item_type: T;
  title: string;
  one_line_summary: string;
  knowledge_delta: string; // 强制说明：相对 known_claims 的具体增量
  candidate_claims: string[]; // 1~3 条可沉淀进账本的原子知识点
  evidence_quotes: string[]; // 原文逐字关键句，防止幻觉
  scores: {
    specificity: number; // 实操细节与数据密度 (0-10)
    novelty: number; // 认知增量 (0-10)
    timeliness: number; // 时效性 (0-10)
    anti_ad: number; // 无营销软广纯度 (0-10)
    total: number; // 加权总分
  };
  payload: P;
}

// 形态 1：进阶教程（面向系统学习）
interface TutorialPayload {
  target_stage: 'L1' | 'L2' | 'L3' | 'L4';
  prerequisites: string[]; // 前置要求
  estimated_read_mins: number;
  core_concepts: { term: string; plain_explanation: string }[];
  actionable_steps: { step_no: number; action: string; pitfall_warning?: string }[];
  verification_task: string; // 学完后能自己验收的小任务
}

// 形态 2：高质量博客/观点（面向深化认知与权衡）
interface BlogPayload {
  core_thesis: string; // 核心论点
  key_tradeoffs: { option_a: string; option_b: string; verdict: string }[];
  counter_intuitive_points: string[]; // 反常识/颠覆常规认知的点
  applicable_scenarios: string[]; // 什么情况下该用，什么情况下别用
  limitations_or_bias: string; // 作者可能存在的立场偏差或局限
}

// 形态 3：可借鉴实战案例（面向拆解复现）
interface CaseStudyPayload {
  background_context: string; // 起点条件与约束（如粉丝数、预算、硬件）
  tools_and_stack: string[]; // 具体用到的工具/框架/模型
  quantified_metrics: string[]; // 量化结果（必须能在 evidence_quotes 中佐证）
  workflow_steps: { phase: string; detail: string; key_param?: string }[];
  mermaid_diagram?: string; // 可选：Mermaid 流程图代码
  adaptation_hint: string; // 给普通个人开发者/创作者的最小化借鉴路径
}
```

---

## 5. 模型分级路由与成本控制设计

为了把单次完整扫描（20 篇原始内容 → 6 篇精炼卡片）严格控制在 **¥0.3 ~ ¥1.0** 且兼顾高质量，必须做**模型分级路由**，禁止全程无脑调用最贵推理模型：

| 管道节点                | 建议模型级别                  | 单轮预估调用次数             | 成本控制策略                                                        |
| ----------------------- | ----------------------------- | ---------------------------- | ------------------------------------------------------------------- |
| **Stage 0 路线锚定**    | 强推理旗舰模型                | 仅冷启动 1 次                | 按主题缓存，非必要不重跑                                            |
| **Stage 1 Query 规划**  | 轻量高性价比模型              | 1 次 / 轮                    | 输入极短（仅节点信息+历史 Query），约 500 Tokens                    |
| **Stage 2 正文清洗**    | 零 LLM（纯规则/Reader）       | 0                            | 严禁把原始 HTML 丢给 LLM 清洗；正文超 8,000 字做首尾+小标题智能截断 |
| **Stage 3 L2 向量去重** | 轻量 Embedding API / 本地模型 | 仅 L0/L1 幸存者（约 12 篇）  | 只对 `title + 首1000字` 做 Embedding，几乎免费                      |
| **Stage 3 L3 认知裁判** | 中高性价比推理模型            | 约 8 ～ 10 篇（可 Batch）    | 严格限制输出 JSON 不超 200 Tokens；`known_claims` 上限 30 条        |
| **Stage 4 多态抽取**    | 结构化输出强的均衡模型        | 仅 L3 通过者（约 5 ～ 8 篇） | 仅针对最终通过的高分文章执行全量精细抽取，避免在垃圾文章上花钱      |

---

## 6. CLI 交互与 5 天验证测试方案

### 6.1 极简 CLI 命令集（验证期全部操作入口）

```bash
# 1. 初始化主题并生成锚定后的 4 阶学习路线
kengine init "AI Agent 开发" --type OPEN_TECH --bg "9年前端，熟悉TS和LLM API"
kengine init "小红书起号与推广" --type HIGH_NOISE_OPS --bg "独立开发者，零运营经验，想推工具小程序"

# 2. 针对指定节点执行一轮完整发现与提纯（输出 digest.html）
kengine run --topic "小红书起号与推广" --node L3-01 --limit 20

# 3. 模拟第二轮增量扫描（测试防重与前沿推进）
kengine run --topic "小红书起号与推广" --node L3-01 --limit 20 --incremental

# 4. 手动喂入围墙花园内容（公众号/小红书复制内容）验证合流
kengine clip --topic "小红书起号与推广" --node L3-01 --file ./xhs_post.txt

# 5. 提交人工盲测反馈（确认已掌握论断进入账本 / 拉黑垃圾域名）
kengine feedback --approve-claims item_01,item_03 --ban-domain spam-seo.com

```

### 6.2 对抗性测试用例矩阵（验证完成必须逐项跑过）

| 用例编号  | 测试场景                 | 操作步骤                                                                                       | 预期通过表现                                                                                                                  |
| --------- | ------------------------ | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **TC-01** | **双极端冷启动路线质量** | 分别对 `AI Agent 开发` 和 `小红书起号与推广` 执行 `init`                                       | 两条路线均无“了解 XX”空泛节点；技术路线包含 2025–2026 主流范式（如 MCP/Eval）；小红书路线包含具体指标操作（CTR/CES/搜索卡位） |
| **TC-02** | **高压营销号清洗力**     | 对 `小红书起号与推广` 执行首轮 `run --limit 20`                                                | L0+L3 成功拦截卖课/加微/水文；最终保留条目中，你自己打分 `useful` 占比 $\ge 60\%$；回收站中误杀好文 $\le 15\%$                |
| **TC-03** | **搬运与洗稿防重**       | 手动准备 1 篇已入库文章的“转载链接”和“改写洗稿版”，分别喂入管道                                | 转载版在 L1 被 0 成本拦截；改写版在 L2 被识别为相似并折叠进原条目的 `related_urls`                                            |
| **TC-04** | **认知增量（L3）实测**   | 将第 1 轮高分文章的 `candidate_claims` 确认写入 `known_claims`，再执行 `--incremental` 第 2 轮 | 第 2 轮不再重复推送基础概念；凡通过 L3 的新文章，其 `knowledge_delta` 必须明确指出第 1 轮未涵盖的新视角/新数据                |
| **TC-05** | **反幻觉证据校验**       | 故意喂入一篇“标题党案例（只吹月入过万但无实操步骤与数据）”                                     | 无法抽取出合法 `CASE_STUDY` 的 `evidence_quotes` 与步骤，被 L3 或 Schema 校验自动降级/拒收                                    |
| **TC-06** | **成本与异常韧性**       | 注入 2 个 403/超时死链 + 1 个超长 3 万字网页混合跑批                                           | 管道不崩溃，死链记为 `FETCH_FAILED`，超长网页安全截断，单轮总账单 $\le ¥1.0$                                                  |

### 6.3 5 天碎片时间落地排期

- **Day 1（骨架与持久化）**：初始化 TypeScript + SQLite + Zod 项目；建好 7 张表与 `kengine init`（Stage 0 路线锚定），拿到两份测试领域的真实技能树。
- **Day 2（采集与清洗链路）**：接入 1 个中文搜索 API（博查/Serper）+ 1 个英文搜索 API（Tavily/Exa）+ 正文提取降级链（Readability → Jina Reader），跑通 Stage 1–2 抓取落库。
- **Day 3（核心漏斗与抽取）**：实现 L0 启发式过滤、L1 SimHash、L2 向量相似度、L3 认知增量裁判 + Stage 4 三类多态 Schema 抽取与自愈校验。
- **Day 4（报告与遥测）**：写完单文件 `digest.html` 生成器（多态卡片 + 被拒回收站 + 成本账单）和 `clip` / `feedback` 命令。
- **Day 5（双领域盲测与调参）**：严格执行 **TC-01 ~ TC-06** 全套验收测试；重点复盘“被拒回收站”微调 L0 词表和 L3 裁判 Prompt 权重，对照 1.2 节门禁做出 Go / No-Go 最终决策。

---
