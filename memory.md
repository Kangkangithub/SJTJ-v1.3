# 神农AI 项目记忆（Handoff Context）

> 用途：供新的 Codex 智能体**无缝接管**本项目的开发 / 运维任务。
> 生成时间：2026-10-21

---

## 1. 项目一句话

**神农AI —— 中医药知识图谱与 Agentic RAG 智能问答系统**（面向医疗健康垂直领域的 AI 软件产品）。

---

## 2. 项目位置与 Git

- **本地路径**：`D:\K5\Herb-v1.3`
- **当前分支**：`main`（真正的"最新版"）
- **两个远端仓库**：
  - `origin` = `https://github.com/Kangkangithub/Shennong-AI.git`
  - `sjtj`  = `https://github.com/Kangkangithub/SJTJ-v1.3.git`
- **每次提交后推两个仓库**：
  ```bash
  git push origin main
  git push sjtj main:sjk-latest
  ```
- 最新提交：`f69e141 feat: 登录页加入项目 logo`

### ⚠️ 重要：分支坑
- 本地还有一个 `sjk-latest` 分支，是**同学那版（没有 Agent、RepoWiki 版本）**，历史与 `main` 完全不相干。
- **不要用本地 `sjk-latest`**，一律在 `main` 上工作。
- `git push sjtj main:sjk-latest` 只更新**远程** sjtj 的 sjk-latest，**不会更新本地** sjk-latest 分支。

---

## 3. 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | HTML / CSS / JS（类 SPA，`herb-pages.js` 统一渲染）+ D3.js + ECharts |
| 后端 | Node.js + Express（入口 `backend/src/app-simple.js`，端口 3001） |
| 图数据库 | Neo4j AuraDB（**远程云数据库**，不本地部署） |
| 关系库 | SQLite（`backend/data/herb-knowledge.db`，本地文件） |
| AI 编排 | LangChain.js + 自研 ReAct Agent |
| 大模型 | DeepSeek（`deepseek-chat`） |
| 向量检索 | 阿里云百炼 `text-embedding-v3`（1024 维） |
| 多模态识别 | 阿里云百炼 `qwen3.5-omni-plus` |
| 部署 | 已有一键启动脚本，正在做 Docker（见 §8） |

---

## 4. AI 核心架构（Agentic RAG）

**默认永远走 Agent，经典 RAG 仅后端兜底**：

```
用户提问 → POST /api/ai-engine/agent
  → agentService.js（ReAct 循环，MAX_ITERATIONS=8）
      Thought → Action → 执行工具 → Observation → 迭代 → Final Answer
  → 若 Agent 未产出答案 → 回退 ragServiceV2.answer()（经典 RAG，mode="agent-fallback"）
  → 返回 { answer, mode, steps, sources, formulas, media }
  → 前端 qa.js 渲染：可折叠思维链 + 参考药材 chip + 方剂 + 图片/视频
```

### 5 个工具（`agentTools.js`）
| 工具 | 作用 | 底层 |
| --- | --- | --- |
| `search_herbs` | 三路混合检索 + 1-2 跳图遍历，返回完整图谱上下文 | hybridSearchService + ragServiceV2 |
| `search_formulas` | 方剂检索 | ragServiceV2.searchFormulas |
| `enrich_herb` | 单味药 LLM 知识增强（主治/用法/禁忌/药理/临床） | DeepSeek |
| `herb_media` | 返回药材图片/视频 | 查 uploads/herbs、uploads/videos |
| `check_compatibility` | 十八反十九畏配伍检测 | compatibility_rules.json |

### 三路混合检索 + RRF
- BM25（Neo4j cjk 全文索引，字段加权 name^3 > pinyin^2 > 功效/描述）
- 向量语义（text-embedding-v3）
- 知识图谱（Cypher CONTAINS）
- 三路结果用 **RRF（倒数排名融合）** 重排。

---

## 5. 关键文件

**后端**
- `backend/src/app-simple.js` — 启动入口（直接 `node src/app-simple.js` 运行）
- `backend/src/routes/ai-engine.js` — `/agent`、`/rag`、`/compatibility`、`/herb-enrich`、`/herb-detail`
- `backend/src/routes/conversations.js` — 历史对话（messages 表含 sources/mode/formulas/media/steps）
- `backend/src/services/agentService.js` — Agent 编排（ReAct）
- `backend/src/services/agentTools.js` — 工具集（5 个）
- `backend/src/services/hybridSearchService.js` — 三路混合检索 + RRF
- `backend/src/services/ragServiceV2.js` — 经典 RAG（兜底）
- `backend/src/services/embeddingService.js` — 向量检索
- `backend/src/config/neo4j-simple.js` — Neo4j 单例
- `backend/src/config/database-simple.js` — SQLite + 自动迁移

