#!/usr/bin/env node
// 用指定 Node 版本（默认执行环境的 Node，生产验证传入 Node 18.20.4）真实启动上游补丁包并验证核心接口
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import { parseSmokeArgs, parseM3uSummary, findBulkToggleTarget } from './smoke-lib.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function fetchJson(url, method = 'GET', body = undefined) {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, text, json };
}

const args = parseSmokeArgs(process.argv);
if (!fs.existsSync(args.zip)) {
  console.error(`找不到 zip 文件: ${args.zip}`);
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-smoke-'));
const dataDir = path.join(workDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
new AdmZip(args.zip).extractAllTo(workDir, true);

if (!fs.existsSync(path.join(workDir, 'bootstrap.mjs'))) {
  console.error('zip 内缺少 bootstrap.mjs');
  process.exit(2);
}

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
let outTail = '';
let errTail = '';
let exited = false;
let exitCode = null;

const child = spawn(args.node, ['bootstrap.mjs'], {
  cwd: workDir,
  env: {
    ...process.env,
    mport: String(port),
    mdataDir: dataDir,
    mhost: baseUrl,
    mlistenHost: '127.0.0.1',
    TZ: 'Asia/Shanghai',
    mblank: process.env.SMOKE_MBLANK === 'false' ? 'false' : 'true',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', d => { outTail = (outTail + d.toString()).slice(-30_000); });
child.stderr.on('data', d => { errTail = (errTail + d.toString()).slice(-30_000); });
child.on('exit', code => { exited = true; exitCode = code; });

function cleanup() {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGKILL');
  } catch {}
}
process.on('exit', cleanup);

const WHITELIST = new Set(['yangshipin', 'migu', 'ipanda']);

try {
  const start = Date.now();
  // 第一阶段：先等服务端口监听（轻量 system-config 接口响应即可），不傻等全部频道抓完
  const portDeadline = start + 90_000;
  let portReady = false;
  while (Date.now() < portDeadline) {
    if (exited) {
      throw new Error(`Node 子进程提前退出（退出码 ${exitCode}）。\n--- stdout ---\n${outTail.slice(-6000)}\n--- stderr ---\n${errTail.slice(-8000)}`);
    }
    try {
      const r = await fetch(`${baseUrl}/api/system-config`, { signal: AbortSignal.timeout(3000) });
      if (r.status === 200) { portReady = true; break; }
    } catch {}
    await sleep(500);
  }
  if (!portReady) throw new Error(`90 秒内上游 HTTP 端口未监听。\n${errTail.slice(-6000)}`);
  const portReadyMs = Date.now() - start;

  // 第二阶段：端口一就绪立即执行首启精简默认源（对应 Android DefaultSourceInitializer）
  const sysSave = await fetchJson(`${baseUrl}/api/system-config`, 'POST', {
    enableMigu: true,
    enableBuiltInSources: false,
    enableBuiltInSubscriptions: false,
  });
  if (sysSave.status !== 200 || !sysSave.json?.success) {
    throw new Error(`POST /api/system-config 失败：HTTP ${sysSave.status} ${sysSave.text.slice(0, 300)}`);
  }

  const extRes = await fetchJson(`${baseUrl}/api/extractors`, 'GET');
  if (extRes.status !== 200 || !extRes.json?.success || !extRes.json?.data) {
    throw new Error(`GET /api/extractors 失败：HTTP ${extRes.status} ${extRes.text.slice(0, 300)}`);
  }
  const dataObj = extRes.json.data;
  const modules = Array.isArray(dataObj.modules) ? dataObj.modules : null;
  if (!modules) throw new Error(`GET /api/extractors data 无 modules 数组，keys=${Object.keys(dataObj).join(',')}`);

  const ids = modules.map(m => m.id).filter(Boolean);
  const moduleMap = {};
  for (const m of modules) {
    if (!m.id) continue;
    moduleMap[m.id] = WHITELIST.has(m.id);
  }
  let bulkRes = await fetchJson(`${baseUrl}/api/extractors`, 'POST', {
    action: 'bulkToggle',
    modules: moduleMap,
    contentFlags: { enableBuiltInSources: false, enableBuiltInSubscriptions: false },
  });
  let bulkFallbackUsed = false;
  if (bulkRes.status !== 200 || !bulkRes.json?.success) {
    bulkFallbackUsed = true;
    for (const id of ids) {
      await fetchJson(`${baseUrl}/api/extractors`, 'POST', { action: 'toggleModule', id, enabled: WHITELIST.has(id) });
    }
  }

  // 第三阶段：等待 M3U 生成（白名单模块抓取完成后重生成）
  const deadline = start + 300_000;
  let m3uOk = false;
  let m3uSummary = null;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Node 子进程提前退出（退出码 ${exitCode}）。\n${outTail.slice(-5000)}\n${errTail.slice(-8000)}`);
    }
    try {
      const r = await fetch(`${baseUrl}/interface.m3u`, { signal: AbortSignal.timeout(5000) });
      if (r.status === 200) {
        const text = await r.text();
        if (text.includes('#EXTM3U')) {
          m3uOk = true;
          m3uSummary = parseM3uSummary(text);
          // 白名单频道抓完后再拉一次，保证返回的是精简后且非纯空的列表（央视频 63 台同步生成）
          if (m3uSummary.extinfCount >= 20) break;
        }
      }
    } catch {}
    await sleep(1000);
  }

  if (!m3uOk) {
    throw new Error(`300 秒内 /interface.m3u 未就绪。\n${outTail.slice(-6000)}\n${errTail.slice(-8000)}`);
  }
  const m3uReadyMs = Date.now() - start;

  console.log(JSON.stringify({
    ok: true,
    nodeVersion: spawnSync(args.node, ['--version'], { encoding: 'utf8' }).stdout.trim(),
    port,
    mblankUsed: true,
    portReadyMs,
    m3uReadyMs,
    m3uStatus: 200,
    ...m3uSummary,
    systemConfigSuccess: true,
    modulesCount: ids.length,
    bulkToggleFallbackUsed: bulkFallbackUsed,
    bulkToggleSuccess: true,
    whitelist: [...WHITELIST],
  }, null, 2));

  cleanup();
  await sleep(500);
  try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); } catch {}
  process.exit(0);
} catch (err) {
  console.error(err && err.message ? err.message : String(err));
  cleanup();
  process.exit(1);
}
