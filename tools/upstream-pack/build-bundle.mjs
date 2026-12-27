#!/usr/bin/env node
// 下载上游指定 tag 源码 -> npm ci 生产依赖（跳过 Chromium 下载） -> 兼容补丁 -> 打预构建 zip 与 meta
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { patchServer } from './patch-lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cacheRoot = path.join(__dirname, '.cache');

function parseArgs(argv) {
  const out = { tag: 'v5.29.0', outDir: path.resolve(__dirname, '../../core/src/main/assets') };
  for (let i = 2; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!v) throw new Error(`参数缺少值: ${k}`);
    if (k === '--tag') out.tag = v;
    else if (k === '--out') out.outDir = path.resolve(v);
    else throw new Error(`未知参数: ${k}`);
  }
  return out;
}

function downloadUpstreamZip(tag, zipPath) {
  if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 2_000_000) {
    try {
      new AdmZip(zipPath);
      console.log(`[cache] 复用已下载上游 zip: ${zipPath}`);
      return;
    } catch {
      fs.rmSync(zipPath, { force: true });
    }
  }
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  const urls = [
    `https://codeload.github.com/akiralereal/iptv/zip/refs/tags/${encodeURIComponent(tag)}`,
    `https://gh-proxy.com/https://github.com/akiralereal/iptv/archive/refs/tags/${encodeURIComponent(tag)}.zip`,
  ];
  for (const url of urls) {
    console.log(`[download] 拉取上游源码 ${url}`);
    const r = spawnSync(process.platform === 'win32' ? 'curl.exe' : 'curl', ['-sSL', '--connect-timeout', '20', '--max-time', '240', '--retry', '3', '--retry-all-errors', '-o', zipPath, url], { encoding: 'utf8' });
    if (r.status === 0 && fs.existsSync(zipPath) && fs.statSync(zipPath).size > 2_000_000) {
      try { new AdmZip(zipPath); console.log('[download] 完成'); return; } catch {}
    }
    fs.rmSync(zipPath, { force: true });
  }
  throw new Error(`无法下载上游 ${tag} 源码 zip`);
}

function runNpmCi(srcDir) {
  const args = ['ci', '--omit=dev', '--no-audit', '--no-fund', '--fetch-retries=5', '--fetch-timeout=300000', '--registry=https://registry.npmmirror.com'];
  const env = { ...process.env, PUPPETEER_SKIP_DOWNLOAD: 'true', PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: 'true' };
  const run = (npmArgs) => process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...npmArgs], { cwd: srcDir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 900_000 })
    : spawnSync('npm', npmArgs, { cwd: srcDir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 900_000 });
  console.log(`[npm ci] 安装生产依赖（跳过 Chromium 下载）...`);
  let r = run(args);
  if (r.status !== 0) {
    console.log('[npm ci] npmmirror 失败，回退默认 registry 重试一次...');
    r = run(['ci', '--omit=dev', '--no-audit', '--no-fund', '--fetch-retries=5']);
  }
  if (r.status !== 0) {
    throw new Error(`npm ci 失败（退出码 ${r.status}）：\n${(r.stdout || '').slice(-2000)}\n${(r.stderr || '').slice(-3000)}`);
  }
  console.log('[npm ci] 完成');
}

const args = parseArgs(process.argv);
fs.mkdirSync(args.outDir, { recursive: true });

const zipCachePath = path.join(cacheRoot, `iptv-${args.tag}.zip`);
downloadUpstreamZip(args.tag, zipCachePath);

const extractDir = path.join(cacheRoot, `extract-${args.tag}`);
fs.rmSync(extractDir, { recursive: true, force: true });
new AdmZip(zipCachePath).extractAllTo(extractDir, true);

const topDirs = fs.readdirSync(extractDir, { withFileTypes: true }).filter(e => e.isDirectory());
const srcRoot = topDirs.map(e => path.join(extractDir, e.name)).find(p => fs.existsSync(path.join(p, 'package.json')));
if (!srcRoot) throw new Error('解压后的目录中未找到 package.json');

runNpmCi(srcRoot);

const patchedDir = path.join(cacheRoot, `patched-${args.tag}`);
const patchResult = await patchServer({ srcDir: srcRoot, outDir: patchedDir, bridgeMode: 'stub' });
console.log(`[patch] 完成，转换正则文件数：${patchResult.convertedFiles.length}`);

const outZipPath = path.join(args.outDir, 'server-bundle.zip');
const zip = new AdmZip();
zip.addLocalFolder(patchedDir);
zip.writeZip(outZipPath);

const zipBuf = fs.readFileSync(outZipPath);
const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
const meta = {
  upstreamVersion: patchResult.packageVersion,
  upstreamTag: args.tag,
  patchVersion: 1,
  sha256,
  entry: 'bootstrap.mjs',
  sizeBytes: zipBuf.length,
  builtAt: new Date().toISOString(),
};
const metaPath = path.join(args.outDir, 'server-bundle-meta.json');
fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');

console.log(JSON.stringify({ ok: true, zip: outZipPath, metaPath, meta }, null, 2));
