/**
 * 修补 capacitor-nodejs 1.0.0-beta.10 的两个问题：
 * 1) Gradle 9 需要 proguard-android-optimize.txt；
 * 2) 插件每次启动都会把整个 nodejs 工程从 APK 重新复制到内部存储，
 *    工程较大时冷启动很慢。这里改为仅在首次安装/升级时复制。
 * 用法: node scripts/patch-nodejs-plugin.mjs（可重复执行）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..', 'node_modules', 'capacitor-nodejs', 'android');

function patchFile(file, transform, marker) {
  if (!fs.existsSync(file)) {
    console.warn('[patch-plugin] 跳过（文件不存在）:', file);
    return;
  }
  let src = fs.readFileSync(file, 'utf8');
  if (src.includes(marker)) {
    console.log('[patch-plugin] 已是修补版本:', path.basename(file));
    return;
  }
  const next = transform(src);
  if (next === src) {
    console.warn('[patch-plugin] 未匹配到补丁位置:', file);
    return;
  }
  fs.writeFileSync(file, next);
  console.log('[patch-plugin] 已修补:', path.basename(file));
}

// 1) proguard 文件兼容 Gradle 9
patchFile(
  path.join(pluginRoot, 'build.gradle'),
  (s) => s.replace(/proguard-android\.txt/g, 'proguard-android-optimize.txt'),
  'proguard-android-optimize.txt'
);

// 2) 只在首次启动或升级后复制 Node 工程
const javaFile = path.join(
  pluginRoot,
  'src', 'main', 'java', 'net', 'hampoelz', 'capacitor', 'nodejs', 'CapacitorNodeJS.java'
);
patchFile(
  javaFile,
  (s) => {
    const oldBlock = `        boolean success = true;
        if (FileOperations.ExistsPath(projectPath) && isAppUpdated()) {
            success = FileOperations.DeleteDir(projectPath);
        }
        success &= FileOperations.CopyAssetDir(assetManager, nodeAssetDir, projectPath);

        if (FileOperations.ExistsPath(modulesPath) && isAppUpdated()) {
            success = FileOperations.DeleteDir(modulesPath);
        }
        success &= FileOperations.CopyAssetDir(assetManager, modulesAssetDir, modulesPath);`;
    const newBlock = `        boolean success = true;
        boolean appUpdated = isAppUpdated();
        boolean needProjectCopy = appUpdated || !FileOperations.ExistsPath(projectPath);
        boolean needModulesCopy = appUpdated || !FileOperations.ExistsPath(modulesPath);

        if (FileOperations.ExistsPath(projectPath) && appUpdated) {
            success = FileOperations.DeleteDir(projectPath);
        }
        if (needProjectCopy) {
            success &= FileOperations.CopyAssetDir(assetManager, nodeAssetDir, projectPath);
        }

        if (FileOperations.ExistsPath(modulesPath) && appUpdated) {
            success = FileOperations.DeleteDir(modulesPath);
        }
        if (needModulesCopy) {
            success &= FileOperations.CopyAssetDir(assetManager, modulesAssetDir, modulesPath);
        }`;
    return s.replace(oldBlock, newBlock);
  },
  'boolean needProjectCopy'
);
