# kengine

本地优先的跨领域知识发现与精读工作台。CLI 支持批量检索和提纯，Web 工作台支持精读完整原文、确认论断、整理路线图谱和多源研读。主题、账单、审计、卡片和笔记保存在同一个 SQLite 数据库。参见 [Phase 1 规格](docs/SPEC.md) 和 [Phase 2 规格](docs/PHASE2_SPEC.md)。

## 快速开始

使用 Node.js 20 或 22 LTS。在项目根目录运行以下命令。

```sh
npm ci
npm run dev -- db init
npm run typecheck
npm test
npm run build
node dist/cli.js --help
node dist/cli.js db init
```

默认数据库为 `data/kengine.sqlite`。重复执行 `db init` 会打开已有的数据库并在需要时应用迁移。数据库初始化使用本地存储，无需 API Key。

首次使用联网功能前，将 `.env.example` 复制为 `.env`。

```powershell
Copy-Item .env.example .env
```

从运行 CLI 的目录读取 `.env` 并解析相对路径。系统环境变量优先，`KENGINE_DB_PATH=:memory:` 可用于临时测试。`KENGINE_DISCOVERY=false` 会停用今日发现和复盘页，路线、资料库和精读仍可使用。模型可共享 `OPENAI_BASE_URL` 和 `OPENAI_API_KEY`，也可按角色单独指定。使用不同来源地址的角色需填自己的 Key。价格使用人民币，模型按每百万 Token、搜索和 Reader 按每千次请求。留空表示未知，填写 `0` 表示免费。

