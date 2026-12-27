import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import rewritePattern from 'regexpu-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 使用 AST 定位正则字面量，把 \p{...} / \P{...} Unicode 属性转义展开为显式字符类。
 * 字符串和注释中的文本不受影响。保留 u 等原有 flags（Node 18 V8 原生支持 u，仅不支持 \p{}）。
 */
export function convertUnicodePropertyRegexes(code, filename = '') {
  if (!/\\[pP]\{/.test(code)) return code;

  const parseOpts = { ecmaVersion: 'latest', locations: false };
  let ast;
  try {
    ast = acorn.parse(code, { ...parseOpts, sourceType: 'module' });
  } catch {
    ast = acorn.parse(code, { ...parseOpts, sourceType: 'script', allowReturnOutsideFunction: true });
  }

  const literals = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (node.type === 'Literal' && node.regex) literals.push(node);
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      walk(node[key]);
    }
  };
  walk(ast);

  let out = code;
  for (let i = literals.length - 1; i >= 0; i--) {
    const node = literals[i];
    const pattern = node.regex.pattern;
    if (!pattern.includes('\\p{') && !pattern.includes('\\P{')) continue;
    const newPattern = rewritePattern(pattern, node.regex.flags, { unicodePropertyEscapes: 'transform' });
    if (newPattern.includes('\\p{') || newPattern.includes('\\P{')) {
      throw new Error(`正则属性转换未完全展开（文件 ${filename || '<anonymous>'}）：/${pattern.slice(0, 80)}/`);
    }
    const literal = `/${newPattern}/${node.regex.flags}`;
    out = out.slice(0, node.start) + literal + out.slice(node.end);
  }
  return out;
}

/** 把上游 app.js 的 server.listen(port, ...) 精确改为监听 mlistenHost（默认 127.0.0.1） */
export function patchListenHost(code) {
  const needle = 'server.listen(port,';
  const count = code.split(needle).length - 1;
  if (count !== 1) {
    throw new Error(`期望 app.js 中恰好出现一次 server.listen(port,，实际出现 ${count} 次（上游可能已修改监听写法，需核对）`);
  }
  return code.replace(needle, "server.listen(port, process.env.mlistenHost || '127.0.0.1',");
}

function copyDirFiltered(src, dest, shouldSkipRel) {
  const relRoot = '';
  const walk = (sDir, dDir, relBase) => {
    fs.mkdirSync(dDir, { recursive: true });
    for (const entry of fs.readdirSync(sDir, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (shouldSkipRel(rel, entry)) continue;
      const sPath = path.join(sDir, entry.name);
      const dPath = path.join(dDir, entry.name);
      if (entry.isSymbolicLink()) continue; // 避免链接循环，打包依赖内符号链接在此无必要
      if (entry.isDirectory()) walk(sPath, dPath, rel);
      else if (entry.isFile()) fs.copyFileSync(sPath, dPath);
    }
  };
  walk(src, dest, relRoot);
}

function collectCodeFiles(rootDir) {
  const list = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (rel === 'node_modules' || rel.startsWith('node_modules/')) continue;
        if (rel === 'web/vendor' || rel.startsWith('web/vendor/')) continue;
        walk(full);
      } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
        if (entry.name === 'bootstrap.mjs' || entry.name === 'polyfills.mjs') continue;
        list.push({ full, rel });
      }
    }
  };
  walk(rootDir);
  return list.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * 生成 Android 端可运行的上游服务端目录（供桌面打包或设备直接解压）。
 */
export async function patchServer({ srcDir, outDir, bridgeMode = 'stub' }) {
  const srcPkg = JSON.parse(fs.readFileSync(path.join(srcDir, 'package.json'), 'utf8'));
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const topSkip = new Set(['node_modules', '.git', '.github', 'scripts', 'logo-pack', 'Resources', 'bump-version.js', 'fetchURLByAndroid720p.js']);

  // 先复制顶层非 node_modules 内容
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (topSkip.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const sPath = path.join(srcDir, entry.name);
    const dPath = path.join(outDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(sPath, dPath, (rel) => rel.split('/').includes('.cache'));
    } else if (entry.isFile()) {
      fs.copyFileSync(sPath, dPath);
    }
  }

  // 复制 node_modules：排除 puppeteer 原包与 .cache 目录，但保留嵌套依赖
  const nmSrc = path.join(srcDir, 'node_modules');
  if (fs.existsSync(nmSrc)) {
    copyDirFiltered(nmSrc, path.join(outDir, 'node_modules'), (rel, entry) => {
      const segments = rel.split('/');
      if (segments[0] === 'puppeteer') return true;
      if (entry.isDirectory() && entry.name === '.cache') return true;
      return false;
    });
  }

  // 写 puppeteer 桩
  const stubDir = path.join(outDir, 'node_modules', 'puppeteer');
  fs.mkdirSync(stubDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'templates', 'puppeteer-stub.cjs'), path.join(stubDir, 'index.js'));
  fs.writeFileSync(path.join(stubDir, 'package.json'), JSON.stringify({ name: 'puppeteer', version: '24.37.1', main: 'index.js' }, null, 2));

  // 复制 bootstrap 与 polyfills
  fs.copyFileSync(path.join(__dirname, 'templates', 'bootstrap.mjs'), path.join(outDir, 'bootstrap.mjs'));
  fs.copyFileSync(path.join(__dirname, 'templates', 'polyfills.mjs'), path.join(outDir, 'polyfills.mjs'));

  // 改写 package.json
  const outPkg = {
    ...srcPkg,
    name: 'iptv-local',
    private: true,
    type: 'module',
    scripts: {},
  };
  fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(outPkg, null, 2));

  // 转换正则与监听地址
  const files = collectCodeFiles(outDir);
  const convertedFiles = [];
  for (const { full, rel } of files) {
    let text = fs.readFileSync(full, 'utf8');
    const next = convertUnicodePropertyRegexes(text, rel);
    if (next !== text) {
      convertedFiles.push(rel);
      text = next;
    }
    if (rel === 'app.js') {
      text = patchListenHost(text);
    }
    fs.writeFileSync(full, text, 'utf8');
  }

  fs.writeFileSync(path.join(outDir, 'upstream-android.json'), JSON.stringify({
    upstreamVersion: outPkg.version,
    patchVersion: 1,
    bridgeMode,
    entry: 'bootstrap.mjs',
    generatedAt: new Date().toISOString(),
  }, null, 2), 'utf8');

  return { convertedFiles, entry: 'bootstrap.mjs', packageVersion: outPkg.version };
}
