// Read-only MCP server (stdio, JSON-RPC, zero deps): lets Claude Code, Claude Desktop/Cowork, Copilot and Antigravity look things up in brain.db.
//   claude mcp add --scope user personal-brain -- node --no-warnings <install dir>/mcp.mjs
// stdout is the protocol channel — log only to stderr.
// Token budget: tool descriptions are short English (they sit in every agent context), results default to a brief
// form with short ids (expand one with brain_get), and every result is capped at max_chars.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, loadConfig, projectOf, localDay, HOME } from './core/lib.mjs';
import { search, ensureSearchIndex, resolveProject, projectBrief, recent, profile, promptNeighbors, timeHint, shortId, getItem } from './query/query.mjs';
import { related } from './query/entities.mjs';

const cfg = loadConfig();
const db = openDb();
db.exec('BEGIN'); ensureSearchIndex(db); db.exec('COMMIT');
const VERSION = (() => { try { return JSON.parse(readFileSync(join(HOME, 'version.json'), 'utf8')).version; } catch { return 'dev'; } })();
// Project of the agent session that launched us (default for brain_project).
const HERE = projectOf(process.env.CLAUDE_PROJECT_DIR ?? process.env.WORKSPACE_FOLDER ?? process.cwd(), cfg);
// Set from initialize.clientInfo. Claude Code already loads the current project's MEMORY.md, so we don't repeat it.
let CLIENT = '';
const isClaude = () => /claude/i.test(CLIENT);

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const money = (x) => `$${(x ?? 0).toFixed(2)}`;
const KIND = { session: 'Session', prompt: 'Prompt', knowledge: 'Knowledge', summary: 'Tóm tắt AI', extension: 'Skill/agent/command' };
const TYPE = { user: 'về người dùng', feedback: 'góp ý/cách làm', project: 'project', reference: 'tham chiếu' };
const typeTag = (t) => (t ? ` (${TYPE[t] ?? t})` : '');

const DEFAULT_MAX = 6000, HARD_MAX = 40000;
// Cut at a line break under the budget and say how to get more.
function cap(text, max) {
  const n = Math.min(Math.max(Number(max) || DEFAULT_MAX, 500), HARD_MAX);
  if (text.length <= n) return text;
  const cut = text.lastIndexOf('\n', n);
  const keep = text.slice(0, cut > n / 2 ? cut : n);
  return `${keep}\n…(cắt bớt ${text.length - keep.length} ký tự — tăng max_chars, thu hẹp truy vấn, hoặc brain_get <id>)`;
}

// 'YYYY-MM-DD' (local day) → epoch ms at the start (or the end) of that day.
function parseDay(s, end = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s).trim());
  const d = m && new Date(+m[1], +m[2] - 1, +m[3]);
  if (!d || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) throw new Error(`Ngày không hợp lệ: "${s}" (dạng YYYY-MM-DD)`);
  if (end) d.setHours(23, 59, 59, 999);
  return d.getTime();
}

