// Kiro source: ~/.kiro/sessions/<workspace hash>/sess_<id>/{session.json, messages.jsonl, sub-executions/*.jsonl}.
// Returns the same shape as ingest.mjs parseSession, plus `source`, `costSource`, `lines` and per-message `cost` + `credits`.
// Kiro records credits, never token counts → token columns stay 0 and cost = credits × cfg.kiroUsdPerCredit.
import { createReadStream, readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, isAbsolute } from 'node:path';
import { redact, fileKind, countLines } from '../core/lib.mjs';

const PARSER_VER = 'v1'; // bump when parser output changes so existing Kiro sessions re-ingest automatically
const SKILL_RE = /(?:^|\/)skills\/([^/]+)\/SKILL\.md$/i;
const tryRead = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const cleanModel = (m) => String(m).replace(/^.*::/, ''); // "qdev::claude-opus-5.5" → "claude-opus-5.5"
const price = (cfg) => { const p = Number(cfg.kiroUsdPerCredit); return Number.isFinite(p) && p >= 0 ? p : 0; };

export function listKiroSessions(cfg) {
  const out = [];
  if (!cfg.kiroDir) return out;
  const root = join(cfg.kiroDir, 'sessions');
  for (const ws of tryRead(root)) {
    if (!ws.isDirectory()) continue;
    for (const d of tryRead(join(root, ws.name))) {
      const dir = join(root, ws.name, d.name), main = join(dir, 'messages.jsonl');
      if (!d.isDirectory() || !existsSync(main)) continue;
      const files = [main, ...tryRead(join(dir, 'sub-executions')).filter((f) => f.name.endsWith('.jsonl')).map((f) => join(dir, 'sub-executions', f.name))];
      const meta = join(dir, 'session.json');
      try {
        // the credit price is part of the signature: changing it in config.json recomputes the cost of old sessions
        const signature = `${PARSER_VER}|${price(cfg)}|` + [...files, meta].filter((p) => existsSync(p)).map((p) => { const st = statSync(p); return `${st.mtimeMs}:${st.size}`; }).join('|');
        out.push({ id: `kiro:${d.name.replace(/^sess_/, '')}`, kind: 'kiro', files, meta, signature });
      } catch { /* session removed while listing */ }
    }
  }
  return out;
}

async function records(file) {
  const out = [];
  for await (const line of createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    try { const e = JSON.parse(line); if (e?.payload) out.push({ id: e.id, ts: Date.parse(e.timestamp), p: e.payload }); } catch { /* partial line */ }
  }
  return out;
}

