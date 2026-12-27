import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import * as acorn from 'acorn';
import { convertUnicodePropertyRegexes, patchListenHost, patchServer } from '../patch-lib.mjs';
import { installPolyfills } from '../templates/polyfills.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function buildFakeUpstream() {
  const root = makeTempDir('iptv-fake-src-');
  writeFile(root, 'package.json', JSON.stringify({
    name: 'iptv', version: '5.29.0', type: 'module',
    scripts: { test: 'node test.mjs' },
    dependencies: { puppeteer: '^24.37.1', undici: '^6.0.0' },
  }));
  writeFile(root, 'app.js', [
    "import http from 'node:http'",
    "import puppeteer from 'puppeteer'",
    'const port = 1905',
    'const server = http.createServer()',
    'server.listen(port, async () => {})',
    'export const strip = (s) => s.replace(/[\\s\\p{P}]/gu, "")',
    '',
  ].join('\n'));
  writeFile(root, 'extractors/a.js', 'export const re = /\\p{Script=Han}/u;\n');
  writeFile(root, 'utils/u.js', 'export const u = /\\p{L}/u;\n');
  writeFile(root, 'web/admin.html', '<html>admin</html>');
  writeFile(root, 'web/vendor/hls.js', 'var v = /\\p{L}/u;\n');
  writeFile(root, 'node_modules/puppeteer/package.json', '{"name":"puppeteer","main":"index.js"}');
  writeFile(root, 'node_modules/puppeteer/index.js', 'module.exports = { real: true };\n');
  writeFile(root, 'node_modules/puppeteer/.cache/dummy', 'cached-browser');
  writeFile(root, 'node_modules/undici/index.js', 'module.exports = { fetch: 1 };\n');
  writeFile(root, 'node_modules/some-dep/node_modules/nested-dep/index.js', 'module.exports = 42;\n');
  writeFile(root, 'scripts/test.mjs', 'console.log(1)');
  writeFile(root, '.github/workflows/ci.yml', 'name: ci');
  writeFile(root, 'logo-pack/cctv.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFile(root, 'Resources/shot.jpg', Buffer.from([0xff, 0xd8]));
  writeFile(root, 'bump-version.js', 'console.log("bump")');
  return root;
}

test('convertUnicodePropertyRegexes 只转换正则字面量里的 \\p{}，保留字符串与注释', async () => {
  const code = 'const r = /[\\s\\p{P}]/gu; const s = "\\\\p{L}"; // \\\\p{L}\nexport const out = "你好，世界!abc".replace(r, "");\n';
  const converted = convertUnicodePropertyRegexes(code, 'sample.mjs');

  // 字符串与注释中的字面文本保留
  assert.ok(converted.includes('"\\\\p{L}"'), '字符串内 \\p{L} 应保留');
  assert.ok(converted.includes('// \\\\p{L}'), '注释内 \\p{L} 应保留');
  // 可被 acorn 解析
  acorn.parse(converted, { ecmaVersion: 'latest', sourceType: 'module' });

  const mod = await import('data:text/javascript;base64,' + Buffer.from(converted).toString('base64'));
  assert.equal(mod.out, '你好世界abc');
});

