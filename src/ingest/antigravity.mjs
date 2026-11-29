// Google Antigravity sources: Antigravity 2.0 (~/.gemini/antigravity), IDE (~/.gemini/antigravity-ide) and
// CLI (~/.gemini/antigravity-cli), each storing conversations at brain/<id>/.system_generated/logs/transcript.jsonl.
// Returns the same shape as ingest.mjs parseSession, plus `source`, `costSource`, `lines` and per-message `cost`.
import { createReadStream, readdirSync, statSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, dirname } from 'node:path';
import { redact, fileKind, countLines } from '../core/lib.mjs';

const SURFACES = [
  ['antigravity', 'antigravity'],
  ['antigravity-ide', 'antigravity-ide'],
  ['antigravity-cli', 'antigravity-cli'],
];

const READ_TOOLS = new Set(['read_file', 'view_file']);
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);
const SKILL_RE = /(?:^|\/)skills\/([^/]+)\/SKILL\.md$/i;
const CMD_ERR_RE = /^Command exited with code [1-9]\d*\./m;

const PARSER_VER = 'v2'; // bump when parser output changes so existing Antigravity sessions re-ingest automatically
const tryRead = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const signature = (files) => `${PARSER_VER}|` + files.map((p) => { const st = statSync(p); return `${st.mtimeMs}:${st.size}`; }).join('|');
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
// Strip Antigravity prefix and effort tier suffix (-low/-medium/-high) so models merge across tools.
const cleanModel = (m) => String(m ?? 'unknown').replace(/^antigravity\//, '').replace(/-(?:low|medium|high)$/i, '');

// Match longest price-table key prefix (dots/dashes normalized), falling back to tier keywords (flash-lite/flash/pro/opus/sonnet/haiku).
export function estimateModelCost(row, prices) {
  if (!prices || typeof prices !== 'object') return 0;
  const k = cleanModel(row.model).toLowerCase().replace(/\./g, '-');
  const entries = Object.entries(prices).map(([name, p]) => [name.toLowerCase().replace(/\./g, '-'), p]).sort((a, b) => b[0].length - a[0].length);
  const hit = entries.find(([name]) => k.startsWith(name))
    ?? entries.find(([name]) => !name.includes('-') && k.includes(name));
  const p = hit?.[1];
  if (!p) return 0;
  return (row.input * (p.input ?? 0) + row.output * (p.output ?? 0)
    + row.cache_read * (p.cacheRead ?? 0) + row.cache_write * (p.cacheWrite ?? 0)) / 1e6;
}

// Antigravity transcript tool_calls[].args values are JSON-encoded strings (e.g. "\"c:\\\\work\\\\a.js\"").
function parseArg(v) {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}

function units(u, cu) {
  return u.input * cu.input + u.output * cu.output + u.cache_read * cu.cacheRead + u.cache_write * cu.cacheWrite5m;
}

export function listAntigravitySessions(cfg) {
  const out = [];
  if (!cfg.antigravityDir) return out;
  for (const [dirName, source] of SURFACES) {
    const brain = join(cfg.antigravityDir, dirName, 'brain');
    for (const d of tryRead(brain)) {
      if (!d.isDirectory()) continue;
      const f = join(brain, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        if (existsSync(f)) out.push({ id: `${source}:${d.name}`, kind: 'antigravity', source, files: [f], signature: signature([f]) });
      } catch { /* unreadable conversation dir */ }
    }
  }
  return out;
}

function extractPrompt(content) {
  if (typeof content !== 'string' || !content.trim()) return null;
  const m = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const raw = m ? m[1] : content
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '');
  const t = raw.trim();
  if (!t || /^<(?:SYSTEM_MESSAGE|task-notification)/i.test(t)) return null;
  return redact(t).slice(0, 1500);
}

// Compute lines added / removed for one Antigravity file-edit tool call.
function editDelta(name, args) {
  if (name === 'write_file') return { added: countLines(parseArg(args.Content)), removed: 0 };
  if (name === 'edit_file') return { added: countLines(parseArg(args.Replacement)), removed: countLines(parseArg(args.Target)) };
  if (name === 'write_to_file') return { added: countLines(parseArg(args.CodeContent)), removed: 0 };
  if (name === 'replace_file_content') return { added: countLines(parseArg(args.ReplacementContent)), removed: countLines(parseArg(args.TargetContent)) };
  if (name === 'multi_replace_file_content') {
    const chunks = parseArg(args.ReplacementChunks);
    if (!Array.isArray(chunks)) return { added: 0, removed: 0 };
    return chunks.reduce((a, c) => ({
      added: a.added + countLines(c?.ReplacementContent),
      removed: a.removed + countLines(c?.TargetContent),
    }), { added: 0, removed: 0 });
  }
  return { added: 0, removed: 0 };
}

// Snap a file/dir path under workspaceRoot to its project root folder (respecting projectDepth).
function projectDirOf(p, cfg, isDir) {
  const np = norm(p);
  if (!np) return null;
  const root = norm(cfg.workspaceRoot);
  const low = np.toLowerCase(), rlow = root.toLowerCase();
  if (root && (low === rlow || low.startsWith(rlow + '/'))) {
    if (low === rlow) return { dir: root, inWorkspace: true };
    const segs = np.slice(root.length + 1).split('/');
    const depth = cfg.projectDepth?.[segs[0]] ?? cfg.projectDepth?.['*'] ?? 1;
    if (segs.length >= depth) return { dir: `${root}/${segs.slice(0, depth).join('/')}`, inWorkspace: true };
    return { dir: np, inWorkspace: true };
  }
  return { dir: isDir ? np : norm(dirname(np)), inWorkspace: false };
}