const DETAIL = { enum: ['brief', 'full'] };
const MAX_CHARS = { type: 'integer', description: `Output cap, chars (default ${DEFAULT_MAX})` };
const TOOLS = [
  {
    name: 'brain_search',
    description: "Search the user's past AI work (Claude Code, Cowork, Copilot, Antigravity, Kiro): session titles, prompts, memory/knowledge, per-project AI summaries, installed skills/agents/commands. "
      + 'Use for "last time…", "did I ever…", "what did we decide about…". Accent-insensitive, prefix match, recent first. '
      + 'A time cue in the query ("tuần trước", "last month", "2026-10") sets the window unless since/until/days is given. '
      + 'brief (default): one line per hit with an id — expand with brain_get(id); full: longer excerpts + neighbouring prompts.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'Keywords (Vietnamese with/without accents, or English)' },
      project: { type: 'string' },
      kinds: { type: 'array', items: { enum: ['session', 'prompt', 'knowledge', 'summary', 'extension'] } },
      since: { type: 'string', description: 'YYYY-MM-DD, inclusive' },
      until: { type: 'string', description: 'YYYY-MM-DD, inclusive' },
      days: { type: 'integer', minimum: 1, maximum: 3650, description: 'Last N days (if no since)' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Default 10' },
      detail: DETAIL,
    }, required: ['query'] },
  },
  {
    name: 'brain_get',
    description: 'Full content of one item by an id from brain_search / brain_project / brain_profile '
      + '(s:… session + its prompts, p:… prompt + neighbours, k:… memory, m:… AI summary, x:… skill/agent/command).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'brain_related',
    description: 'What co-occurs with a file / ticket (ABC-123, #123) / skill·agent·command / identifier in past sessions and memories, plus the sessions mentioning it. '
      + 'Use for "what does X relate to", "which files change with X", "where did I work on ticket Y".',
    inputSchema: { type: 'object', properties: {
      entity: { type: 'string', description: 'File name, ticket, skill/command name or identifier' },
      project: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Per kind, default 8' },
    }, required: ['entity'] },
  },
  {
    name: 'brain_profile',
    description: 'What is remembered about the user across projects: who they are (type user) and how they want the agent to work (type feedback). '
      + 'Use before unfamiliar work. brief (default) = name + description with ids; full = with content.',
    inputSchema: { type: 'object', properties: { type: { enum: ['user', 'feedback'] }, detail: DETAIL } },
  },
  {
    name: 'brain_project',
    description: `State of a project: AI summary (current work, open items, decisions), memories, recent sessions, hot files. Empty name = current project (${HERE}). `
      + 'brief (default) = essentials with ids; full = everything (done list, memory contents, latest prompts).',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Project name (fuzzy)' }, detail: DETAIL } },
  },
  {
    name: 'brain_recent',
    description: 'Recent AI sessions grouped by day ("what did I do this week / yesterday").',
    inputSchema: { type: 'object', properties: {
      days: { type: 'integer', minimum: 1, maximum: 365, description: 'Default 7' },
      project: { type: 'string' },
    } },
  },
].map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, max_chars: MAX_CHARS } },
  annotations: { readOnlyHint: true, openWorldHint: false } }));

function brainSearch({ query, project, kinds, since, until, days, limit = 10, detail }) {
  if (!String(query ?? '').trim()) throw new Error('Thiếu query');
  const full = detail === 'full';
  const proj = project ? resolveProject(db, project).name ?? project : null;
  let from = since ? parseDay(since) : Number(days) > 0 ? Date.now() - Math.min(Number(days), 3650) * 864e5 : null;
  let to = until ? parseDay(until, true) : null;
  if (from != null && to != null && from > to) throw new Error('since phải trước until');
  // no explicit window → read a time cue out of the query itself ("tuần trước", "tháng 9"…)
  const hint = from == null && to == null ? timeHint(query) : null;
  let q = query;
  if (hint) {
    if (!/[\p{L}\p{N}]/u.test(hint.rest)) return `Câu hỏi chỉ có mốc thời gian ("${hint.label}") — dùng brain_recent, hoặc thêm từ khoá.`;
    ({ since: from, until: to } = hint); q = hint.rest;
  }
  const hits = search(db, q, { project: proj, kinds, since: from, until: to, limit: Math.min(Number(limit) || 10, 50) });
  const window = from != null || to != null ? ` (${from != null ? localDay(from) : '…'} → ${to != null ? localDay(to) : 'nay'})` : '';
  const note = hint ? `(Hiểu "${hint.label}" là${window}; tìm "${q}". Truyền since/until để đổi.)\n` : '';
  if (!hits.length) return `${note}Không tìm thấy gì cho "${q}"${proj ? ` trong ${proj}` : ''}${window}.`;
  const typeOf = db.prepare('SELECT type FROM knowledge WHERE path = ?');
  let withCtx = full ? 5 : 0;
  const lines = hits.map((h) => {
    const head = `- ${shortId(h.kind, h.ref, h.ts)} [${KIND[h.kind]}${h.kind === 'knowledge' ? typeTag(typeOf.get(h.ref)?.type) : ''}] ${h.project} · ${h.ts ? localDay(h.ts) : '?'}`;
    if (!full) return `${head} · ${clip(h.kind === 'session' || h.kind === 'summary' ? h.title || h.snippet : h.snippet, 160)}`;
    let s = head + `${h.title && h.kind !== 'summary' ? ` · ${clip(h.title, 100)}` : ''}` + (h.kind === 'session' ? '' : `\n  ${clip(h.snippet, 400)}`);
    if (h.kind === 'prompt' && withCtx-- > 0) {
      const nb = promptNeighbors(db, h.ref, h.ts);
      for (const p of nb.before) s += `\n    ↑ trước: ${clip(p.text, 160)}`;
      for (const p of nb.after) s += `\n    ↓ sau: ${clip(p.text, 160)}`;
    }
    return s;
  });
  return note + lines.join('\n') + (full ? '' : '\n(brain_get <id> để xem đầy đủ)');
}