test('convertUnicodePropertyRegexes 支持顶层 return 的脚本回退解析', () => {
  const converted = convertUnicodePropertyRegexes('return /\\p{L}/u.test(value);', 'cjs.js');
  assert.ok(!/\/\\p\{L\}\//.test(converted), '正则中的 \\p{L} 应被展开');
  acorn.parse(converted, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
});

test('convertUnicodePropertyRegexes 不会改写除法运算', () => {
  const code = 'export const half = total / 2 / 1;';
  assert.equal(convertUnicodePropertyRegexes(code), code);
});

test('patchListenHost 精确替换且只出现一次，否则抛错', () => {
  const out = patchListenHost('const x = 1;\nserver.listen(port, async () => {});\n');
  assert.ok(out.includes("server.listen(port, process.env.mlistenHost || '127.0.0.1', async () => {})"));
  assert.throws(() => patchListenHost('const port = 1;'), /server\.listen\(port,/);
  assert.throws(() => patchListenHost('server.listen(port, cb); server.listen(port, cb2);'), /一次|恰好|1 次/);
});

test('patchServer 生成 iptv-local 包，保留必要目录与嵌套依赖，puppeteer 换为桩', async () => {
  const src = buildFakeUpstream();
  const out = makeTempDir('iptv-patched-out-');
  try {
    const res = await patchServer({ srcDir: src, outDir: out, bridgeMode: 'stub' });
    assert.equal(res.entry, 'bootstrap.mjs');
    assert.equal(res.packageVersion, '5.29.0');
    assert.ok(Array.isArray(res.convertedFiles) && res.convertedFiles.length >= 3);

    const pkg = JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8'));
    assert.equal(pkg.name, 'iptv-local');
    assert.equal(pkg.version, '5.29.0');
    assert.equal(pkg.type, 'module');
    assert.deepEqual(pkg.scripts, {});

    assert.ok(fs.existsSync(path.join(out, 'bootstrap.mjs')));
    assert.ok(fs.existsSync(path.join(out, 'polyfills.mjs')));
    assert.ok(fs.existsSync(path.join(out, 'extractors/a.js')));
    assert.ok(fs.existsSync(path.join(out, 'utils/u.js')));
    assert.ok(fs.existsSync(path.join(out, 'web/admin.html')));
    assert.ok(fs.existsSync(path.join(out, 'node_modules/undici/index.js')));
    assert.ok(fs.existsSync(path.join(out, 'node_modules/some-dep/node_modules/nested-dep/index.js')), '嵌套依赖 node_modules 不能丢失');

    assert.ok(!fs.existsSync(path.join(out, 'scripts')), 'scripts 应排除');
    assert.ok(!fs.existsSync(path.join(out, '.github')), '.github 应排除');
    assert.ok(!fs.existsSync(path.join(out, 'logo-pack')), 'logo-pack 应排除');
    assert.ok(!fs.existsSync(path.join(out, 'Resources')), 'Resources 应排除');
    assert.ok(!fs.existsSync(path.join(out, 'node_modules/puppeteer/.cache')), 'puppeteer 缓存目录不应残留');
    assert.ok(!fs.existsSync(path.join(out, 'bump-version.js')));

    // web/vendor 不转换但保留
    assert.equal(fs.readFileSync(path.join(out, 'web/vendor/hls.js'), 'utf8'), 'var v = /\\p{L}/u;\n');
    // app.js 的 listen 已绑定 mlistenHost
    const patchedApp = fs.readFileSync(path.join(out, 'app.js'), 'utf8');
    assert.ok(patchedApp.includes("server.listen(port, process.env.mlistenHost || '127.0.0.1',"));
    // 转换后的 extractors 正则可运行
    const exMod = await import(pathToFileURL(path.join(out, 'extractors/a.js')).href);
    assert.equal(exMod.re.test('中'), true);
    assert.equal(exMod.re.test('A'), false);

    // 元数据
    const meta = JSON.parse(fs.readFileSync(path.join(out, 'upstream-android.json'), 'utf8'));
    assert.equal(meta.upstreamVersion, '5.29.0');
    assert.equal(meta.patchVersion, 1);
    assert.equal(meta.entry, 'bootstrap.mjs');
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('puppeteer 桩：import 不报错，launch 调用时报未内置 Chromium，辅助接口可用', async () => {
  const out = makeTempDir('puppeteer-stub-test-');
  try {
    await patchServer({ srcDir: buildFakeUpstream(), outDir: out });
    const stubPath = path.join(out, 'node_modules', 'puppeteer', 'index.js');
    const stubPkg = JSON.parse(fs.readFileSync(path.join(out, 'node_modules', 'puppeteer', 'package.json'), 'utf8'));
    assert.equal(stubPkg.main, 'index.js');

    const p = require(stubPath);
    await assert.rejects(() => p.launch(), /未内置 Chromium/);
    assert.equal(p.executablePath(), '');
    assert.deepEqual(p.defaultArgs(), []);

    const esmMod = await import(pathToFileURL(stubPath).href);
    assert.ok(esmMod.default && typeof esmMod.default.launch === 'function', 'ESM default import 应能拿到桩对象');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('installPolyfills 在缺少 Intl 的环境注入时区正确的 DateTimeFormat', () => {
  const fakeGlobal = { TextDecoder };
  const info = installPolyfills(fakeGlobal);
  assert.ok(fakeGlobal.Intl && typeof fakeGlobal.Intl.DateTimeFormat === 'function');
  assert.ok(info && info.installedIntl === true);

  const shanghai = new fakeGlobal.Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
  // UTC 2026-01-01 16:00 + 8h = 2026-01-02 00:00（跨日验证）
  const parts = shanghai.formatToParts(new Date('2026-01-01T16:00:00Z'));
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  assert.equal(map.year, '2026');
  assert.equal(map.month, '01');
  assert.equal(map.day, '02');
  assert.equal(shanghai.format(new Date('2026-01-01T16:00:00Z')), '2026-01-02');

  const utc = new fakeGlobal.Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' });
  assert.equal(utc.format(new Date('2026-01-01T16:00:00Z')), '2026-01-01');
});

test('installPolyfills 修复 TextDecoder 的 fatal 校验与 GBK 回退', () => {
  // 模拟无 ICU 环境：构造时不抛错，但 decode 非法 UTF-8 也不抛错（忽略 fatal），且不支持 gbk（返回乱码字节）
  class BrokenTextDecoder {
    constructor(label = 'utf-8', options = {}) {
      this.encoding = label === 'gbk' ? 'utf-8' : label;
      this.fatal = !!options.fatal;
      if (label === 'gbk') throw new RangeError('unsupported encoding gbk');
    }
    decode(bytes) {
      return Buffer.from(bytes).toString('utf8');
    }
  }
  const fakeGlobal = { TextDecoder: BrokenTextDecoder };
  const info = installPolyfills(fakeGlobal);
  assert.ok(info && info.wrappedTextDecoder === true);

  // GBK 不再抛构造错误（回退 UTF-8）
  const gbk = new fakeGlobal.TextDecoder('gbk');
  assert.equal(typeof gbk.decode(new Uint8Array([0x41])), 'string');

  // UTF-8 fatal=true 对非法字节 0xFF 必须抛错
  const utf8Fatal = new fakeGlobal.TextDecoder('utf-8', { fatal: true });
  assert.throws(() => utf8Fatal.decode(new Uint8Array([0xff])), TypeError);

  // 合法 UTF-8 中文不受影响
  const raw = Buffer.from('湖北台', 'utf8');
  assert.equal(utf8Fatal.decode(new Uint8Array(raw)), '湖北台');

  // 无 fatal 时普通解码正常
  const loose = new fakeGlobal.TextDecoder('utf-8');
  assert.equal(loose.decode(new Uint8Array([0x41])), 'A');
});
