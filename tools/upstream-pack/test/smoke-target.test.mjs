import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSmokeArgs, parseM3uSummary, findBulkToggleTarget } from '../smoke-lib.mjs';

test('parseSmokeArgs 解析 --zip 与 --node 并校验必填项', () => {
  const r = parseSmokeArgs(['node', 'smoke-bundle.mjs', '--zip', 'a.zip', '--node', '/bin/node18']);
  assert.equal(r.zip, 'a.zip');
  assert.equal(r.node, '/bin/node18');
  assert.throws(() => parseSmokeArgs(['node', 'smoke-bundle.mjs', '--node', 'x']), /--zip/);
  assert.throws(() => parseSmokeArgs(['node', 'smoke-bundle.mjs']), /用法/);
});

test('parseM3uSummary 统计 EXTINF 数量并验证 M3U 头', () => {
  const text = '#EXTM3U\n#EXTINF:-1 tvg-name="A",台A\nhttp://a/1.m3u8\n#EXTINF:-1,台B\nhttp://a/2.m3u8\n';
  const s = parseM3uSummary(text);
  assert.equal(s.isPlaylist, true);
  assert.equal(s.extinfCount, 2);
  assert.equal(parseM3uSummary('<html>403</html>').isPlaylist, false);
  assert.throws(() => parseM3uSummary(''), /空/);
});

test('findBulkToggleTarget 跳过白名单模块挑选关闭目标，全部白名单时返回 null', () => {
  const ids = ['yangshipin', 'migu', 'ipanda', 'beijing', 'hbtv'];
  assert.equal(findBulkToggleTarget(ids), 'beijing');
  assert.equal(findBulkToggleTarget(['yangshipin', 'migu']), null);
  assert.equal(findBulkToggleTarget([]), null);
});
