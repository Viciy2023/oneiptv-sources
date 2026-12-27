#!/usr/bin/env node
import { patchServer } from './patch-lib.mjs';

function parseArgs(argv) {
  const opts = { bridge: 'stub' };
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i];
    const val = argv[i + 1];
    if (!key || val === undefined) throw new Error(`参数不完整: ${key}`);
    if (key === '--src') opts.src = val;
    else if (key === '--out') opts.out = val;
    else if (key === '--bridge') opts.bridge = val;
    else throw new Error(`未知参数: ${key}`);
  }
  return opts;
}

try {
  const args = parseArgs(process.argv);
  if (!args.src || !args.out) {
    console.error('用法: node patch-server.mjs --src <上游目录> --out <输出目录> [--bridge stub]');
    process.exit(2);
  }
  const res = await patchServer({ srcDir: args.src, outDir: args.out, bridgeMode: args.bridge });
  console.log(JSON.stringify(res, null, 2));
} catch (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
}
