# 项目转 APK 实现说明与技术栈

本文说明「神农AI」从 Web + Node.js 项目转换为 Android APK 的实现方式、技术栈，以及它与普通原生 Android 开发的主要区别。

---

## 1. 方案目标

将现有项目打包成一个可在自己手机上独立运行的 Android APK：

- 不依赖 CloudBase 托管即可运行
- 前端页面在手机本地加载
- Express 后端在手机本地运行
- SQLite 数据库在手机本地运行
- 继续连接远程 Neo4j AuraDB、DeepSeek、DashScope
- 保留药材查询、详情、知识图谱、AI 问答、方剂库、药材识别、后台管理等功能
- 作为个人使用包，不面向应用商店发布

---

## 2. 总体架构

整体采用「Android WebView 外壳 + 内置 Node.js 后端 + Web 前端」的结构：

```text
Android APK
└── Capacitor Android 容器
    ├── Capacitor WebView
    │   ├── 启动页 www/index.html
    │   └── 加载 http://127.0.0.1:3001/index.html
    ├── Capacitor-NodeJS（nodejs-mobile）
    │   └── 运行 Express 后端 server.js
    │       ├── 本地 SQLite（sql.js WASM）
    │       ├── 连接远程 Neo4j AuraDB
    │       ├── 调用 DeepSeek / DashScope API
    │       └── 托管 frontend 静态页面与 uploads 素材
    └── Android 原生层
        ├── MainActivity / WebChromeClient
        ├── 相机权限与本地来源授权
        └── 图标、签名、版本信息
```

### 启动流程

1. 用户点击桌面图标启动 App
2. Android 启动 Capacitor `MainActivity`
3. `Capacitor-NodeJS` 将 APK 内的 `assets/public/nodejs` 解压到应用私有目录（仅首次安装或升级时执行）
4. `server.js` 启动 Express 服务，监听 `127.0.0.1:3001`
5. `server.js` 初始化本地 SQLite（WASM），首次启动复制种子数据库
6. Capacitor WebView 加载 `mobile/www/index.html` 启动页
7. 启动页轮询 `http://127.0.0.1:3001/health`
8. 服务就绪后，WebView 跳转到 `http://127.0.0.1:3001/index.html`
9. 后续页面和 API 请求都在本地同源地址下完成

### 数据流向

- 首页、药材查询、搜索、详情等列表数据：读取手机本地 SQLite
- 药材图谱、AI 问答：优先使用远程 Neo4j / DeepSeek / DashScope
- 知识图谱接口异常或超时：自动回退到手机本地 SQLite 构建图谱数据
- 管理员新增 / 修改 / 删除药材：同步写 Neo4j 与本地 SQLite
- 药材图片、视频：存放在 APK 内置的 `backend/uploads`，由本地 Express 提供访问

---

## 3. 技术栈

| 层级 | 技术 | 用途 |
|---|---|---|
| Android 外壳 | Capacitor 9.2 | 创建 Android 工程、WebView 容器、插件桥接 |
| 本地 Node 运行时 | Capacitor-NodeJS 1.0.0-beta.10（nodejs-mobile，Node 18） | 在 Android 内运行 Express 后端 |
| Android 构建 | Gradle 9.8、Android Gradle Plugin、JDK 21、Android SDK 37 | 编译 APK、打包资源、签名 |
| 应用最低版本 | minSdk 26 | 支持 Android 8.0 及以上 |
| ABI | arm64-v8a | 仅保留主流 64 位 ARM 设备，减小 APK 体积 |
| 后端框架 | Express 4 | 提供 API、静态前端和 uploads 访问 |
| 本地数据库 | sql.js 1.17（WASM） | 在 Node.js 中运行 SQLite，无需原生 SQLite 动态库 |
| 远程图数据库 | Neo4j AuraDB + neo4j-driver 6 | 知识图谱与图谱查询 |
| AI 模型调用 | axios + DeepSeek / DashScope HTTP API | 问答、识别、管理助手等 |
| 前端 | HTML / CSS / 原生 JavaScript | 页面渲染与交互 |
| 图表 | ECharts | 首页数据看板、地图视图、访问统计 |
| 图标 | Font Awesome CDN | 页面图标（需要网络；加载失败时降级为空图标） |
| Markdown 渲染 | marked CDN | AI 回答 Markdown 渲染（加载失败时降级为纯文本） |
| 签名工具 | keytool + apksigner | 生成 release 证书、验证 APK 签名 |
| 打包脚本 | Node.js 脚本 + npm | 组装 nodejs 工程、复制前端、裁剪依赖、修补插件 |

---

## 4. 关键实现

### 4.1 本地 Node 服务入口