function brainGet({ id }) {
  if (!String(id ?? '').trim()) throw new Error('Thiếu id');
  const it = getItem(db, id);
  if (!it) return `Không có mục "${id}" (id lấy từ brain_search / brain_project / brain_profile; dữ liệu có thể đã đổi — tìm lại).`;
  const day = (t) => (t ? localDay(t) : '?');
  const list = (title, xs) => (xs?.length ? [`\n## ${title}`, ...xs.map((x) => `- ${x}`)] : []);
  switch (it.kind) {
    case 'session': return [`# ${it.title ?? '(không tiêu đề)'}`, `${it.project} · ${day(it.started_at)} · ${it.n_prompts ?? 0} prompt · ${money(it.cost_usd)}${via(it)}`,
      ...list('File đã sửa', it.files.slice(0, 30)), ...list('Prompt', it.prompts.map((p) => clip(p.text, 1500)))].join('\n');
    case 'prompt': return [`# Prompt · ${it.session.project} · ${day(it.ts)} · session ${shortId('session', it.session.id)} "${clip(it.session.title, 100)}"${via(it.session)}`,
      ...it.before.map((p) => `↑ trước: ${clip(p.text, 400)}`), '', it.text, '', ...it.after.map((p) => `↓ sau: ${clip(p.text, 400)}`)].join('\n');
    case 'knowledge': return `# ${it.name}${typeTag(it.type)} · ${it.project} · ${day(it.mtime)}\n${it.description ?? ''}\n\n${it.content ?? ''}`;
    case 'summary': return [`# Tóm tắt AI · ${it.project} (${day(it.generated_at)})`, it.headline ?? '', ...list('Đang làm', it.current),
      ...list('Đã làm', it.done?.map((d) => `${d.when}: ${d.text}`)), ...list('Quyết định', it.decisions),
      ...list('Knowledge', it.knowledge), ...list('Còn mở', it.open)].join('\n');
    case 'extension': return `# ${it.ext} ${it.name} · ${it.project ?? it.scope}\n${it.description ?? ''}\n\n${it.outline ?? ''}`;
  }
  return '';
}

const EKIND = { file: 'File', ticket: 'Ticket', code: 'Identifier', skill: 'Skill', agent: 'Agent', command: 'Slash command' };
function brainRelated({ entity, project, limit = 8 }) {
  if (!String(entity ?? '').trim()) throw new Error('Thiếu entity');
  const proj = project ? resolveProject(db, project).name ?? project : null;
  const r = related(db, entity, { project: proj, limit: Math.min(Number(limit) || 8, 20) });
  if (r.candidates) return `"${entity}" khớp nhiều mục — gọi lại với tên cụ thể:\n`
    + r.candidates.map((c) => `- ${EKIND[c.kind] ?? c.kind}: ${c.name} (${c.units} lần)`).join('\n');
  if (!r.matched.length) return `Không thấy "${entity}"${proj ? ` trong ${proj}` : ''} trong lịch sử (chỉ nhận file, ticket, skill/agent/command, \`identifier\`). Thử brain_search.`;
  const out = [`# ${r.matched.map((m) => `${EKIND[m.kind] ?? m.kind} ${m.name}`).join(', ')} — ${r.units.length} session/memory`];
  out.push(`Project: ${r.projects.map(([p, n]) => `${p} (${n})`).join(', ')}`);
  for (const k of Object.keys(EKIND)) {
    const xs = r.related.filter((x) => x.kind === k);
    if (xs.length) out.push(`\n## ${EKIND[k]} hay đi cùng`, ...xs.map((x) => `- ${x.name} (${x.units} lần cùng)`));
  }
  const title = db.prepare('SELECT title FROM sessions WHERE id = ?');
  const kname = db.prepare('SELECT name FROM knowledge WHERE path = ?');
  out.push('\n## Nhắc tới ở', ...r.units.slice(0, 10).map((u) => `- ${shortId(u.unit_kind === 'session' ? 'session' : 'knowledge', u.unit)} · ${u.ts ? localDay(u.ts) : '?'} · ${u.project} · `
    + (u.unit_kind === 'session' ? clip(title.get(u.unit)?.title ?? '(không tiêu đề)', 100) : `memory: ${kname.get(u.unit)?.name ?? '?'}`)));
  if (r.units.length > 10) out.push(`- … và ${r.units.length - 10} nơi khác`);
  return out.join('\n');
}

