#!/usr/bin/env node
/**
 * 手动验收用的清场（dev only）：只清两个客户端的 A2A 会话与接待记录，
 * 保留账号、联系人、consent —— 这样下一条提问就会重新变成「首次来访」。
 *
 * 用法：node scripts/dev/a2a-reset.mjs
 * 之后需要重启两个客户端（或直接用 scripts/dev/a2a-dev-start.sh）。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// 按 variant 扫描 uid 目录，避免把 uid 写死在脚本里（换账号也不用改）。
function rootsForVariant(variant) {
  const dataDir = path.join(os.homedir(), '.cogseed/runtime-variants', variant, 'data');
  let entries = [];
  try { entries = fs.readdirSync(dataDir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dataDir, entry.name))
    .filter((root) => fs.existsSync(path.join(root, 'cloud', 'chats', '_index.json')));
}

const UIDS = [
  ...rootsForVariant('cogseed'),
  ...rootsForVariant('messaging'),
];

for (const root of UIDS) {
  const chats = path.join(root, 'cloud', 'chats');
  const index = path.join(chats, '_index.json');
  if (!fs.existsSync(index)) continue;
  const rows = JSON.parse(fs.readFileSync(index, 'utf8'));
  const keep = rows.filter((row) => !String(row.conversation_id || '').startsWith('a2a-'));
  let removed = 0;
  for (const row of rows) {
    const cid = String(row.conversation_id || '');
    if (!cid.startsWith('a2a-')) continue;
    removed += 1;
    for (const target of [path.join(chats, `${cid}.jsonl`), path.join(chats, cid)]) {
      if (!fs.existsSync(target)) continue;
      if (fs.statSync(target).isDirectory()) fs.rmSync(target, { recursive: true, force: true });
      else fs.rmSync(target, { force: true });
    }
    const meta = path.join(chats, cid, 'meta.json');
    if (fs.existsSync(meta)) fs.rmSync(meta, { force: true });
  }
  fs.writeFileSync(index, JSON.stringify(keep, null, 2), 'utf8');
  for (const name of ['a2a-reception-ledger.json', 'a2a-instructions.jsonl']) {
    const file = path.join(root, 'local', name);
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  }
  console.log(`cleaned ${removed} a2a conversation(s):`, root);
}
console.log('done — restart both clients before testing.');
