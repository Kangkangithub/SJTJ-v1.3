# 神农AI 项目记忆（Handoff Context）

> 更新日期：2026-12-18
> 用途：工作电脑停用后，在自己电脑继续开发时给新的 Codex 会话或自己阅读的交接文档。
> 安全说明：本文不包含任何真实 API Key、数据库密码、签名密码或 Token，只记录配置键名和迁移方式。

---

## 1. 项目一句话

**神农AI** 是一个中医药知识图谱与 Agentic RAG 智能问答系统，包含 Web 版和可独立安装的 Android 本地版 APK。

---

## 2. 代码位置与 Git

- 当前工作电脑路径：`D:\K5\Herb-v1.3`
- 自己电脑 pull 后路径可以不同，代码和构建脚本都用相对路径，命令中注意替换目录。
- 当前分支：`main`（最新开发分支）
- 两个远端仓库：

```text
origin  https://github.com/Kangkangithub/Shennong-AI.git
sjtj    https://github.com/Kangkangithub/SJTJ-v1.3.git
```

- 每次提交后同步两个仓库：

```powershell
git push origin main
git push sjtj main:sjk-latest
```

- 最新代码提交：
  - `813e3e5 docs(mobile): 新增项目转 APK 实现说明与技术栈`
  - `af569e3 feat(mobile): 新增 Android 本地版 APK 与 SQLite WASM 运行支持`
  - `f090e94 feat(theme): 全局暗色模式 + 顶部液态玻璃主题切换按钮`

### 分支注意

- 本地还有一个 `sjk-latest` 分支，是旧同学版本，历史与 `main` 不相干，**不要在它上面开发**。
- `git push sjtj main:sjk-latest` 只更新 sjtj 远端的 `sjk-latest`，不要切换本地 `sjk-latest` 分支。
- 远端 `sjtj/sjk-latest` 已与最新 `main` 同步到 `813e3e5`。

### Android APK 私有发布仓库

- 仓库：`Kangkangithub/Shennong-AI-Releases`
- 可见性：**PRIVATE（私有）**
- 最新 Release：`v1.0.3`
- Release 页面：`https://github.com/Kangkangithub/Shennong-AI-Releases/releases/tag/v1.0.3`
- APK 附件：`shennong-ai-arm64-release.apk`（约 217MB，SHA-256 见 `latest.json`）
- 该仓库只放版本说明、`latest.json`、`SHA256SUMS.txt` 和 Release 附件，不把 APK 提交进 Git 历史
- **必须保持私有**：APK 内包含 `env.mobile` 运行配置，不要公开分享

---

## 3. 当前技术栈

| 层 | 技术 |
|---|---|
| 前端 | HTML / CSS / 原生 JavaScript，类 SPA（`herb-pages.js` 统一渲染）+ ECharts + D3 |
| 后端 | Node.js + Express，入口 `backend/src/app-simple.js`，端口 3001 |
| 图数据库 | Neo4j AuraDB（远程云数据库，不本地部署） |
| 关系数据库 | SQLite：Web 用原生 `sqlite3`，APK 用 `sql.js` WASM |
| AI 编排 | 自研轻量 ReAct/JSON Agent 循环，无 LangChain 运行时依赖 |
| 大模型 | DeepSeek（OpenAI 兼容 `/chat/completions`） |
| 向量检索 | 阿里云百炼 `text-embedding-v3`（1024 维） |
| 多模态识别 | 阿里云百炼 `qwen3.5-omni-plus` |
| Android 外壳 | Capacitor 9.2 + Capacitor-NodeJS 1.0.0-beta.10（nodejs-mobile，Node 18） |
| Android 构建 | Gradle 9.8、Android Gradle Plugin、JDK 21、Android SDK 37 |
| APK 最低版本 / ABI | minSdk 26，仅 `arm64-v8a` |

---

## 4. 当前整体架构

### Web 版

```text
浏览器 frontend
  → Express 后端（3001）
  → 本地 SQLite（列表/搜索/详情/用户/对话）
  → 远程 Neo4j AuraDB（图谱）
  → DeepSeek / DashScope（AI 问答、识别、向量）
```

### Android APK 版

```text
Capacitor WebView
  → http://127.0.0.1:3001/index.html
  → 本地 Capacitor-NodeJS 运行 Express
  → 手机本地 SQLite（sql.js WASM）
  → 远程 Neo4j / DeepSeek / DashScope
```

启动流程：