**前端**
- `frontend/js/qa.js` — 问答页逻辑（doSend/askAgent/buildAgentStepsHtml/formatMedia）
- `frontend/js/herb-pages.js` — 类 SPA 核心渲染器
- `frontend/qa.html` — AI 问答页
- `frontend/login-glass.html` + `css/login-glass.css` — 液态玻璃登录页（新）
- `frontend/img/logo-mark.png` / `logo-mark-64.png` — 项目 logo

**文档**
- `docs/AI_ASSISTANT_AGENT_GUIDE.md` — AI 助手全解析教学
- `README.md` — 项目总览（已更名 Agentic RAG）

---

## 6. 环境变量（`backend/.env`）

密钥**只在 .env，绝不硬编码、绝不进镜像/进 git**。当前 .env 的键：
`NEO4J_URI`、`NEO4J_USERNAME`、`NEO4J_PASSWORD`、`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`VISION_MODEL`、`EMBEDDING_MODEL`、`PORT`、`NODE_ENV`、`SQLITE_PATH`。

- `SQLITE_PATH=data/herb-knowledge.db`（**相对 backend/ 解析**，见 §7 坑）

---

## 7. 数据

- **Neo4j AuraDB**：远程，275 味药材、8 类节点、7 类关系。无需本地部署。
- **SQLite**：`backend/data/herb-knowledge.db`（用户/认证/对话历史/向量缓存）。**最近未提交 git**（运行时改动，按需决定是否提交）。
- **uploads**：`backend/uploads/`（药材图片 41 张 + 视频 1 个），已被 .gitignore 忽略（体积大）。

---

## 8. 当前进行中 / 下一步（重点）

### 刚完成（未提交 git）
生成了 Docker 相关文件（放在项目根目录，**尚未 git add/commit**）：
- `Dockerfile`（多阶段构建，node:20-alpine，`npm ci --omit=dev`）
- `.dockerignore`
- `docker-compose.yml`（app 服务 + 两个命名卷 + 健康检查）

### 下一步：Docker 部署学习（运维实习准备）
计划 P0→P5：
1. P0 本地 Docker 基础
2. P1 用 Dockerfile 本地跑通单容器（**当前正做**）
3. P2 docker-compose 编排
4. P3 部署到 Linux VPS
5. P4 域名 + HTTPS + 反向代理（Caddy 或 Nginx+certbot）
6. P5 运维加固（日志/备份/监控）

### Docker 关键点
- 容器内 SQLite 解析到 `/app/backend/data`（卷挂载 `shennong-data`）
- uploads 解析到 `/app/backend/uploads`（卷挂载 `shennong-uploads`）
- `.env` 用 `--env-file` / `env_file` 注入，不打进镜像
- 摄像头必须 HTTPS（生产）

---

## 9. 用户偏好 / 约定

- **代码注释用中文**（评委可能看核心代码）。
- **密钥只放 .env**，严禁硬编码、严禁打印真实 key（用 `<REDACTED>` / `YOUR_xxx_HERE` 占位）。
- **每次改动后推两个仓库**（origin main + sjtj sjk-latest），除非用户明确说"先不上传"。
- **不上传**：`outputs/`、`.workbudy/`、`backend/uploads/`（已在 .gitignore）、`node_modules`。
- `backend/data/herb-knowledge.db` 是运行时二进制，按需决定是否提交（最近几次都未提交）。
- 回答要简洁、能直接用，不要过度解释。

---

## 10. 已知坑 / 注意事项

1. **本地 sjk-latest 是旧同学版**，别用；用 `main`。
2. **SQLite 路径**：`SQLITE_PATH=data/herb-knowledge.db` 是相对 `backend/` 解析（代码里 `path.join(__dirname,'../..',SQLITE_PATH)`）。
3. **端口 3001 占用**：旧进程会锁住 SQLite 导致 git checkout 失败；用 `kill-3001.bat` 或 `taskkill /PID <pid> /F`（先 `netstat -ano | findstr :3001` 查 PID）。
4. **摄像头**：`getUserMedia` 在非 HTTPS 下被浏览器禁用，部署到公网必须 HTTPS。
5. **Windows PowerShell 写文件坑**：内嵌中文/引号时，用单引号 here-string `@'...'@` + `[System.IO.File]::WriteAllText(..., (New-Object System.Text.UTF8Encoding($false)))`，避免 `python -c`/`node -e` 的转义问题。
6. **文件名中文**：git 会显示成八进制转义，属正常显示，不影响提交。
7. **同学/多版本协作**：项目历史上存在多仓库多分支（sjtj 下有 shx/shx-frontend/sjk/MedicGraph 等同学分支），当前以 `main` 为准。

---

## 11. 常用命令

```bash
# 本地启动（一键）
node start.js          # 或双击 start.bat / 运行 start.sh

# 或手动启动后端
cd backend && npm run dev

# 停止后端（占用 3001）
kill-3001.bat          # Windows

# 提交并推两个仓库
git add <files>
git commit -m "..."
git push origin main
git push sjtj main:sjk-latest

# Docker（进行中）
docker build -t shennong-ai .
docker compose up -d
```