`better-sqlite3` 安装时会尝试下载当前 Node.js 和平台对应的预编译包。若网络无法访问 GitHub 发布资产，可从 [better-sqlite3 v12.9.0 发布页](https://github.com/WiseLibs/better-sqlite3/releases/tag/v12.9.0) 取得设备对应的 `.tar.gz` 并校验，随后将 `npm_config_better_sqlite3_local_prebuilds` 指向存放压缩包的目录，再运行 `npm ci`。

## 本地工作台

```sh
npm run build
node dist/cli.js serve --no-open
```

`kengine serve` 默认监听 `127.0.0.1:3456`，可通过 `--port` 和 `--host` 设置监听地址。服务启动时使用同一个 SQLite 数据库并应用增量迁移。已构建的 `web/dist` 会由服务托管，前端资源尚未构建时仍可通过 `GET /api/topics` 等接口访问后端。

启动后访问 [本地工作台](http://127.0.0.1:3456/)。省略 `--no-open` 时会尝试自动打开浏览器。查看学习路线、阅读已有资料、记录进度和管理图谱无需模型。新建路线、雷达、剪藏提纯和书童问答需要配置相应的搜索或模型服务。

开发时在两个终端分别运行 `npm run dev:server` 和 `npm run dev:web`，然后访问 Vite 输出的地址。Vite 将 `/api` 请求代理到本地后端。如果后端改用其他端口，可在启动前端时设置 `KENGINE_DEV_API_ORIGIN`。雷达和剪藏以 POST 接收 JSON，通过 SSE 发送 `stage`、`result` 或 `error`。接口清单见 [Phase 2 规格](docs/PHASE2_SPEC.md#42-rest-与-sse-接口契约)。

部署到 xiwu.site 时，在项目根目录执行 `./scripts/deploy.sh --install`。线上地址为 [https://www.xiwu.site/kengine/](https://www.xiwu.site/kengine/)，步骤见 [部署文档](docs/部署文档.md)。

进入工作台后选定学习方向，按 L1–L4 查看每个节点的交付物、前置节点和资料。记下学习笔记并标记完成，刷新后可看到原有记录和更新后的进度。路线页可展开整条路线生成时使用的参考来源。在「管理主题」中可修改目标、置顶、归档和恢复，也可先查看路线调整对比，再应用预览。生成预览需要搜索和模型服务。

「导入资料」接受公开链接或正文，提交后运行去重和提纯。从节点打开卡片精读，返回时会回到该节点。雷达审计可查看运行类型、节点、处理漏斗、逐篇拒因及调用费用。资料库保留主题下的全部文章，知识图谱支持拖动节点、高亮笔记和多源研读。

## 使用

按供应商填写 `LLM_MODEL_PLANNER`、`LLM_MODEL_JUDGE`、`LLM_MODEL_EXTRACTOR`、`EMBEDDING_MODEL` 及对应端点、密钥和价格。聊天模型使用兼容 OpenAI Chat Completions 的 JSON 对象模式，嵌入模型使用 Embeddings 接口。配置 Tavily、博查或 Serper 中至少一个网页搜索源，技术主题也可配置 `GITHUB_TOKEN` 补充开源案例。小红书运营的空节点会先限定创作服务平台和电商学习中心查官方资料。已配置第二搜索源时，分配现有查询名额给它检索公开复盘。雷达审计记录本轮使用的搜索源。

联网命令会在采集和创建运行记录之前校验各阶段需要的服务配置。`run` 或 `clip` 可显式加 `--skip-embedding`，继续执行 L0、L1、L3 和抽取。本轮的 CLI 与报告都会显示降级提示。使用官方 DeepSeek 端点时，可设 `LLM_DISABLE_THINKING=true` 为结构化任务关闭思考模式。

示例配置使用 `EMBEDDING_MODEL=local`。L2 在本机计算中文字符组合、英文词和数字特征的余弦相似度，无需嵌入 API Key。改写幅度较大的语义近重复可改用兼容 OpenAI Embeddings 接口的模型。不同模型或本地算法的向量分开比较。

```sh
npm run dev -- init "AI Agent 开发" --type OPEN_TECH --bg "熟悉 TypeScript 和 LLM API"
npm run dev -- init "小红书起号与推广" --type HIGH_NOISE_OPS --bg "独立开发者，零运营经验"
npm run dev -- run --topic "小红书起号与推广" --node L3-01 --limit 20
npm run dev -- run --topic "小红书起号与推广" --node L3-01 --limit 10 --skip-embedding
npm run dev -- run --topic "小红书起号与推广" --node L3-01 --limit 20 --incremental
npm run dev -- clip --topic "小红书起号与推广" --node L3-01 --file ./clip.txt
npm run dev -- feedback --approve-claims item_id_1,item_id_2 --rate item_id_1=useful --ban-domain spam.example.org
```

路线 JSON 写入 `output/`，YAML 写入 `output/curricula/`。从真实路线选择节点 ID，示例使用 `L3-01`。编辑任一格式后，用 `init <topic> --from <file>` 导入，或用 `init <topic> --refresh` 重新检索。剪藏接受 `--file`、`--text` 或 `--url`。文件或文本可同时带来源网址，有效正文达到 200 字就直接使用剪藏。已核实来源发布日期时可加 `--published-at YYYY-MM-DD`，供 L3 裁判和报告使用。正文不足时，只有显式提供了公开网址才继续抓取，网页正文门槛为 300 字。省略 `--node` 时，根据正文与搜索种子词匹配活跃节点，同分时取路线中靠前的节点。

`run` 和 `clip` 都会在 `output/` 写入 `digest-{topic}-{timestamp}.html`。用浏览器直接打开文件即可查看卡片、审计、候选账本和遥测。报告按北京时间显示。审计页分别显示内容拒绝与系统异常，故障恢复后可以重试系统异常对应的来源。把反馈命令中的条目 ID 换成报告里的实际 ID。论断经 `--approve-claims` 确认后进入下一轮 L3 裁判上下文，`--rate` 记录盲审评分，`--ban-domain` 写入本地域名黑名单。

报告中的命令使用 `kengine` 作为入口。可在构建后执行 `npm link` 注册命令，也可在项目根目录把命令里的 `kengine` 换成 `node dist/cli.js`。

正文依次尝试搜索响应中的完整正文、Readability 和 Jina Reader。检索前沿和采集结果均写入 SQLite，失败的查询保留拒因，增量窗口按最近一次成功检索计算。四层过滤依次使用广告规则、规范化 URL 与 SimHash、同主题向量余弦相似度，以及节点已确认论断。报告中的模型调用逐次计价，校验修复也计入。账单缺少用量或单价时显示已知小计与未知调用，核对单位成本前应补齐对应配置。阶段 5 的数据库遥测记录报告数据准备耗时，最终墙钟验收计入 HTML 渲染和写入。

## 验收执行指南

```sh
npm run typecheck
npm test
npm run build
```

自动化测试使用本地数据库、公开响应形状的测试夹具和回环模型端点。它们覆盖故障处理及成本计算。用配好真实服务的环境按以下顺序完成盲测。

```sh
npm test -- tests/l2-similarity.test.ts tests/extraction.test.ts tests/acquisition.test.ts tests/engine.test.ts
```

1. **TC-01 双领域冷启动**。分别执行两个示例 `init`，检查每条路线有 8–14 个节点、L1–L4 完整、有真实搜索来源，并且每个节点有可验收交付物。技术组检查 MCP 和 Eval 等与来源相关的做法。高压组检查 CTR、CES 或搜索排名等具体指标操作。
2. **TC-02 脏数据清洗**。每组选择同阶段一个节点执行 `run --limit 20`。盲审保留卡片，用 `--rate` 记录结果，同时抽检回收站。对照组 useful 占比至少 75%，高压组至少 60%，抽检误杀率最多 15%。
3. **TC-03 URL、转载和洗稿**。用 `clip --file` 喂入已保留原文，分别使用带追踪参数的来源 URL、不同域名的转载 URL，以及语义相同的改写稿。检查规范化 URL 或 SimHash 在 L1 拦截。L2 保留 0.86 的余弦阈值，并可凭重复量化指纹与文本骨架折叠改写稿，关联到原卡片并记录命中依据。离线单测使用 `fixtures/sample_clip*.md`。
4. **TC-04 增量账本**。确认首轮卡片的候选论断，再对同一节点执行 `run --incremental`。比较第二轮前沿、拒因和增量说明。两轮间重复或换壳卡片的比例应低于或等于 10%。
5. **TC-05 证据溯源**。剪藏一篇宣称高收益但缺少真实结果或复现步骤的案例，检查它被拦截或降级。离线回归可使用 `fixtures/title_bait_no_data.md`。对保留卡片逐条在原文核对证据，按首次抽取和一次修复后的结果统计合规率，目标至少 95%。
6. **TC-06 失败隔离、成本和耗时**。自动化用例在同一批输入中覆盖 403、超时和 30,000 字以上正文，检查失败审计、首尾截断和其余材料继续处理。用真实搜索和模型分别测量两组 20 篇采集到约 5–8 篇保留的费用与耗时，目标为每轮不超过 ¥1.00 和 120 秒。

两组均达到上述质量与成本门槛后，再据报告作 Go / No-Go 判断。

## 项目结构

- `src/cli.ts` 提供 Commander 入口。
- `src/config.ts` 加载和校验配置。
- `src/schemas/` 定义路线 DAG、查询计划、增量裁判和三类知识卡片的 Zod 契约。
- `src/db/` 管理 SQLite 迁移和 Repository。
- `src/models/` 处理 OpenAI 兼容模型调用与一次 JSON 修复重试。
- `src/prompts/` 按阶段维护模型提示词。
- `src/search/` 管理搜索适配器和正文提取。
- `src/pipeline/` 编排路线、查询、采集、过滤、抽取和反馈。
- `src/report/` 生成可离线打开的单文件报告。
- `src/server/` 提供本地工作台 API、SSE 和静态托管。
- `tests/` 验证配置、数据契约和数据库行为。

SQLite 使用 WAL 和外键约束。七张核心表承载主题、技能树、论断、原文、知识卡片、检索前沿和运行账单。辅助表 `dead_letter` 保存不可恢复的数据错误，`raw_document_attempts` 按轮保存原文处理结果。一条规范化 URL 始终对应一条原文主记录。向量以 JSON 持久化，供 L2 后续在内存中计算余弦相似度。