function brainProfile({ type, detail } = {}) {
  let rows = profile(db).filter((k) => !type || k.type === type);
  // Claude Code already has this project's MEMORY.md in context — only add what lives in other projects
  const skipped = isClaude() ? rows.filter((k) => k.project === HERE).length : 0;
  if (skipped) rows = rows.filter((k) => k.project !== HERE);
  const note = skipped ? `(Bỏ ${skipped} memory của project hiện tại — đã có trong MEMORY.md.)` : '';
  if (!rows.length) return note || 'Chưa có memory nào loại user/feedback. (Claude Code lưu chúng trong ~/.claude/projects/*/memory/*.md với `type: user` hoặc `type: feedback`.)';
  const out = [];
  for (const t of ['user', 'feedback']) {
    const xs = rows.filter((k) => k.type === t);
    if (xs.length) out.push(`## ${t === 'user' ? 'Về người dùng' : 'Góp ý / cách làm việc'} (${xs.length})`,
      ...xs.map((k) => `- ${shortId('knowledge', k.path)} **${k.name}** — ${k.description} _(${k.project}, ${localDay(k.mtime)})_`
        + (detail === 'full' ? `\n  ${clip(k.content, 500)}` : '')), '');
  }
  if (note) out.push(note);
  if (detail !== 'full') out.push('(brain_get <id> hoặc detail=full để xem nội dung)');
  return out.join('\n').trim();
}

function brainProject({ name, detail } = {}) {
  const full = detail === 'full';
  const r = resolveProject(db, name || HERE);
  if (!r.name) return `Không có project "${name || HERE}". Các project: ${r.candidates.slice(0, 60).join(', ')}`;
  const b = projectBrief(db, r.name);
  const out = [`# ${b.project}`, `${b.sessions} session · ${b.first ? localDay(b.first) : '?'} → ${b.last ? localDay(b.last) : '?'} · ${money(b.cost)}`];
  const list = (title, xs) => { if (xs?.length) out.push(`\n## ${title}`, ...xs.map((x) => `- ${x}`)); };
  if (b.summary) {
    out.push(`\n## Tóm tắt AI ${shortId('summary', b.project)} (${localDay(b.summary.generated_at)})`, b.summary.headline ?? '');
    list('Đang làm', b.summary.current);
    if (full) list('Đã làm', b.summary.done?.map((d) => `${d.when}: ${d.text}`));
    list('Quyết định', full ? b.summary.decisions : b.summary.decisions?.slice(0, 5));
    if (full) list('Knowledge (tóm tắt)', b.summary.knowledge);
    list('Còn mở', b.summary.open);
  } else out.push('\n(Chưa có tóm tắt AI — chạy `brain summarize "<project>"` hoặc bấm tóm tắt trên dashboard.)');
  const kid = (k) => shortId('knowledge', k.path);
  if (full) list('Knowledge (memory)', b.knowledge.map((k) => `${kid(k)} **${k.name}**${typeTag(k.type)} — ${k.description}\n  ${clip(k.content, 600)}`));
  else if (isClaude() && b.project === HERE && b.knowledge.length) out.push(`\n(${b.knowledge.length} memory của project này đã có trong MEMORY.md.)`);
  else list('Knowledge (memory)', b.knowledge.map((k) => `${kid(k)} **${k.name}**${typeTag(k.type)} — ${clip(k.description, 160)}`));
  // person-level memories saved in other projects: pointer only — they can hold other projects' personal/client
  // details, so their content is returned only when explicitly asked for via brain_profile
  const elsewhere = profile(db).filter((k) => k.project !== b.project).length;
  if (elsewhere) out.push(`\n(Còn ${elsewhere} memory về người dùng / cách làm việc lưu ở project khác — gọi brain_profile nếu cần.)`);
  list('Session gần đây', b.recent.slice(0, full ? 10 : 5).map((s) => `${shortId('session', s.id)} · ${localDay(s.started_at)} · ${clip(s.title, 100)} (${s.n_prompts} prompt${via(s)})`));
  list('File hay sửa', b.files.slice(0, full ? 10 : 5).map(([f, n]) => `${f} (${n} session)`));
  if (full) list('Prompt gần nhất', b.prompts.map((p) => `${localDay(p.ts)}: ${clip(p.text, 200)}`));
  else out.push('\n(detail=full: danh sách đã làm, nội dung memory, prompt gần nhất; brain_get <id> cho từng mục)');
  return out.join('\n');
}