1. Android 启动 `MainActivity`
2. Capacitor-NodeJS 首次安装/升级时复制 `assets/public/nodejs` 到应用私有目录
3. `mobile/nodejs-runtime/server.js` 启动 Express，监听 `127.0.0.1:3001`
4. `server.js` 将内置种子库复制到应用私有数据目录（仅首次）
5. 启动页轮询 `/health`
6. 健康检查通过后 WebView 跳转 `http://127.0.0.1:3001/index.html`

### 本地开发启动

```powershell
cd D:\K5\Herb-v1.3
node start.js
```

或：

```powershell
cd D:\K5\Herb-v1.3\backend
npm install
npm run dev
```

---

## 5. AI 与知识图谱实现

### 5.1 Agentic RAG

默认问答接口：`POST /api/ai-engine/agent`

```text
用户提问
  → agentService.js（MAX_ITERATIONS = 8）
  → 自研 ReAct/JSON 工具循环
  → 调用工具 → 记录 Observation → 迭代
  → 失败时回退 ragServiceV2.answer()
  → 返回 answer / mode / steps / sources / formulas / media
```

主要工具：

- `search_herbs`：三路混合检索 + 1~2 跳图遍历
- `search_formulas`：方剂检索
- `enrich_herb`：单味药知识增强
- `herb_media`：查询药材图片/视频
- `check_compatibility`：十八反十九畏配伍检测

三路混合检索 + RRF：

- BM25（Neo4j 全文索引）
- 向量语义检索
- 知识图谱 Cypher 检索

### 5.2 管理员 AI 助手

- `adminAgentService.js`，`MAX_ITERATIONS = 10`
- 支持自然语言查询、新增、编辑、删除药材
- 写入流程：草稿确认 → 管理员确认 → 写 Neo4j + 同步 SQLite
- 带审计日志、撤销、待确认操作
- 支持从管理助手上传图片/视频素材

### 5.3 为什么没有 LangChain

APK 兼容改造中移除了 `@langchain/*`、`langchain`、`better-sqlite3`，原因：

- 项目真正用到的 LangChain 部分只有 `ChatOpenAI`
- Agent 工具循环和 RAG 管道本身是自研的
- LangChain 依赖树大，会显著增加 APK 体积
- nodejs-mobile Node 18 对部分依赖兼容风险更高

替代方案：

- 新增 `backend/src/services/deepseekClient.js`
- 使用 axios 直接请求 DeepSeek `/chat/completions`
- 保持 `.invoke(messages) → { content }` 接口
- `agentService.js`、`adminAgentService.js`、`ragServiceV2.js` 已切换

说明：

- `GraphCypherQAChain` 原本就已经被跳过，避免重复创建 Neo4j driver
- 当前采用“手动固定 Cypher + 实体/关键词检索 + LLM 总结”的可控 GraphRAG 模式
- 这是面向手机端稳定性、延迟和安全的主动取舍，不是功能缺失

### 5.4 知识图谱兜底

- 启动时预热完整图谱缓存
- Neo4j 图谱构建超时设为 25 秒
- Neo4j 失败或超时后，自动用本地 SQLite 构建图谱数据
- 前端图谱接口超时 60 秒，地区分布接口超时 30 秒
- SQLite 兜底实测约 0.08 秒，可生成约 512 节点 / 2625 关系

---

## 6. Android APK 本地版

### 6.1 关键目录

| 路径 | 用途 |
|---|---|
| `mobile/` | APK 工程全部源码和脚本 |
| `mobile/capacitor.config.json` | Capacitor 配置、`allowNavigation` |
| `mobile/www/index.html` | APK 启动页和 `/health` 轮询 |
| `mobile/nodejs-runtime/server.js` | 本地 Node 服务入口 |
| `mobile/scripts/prepare-nodejs.mjs` | 组装 `www/nodejs` 资源 |
| `mobile/scripts/patch-nodejs-plugin.mjs` | 修补 Capacitor-NodeJS 插件 |
| `mobile/android/` | Android 原生壳工程 |
| `mobile/signing/` | 本地签名文件，**不进入 git** |
| `mobile/dist/` | 生成的 APK 输出目录，**不进入 git** |
| `pics/Alogo.png` | 应用图标源图 |

### 6.2 关键实现点

