import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PORTABLE_SRC_DIR = path.join(ROOT_DIR, 'portable');
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const STAGE_DIR = path.join(RELEASE_DIR, 'Signal-Breaker-SG4-Portable');
const ZIP_PATH = path.join(RELEASE_DIR, 'Signal-Breaker-SG4-Portable-v3.0.zip');

function assertExists(p, hint) {
  if (!fs.existsSync(p)) {
    console.error(`[build-portable] Missing required path: ${p}${hint ? ` (${hint})` : ''}`);
    process.exit(1);
  }
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function writeUtf8WithBom(srcFile, dstFile) {
  let content = fs.readFileSync(srcFile, 'utf8');
  if (content.startsWith('\uFEFF')) {
    content = content.slice(1);
  }
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const body = Buffer.from(content, 'utf8');
  fs.writeFileSync(dstFile, Buffer.concat([bom, body]));
}

function writeCrlfUtf8(srcFile, dstFile) {
  const content = fs.readFileSync(srcFile, 'utf8').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(dstFile, content, 'utf8');
}

function walkStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = walkStats(p);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += fs.statSync(p).size;
    }
  }
  return { files, bytes };
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

// 1. Verify prerequisites
assertExists(path.join(DIST_DIR, 'index.html'), 'run `npm.cmd run build` first');
assertExists(path.join(PORTABLE_SRC_DIR, 'app-server.ps1'));
assertExists(path.join(PORTABLE_SRC_DIR, 'Start-SignalBreaker.bat'));
assertExists(path.join(PORTABLE_SRC_DIR, 'README-便携版使用说明.txt'));

// 2. Clean & stage release/Signal-Breaker-SG4-Portable/
fs.mkdirSync(RELEASE_DIR, { recursive: true });
fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.rmSync(ZIP_PATH, { force: true });

fs.mkdirSync(STAGE_DIR, { recursive: true });
const stageAppDir = path.join(STAGE_DIR, 'app');
copyDirRecursive(DIST_DIR, stageAppDir);

// Preserve UTF-8 BOM on app-server.ps1 for Windows PowerShell 5.1 & CRLF on Start-SignalBreaker.bat
writeUtf8WithBom(
  path.join(PORTABLE_SRC_DIR, 'app-server.ps1'),
  path.join(STAGE_DIR, 'app-server.ps1'),
);
writeCrlfUtf8(
  path.join(PORTABLE_SRC_DIR, 'Start-SignalBreaker.bat'),
  path.join(STAGE_DIR, 'Start-SignalBreaker.bat'),
);
fs.copyFileSync(
  path.join(PORTABLE_SRC_DIR, 'README-便携版使用说明.txt'),
  path.join(STAGE_DIR, 'README-便携版使用说明.txt'),
);

// Create userdata/ folder with a non-intrusive marker note so Compress-Archive preserves the directory
const userdataDir = path.join(STAGE_DIR, 'userdata');
fs.mkdirSync(userdataDir, { recursive: true });
fs.writeFileSync(
  path.join(userdataDir, '存档目录说明.txt'),
  '首次运行 Start-SignalBreaker.bat 并开始学习后，进度将自动保存在本目录的 save.json 中（旧版本自动备份为 save.bak.json）。\r\n从 v1.0 / v2.0 升级到 v3.0 时，只需把旧版的 save.json 复制到本目录即可无缝继承全部记忆进度。\r\n',
  'utf8',
);

// 3. Verify all manifest-declared packs & audio sprites exist inside staged app/
const manifestPath = path.join(stageAppDir, 'data', 'manifest.json');
assertExists(manifestPath, 'missing app/data/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const packSummaries = [];
let totalWords = 0;
for (const pack of manifest.packs || []) {
  const relFile = String(pack.file || '').replace(/^\.\//, '');
  const fullPackPath = path.join(stageAppDir, relFile);
  assertExists(fullPackPath, `missing pack ${pack.id} declared in manifest.json`);
  const arr = JSON.parse(fs.readFileSync(fullPackPath, 'utf8'));
  const count = Array.isArray(arr) ? arr.length : 0;
  totalWords += count;
  packSummaries.push(`${pack.tier}:${count}`);
}

const audioManifestPath = path.join(
  stageAppDir,
  String(manifest.audioManifest || './data/audio-manifest.json').replace(/^\.\//, ''),
);
assertExists(audioManifestPath, 'missing audio-manifest.json');
const audioManifest = JSON.parse(fs.readFileSync(audioManifestPath, 'utf8'));
const spriteEntries = Object.entries(audioManifest.sprites || {});
let spriteTotalBytes = 0;
for (const [spriteId, relPath] of spriteEntries) {
  const fullSpritePath = path.join(stageAppDir, String(relPath).replace(/^\.\//, ''));
  assertExists(fullSpritePath, `missing audio sprite "${spriteId}" referenced in audio-manifest.json`);
  spriteTotalBytes += fs.statSync(fullSpritePath).size;
}
const clipCount = Object.keys(audioManifest.clips || {}).length;

// 4. Compress to release/Signal-Breaker-SG4-Portable-v2.0.zip via PowerShell Compress-Archive
const psCmd = `Compress-Archive -Path '${STAGE_DIR.replace(/'/g, "''")}' -DestinationPath '${ZIP_PATH.replace(/'/g, "''")}' -Force`;
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], {
  stdio: 'inherit',
});

assertExists(ZIP_PATH, 'Compress-Archive failed to produce ZIP');

// 5. Print build summary
const stageStats = walkStats(STAGE_DIR);
const zipSize = fs.statSync(ZIP_PATH).size;

console.log('[build-portable] Portable v3.0 package built successfully!');
console.log(`  Stage dir  : ${STAGE_DIR}`);
console.log(`  Stage size : ${stageStats.files} files, ${formatMiB(stageStats.bytes)}`);
console.log(`  ZIP output : ${ZIP_PATH} (${formatMiB(zipSize)})`);
console.log(`  Packs      : ${totalWords} words (${packSummaries.join(', ')})`);
console.log(`  Audio      : ${spriteEntries.length} MP3 sprites (${formatMiB(spriteTotalBytes)}), ${clipCount} mapped UK clips`);
