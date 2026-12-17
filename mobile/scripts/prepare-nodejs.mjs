/**
 * 组装 Capacitor-NodeJS 使用的 nodejs 工程到 mobile/www/nodejs
 * 用法: node scripts/prepare-nodejs.mjs [--no-uploads] [--no-env]
 */
import {
  cpSync, rmSync, mkdirSync, existsSync, copyFileSync, writeFileSync, statSync, readdirSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(__dirname, '..');
const ROOT = path.resolve(MOBILE, '..');
const OUT = path.join(MOBILE, 'www', 'nodejs');

const args = process.argv.slice(2);
const withUploads = !args.includes('--no-uploads');
const withEnv = !args.includes('--no-env');

function dirSizeMb(dir) {
  let total = 0;
  const walk = (p) => {
    for (const name of readdirSync(p)) {
      const fp = path.join(p, name);
      const st = statSync(fp);
      if (st.isDirectory()) walk(fp); else total += st.size;
    }
  };
  if (existsSync(dir)) walk(dir);
  return Math.round(total / 1048576 * 10) / 10;
}

console.log('[prepare] 清理输出目录:', OUT);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 'backend'), { recursive: true });
mkdirSync(path.join(OUT, 'frontend'), { recursive: true });

// 1) 后端源码 + 数据 + 公共资源
cpSync(path.join(ROOT, 'backend', 'src'), path.join(OUT, 'backend', 'src'), { recursive: true });
cpSync(path.join(ROOT, 'backend', 'data'), path.join(OUT, 'backend', 'data'), { recursive: true });
if (existsSync(path.join(ROOT, 'backend', 'public'))) {
  cpSync(path.join(ROOT, 'backend', 'public'), path.join(OUT, 'backend', 'public'), { recursive: true });
}

// 2) 前端静态页面
cpSync(path.join(ROOT, 'frontend'), path.join(OUT, 'frontend'), { recursive: true });

// 3) node_modules（剪掉 Android 不需要的原生模块与 sql.js 多余构建产物）
const nmSrc = path.join(ROOT, 'backend', 'node_modules');
const nmDest = path.join(OUT, 'node_modules');
if (existsSync(nmSrc)) {
  const skipTop = new Set(['sqlite3', 'better-sqlite3', 'node-gyp']);
  cpSync(nmSrc, nmDest, {
    recursive: true,
    filter: (srcPath) => {
      const rel = path.relative(nmSrc, srcPath);
      if (!rel) return true;
      if (srcPath.endsWith('.gz')) return false; /* Android 资源合并会与同名文件冲突 */
      const parts = rel.split(path.sep);
      const top = parts[0];
      if (skipTop.has(top)) return false;
      if (top === 'sql.js') {
        const rel2 = parts.slice(1).join('/');
        return rel2 === '' || rel2 === 'package.json' || rel2 === 'dist' || rel2 === 'dist/sql-wasm.js' || rel2 === 'dist/sql-wasm.wasm';
      }
      return true;
    }
  });
}

// 4) 上传的药材图片/视频（可选）
if (withUploads && existsSync(path.join(ROOT, 'backend', 'uploads'))) {
  const skipUpload = new Set(['tmp-admin-agent', '_media_backups']);
  cpSync(path.join(ROOT, 'backend', 'uploads'), path.join(OUT, 'backend', 'uploads'), {
    recursive: true,
    filter: (srcPath) => {
      const rel = path.relative(path.join(ROOT, 'backend', 'uploads'), srcPath);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      return !skipUpload.has(top);
    }
  });
}

// 5) .env（含 DeepSeek / Neo4j 凭据；仅打进本地 APK，不上传 git）
const envSrc = path.join(ROOT, 'backend', '.env');
if (withEnv) {
  if (existsSync(envSrc)) {
    copyFileSync(envSrc, path.join(OUT, 'backend', '.env'));
    copyFileSync(envSrc, path.join(OUT, 'backend', 'env.mobile'));
    console.log('[prepare] 已复制 backend/.env');
  } else {
    console.warn('[prepare] 警告：未找到 backend/.env，APK 内将没有 API Key / Neo4j 配置');
  }
}

// 6) Node 工程入口 + package.json
copyFileSync(path.join(MOBILE, 'nodejs-runtime', 'server.js'), path.join(OUT, 'server.js'));
writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({
  name: 'shennong-local-backend',
  version: '1.0.0',
  private: true,
  main: './server.js'
}, null, 2));

console.log('[prepare] 完成：nodejs 工程大小约 ' + dirSizeMb(OUT) + ' MB');