- `SQLITE_ENGINE=wasm` 强制 APK 使用 `sql.js`
- `DATADIR` 作为持久化数据目录，App 升级保留本地数据库
- `backend/.env` 在打包时复制为 `backend/env.mobile`：
  - Android AAPT 会忽略以 `.` 开头的文件
  - `.env` 本身不会进入 APK
  - `env.mobile` 只在打包目录中存在，已被 `.gitignore` 忽略
- `capacitor.config.json` 必须配置：

```json
"allowNavigation": ["127.0.0.1", "localhost"]
```

- `MainActivity.java` 自定义 `WebChromeClient`，为 `127.0.0.1:3001` 授权相机权限
- 插件修补：只在首次安装或 App 更新时复制 nodejs 工程，避免每次启动重复复制约 200MB

### 6.3 当前 APK 版本与签名

- 版本：`1.0.3`，versionCode `4`
- 架构：仅 `arm64-v8a`
- 大小：约 217MB
- 分发文件：`mobile/dist/shennong-ai-arm64-release.apk`（已忽略，不进 git）
- 签名证书：

```text
CN=Junkang Shen
O=Shengnong-AI
OU=Zijin College
L=Nanjing
ST=Jiangsu
C=CN
```

- 签名文件：`mobile/signing/shennong-release.p12`
- 配置：`mobile/signing/keystore.properties`
- 密码文件：`mobile/signing/keystore.pass`
- 以上签名文件和密码**都没有提交 git**，需要自己离线备份

### 6.4 APK 已知限制

- APK 内包含 `env.mobile`，可被解压查看，只适合个人使用，不要公开分发
- 远程 Neo4j / DeepSeek / DashScope 需要联网
- 无网时本地 SQLite 列表可用，知识图谱会走本地 SQLite 兜底
- 仅支持 arm64-v8a
- Font Awesome 和 marked 依赖 CDN，网络异常时图标和 Markdown 渲染会降级
- Android WebView 上液态玻璃 SVG 折射通常退化为普通毛玻璃，但功能正常

---

## 7. 数据与换电脑迁移清单（重要）

### 7.1 哪些文件在 git，哪些不在 git

| 内容 | 是否在 git | 迁移方式 |
|---|---|---|
| 项目源码、前端、`mobile/`、普通文档 | 是 | `git pull` |
| `backend/.env` | 否（被 .gitignore 忽略） | U 盘/私有加密文件手动复制，或在新电脑重新创建 |
| `backend/uploads/herbs`、`backend/uploads/videos` | 是（已纳入仓库） | `git pull` 自动获取 |
| `backend/uploads/tmp-admin-agent`、`_media_backups` | 否 | 临时上传目录，不需要迁移 |
| `mobile/signing/` | 否（被 .gitignore 忽略） | U 盘/私有加密压缩包复制，必须安全保存 |
| `mobile/dist/` APK 文件 | 否 | 可以在新电脑重新构建，也可以单独复制 |
| `backend/data/herb-knowledge.db` | 是（但运行时会变化） | `git pull` 获取提交版；如果本地有重要数据变更需单独备份 |
| `mobile/node_modules`、`mobile/www/nodejs` | 否 | 新电脑重新 `npm install` 和 `npm run prepare:node` 生成 |
| `mobile/android/local.properties` | 否 | 新电脑设置 `ANDROID_HOME` 或 Android Studio 自动生成 |

### 7.2 `backend/.env` 怎么迁移

**不要通过 git、公开聊天、公开网盘发送 `.env`。**

推荐方式：

1. 在当前电脑把 `D:\K5\Herb-v1.3\backend\.env` 复制到 U 盘或私有加密压缩包
2. 在自己电脑放到项目相同位置：

```text
<新项目目录>\backend\.env
```

3. 确认 `.env` 包含的键（只列键名，不要发值）：

```text
NEO4J_URI
NEO4J_USERNAME
NEO4J_PASSWORD
DEEPSEEK_API_KEY
DASHSCOPE_API_KEY
VISION_MODEL
EMBEDDING_MODEL
PORT
NODE_ENV
SQLITE_PATH
```

说明：

- Web 项目读取 `backend/.env`
- APK 打包时由 `mobile/scripts/prepare-nodejs.mjs` 读取 `backend/.env` 并生成 `backend/env.mobile`
- 换电脑后不需要手动复制 `mobile/www/nodejs/backend/env.mobile`，重新构建 APK 时会自动生成

### 7.3 `backend/uploads` 怎么迁移

`backend/uploads/herbs` 和 `backend/uploads/videos` 已经纳入 git（提交 `bcc26e7`），新电脑 `git pull` 后即可获得，不需要再手动复制。