export async function parseKiro(s, cfg) {
  let meta = {};
  try { meta = JSON.parse(readFileSync(s.meta, 'utf8')); } catch { /* missing or half-written */ }
  const r = { source: 'kiro', costSource: 'kiro', cwd: meta.workspacePaths?.[0] ?? meta.rootPaths?.[0] ?? null, title: meta.title ? redact(meta.title) : null, customTitle: null,
    start: Infinity, end: 0, prompts: [], msgs: new Map(), tools: {}, ext: [], files: new Set(), loc: { code: 0, doc: 0, other: 0 },
    lines: null, costState: null, turns: 0, toolErrors: 0, subagents: 0 };
  const defaultModel = cleanModel(meta.modelId ?? 'unknown');
  const main = await records(s.files[0]);
  const subs = [];
  for (const f of s.files.slice(1)) subs.push(await records(f));

  // ---------- tools, edits, time span (main agent + sub-agents) ----------
  let added = 0, removed = 0;
  for (const recs of [main, ...subs]) {
    const edits = new Map();
    for (const { ts, p } of recs) {
      if (Number.isFinite(ts)) { r.start = Math.min(r.start, ts); r.end = Math.max(r.end, ts); }
      if (p.type === 'tool_call') {
        const name = p.toolName === 'tool_call' ? p.args?.tool_id ?? p.toolName : p.toolName;
        r.tools[name] = (r.tools[name] ?? 0) + 1;
        const a = p.args ?? {};
        const loaded = name === 'load_resource' && String(a.id ?? '').match(/^skill::(.+)$/);
        if (loaded) r.ext.push({ ts, kind: 'skill', name: loaded[1] });
        if (typeof a.path !== 'string') continue;
        const path = (isAbsolute(a.path) || !r.cwd ? a.path : join(r.cwd, a.path)).replace(/\\/g, '/');
        const skill = name === 'read_file' && path.match(SKILL_RE);
        if (skill) r.ext.push({ ts, kind: 'skill', name: skill[1] });
        if (name === 'fs_write') edits.set(p.toolCallId, { path, add: countLines(a.text), del: 0 });
        if (name === 'str_replace') edits.set(p.toolCallId, { path, add: countLines(a.newStr), del: countLines(a.oldStr) });
      } else if (p.type === 'tool_result') {
        if (p.success === false) { r.toolErrors++; continue; }
        const e = edits.get(p.toolCallId); // only edits that were applied count
        if (!e) continue;
        edits.delete(p.toolCallId);
        r.files.add(e.path);
        r.loc[fileKind(e.path)] += e.add;
        added += e.add; removed += e.del;
      }
    }
  }
  if (added || removed) r.lines = { added, removed };

  // ---------- sub-agent activity → which model a delegated credit belongs to ----------
  const activity = subs.flatMap((recs) => {
    const first = recs.find((x) => x.p.reasoningModelId)?.p.reasoningModelId;
    let model = first ? cleanModel(first) : null;
    return recs.map((x) => { if (x.p.reasoningModelId) model = cleanModel(x.p.reasoningModelId); return { ts: x.ts, model }; });
  }).filter((x) => x.model && Number.isFinite(x.ts)).sort((a, b) => a.ts - b.ts);
  let ai = 0, subModel = null;

  // ---------- prompts + credits ----------
  const bill = (id, ts, model, credits) => {
    if (!(credits > 0)) return;
    r.msgs.set(id, { id, ts, model, input: 0, output: 0, cache_read: 0, cache_write: 0, units: 0, credits, cost: credits * price(cfg) });
  };
  const hasSplit = main.some((x) => x.p.type === 'session_metadata' && x.p.key === 'creditSplit');
  let model = defaultModel, prev = { main: 0, delegated: 0 };
  for (const { id, ts, p } of main) {
    if (p.type === 'user') {
      const t = typeof p.content === 'string' ? redact(p.content.trim()).slice(0, 1500) : '';
      if (!t) continue;
      r.prompts.push({ ts, text: t });
      const cmd = t.match(/^\/([\w:-]+)(?=\s|$)/);
      if (cmd) r.ext.push({ ts, kind: 'command', name: cmd[1] });
    } else if (p.type === 'assistant') {
      r.turns++;
      if (p.reasoningModelId) model = cleanModel(p.reasoningModelId);
    } else if (p.type === 'sub_agent_start') {
      r.subagents++;
      const tool = p.toolName ?? 'invoke_sub_agent';
      r.tools[tool] = (r.tools[tool] ?? 0) + 1;
      if (p.subAgentName) r.ext.push({ ts, kind: 'agent', name: p.subAgentName });
    } else if (p.type === 'session_metadata' && p.key === 'creditSplit') {
      // running session totals after each request; the increase since the previous record = that request
      const cur = { main: (Number(p.value?.main) || 0) + (Number(p.value?.auxiliary) || 0), delegated: Number(p.value?.delegated) || 0 };
      while (ai < activity.length && activity[ai].ts <= ts) subModel = activity[ai++].model;
      const step = (k) => (cur[k] >= prev[k] ? cur[k] - prev[k] : cur[k]); // smaller than before = counter restarted
      bill(`${s.id}:${id}:main`, ts, model, step('main'));
      bill(`${s.id}:${id}:sub`, ts, subModel ?? model, step('delegated'));
      prev = cur;
    } else if (p.type === 'usage_summary' && !hasSplit) { // no running totals → one row per finished turn
      bill(`${s.id}:${id}`, ts, model, (p.promptTurnSummaries ?? []).reduce((a, x) => a + (x.unit === 'credit' ? Number(x.usage) || 0 : 0), 0));
    }
  }
  if (!r.prompts.length) r.start = Infinity; // opened but never used → skipped by writeSession
  return r;
}