文件：`mobile/nodejs-runtime/server.js`

作用：

- 获取 Capacitor-NodeJS 注入的持久化目录 `DATADIR`
- 强制设置 `SQLITE_ENGINE=wasm`
- 首次启动时将 APK 内置的 `backend/data/herb-knowledge.db` 复制到应用私有数据目录
- 设置 `SQLITE_PATH`、`PORT=3001`、`NODE_ENV=production`
- 加载移动端配置文件 `backend/env.mobile`
- 启动原有 `backend/src/app-simple.js`

数据目录优先使用 `DATADIR`，这样 App 升级时会保留用户本地 SQLite 数据；卸载 App 时系统会清理应用私有目录。

### 4.2 SQLite WASM 兼容层

文件：`backend/src/config/sqlite-compat.js`

原后端使用原生 `sqlite3` 模块，但 Android 上的 nodejs-mobile 无法直接使用桌面端原生扩展。

兼容层的处理方式：

- 桌面端仍优先加载原生 `sqlite3`
- 设置 `SQLITE_ENGINE=wasm` 或原生模块加载失败时，切换为 `sql.js`
- 实现 node-sqlite3 的常用接口：`Database`、`run`、`get`、`all`、`exec`、`close`、`serialize`、`parallelize`
- 同一个数据库文件共享同一份内存数据库实例
- 写入后延迟 100ms 持久化，进程退出时再执行一次 flush
- `exec` 使用 `db.exec()`，支持一次执行多条 SQL

### 4.3 移除桌面端重量级依赖

为了让 APK 能稳定运行：

- 移除了 LangChain 相关依赖（`@langchain/*`、`langchain`）
- 移除了 `better-sqlite3`
- 新增 `backend/src/services/deepseekClient.js`
  - 使用 axios 直接请求 DeepSeek `/chat/completions`
  - 保持 `.invoke(messages)` 调用形式，替换原 `ChatOpenAI`
- `agentService.js`、`adminAgentService.js`、`ragServiceV2.js` 改为使用新的客户端

这样可以减少原生模块和复杂依赖链，让 APK 内的 `node_modules` 更可控。

### 4.4 Android WebView 配置

配置文件：`mobile/capacitor.config.json`

关键配置：

- `androidScheme: "http"`
- `cleartext: true`
- `allowNavigation: ["127.0.0.1", "localhost"]`
- `CapacitorNodeJS.nodeDir: "nodejs"`

原因：

- 本地 Node 服务运行在 `http://127.0.0.1:3001`
- Capacitor 默认只允许 WebView 在应用自身来源内导航
- 必须把 `127.0.0.1` 加入 `allowNavigation`，否则启动页跳转会被当成外部链接交给系统浏览器

### 4.5 摄像头权限

文件：`mobile/android/app/src/main/java/com/shennong/ai/MainActivity.java`

- 启动时申请 `CAMERA` 权限
- 自定义 `BridgeWebChromeClient`
- 当 `PermissionRequest` 来源为 `http://127.0.0.1:3001` 或 `http://localhost:3001` 且已获得相机权限时，调用 `request.grant(...)`
- 其他来源交回 Capacitor 默认处理

文件上传和视频选择使用 Capacitor 自带的 `onShowFileChooser` 文件选择流程。

### 4.6 打包资产组装

脚本：`mobile/scripts/prepare-nodejs.mjs`

主要工作：

1. 清空并重建 `mobile/www/nodejs`
2. 复制 `backend/src`、`backend/data`、`backend/public`、`frontend`、`backend/uploads`（跳过 `tmp-admin-agent`、`_media_backups`）
3. 裁剪 `node_modules`：
   - 跳过 `sqlite3`、`better-sqlite3`、`node-gyp`
   - `sql.js` 仅保留运行所需文件
   - 跳过 `.gz` 文件，避免 Android 资源合并冲突
4. 复制 `backend/.env`
   - 同时生成 `backend/env.mobile`
   - 原因：Android AAPT 会忽略以 `.` 开头的文件，`.env` 无法进入 APK
   - `server.js` 启动时读取 `env.mobile`
   - `env.mobile` 只在打包产物中存在，不进入 git
5. 复制 `nodejs-runtime/server.js`
6. 生成 `package.json`，入口指向 `server.js`

### 4.7 Capacitor-NodeJS 插件修补

脚本：`mobile/scripts/patch-nodejs-plugin.mjs`

修补两个问题：

1. 将插件 Gradle 中的 `proguard-android.txt` 替换为 `proguard-android-optimize.txt`，兼容 Gradle 9
2. 原插件每次启动都会把约 200MB 的 nodejs 工程重新从 APK 复制到内部存储
   - 改为仅首次安装或 App 升级后复制
   - 后续启动直接复用已有文件，避免每次冷启动都复制大文件