function brainRecent({ days = 7, project } = {}) {
  const proj = project ? resolveProject(db, project).name ?? project : null;
  const rows = recent(db, Math.min(Number(days) || 7, 365), proj);
  if (!rows.length) return `Không có session nào trong ${days} ngày qua${proj ? ` ở ${proj}` : ''}.`;
  const byDay = new Map();
  for (const s of rows) { if (!byDay.has(s.day)) byDay.set(s.day, []); byDay.get(s.day).push(s); }
  return [...byDay].map(([d, ss]) => `## ${d}\n` + ss.map((s) => `- ${shortId('session', s.id)} ${s.project} · ${clip(s.title, 100)} (${s.n_prompts} prompt, ${money(s.cost_usd)}${via(s)})`).join('\n')).join('\n\n');
}

// Non-Claude sessions are tagged so the agent knows which tool they came from
const VIA = { cowork: ', Cowork', 'copilot-cli': ', Copilot CLI', 'copilot-vscode': ', Copilot VS Code',
  antigravity: ', Antigravity', 'antigravity-ide': ', Antigravity IDE', 'antigravity-cli': ', Antigravity CLI', kiro: ', Kiro' };
function via(s) { return VIA[s.source] ?? ''; }

const HANDLERS = { brain_search: brainSearch, brain_get: brainGet, brain_related: brainRelated, brain_project: brainProject,
  brain_recent: brainRecent, brain_profile: brainProfile };

function handle(msg) {
  const { method, params } = msg;
  if (method === 'initialize') {
    CLIENT = String(params?.clientInfo?.name ?? '');
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'personal-brain', version: VERSION },
      instructions: "Personal memory of the user's past AI sessions (Claude Code, Cowork, Copilot, Antigravity, Kiro): prompts, memories, per-project AI summaries. "
        + 'Use it when the user refers to earlier work or you need past context/decisions. Results are brief with ids — expand only what you need via brain_get. '
        + 'brain_profile = user preferences across projects. Read-only.',
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    const fn = HANDLERS[params?.name];
    if (!fn) throw Object.assign(new Error(`Không có tool ${params?.name}`), { code: -32602 });
    const args = params.arguments ?? {};
    try { return { content: [{ type: 'text', text: cap(fn(args), args.max_chars) }] }; }
    catch (e) { return { content: [{ type: 'text', text: `Lỗi: ${e.message}` }], isError: true }; }
  }
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

const reply = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return reply({ id: null, error: { code: -32700, message: 'Parse error' } }); }
  if (msg.id === undefined || msg.id === null) return; // notification
  try { reply({ id: msg.id, result: handle(msg) }); }
  catch (e) { reply({ id: msg.id, error: { code: e.code ?? -32603, message: e.message } }); }
}).on('close', () => { db.close(); process.exit(0); });