当前内容：

- `herbs/`：41 张药材图片，约 75.3MB
- `videos/`：2 个视频，约 66.5MB
- `tmp-admin-agent/` 和 `_media_backups/`：临时目录，已忽略，不需要迁移

注意：

- 视频 `人参.mp4` 约 54.55MB，GitHub 会给出“大于 50MB 推荐值”的警告，但文件小于 100MB 硬限制，推送成功
- 仓库本身历史体积已经较大，后续不要频繁替换大视频；如果新增更多大文件，优先考虑 Releases 附件或 Git LFS
- 如果之后旧电脑又有新素材而仓库未提交，再通过 U 盘/私有网盘复制，并按目录覆盖 `backend/uploads/herbs` 或 `backend/uploads/videos`

### 7.4 `mobile/signing` 怎么迁移

如果自己电脑还要继续打包 release APK，必须安全复制：

```text
mobile/signing/shennong-release.p12
mobile/signing/keystore.properties
mobile/signing/keystore.pass
```

它们不在 git 中。复制到新电脑相同路径：

```text
<新项目目录>\mobile\signing\
```

注意：

- 没有这几个文件，新电脑无法生成与手机上已安装版本同签名的更新包
- 如果丢失签名文件，新构建就算同名 App 也无法覆盖安装，只能卸载重装
- 不要把这些文件发给别人

### 7.5 `backend/data/herb-knowledge.db` 要不要复制

- 仓库中已经跟踪了 `backend/data/herb-knowledge.db`
- 当前工作电脑上该文件有少量运行时修改（主要是开发服务器产生的 `traffic_events` 流量记录）
- 如果新电脑只是继续开发代码，直接 `git pull` 即可，不需要复制当前运行态的 DB
- 如果你在旧电脑上通过管理员后台改过重要药材数据，并且确认还没有同步进仓库，可以另外备份该 `.db` 文件
- 手机 APK 内的 SQLite 是手机应用私有目录中的独立副本，不会自动回写电脑的 `backend/data/herb-knowledge.db`
- 管理员在手机上新增/编辑药材会同步写远程 Neo4j，但不会自动反向同步所有设备的本地 SQLite

### 7.6 自己电脑上的推荐恢复流程

1. 克隆/拉取项目：

```powershell
git clone https://github.com/Kangkangithub/Shennong-AI.git
cd Shennong-AI
git checkout main
```

2. 复制 `backend/.env`（U 盘/私有加密文件）

3. `backend/uploads/` 已入库，执行 `git pull` 后自动获得，无需手动复制

4. 如果需要继续打 APK，复制 `mobile/signing/`（U 盘/私有加密文件）

5. 安装后端依赖：

```powershell
cd backend
npm install
```

6. 测试 Web 后端：

```powershell
npm start
```

打开 `http://127.0.0.1:3001/index.html`，检查药材列表、登录、AI 问答、知识图谱。

7. 安装移动端依赖并构建 APK（需要 JDK 21 + Android SDK）：

```powershell
cd ..\mobile
npm install
npm run prepare:node
npx cap sync android
cd android
$env:ANDROID_HOME="你的Android SDK路径"
$env:ANDROID_SDK_ROOT="你的Android SDK路径"
$env:JAVA_HOME="你的JDK 21路径"
.\gradlew.bat assembleRelease --no-daemon
```

8. 产物位置：

```text
mobile/android/app/build/outputs/apk/release/app-release.apk
```

9. 验证签名：

```powershell
apksigner verify --print-certs mobile/android/app/build/outputs/apk/release/app-release.apk
```

应看到证书 DN：

```text
CN=Junkang Shen, O=Shengnong-AI, OU=Zijin College, L=Nanjing, ST=Jiangsu, C=CN
```

---

### 7.7 新电脑继续修改并更新 APK 的流程

`mobile/` 的源码和 Android 工程本身已经全部在 git 中，`git pull` 后会直接拿到，不需要手动复制整个 `mobile/` 目录。

需要重新生成或复制的只有：

- `mobile/node_modules`：`cd mobile && npm install`
- `mobile/www/nodejs`：`npm run prepare:node` 自动生成
- `mobile/android/local.properties`：在新电脑配置 SDK 路径，或通过 `ANDROID_HOME` 环境变量提供
- `mobile/dist/`：重新打包生成，不强制复制
- `mobile/signing/`：继续用同一个 release 签名时必须从旧电脑安全复制

