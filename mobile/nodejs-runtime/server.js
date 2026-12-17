/**
 * 神农AI 手机本地版 · Node 后端入口（Capacitor-NodeJS / nodejs-mobile 运行时，Node 18）
 * SQLite 通过 sql.js (WASM) 运行，数据库文件放在应用私有数据目录。
 */
const path = require('path');
const fs = require('fs');

// Android 打包会忽略以点号开头的文件，因此移动端配置以 env.mobile 承载
// （由 scripts/prepare-nodejs.mjs 在打包时从 backend/.env 复制，且不进 git）。
try {
  const dotenv = require('dotenv');
  const mobileEnv = path.join(__dirname, 'backend', 'env.mobile');
  if (fs.existsSync(mobileEnv)) dotenv.config({ path: mobileEnv });
} catch (e) {
  console.error('[server] 读取移动端配置失败:', e.message);
}

const appRoot = __dirname; // www/nodejs（运行时运行在可写目录）

let dataPath = process.env.DATADIR || null; // Capacitor-NodeJS 注入的持久化数据目录（升级 App 不会被清理）
if (!dataPath) {
  try {
    dataPath = require('bridge').getDataPath();
  } catch (e) { /* 非 Capacitor-NodeJS 环境（本地调试） */ }
}
if (!dataPath) dataPath = path.join(appRoot, 'device-data');
dataPath = path.resolve(dataPath);
if (!fs.existsSync(dataPath)) fs.mkdirSync(dataPath, { recursive: true });

// 1) SQLite：强制走 sql.js (wasm) 引擎；首次启动把内置种子库复制到可写数据目录
process.env.SQLITE_ENGINE = 'wasm';
const seedDb = path.join(appRoot, 'backend', 'data', 'herb-knowledge.db');
const dbPath = path.join(dataPath, 'herb-knowledge.db');
if (!fs.existsSync(dbPath) && fs.existsSync(seedDb)) {
  try {
    fs.copyFileSync(seedDb, dbPath);
  } catch (e) {
    console.error('[server] 复制 SQLite 种子库失败:', e.message);
  }
}
process.env.SQLITE_PATH = dbPath;

// 2) 端口与运行环境（修改此端口时需同步修改 www/index.html 里的 3001）
process.env.PORT = process.env.PORT || '3001';
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

console.log('[server] 启动神农AI 本地后端: dataPath=' + dataPath + ', db=' + dbPath);

// 3) 启动原有 Express 后端（读取 backend/.env 中配置的 DeepSeek / Neo4j 凭据）
const SimpleApp = require('./backend/src/app-simple.js');
const app = new SimpleApp();
app.start().catch(function (err) {
  console.error('[server] 启动失败:', err && err.stack ? err.stack : err);
});