### 4.8 知识图谱的本地兜底

文件：`backend/src/routes/knowledge-graph.js`

原先 `/api/knowledge/graph-data` 完全依赖 Neo4j，一次完整图谱构建包含多次串行查询；手机网络访问 AuraDB 较慢时可能超过前端超时。

优化：

- 应用启动时预热完整的图谱缓存
- Neo4j 图谱查询设置 25 秒超时
- Neo4j 失败或超时后，自动从本地 SQLite 构建图谱数据
- `/api/knowledge/region-distribution` 同样增加 SQLite 兜底
- 前端图谱接口超时放宽到 60 秒，地区分布接口放宽到 30 秒

SQLite 兜底可生成约 512 个节点、2625 条关系，耗时约 0.08 秒。

### 4.9 应用图标

源图：`pics/Alogo.png`

生成 Android 需要的多密度图标：

- `mipmap-*/ic_launcher.png`
- `mipmap-*/ic_launcher_round.png`
- `mipmap-*/ic_launcher_foreground.png`
- `mipmap-anydpi-v26/ic_launcher.xml`
- `mipmap-anydpi-v26/ic_launcher_round.xml`

自适应图标使用浅色背景 + 深绿色 Logo 前景。

### 4.10 签名与版本

- 正式包版本：`1.0.3`（versionCode `4`）
- 签名证书信息：
  - `CN=Junkang Shen`
  - `O=Shengnong-AI`
  - `OU=Zijin College`
  - `L=Nanjing`
  - `ST=Jiangsu`
  - `C=CN`
- 签名文件保存在本地 `mobile/signing/` 目录
- 该目录和 `keystore.properties`、`keystore.pass` 均已加入 `.gitignore`，不会提交到 git
- 正式包与旧 debug 包签名不同，不能直接覆盖安装；更换签名需要先卸载旧版

---

## 5. 与普通 Android 原生开发的区别

| 对比项 | 普通 Android 开发 | 本项目 APK |
|---|---|---|
| 开发语言 | Kotlin / Java | JavaScript / HTML / CSS + Node.js |
| UI 实现 | Jetpack Compose 或 XML 布局 | WebView 加载现有前端页面 |
| 页面渲染 | Android 原生 View | Web 页面渲染，使用浏览器 CSS / DOM |
| 后端逻辑 | 编译进 APK 的 Java / Kotlin 代码，或请求远端 API | 完整 Express 服务打包在 APK 内，由 nodejs-mobile 启动 |
| 数据库 | Room / 原生 SQLite / 服务器数据库 | sql.js（WASM）在本地 Node 进程内运行 SQLite |
| 本地服务 | 通常没有；直接调用远程 API | 本机启动 `127.0.0.1:3001` HTTP 服务 |
| 网络请求 | Retrofit / OkHttp 请求远程 API | WebView 同源请求本地 Express，Express 再请求远程 Neo4j / AI API |
| 依赖管理 | Gradle / Maven | Gradle（Android 壳）+ npm（Node 后端）两套依赖体系 |
| 原生能力 | 直接调用 Android SDK | 通过 Capacitor 插件、WebChromeClient、WebView 权限桥接 |
| 调试方式 | Android Studio、Logcat、断点 | Android Logcat 中的 `NodeJS-Engine` 日志 + WebView DevTools + Express 日志 |
| 启动方式 | 原生 Activity / Compose 直接渲染页面 | 启动页轮询本地 `/health`，就绪后跳转 WebView |
| 数据库迁移 | Room Migration / 服务端迁移 | 首次启动复制内置 `.db`，后续保留应用私有目录数据 |
| 静态资源 | 原生资源 / assets | 直接复用原有 `frontend`、`uploads`、`backend/public` |
| 打包流程 | 只需 Gradle 编译 | 先 Node 脚本组装 `www/nodejs`，再 Capacitor 同步，再 Gradle 打包 |
| 体积控制 | 取决于原生代码和依赖 | 主要体积来自 Node 依赖、前端资源和内置 uploads 素材 |
| 权限处理 | Manifest + 原生运行时权限 API | Manifest + Capacitor-NodeJS 权限 + 自定义 WebChromeClient 授权 |
| 签名机制 | 相同，使用 keystore / apksigner | 相同；证书和签名文件同样需要离线备份 |
| 适用场景 | 高性能、强原生交互、长期上架应用 | 快速把现有 Web + Node 项目变成个人可安装 App |

---

## 6. 构建步骤

### 6.1 环境要求