新电脑建议安装：

- Node.js LTS（20/22/24 版本均可）
- JDK 21
- Android SDK：Platform 37、Build-Tools 37.0.0、Platform-Tools、CMake、NDK

新电脑构建步骤：

```powershell
# 1. 拉取源码
git pull

# 2. 安装后端依赖（prepare-nodejs 会从这里复制 node_modules）
cd backend
npm install
cd ..

# 3. 准备 backend/.env（从旧电脑安全复制或重新创建）
# 4. 如需继续 release 打包，将旧电脑的 mobile/signing 复制到 mobile/signing

# 5. 安装移动端依赖并构建
cd mobile
npm install
npm run prepare:node
npx cap sync android
cd android

$env:ANDROID_HOME="你的Android SDK路径"
$env:ANDROID_SDK_ROOT="你的Android SDK路径"
$env:JAVA_HOME="你的JDK 21路径"

.\gradlew.bat assembleRelease --no-daemon
```

后续修改代码时的规则：

- 修改 Web 页面：改 `frontend/`；构建 APK 时由 `prepare:node` 复制进 `mobile/www/nodejs`
- 修改后端：改 `backend/src/`；构建 APK 时同样复制
- 修改环境变量：改 `backend/.env`；重新构建时自动生成 `env.mobile`
- 修改 Android 原生壳、图标、权限：改 `mobile/android/` 或 `mobile/capacitor.config.json`，然后重新 `npx cap sync android` 和 Gradle 构建
- 修改药材图片/视频：放 `backend/uploads/` 并提交 git；重新构建 APK 时会自动打包
- 修改药材种子数据库：改 `backend/data/herb-knowledge.db`；重新构建 APK 时会复制进包内

更新手机上的 APK 时：

1. 把 `mobile/android/app/build.gradle` 里的 `versionCode` 加 1，`versionName` 更新
2. 必须使用同一套 `mobile/signing/` 签名文件打包
3. 生成的 `app-release.apk` 可直接覆盖安装到手机上，保留应用私有数据
4. 如果签名文件丢失或换了签名，无法覆盖升级，只能卸载重装

## 8. 已知坑和注意事项

1. **端口 3001 占用**
   - 开发服务器或旧进程占用 3001 时，Git 操作可能因为 SQLite 文件锁住而失败
   - 先查进程：

```powershell
netstat -ano | Select-String ":3001"
```

   - 不要把开发服务器开着时强行覆盖 `backend/data/herb-knowledge.db`

2. **本地 `sjk-latest` 分支不要用**
   - 它是旧同学版本
   - 只使用 `main`，推 sjtj 时用 `git push sjtj main:sjk-latest`

3. **Android AAPT 不打包 `.env`**
   - 所以移动端配置使用 `backend/env.mobile`
   - 不要手动把 `env.mobile` 提交 git

4. **Capacitor WebView 本地回环**
   - `allowNavigation` 必须包含 `127.0.0.1` 和 `localhost`
   - 否则启动页会跳到系统浏览器而不是留在 App 内

5. **APK 签名不能混用**
   - debug 包和当前 release 包签名不同，不能互相覆盖安装
   - 更换签名必须卸载旧版（会清空应用私有 SQLite 数据）

6. **Node 版本差异**
   - Web 开发机用 Node 24 亦可
   - APK 内是 nodejs-mobile 的 Node 18
   - 不要引入依赖原生编译、Node 新版本 API 或大型 LangChain 依赖

7. **Windows PowerShell 操作提醒**
   - 写中文 Markdown/脚本时注意编码，使用 UTF-8
   - 不要把真实 key、密码、Token 写进命令、日志或文档
   - 不要通过 bash 执行 PowerShell cmdlet

8. **前端 CDN**
   - Font Awesome、marked 使用 CDN
   - 离线/CDN 不可达时图标或 Markdown 渲染会降级，但本地业务功能仍可用

9. **手机本地数据**
   - 手机上卸载 App 会清空本地 SQLite
   - 覆盖安装升级会保留本地数据
   - 不同设备之间的 SQLite 不自动同步
   - 远程 Neo4j 的数据与手机本地 SQLite 是两套存储；管理员写操作会尽量双写，但普通手机页面列表读的是本地 SQLite

10. **uploads 已入库，但注意仓库体积**
    - `人参.mp4` 约 54.55MB，GitHub 有 50MB 推荐限制警告，但未超过 100MB 硬限制
    - 不建议后续频繁替换大视频；更多大文件可使用 GitHub Releases 或 Git LFS

