/**
 * dump-injections.mjs — 从会话日志里提取所有注入，并可选回填到插件观测文件。
 *
 * 会话日志是多帧 zstd（每次追加一帧），所以按魔数 28 B5 2F FD 切帧后逐帧解压。
 *
 * 用法：
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & $env:DSH_NODE_EXECUTABLE tools/dump-injections.mjs <session.v4.jsonl.zstd> [--seed]
 *
 *   --seed  把每个 kind 的最新内容写成 ~/.dsh/ctx-interceptor/observed.json，
 *           让设置卡片立刻显示真实内容（不用等下一轮注入）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const file = process.argv[2];
const seed = process.argv.includes('--seed');
if (!file) {
  console.error('usage: dump-injections.mjs <session.v4.jsonl.zstd> [--seed]');
  process.exit(2);
}

const buf = fs.readFileSync(file);
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const starts = [];
for (let i = 0; i + 4 <= buf.length; i++) {
  if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i);
}

let text = '';
for (let k = 0; k < starts.length; k++) {
  const from = starts[k];
  const to = k + 1 < starts.length ? starts[k + 1] : buf.length;
  try {
    text += zlib.zstdDecompressSync(buf.subarray(from, to)).toString('utf8');
  } catch {
    // 跳过损坏帧
  }
}

const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
console.log(`frames=${starts.length} events=${lines.length}`);

const counts = new Map();
const latest = new Map();
const seen = new Map();

for (const line of lines) {
  let ev;
  try { ev = JSON.parse(line); } catch { continue; }
  if (ev?.type !== 'user/message') continue;
  const src = ev?.data?.source ?? ev?.source;
  const kind = src?.kind ?? 'user';
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
  if (kind === 'user') continue;
  const content = ev?.data?.content ?? ev?.content ?? [];
  const body = content.map((b) => (b && b.type === 'text' ? b.text : '')).join('');
  seen.set(kind, (seen.get(kind) ?? 0) + 1);
  latest.set(kind, { text: body, at: typeof ev?.time === 'string' ? ev.time : new Date().toISOString() });
}

console.log('user/message source kinds:', JSON.stringify([...counts.entries()]));

for (const [kind, item] of latest) {
  console.log(`\n=== ${kind} (${item.text.length} 字符, ${seen.get(kind)} 次) ===`);
  console.log(item.text.slice(0, 400).replace(/\s+/g, ' '));
}

if (seed) {
  const dir = path.join(os.homedir(), '.dsh', 'ctx-interceptor');
  const target = path.join(dir, 'observed.json');
  const existing = (() => {
    try { return JSON.parse(fs.readFileSync(target, 'utf8')); } catch { return {}; }
  })();
  const next = { ...existing };
  for (const [kind, item] of latest) {
    const previous = existing[kind];
    const chars = item.text.length;
    next[kind] = {
      kind,
      chars,
      text: item.text.length > 40000 ? item.text.slice(0, 40000) : item.text,
      truncated: item.text.length > 40000,
      at: item.at,
      seen: Math.max(previous?.seen ?? 0, seen.get(kind) ?? 1),
    };
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(next, null, 2), 'utf8');
  console.log(`\nseeded ${Object.keys(next).length} kinds -> ${target}`);
}