const pickTop = (votes) => {
  let best = null, bestW = 0;
  for (const [k, w] of votes) if (w > bestW) { best = k; bestW = w; }
  return best;
};

export async function parseAntigravity(s, cfg) {
  const r = {
    source: s.source ?? 'antigravity',
    costSource: 'estimated',
    cwd: null, title: null, customTitle: null, start: Infinity, end: 0,
    prompts: [], msgs: new Map(), tools: {}, ext: [], files: new Set(),
    loc: { code: 0, doc: 0, other: 0 }, lines: null, costState: null,
    turns: 0, toolErrors: 0, subagents: 0,
  };
  const agyBase = norm(cfg.antigravityDir).toLowerCase();
  const isInternal = (p) => !!agyBase && norm(p).toLowerCase().startsWith(agyBase + '/');
  const wsVotes = new Map(), otherVotes = new Map();
  const vote = (p, weight, isDir = false) => {
    if (typeof p !== 'string' || !p.trim() || isInternal(p)) return;
    const hit = projectDirOf(p, cfg, isDir);
    if (!hit?.dir) return;
    const map = hit.inWorkspace ? wsVotes : otherVotes;
    map.set(hit.dir, (map.get(hit.dir) ?? 0) + weight);
  };
  const span = (ts) => { if (Number.isFinite(ts)) { r.start = Math.min(r.start, ts); r.end = Math.max(r.end, ts); } };
  let added = 0, removed = 0;

  const rl = createInterface({ input: createReadStream(s.files[0], 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const ts = e.created_at ? Date.parse(e.created_at) : NaN;
    span(ts);

    if (e.type === 'USER_INPUT' && e.source !== 'SYSTEM') {
      const t = extractPrompt(e.content);
      if (t) {
        r.prompts.push({ ts, text: t });
        const cmd = t.match(/^\/([\w:-]+)/);
        if (cmd) r.ext.push({ ts, kind: 'command', name: cmd[1] });
      }
      continue;
    }

    if (e.type === 'PLANNER_RESPONSE') {
      r.turns++;
      const input = Number(e.input_tokens) || 0;
      const output = Number(e.output_tokens) || 0;
      const cache_read = Number(e.cache_read_tokens) || 0;
      const cache_write = Number(e.cache_write_tokens ?? e.cache_creation_tokens) || 0;
      if (e.model || input || output || cache_read || cache_write) {
        const row = {
          id: `${s.id}:${e.step_index ?? r.turns}`, ts,
          model: cleanModel(e.model),
          input, output, cache_read, cache_write,
        };
        row.units = units(row, cfg.costUnits);
        row.cost = estimateModelCost(row, cfg.modelPrices);
        r.msgs.set(row.id, row);
      }

      for (const tc of Array.isArray(e.tool_calls) ? e.tool_calls : []) {
        const name = tc?.name;
        if (!name) continue;
        r.tools[name] = (r.tools[name] ?? 0) + 1;
        const a = tc.args ?? {};

        if (name === 'invoke_subagent') {
          r.subagents++;
          const agent = parseArg(a.TypeName) || parseArg(a.Role) || 'subagent';
          r.ext.push({ ts, kind: 'agent', name: String(agent) });
        } else if (name === 'swarm' && parseArg(a.action) === 'add') {
          r.subagents++;
          r.ext.push({ ts, kind: 'agent', name: String(parseArg(a.name) || 'swarm') });
        }

        const cwdArg = parseArg(a.Cwd);
        if (typeof cwdArg === 'string' && cwdArg) vote(cwdArg, 5, true);

        const fp = parseArg(a.Path ?? a.TargetFile ?? a.AbsolutePath);
        if (typeof fp === 'string' && fp) {
          const np = norm(fp);
          if (READ_TOOLS.has(name)) {
            const sk = np.match(SKILL_RE);
            if (sk) r.ext.push({ ts, kind: 'skill', name: sk[1] });
          }
          if (EDIT_TOOLS.has(name) && !isInternal(np)) {
            r.files.add(np);
            vote(np, 3, false);
            const d = editDelta(name, a);
            added += d.added; removed += d.removed;
            r.loc[fileKind(np)] += d.added;
          } else if (!SKILL_RE.test(np)) {
            vote(np, 1, false);
          }
        }
        for (const k of ['SearchPath', 'DirectoryPath']) {
          const dp = parseArg(a[k]);
          if (typeof dp === 'string' && dp) vote(dp, 1, true);
        }
      }
      continue;
    }

    if (e.status === 'ERROR' || e.status === 'FAILED') r.toolErrors++;
    else if (e.type === 'GENERIC' && typeof e.content === 'string' && CMD_ERR_RE.test(e.content)) r.toolErrors++;
  }

  r.cwd = pickTop(wsVotes) ?? pickTop(otherVotes) ?? null;
  if (added || removed) r.lines = { added, removed };
  if (!r.prompts.length) r.start = Infinity; // empty conversation → skipped by writeSession
  return r;
}