---

## 9. 用户偏好与协作约定

- 回答简洁、直接、可操作，不要过度解释
- 代码注释优先中文
- 不泄露、不打印真实密钥；文档和示例只用占位符
- 每次修改完成后默认推送两个仓库：
  - `origin main`
  - `sjtj main:sjk-latest`
- 不提交到 git 的内容：
  - `backend/.env`
  - `backend/uploads/tmp-admin-agent/`、`backend/uploads/_media_backups/`
  - `mobile/signing/`
  - `mobile/dist/`
  - `mobile/www/nodejs/`
  - `mobile/node_modules/`
  - Android 构建产物和 `local.properties`
- 涉及 APK 改动时，改完要重新构建并验证 APK 可安装
- 不要在用户未确认时擅自改变 APK 签名，因为会要求卸载重装并丢失手机本地数据
- 液态玻璃效果在 Android WebView 上不完整属于已知现象，用户已接受“功能正常即可”

---

## 10. 当前状态与待办

### 已完成

- 药材素材 `backend/uploads/herbs`、`backend/uploads/videos` 已纳入 git（提交 `bcc26e7`）
- 三路混合检索 + RRF 后新增 DashScope Cross-Encoder 精排（`rerankService.js`，默认 `gte-rerank-v2`，失败回退 RRF）
- Web 项目完整功能：药材查询、详情、知识图谱、AI 问答、方剂库、药材识别、知识测评、个人中心、管理后台、访问统计
- 管理员 AI 助手：自然语言药材增删查改、草稿确认、审计、撤销、多媒体上传
- 知识图谱 Neo4j + SQLite 兜底
- Android 本地版 APK：
  - Capacitor + Capacitor-NodeJS
  - 本地 Express + SQLite WASM
  - 相机权限桥接
  - 应用图标
  - release 签名证书 `Junkang Shen`
  - 版本 `1.0.3`（versionCode 4）
- 文档：
  - `docs/项目转APK实现说明.md`
  - `memory.md`（本文件）

### 待注意 / 可选优化

- 当前工作电脑 `git status` 中 `backend/data/herb-knowledge.db` 有少量运行时变更（主要是流量记录），提交前检查是否需要保留
- `ragServiceV2.js` 里还残留部分 “LangChain.js / GraphCypherQAChain” 注释，代码已不使用 LangChain；如需要可清理注释，避免答辩时误解
- 当前 APK 只支持 `arm64-v8a`；如果目标手机是 32 位设备，需要重新加入 `armeabi-v7a` 架构
- 如果需要在手机上保留/导出本地 SQLite，后续可以增加“数据导出/导入”功能
- 可以考虑补一份“为什么自研 Agent 循环、为什么不用 GraphCypherQAChain”的设计说明，放进 docs，方便答辩和面试

---

## 11. 常用命令速查

```powershell
# 查看状态
git status --short

# 提交并推两个仓库
git add <files>
git commit -m "说明"
git push origin main
git push sjtj main:sjk-latest

# 启动 Web 开发
cd D:\K5\Herb-v1.3\backend
npm install
npm run dev

# 构建 APK
cd D:\K5\Herb-v1.3\mobile
npm install
npm run prepare:node
npx cap sync android
cd android
$env:ANDROID_HOME="D:\Android\Sdk"
$env:ANDROID_SDK_ROOT="D:\Android\Sdk"
$env:JAVA_HOME="D:\Java\jdk21\jdk-21.0.13.1+2"
.\gradlew.bat assembleRelease --no-daemon

# 验证 APK 签名
apksigner verify --print-certs mobile\android\app\build\outputs\apk\release\app-release.apk
```

---

## 12. 给下一位 Codex / 自己的接手提示

1. 先读本文件 + `README.md` + `docs/项目转APK实现说明.md`
2. 在任何修改前先看 `git status`，不要把运行态的 `herb-knowledge.db` 流量记录误提交
3. 不打印 `.env`、`env.mobile`、`keystore.properties`、`keystore.pass` 的内容
4. 修改 APK 后必须重新构建并验证：
   - `/health`
   - `/api/herbs`
   - `/api/ai-engine/rag` / `/api/ai-engine/agent`
   - `/api/knowledge/graph-data`
   - 相机、文件选择、知识图谱 SQLite 兜底
5. 提交后同步 `origin/main` 和 `sjtj/sjk-latest`
