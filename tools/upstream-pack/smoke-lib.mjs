export function parseSmokeArgs(argv) {
  const out = { node: process.execPath };
  for (let i = 2; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (v === undefined) throw new Error(`参数缺少值: ${k}`);
    if (k === '--zip') out.zip = v;
    else if (k === '--node') out.node = v;
    else throw new Error(`未知参数: ${k}`);
  }
  if (!out.zip) {
    throw new Error('用法: node smoke-bundle.mjs --zip <server-bundle.zip> [--node <node可执行文件路径>]');
  }
  return out;
}

export function parseM3uSummary(text) {
  if (!text || !text.trim()) throw new Error('M3U 内容为空');
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const isPlaylist = text.replace(/^﻿/, '').trimStart().startsWith('#EXTM3U');
  const extinfCount = lines.filter(l => l.startsWith('#EXTINF:')).length;
  return { isPlaylist, extinfCount };
}

export function findBulkToggleTarget(moduleIds, whitelist = new Set(['yangshipin', 'migu', 'ipanda'])) {
  if (!Array.isArray(moduleIds)) return null;
  return moduleIds.find(id => typeof id === 'string' && !whitelist.has(id)) || null;
}