- JDK 21
- Android SDK（platform 37、build-tools 37.0.0、platform-tools）
- Node.js
- Windows 下需要设置 Gradle 环境变量

### 6.2 组装与构建

```powershell
cd D:\K5\Herb-v1.3\mobile

# 安装依赖（会自动执行 patch-nodejs-plugin）
npm install

# 组装本地 Node 工程
npm run prepare:node

# 同步网页资源到 Android 工程
npx cap sync android

# 编译 release APK
cd android
$env:ANDROID_HOME="D:\Android\Sdk"
$env:ANDROID_SDK_ROOT="D:\Android\Sdk"
$env:JAVA_HOME="D:\Java\jdk21\jdk-21.0.13.1+2"
.\gradlew.bat assembleRelease --no-daemon
```

产物位置：`mobile/android/app/build/outputs/apk/release/app-release.apk`

分发用 APK 复制位置：`mobile/dist/shennong-ai-arm64-release.apk`

### 6.3 签名文件

签名配置从 `mobile/signing/keystore.properties` 读取，包含：

- `storeFile`：keystore 文件路径
- `storePassword`：keystore 密码
- `keyAlias`：密钥别名
- `keyPassword`：密钥密码

注意：

- `mobile/signing/` 已被 `.gitignore` 忽略
- 不要把 keystore、密码文件提交到 git
- 需要离线备份签名文件；丢失后无法对已安装应用进行覆盖升级

### 6.4 验证签名

```powershell
apksigner verify --print-certs mobile/dist/shennong-ai-arm64-release.apk
```

应看到：

```text
CN=Junkang Shen, O=Shengnong-AI, OU=Zijin College, L=Nanjing, ST=Jiangsu, C=CN
```

---

## 7. 已知限制与注意事项

1. **包含 API 配置**
   - APK 内包含 `env.mobile`，其中有 DeepSeek / Neo4j / DashScope 等配置
   - APK 可被解压查看，因此仅适合个人使用，不要公开分发或上传到公共仓库

2. **联网依赖**
   - 远程 Neo4j、DeepSeek、DashScope 仍需要网络
   - 无网时：本地 SQLite 页面仍可浏览，知识图谱会走本地 SQLite 兜底
   - Font Awesome、marked 使用 CDN，CDN 不可达时图标或 Markdown 渲染会降级

3. **仅支持 arm64-v8a**
   - 当前 APK 只包含 arm64-v8a 原生库
   - 老款 32 位 Android 设备无法安装

4. **体积较大**
   - 当前 APK 约 217MB
   - 主要体积来自 nodejs 运行环境、依赖和内置 uploads 图片视频
   - 如需减小体积，可以去掉部分视频素材或改为在线加载

5. **首次启动较慢**
   - 首次安装或升级后需要复制约 200MB 资源到应用私有目录
   - 修补插件后，后续冷启动不再重复复制

6. **WebView 视觉降级**
   - 液态玻璃的 SVG 折射效果依赖 Chromium WebView 能力
   - 在部分 Android WebView 上会退化为普通模糊玻璃效果，但功能和布局不受影响

7. **数据只属于当前设备**
   - 手机本地 SQLite 修改只影响当前手机
   - 卸载 App 会清空本地数据
   - 覆盖安装升级会保留本地数据
   - 其他设备通过后台新增的药材，不会自动同步到当前手机的本地 SQLite 列表

8. **Web 调试能力**
   - release 包默认关闭 WebView 调试开关
   - 如需调试，应使用 debug 包或临时构建 debuggable 版本

---

## 8. 关键文件索引

| 文件 | 说明 |
|---|---|
| `mobile/capacitor.config.json` | Capacitor 配置、本地导航白名单 |
| `mobile/www/index.html` | APK 启动页与健康检查 |
| `mobile/nodejs-runtime/server.js` | 本地 Node 服务入口 |
| `mobile/scripts/prepare-nodejs.mjs` | 组装 nodejs 工程和静态资源 |
| `mobile/scripts/patch-nodejs-plugin.mjs` | 修补 Capacitor-NodeJS 插件 |
| `mobile/android/app/src/main/java/com/shennong/ai/MainActivity.java` | Android 主 Activity、相机权限授权 |
| `mobile/android/app/build.gradle` | 版本、ABI、release 签名配置 |
| `backend/src/config/sqlite-compat.js` | SQLite WASM 兼容层 |
| `backend/src/services/deepseekClient.js` | DeepSeek HTTP 客户端 |
| `backend/src/routes/knowledge-graph.js` | 图谱接口与 SQLite 兜底 |
| `frontend/js/herb-pages.js` | 前端页面渲染与接口超时配置 |
