<div align="center">

<img src="pics/Alogo.png" alt="神农AI Logo" width="120" />

# 神农AI

**中医药知识图谱 · Agentic RAG 智能问答系统**

**项目荣誉｜已获 AIC 人工智能算法精英大赛 · 国家级三等奖**

**双端 Agent 架构 × ReAct 多步编排 × 13 个可调用工具**<br>
**Neo4j AuraDB 知识图谱 · 三路混合检索 × RRF × Cross-Encoder 精排**<br>
**多模态识药 · 方剂推荐与配伍检测 · 可溯源 AI 问答**

从药材查询、知识图谱到拍照识药与智能问答，一套系统贯通中医药知识服务全链路。

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.x-000000?style=flat-square&logo=express&logoColor=white)
![Neo4j](https://img.shields.io/badge/Neo4j-AuraDB-4581C3?style=flat-square&logo=neo4j&logoColor=white)
![DeepSeek](https://img.shields.io/badge/LLM-DeepSeek-4D6BFE?style=flat-square)
![SQLite](https://img.shields.io/badge/SQLite-3-003B57?style=flat-square&logo=sqlite&logoColor=white)
![CloudBase](https://img.shields.io/badge/Deploy-Docker%20%2F%20CloudBase-006EFF?style=flat-square)

[核心能力](#核心能力) · [AI 引擎](#ai-引擎) · [快速开始](#快速开始) · [API 概览](#api-概览) · [文档索引](#文档索引)

</div>

---

## 界面一览

<table>
  <tr>
    <td width="33%" align="center"><img src="pics/首页.png" alt="系统首页" width="100%"><br><sub>首页</sub></td>
    <td width="33%" align="center"><img src="pics/主页药材数据看板.png" alt="首页药材数据看板" width="100%"><br><sub>首页 · 药材数据看板</sub></td>
    <td width="33%" align="center"><img src="pics/知识图谱页面.png" alt="D3 力导向知识图谱" width="100%"><br><sub>知识图谱</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="pics/地图视图.png" alt="中国地图产地分布" width="100%"><br><sub>地图视图</sub></td>
    <td align="center"><img src="pics/药材查询页面.png" alt="药材查询列表" width="100%"><br><sub>药材查询</sub></td>
    <td align="center"><img src="pics/药材识别页面.png" alt="拍照识药" width="100%"><br><sub>拍照识药</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="pics/AI问答.png" alt="AI 问答与药材详情面板" width="100%"><br><sub>AI 问答</sub></td>
    <td align="center"><img src="pics/AI管理助手-统计分析.png" alt="管理员 AI 助手统计分析图表" width="100%"><br><sub>管理员 AI 助手 · 统计分析</sub></td>
    <td align="center"><img src="pics/AI管理助手-数据导入.png" alt="管理员 AI 助手多媒体素材导入" width="100%"><br><sub>管理员 AI 助手 · 素材导入</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="pics/方剂推荐和配伍检测页面.png" alt="方剂推荐与配伍检测" width="100%"><br><sub>方剂推荐与配伍检测</sub></td>
    <td align="center"><img src="pics/后台访问统计.png" alt="后台访问统计" width="100%"><br><sub>后台访问统计</sub></td>
    <td align="center"><img src="pics/个人中心页面.png" alt="个人中心" width="100%"><br><sub>个人中心</sub></td>
  </tr>
</table>

> 更多截图（知识图谱药材详情、方剂库、管理员后台等）见 [`pics/`](pics) 目录。

---

## 核心能力

神农AI 以 **Neo4j AuraDB 知识图谱**为知识底座，由 Node.js + Express 后端统一代理数据与 AI 调用，前端不接触数据库和密钥。用户既能"看图查药"，也能用自然语言"提问求证"，所有回答均可追溯到图谱证据。

| 模块 | 能力 |
| --- | --- |
| 知识图谱 | D3.js 力导向图谱、中国地图产地分布、单味药材 1–2 跳关系详情 |
| 智能问答 | Agent + Tool Calling（ReAct）自主编排、三路混合检索 + RRF、经典 RAG 兜底、思维链展示 |
| 图片识药 | 问答输入区「＋」上传图片或拍照（最多 3 张），识图后定向匹配药材库；同药材合并回答，不同药材分图说明 |
| 药材管理 | 增删改查、动态下拉选项、删除引用检查；编辑弹窗可上传/替换图片与视频素材；写入 Neo4j 后自动同步 SQLite 与检索索引 |
| 方剂与安全 | 方剂库与智能推荐、十八反十九畏配伍检测、古籍知识抽取 |
| 用户与运营 | 注册登录、对话历史、个人中心、管理员后台、访问统计（含深浅主题）；首页随机「药材数据看板」 |
| 管理员 AI 助手 | 仅管理员：自然语言查询/新增/修改/删除药材、DeepSeek 联网补全资料、图片/视频素材导入、草稿确认写入双库、审计撤销、统计图表（CSV / PNG 导出）、对话历史与上下文 |
| 界面体验 | 全站液态玻璃视觉（本地 `@avenra/liquid-glass` 真实 SVG 位移折射）、导航与视图切换的滑动玻璃指示块、完整移动端适配 |

---

## 液态玻璃界面

全站采用 iOS 风格的 **液态玻璃（Liquid Glass）** 视觉体系，按 StyleKit `design.md` 规范实现：清透中心 + 边缘 SVG 位移折射 + 一像素定向高光，而不是普通毛玻璃。

- **真实边缘折射**：基于本地 `@avenra/liquid-glass`（`frontend/js/vendor/`），桌面端作用于顶栏 / 导航栏、药材查询与方剂库工具栏、自定义下拉菜单、侧边栏抽屉、QA 输入区与附件菜单、图谱/地图视图切换、管理员顶部栏；不支持 `backdrop-filter: url()` 的浏览器自动降级为 CSS 毛玻璃。
- **滑动玻璃指示块**：桌面端全局导航与「图谱视图 / 地图视图」分段控件都只有一个液态玻璃指示块，悬停、聚焦、切换时平滑滑动跟随；跨页面切换时从上一个导航项的位置滑向当前选中项。
- **细腻动效**：按下 110ms 轻压至 0.96、松手 420ms 弹性回弹；视图切换为旧面板淡出 + 新面板带方向滑入；尊重 `prefers-reduced-motion`。
- **移动端**：顶栏、侧边栏抽屉、图谱/地图视图切换同样启用液态玻璃；`admin.html` 完成移动端适配（表格横向滚动、弹窗变底部弹层、AI 助手与看板单列布局）。
- **首屏防闪烁**：页面 `<head>` 内联预置玻璃类，避免页面切换瞬间先闪回旧样式。

---

## AI 引擎

<p align="center">
  <img src="docs/RAG Structure.png" width="100%" alt="神农AI Agentic RAG 智能问答系统总体架构图">
</p>

```mermaid
flowchart LR
    Q[用户提问] --> A[Agent · ReAct + Tool Calling]
    A --> T[工具集]
    T --> G[(Neo4j AuraDB)]
    A --> D[DeepSeek 生成答案]
    A -. Agent 未产出答案 .-> R[经典 RAG 兜底管线]
    R --> D
```

**默认主路径：Agent 模式。** 大模型边思考、边调用工具、边观察结果，多步迭代后生成带参考药材与思维链的最终答案。若 Agent 未能得到答案，自动回退到经典 RAG 固定管线：关键词提取 → 三路混合检索 + RRF → 1–2 跳图遍历 → 知识增强 → DeepSeek 生成。

### 工具集

| 工具 | 作用 |
| --- | --- |
| `search_herbs` | 三路混合检索 + 1–2 跳图遍历；`focus` 可限定到识图得到的药材 |
| `search_formulas` | 方剂与组成检索 |
| `enrich_herb` | 调用 DeepSeek 补全现代药理、临床应用等 |
| `herb_media` / `list_herb_media` | 返回药材图片、视频与多媒体清单 |
| `check_compatibility` | 十八反十九畏配伍冲突检测 |
| `recognize_herb_image` | 调用视觉模型（DashScope `qwen3.5-omni-plus`）识别图片中的药材 |

### 管理员 AI 助手（`admin.html`）

管理员登录后可在「AI 管理助手」中用自然语言完成药材数据操作与统计分析；普通用户问答不加载任何写工具。

| 工具 | 作用 |
| --- | --- |
| `find_herb` | 按药名 / 别名 / 拼音查重，并返回图片、视频素材有无 |
| `web_lookup_herb` | 调用 DeepSeek Search API + Fetch API 联网检索并整理药材草稿（附来源与权威度） |
| `propose_herb_change` | 生成新增 / 修改 / 删除草稿卡（字段预览、diff、将新建节点提示），管理员确认后才写入 Neo4j + SQLite |
| `propose_herb_media_import` | 将上传的视频 / 图片导入给药材（替换前自动备份，可撤销） |
| `query_stats` | 知识库统计：总览、分类 / 产地 / 归经 / 功效 / 性味分布、素材覆盖度、字段缺失体检，返回可渲染图表 |
| `undo_last_herb_change` | 基于审计快照撤销最近一次新增 / 修改 / 删除 / 素材操作 |

- **确认机制**：所有写操作先生成草稿卡，管理员点击「确认写入 / 确认导入」后执行；删除需输入完整药名，被方剂引用的药材禁止删除。
- **历史与上下文**：对话持久化到 SQLite（`admin_agent_conversations` / `admin_agent_messages`），多轮追问结合上下文；刷新后恢复消息、图表与草稿卡片状态。
- **图表卡片**：统计结果内嵌 ECharts 图表（KPI / 柱状 / 饼图 / 折线），支持查看数据表、导出 CSV、保存 PNG。
- **首页数据看板**：公开接口 `GET /api/stats/dashboard` 随机展示 4 个 KPI + 2 张图表，支持「换一批」与图钉固定常显。
### 三路混合检索

| 检索路 | 实现 | 说明 |
| --- | --- | --- |
| BM25 全文 | Neo4j CJK 全文索引 | 字面精确匹配，字段加权 `name^3 > pinyin^2 > 功效/描述` |
| 向量语义 | DashScope `text-embedding-v3`（1024 维） | 余弦相似度匹配「证型 ↔ 功效」 |
| 知识图谱 | Cypher `CONTAINS` | 节点属性字面匹配 |

三路结果经 **RRF（倒数排名融合）** `score = Σ 1/(k + rank)` 重排，再进入 **Cross-Encoder 精排**；精排后的结果进入图遍历与知识增强，Agent 模式复用同一套检索，保证回答可溯源。

### Cross-Encoder 精排

在三路混合检索与 RRF 融合后，系统对候选药材执行云端 **Cross-Encoder 精排**，由 DashScope `gte-rerank-v2` 对「用户问题 + 候选药材文本」联合打分并重排；该模型复用现有 `DASHSCOPE_API_KEY`，无需额外密钥。

| 阶段 | 实现 | 说明 |
| --- | --- | --- |
| 候选输入 | RRF Top 30 | 从三路融合结果中提取精排候选，可用 `RERANK_CANDIDATES` 调整 |
| 精排打分 | DashScope `gte-rerank-v2` | 按 `rerankScore` 重排，可用 `RERANK_MODEL` 覆盖模型 |
| 容错降级 | 回退 RRF 顺序 | 精排超时、异常或关闭时不影响检索可用性 |

```text
三路混合检索 → RRF 融合（Top 30）→ Cross-Encoder 精排（gte-rerank-v2）
→ RAG 取 Top 20 / Agent 工具取 Top 10
```

### 图片识药流程

```text
点击「＋」上传图片 / 拍照 → recognize_herb_image 识图 → search_herbs(focus=药材名)
→ Agent 整合图谱证据生成答案 → 参考药材可点击查看详情并跳转图谱
```

- 最多 3 张图片；同一药材合并回答，不同药材分图说明。
- 原图不保存到服务器：仅内存识别并缓存于当前标签页会话，关闭后销毁。
- 上传接口带大小限制与频率限制。

---

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | HTML / CSS / JavaScript、D3.js、ECharts、@avenra/liquid-glass（本地 vendor，液态玻璃 SVG 折射） |
| 后端 | Node.js 18+、Express |
| 数据 | Neo4j AuraDB（知识图谱）+ SQLite（用户、会话、向量缓存、统计与列表兜底） |
| AI | DeepSeek（问答生成 / Search API + Fetch API 联网补全）、DashScope `text-embedding-v3`（向量）、`qwen3.5-omni-plus`（识图） |
| 部署 | Docker / Docker Compose、CloudBase 云托管、CFS 持久化 |

---

## 快速开始

**环境要求**：Node.js 18+、npm、Neo4j AuraDB；DeepSeek API Key（问答生成）；DashScope API Key（可选，向量检索与图片识药需要）。

### 一键启动

- **Windows**：双击 `start.bat`
- **macOS / Linux**：执行 `./start.sh`

脚本会自动检查环境、安装依赖、启动后端（默认端口 3001）并打开首页。

### 手动启动

```bash
cd backend
cp .env.example .env      # 填写 Neo4j 与模型 API Key
npm install
npm run dev               # 或 npm start
```

打开 <http://localhost:3001> 即可使用，前端由 Express 静态托管，无需单独启动。

| 页面 | 地址 |
| --- | --- |
| 系统首页 | <http://localhost:3001/index.html> |
| AI 问答 | <http://localhost:3001/qa.html> |
| 知识图谱 | <http://localhost:3001/knowledge-graph.html> |
| 药材识别 | <http://localhost:3001/herb-recognition.html> |

### 最小环境变量

```env
NEO4J_URI=neo4j+s://your-database.databases.neo4j.io
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=YOUR_NEO4J_PASSWORD_HERE
DEEPSEEK_API_KEY=YOUR_DEEPSEEK_API_KEY_HERE

# 向量检索 / 图片识药（可选）
DASHSCOPE_API_KEY=YOUR_DASHSCOPE_API_KEY_HERE

PORT=3001
```

### 环境变量说明

| 变量 | 说明 |
| --- | --- |
| `NEO4J_URI` / `NEO4J_USERNAME` / `NEO4J_PASSWORD` | Neo4j AuraDB 连接信息 |
| `DEEPSEEK_API_KEY` | DeepSeek API Key（问答生成） |
| `DASHSCOPE_API_KEY` | 阿里云百炼 Key（向量检索、图片识药） |
| `EMBEDDING_MODEL` / `VISION_MODEL` | 向量 / 视觉模型，默认 `text-embedding-v3` / `qwen3.5-omni-plus` |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | 登录令牌配置 |
| `SQLITE_PATH` / `PORT` / `NODE_ENV` | SQLite 路径、服务端口、运行环境 |

> `.env` 不提交到 Git；密钥只保存在服务端，前端不接触任何 API Key。

---

## API 概览

| 模块 | 关键接口 |
| --- | --- |
| 认证 | `POST /api/auth/login` · `POST /api/auth/register` · `GET /api/auth/profile` |
| 药材与方剂 | `GET /api/herbs` · `GET /api/herbs/search?q=` · `GET /api/herbs/:id` · `GET /api/formulas` |
| 药材管理 | `GET/POST /api/herbs-manage` · `PUT/DELETE /api/herbs-manage/:name` · `GET/POST/DELETE /api/herbs-manage/:name/media` · `POST /api/herbs-manage/sync-sqlite` |
| 知识图谱 | `GET /api/knowledge/graph-data` · `GET /api/knowledge/herb-details/:name` · `GET /api/knowledge/region-distribution` |
| AI 引擎 | `POST /api/ai-engine/agent`（默认）· `POST /api/ai-engine/rag` · `POST /api/ai-engine/rag-stream` · `POST /api/ai-engine/attachments` · `POST /api/ai-engine/compatibility` |
| 识图与媒体 | `POST /api/herb-recognition` · `GET /api/herb-images/:herbId` |
| 会话与推荐 | `/api/conversations` · `GET /api/recommendations` · `/api/quiz` |
| 访问统计 | `GET /api/analytics/overview` |
| 管理员 AI 助手 | `POST /api/admin-agent/chat` · `/api/admin-agent/conversations` · `POST /api/admin-agent/actions/:id/confirm` · `GET /api/admin-agent/dashboard` · `POST /api/admin-agent/changes/:id/undo` |
| 公开统计 | `GET /api/stats/dashboard`（首页随机数据看板） |

完整接口文档见 [`backend/API.md`](backend/API.md)，或启动后访问 `/api` 查看接口总览。

---

## 项目结构

```text
Herb-v1.3/
├─ frontend/                  # 前端页面与静态资源（Express 托管）
│  ├─ *.html                  # 首页 / 图谱 / 问答 / 识药 / 方剂 / 管理后台 / 访问统计
│  ├─ js/  css/               # 页面逻辑、样式与本地 vendor 资源
│  └─ assets/                 # 图片素材
├─ backend/
│  ├─ src/app-simple.js       # 服务启动入口
│  ├─ src/routes/             # 认证、药材、图谱、AI 引擎、识图、管理员助手、统计等 API
│  ├─ src/services/           # Agent、工具集、混合检索、向量、RAG、视觉识别、管理员 Agent / 统计服务…
│  ├─ data/                   # SQLite 数据库（herb-knowledge.db）
│  └─ uploads/                # 药材图片 / 视频资源
├─ docs/                      # 架构、检索、运维与教学文档
├─ pics/                      # 系统截图
├─ Dockerfile · docker-compose.yml · cloudbaserc.json
└─ README.md
```

---

## 数据模型

| 类型 | 内容 |
| --- | --- |
| 节点 | `Herb` 药材 · `Category` 分类 · `Region` 产地 · `Property` 性味 · `Meridian` 归经 · `Efficacy` 功效 · `Formula` 方剂 |
| 关系 | `BELONGS_TO_CATEGORY` · `FROM_REGION` · `HAS_PROPERTY` · `MERIDIAN_AFFINITY` · `HAS_EFFICACY` · `CONTAINS_HERB` · `COMPATIBILITY` |

> 双库分工：Neo4j 存储知识图谱；SQLite 存储用户、会话、向量缓存与统计数据，并保留药材列表 / 详情的兜底数据。通过管理接口新增、修改或删除药材时，会自动同步两边。

---

## 部署

- **Docker / Docker Compose**：`docker compose up -d --build`，配置见 `Dockerfile` 与 `docker-compose.yml`。
- **CloudBase 云托管**：使用 `cloudbaserc.json` 与 `tcb` CLI 部署，环境变量在控制台配置；常用命令见 [`docs/tcb-运维速查.md`](docs/tcb-运维速查.md)。
- **拍照识药**依赖浏览器摄像头能力，手机端通过公网访问时需要 HTTPS。

---

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [`docs/AI_ASSISTANT_AGENT_GUIDE.md`](docs/AI_ASSISTANT_AGENT_GUIDE.md) | Agent 编排、Tool Calling、工具集与三路混合检索全解析 |
| [`docs/三路混合检索技术方案.md`](docs/三路混合检索技术方案.md) | BM25 + 向量 + 图谱 + RRF 融合方案 |
| [`docs/EMBEDDING_VECTOR_SEARCH.md`](docs/EMBEDDING_VECTOR_SEARCH.md) | 向量语义检索实现详解 |
| [`docs/RAG_PERFORMANCE_OPTIMIZATION.md`](docs/RAG_PERFORMANCE_OPTIMIZATION.md) | 问答性能优化说明 |
| [`docs/NEO4J_AURADB_MIGRATION.md`](docs/NEO4J_AURADB_MIGRATION.md) | Neo4j AuraDB 迁移说明 |
| [`docs/tcb-运维速查.md`](docs/tcb-运维速查.md) | CloudBase 运维速查 |
| [`backend/API.md`](backend/API.md) | 后端 API 详细说明 |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | 更新日志 |

---

<div align="center">

<sub>神农AI — 让中医药知识可看、可查、可问、可推理</sub>

</div>
