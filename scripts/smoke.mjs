#!/usr/bin/env node
// Smoke test: start src/server.mjs on a spare port (dev data in src/), hit every read API, check the CSRF guard, stop.
//
//   node scripts/smoke.mjs [--port <n>] [--keep]
//
//   --port <n>  port to use (default 4399; never the installed dashboard's 4377)
//   --keep      leave the server running after the checks (Ctrl+C to stop)
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const i = argv.indexOf('--port');
const port = Number(i >= 0 ? argv[i + 1] : 4399);
const keep = argv.includes('--keep');
const base = `http://127.0.0.1:${port}`;

try { await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(500) }); console.error(`✗ Cổng ${port} đang bận — dùng --port <n>`); process.exit(1); } catch {}

const srv = spawn(process.execPath, ['--no-warnings', join(root, 'src', 'server.mjs')], {
  env: { ...process.env, BRAIN_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });
const stop = () => { if (!srv.killed) srv.kill(); };
process.on('exit', stop);

let fails = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`); if (!cond) fails++; };
let exited = null;
srv.on('exit', (code, sig) => { exited = `${code ?? ''}${sig ? ` ${sig}` : ''}`; });
// The server ingests synchronously on start, blocking its event loop; a keep-alive socket it closes meanwhile can
// reset the next request that reuses it (ECONNRESET). That is a client-side race, not a server failure: retry once
// while the server is still alive. Anything else (or a second failure) aborts with the server log.
const getJson = async (p, retried = false) => {
  try { const r = await fetch(base + p); return { status: r.status, body: await r.json().catch(() => null) }; }
  catch (e) {
    const code = e.cause?.code ?? e.message;
    if (!retried && exited == null && code === 'ECONNRESET') { console.log(`- GET ${p} → ECONNRESET (server vẫn chạy), thử lại`); return getJson(p, true); }
    console.error(`✗ GET ${p} → ${code}${exited != null ? ` (server đã thoát: ${exited})` : ''}
--- log server ---
${log.slice(-4000)}`); process.exit(1);
  }
};

// wait for the server (first ingest of a fresh dev DB can take ~1 min, but the server listens before ingesting)
let up = false;
for (let t = 0; t < 60 && !up; t++) {
  try { up = (await fetch(`${base}/api/status`)).ok; } catch { await new Promise((r) => setTimeout(r, 1000)); }
}
if (!up) { console.error(`✗ Server không lên sau 60 giây\n${log}`); process.exit(1); }

const html = await (await fetch(base + '/')).text();
ok('GET /', html.includes('<script>'));

const status = await getJson('/api/status');
ok('GET /api/status', status.status === 200 && 'ingesting' in (status.body ?? {}));
ok('status có app/pid/background', status.body?.app === 'personal-brain' && status.body?.pid === srv.pid && status.body?.background === false);

const usage = await getJson('/api/usage?days=30');
ok('GET /api/usage: efficiency có norm/overall/rows hợp lệ', usage.body?.efficiency && Array.isArray(usage.body.efficiency.rows) && usage.body.efficiency.rows.every((r) => r.project && r.cost > 0 && r.code >= 0) && (usage.body.efficiency.overall === null || usage.body.efficiency.overall.sessions >= 1));
ok('GET /api/usage', usage.status === 200 && usage.body?.totals && Array.isArray(usage.body?.daily) && Array.isArray(usage.body?.bySource));

const ins = await getJson('/api/insights?days=30');
ok('GET /api/insights', ins.status === 200 && Array.isArray(ins.body?.tips) && ins.body.tips.every((t) => t.id && t.title && Array.isArray(t.items) && t.actions?.length),
  `${ins.body?.tips?.length ?? 0} gợi ý`);
const insAll = await getJson('/api/insights?days=0');
ok('GET /api/insights?days=0', insAll.status === 200 && Array.isArray(insAll.body?.tips));

{
  const T = usage.body?.tools ?? [], sum = (k) => T.reduce((a, x) => a + x[k], 0), S = usage.body?.sessions;
  ok('GET /api/usage: tools cộng lại khớp tổng session/prompt, có lần dùng cuối', T.length > 0 && sum('sessions') === S.n && sum('prompts') === S.prompts
    && T.every((x) => x.source && x.last_used > 0), T.map((x) => `${x.source}:${x.prompts}`).join(','));
}
const projects = await getJson('/api/projects');
ok('GET /api/projects: tools theo project khớp số session/prompt', projects.body?.every((p) => Array.isArray(p.tools)
  && p.tools.reduce((a, x) => a + x.sessions, 0) === p.sessions && p.tools.reduce((a, x) => a + x.prompts, 0) === p.prompts));
ok('GET /api/projects', projects.status === 200 && Array.isArray(projects.body), `${projects.body?.length ?? 0} project`);

const name = projects.body?.[0]?.project;
if (name) {
  const p = await getJson(`/api/project?name=${encodeURIComponent(name)}`);
  ok('GET /api/project', p.status === 200 && Array.isArray(p.body?.sessions), name);
  ok('GET /api/project: session có lines_code / lines_doc / lines_other', p.body?.sessions?.every((s) => 'lines_code' in s && 'lines_doc' in s && 'lines_other' in s));
  ok('GET /api/project: norm null hoặc có P25 ≤ P50 ≤ P75', p.body?.norm === null || (p.body?.norm?.n >= 4 && ['usdPerK', 'hPerK'].every((k) => p.body.norm[k].p25 <= p.body.norm[k].p50 && p.body.norm[k].p50 <= p.body.norm[k].p75)));
  ok('GET /api/project: session có active_ms ≥ 0', p.body?.sessions?.every((s) => s.active_ms >= 0));
  const a = await getJson(`/api/activity?name=${encodeURIComponent(name)}`);
  ok('GET /api/activity', a.status === 200 && Array.isArray(a.body));
} else console.log('- bỏ qua /api/project, /api/activity (DB chưa có project — chạy `npm run ingest`)');

const ext = await getJson('/api/extensions?days=0');
ok('GET /api/extensions', ext.status === 200 && Array.isArray(ext.body?.items) && ext.body.items.every((x) => x.name && Array.isArray(x.kinds) && Array.isArray(x.copies)),
  `${ext.body?.items?.filter((x) => !x.builtin).length ?? 0} mục trên máy, ${ext.body?.events ?? 0} lượt dùng`);
const firstExt = ext.body?.items?.find((x) => x.path);
if (firstExt) {
  const one = await getJson(`/api/extension?path=${encodeURIComponent(firstExt.path)}`);
  ok('GET /api/extension', one.status === 200 && typeof one.body?.content === 'string', firstExt.name);
}
ok('GET /api/extension path lạ → 404', (await getJson('/api/extension?path=C%3A%2Fwindows%2Fwin.ini')).status === 404);

const kitApi = await getJson('/api/kit');
ok('GET /api/kit', kitApi.status === 200 && kitApi.body?.length >= 9 && kitApi.body.every((x) => x.name && x.kind && x.description && !('src' in x)), `${kitApi.body?.length ?? 0} mẫu`);

// Dashboard in every language: run the page script against a fake DOM + this server, render every page, and check that
// nothing throws and no string is missing from the dictionary (t.missing is filled when a non-vi language lacks an entry).
{
  const vm = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const { dictFor, LANGS } = await import('../src/core/i18n.mjs');
  const page = readFileSync(join(root, 'src', 'public', 'index.html'), 'utf8');
  const script = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'));
  const VN = /[ạảãàáâậầấẩẫăắằẳẵặẹẻẽèéêếềểễệỉĩịọỏõòóôộồốổỗơớờởỡợụủũùúưựừứửữỳỵỷỹđíìý]/i;
  const cmp = {};
  for (const lang of Object.keys(LANGS)) {
    const els = new Map();
    const mk = () => ({ innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, childNodes: [], clientWidth: 700, offsetWidth: 100, disabled: false,
      classList: { toggle() {}, add() {}, remove() {} }, querySelectorAll: () => [], addEventListener() {}, setAttribute() {}, getAttribute: () => '', showModal() {}, close() {} });
    const el = (sel) => els.get(sel) ?? (els.set(sel, { ...mk(), querySelector: el }), els.get(sel));
    const ctx = vm.createContext({ document: { querySelector: el, querySelectorAll: () => [], documentElement: { lang: '' } }, location: { hash: '', reload() {} },
      fetch: async (p, o) => { const u = p.startsWith('/') ? base + p : p; try { return await fetch(u, o); } catch { await new Promise((r) => setTimeout(r, 300)); return fetch(u, o); } }, console, setInterval: () => 0, clearTimeout() {}, setTimeout: () => 0, addEventListener() {}, innerWidth: 1200,
      getComputedStyle: () => ({ getPropertyValue: () => "" }), alert() {}, confirm: () => false, URL });
    vm.runInContext(script.replace('__LANG__', lang).replace('__I18N__', () => JSON.stringify(dictFor(lang))), ctx);
    const pages = ['#/projects', '#/usage', '#/tips', '#/extensions', '#/settings', '#/search/test', ...(name ? [`#/projects/${encodeURIComponent(name)}`] : [])];
    let bad = '', empty = 0, vn = 0;
    for (const h of pages) {
      ctx.location.hash = h;
      await vm.runInContext('route()', ctx);
      const out = el('#app').innerHTML;
      if (!out || /class="card empty">(Lỗi|Error|エラー):/.test(out)) bad += ` ${h} → ${out.replace(/<[^>]*>/g, '').trim().slice(0, 100)}`;
      if (lang !== 'vi') vn += (out.match(/<(?:h2|th|button|small)[^>]*>[^<]*/g) ?? []).filter((s) => VN.test(s.replace(/^<[^>]*>/, ''))).length;
    }
    const missing = [...(vm.runInContext('t.missing', ctx) ?? [])];
    cmp[lang] = { bad, missing };
    ok(`Dashboard ${lang}: vẽ đủ ${pages.length} trang, không lỗi`, !bad, bad.trim());
    if (lang !== 'vi') ok(`Dashboard ${lang}: không thiếu chuỗi dịch khi render`, missing.length === 0, missing.slice(0, 3).join(' | '));
  }
}

// Switching language through the API: page + tips + errors follow it, AI summary language follows it, bad values are refused. Restores vi.
{
  const postLang = (b) => fetch(`${base}/api/settings`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-brain': '1' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const VNL = /[ạảãàáâậầấẩẫăắằẳẵặẹẻẽèéêếềểễệỉĩịọỏõòóôộồốổỗơớờởỡợụủũùúưựừứửữỳỵỷỹđíìý]/i;
  ok('POST uiLang lạ → 400', (await postLang({ uiLang: 'xx' })).status === 400);
  try {
    for (const [lang, aiLang] of [['en', 'English'], ['ja', '日本語']]) {
      const r = await postLang({ uiLang: lang });
      const pageHtml = await (await fetch(base + '/')).text();
      ok(`Đổi sang ${lang}: trang nhận ngôn ngữ + từ điển`, r.status === 200 && r.body?.language === aiLang && pageHtml.includes(`const LANG = '${lang}'`) && pageHtml.includes('"📁 Dự án"') && !pageHtml.includes('__I18N__'));
      const tipsL = await getJson('/api/insights?days=0');
      ok(`Đổi sang ${lang}: gợi ý tối ưu đã dịch`, tipsL.body?.tips?.every((t) => !VNL.test(t.title + t.detail + t.actions.join(''))), tipsL.body?.tips?.map((t) => t.title).slice(0, 2).join(' | '));
      const err = await getJson('/api/extension?path=nope');
      ok(`Đổi sang ${lang}: thông báo lỗi API đã dịch`, err.status === 404 && !VNL.test(err.body?.error), err.body?.error);
    }
  } finally { await postLang({ uiLang: 'vi' }); }
  const back = await (await fetch(base + '/')).text();
  ok('Quay lại vi: trang không còn từ điển', back.includes("const LANG = 'vi'") && back.includes('const I18N = {}'));
}

// Skill health + candidates: API shape, then the logic on a synthetic in-memory DB.
const skApi = await getJson('/api/skills?days=0');
ok('GET /api/skills', skApi.status === 200 && Array.isArray(skApi.body?.skills) && Array.isArray(skApi.body?.candidates) && typeof skApi.body?.summary?.dead === 'number'
  && skApi.body.skills.every((s) => s.name && ['dead', 'unused', 'fix', 'ok'].includes(s.verdict) && Array.isArray(s.issues)),
  `${skApi.body?.skills?.length ?? 0} skill, ${skApi.body?.candidates?.length ?? 0} ứng viên`);
{
  const { DatabaseSync } = await import('node:sqlite');
  const { skillHealth, skillCandidates } = await import('../src/query/skills.mjs');
  const m = new DatabaseSync(':memory:');
  m.exec(`CREATE TABLE extensions (path TEXT, kind TEXT, name TEXT, scope TEXT, project TEXT, description TEXT, outline TEXT, meta TEXT, content TEXT, size INTEGER, mtime INTEGER);
    CREATE TABLE ext_usage (session_id TEXT, project TEXT, ts INTEGER, kind TEXT, name TEXT);
    CREATE TABLE sessions (id TEXT, project TEXT, cwd TEXT, ended_at INTEGER, started_at INTEGER);
    CREATE TABLE prompts (session_id TEXT, ts INTEGER, project TEXT, text TEXT);`);
  const ext = m.prepare('INSERT INTO extensions VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const E = (name, desc, extra = {}) => ext.run(`/x/${name}/SKILL.md`, 'skill', name, extra.scope ?? 'user', null, desc, '', JSON.stringify(extra.meta ?? {}), '', extra.size ?? 500, 1);
  E('good-skill', 'Deploy the app to staging. Use when the user asks to deploy, release or ship to staging.');
  E('dead-skill', 'Generate changelog entries from commits. Use when the user wants a changelog or release notes.');
  E('vague', 'helps');
  E('twin-a', 'Review pull requests for bugs and style. Use when the user asks to review a pull request.');
  E('twin-b', 'Review pull requests for bugs and style. Use when the user asks to review a pull request.');
  E('huge', 'Migrate database schema safely. Use when the user wants to migrate the database.', { size: 50000 });
  E('hidden', 'Manual only helper that is never auto invoked. Use when the user types it.', { meta: { 'disable-model-invocation': 'true' } });
  const now = Date.now();
  for (const n of ['good-skill', 'twin-a', 'twin-b', 'huge', 'vague', 'hidden']) m.prepare("INSERT INTO ext_usage VALUES ('s1','p',?, 'skill', ?)").run(now, n);
  m.prepare("INSERT INTO ext_usage VALUES ('s1','p',?, 'skill', 'plug:good-skill')").run(now);
  for (let i = 0; i < 4; i++) m.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run(`s${i}`, 'p', null, now, now);
  const h = skillHealth(m, { since: 0 });
  const by = Object.fromEntries(h.skills.map((s) => [s.name, s]));
  ok('skillHealth: skill đã dùng + prefix plugin → ok', by['good-skill'].verdict === 'ok' && by['good-skill'].uses === 2);
  ok('skillHealth: skill chưa dùng → unused, tính token lãng phí', by['dead-skill'].verdict === 'unused' && h.summary.dead === 1 && h.summary.wastedTokens === by['dead-skill'].tokens * 4);
  ok('skillHealth: description mơ hồ / thiếu trigger', by.vague.issues.some((i) => i.id === 'short_description') && by.vague.issues.some((i) => i.id === 'no_trigger'));
  ok('skillHealth: trùng trigger + body quá lớn', by['twin-a'].issues.some((i) => i.id === 'overlap') && by.huge.issues.some((i) => i.id === 'big_body'));
  ok('skillHealth: disable-model-invocation → 0 token', by.hidden.tokens === 0);
  const P = (t, n, project = 'p') => { for (let i = 0; i < n; i++) m.prepare('INSERT INTO prompts VALUES (?,?,?,?)').run('s0', now - i, project, t); };
  P('chạy test rồi commit và push lên nhánh hiện tại', 3);
  P('chạy test rồi commit và push lên nhánh hiện tại nhé', 2);
  P('deploy the app to staging please', 3);
  P('một lần thôi', 1);
  P('/clear', 9);
  const c = skillCandidates(m, { since: 0 });
  ok('skillCandidates: gom prompt gần giống, bỏ prompt hiếm và slash command', c.length === 2 && c[0].n === 5 && c[0].examples.length === 2 && !c.some((x) => x.text.startsWith('/')));
  ok('skillCandidates: đánh dấu việc đã có skill che', c.find((x) => x.text.includes('deploy'))?.coveredBy === 'good-skill' && c.find((x) => x.text.includes('commit'))?.coveredBy === null);
  m.close();
}
// Install a drafted skill into a throwaway project dir; never overwrite; reject bad input.
{
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(join(tmpdir(), 'pb-skill-'));
  const postJson = async (p, b, headers = { 'x-brain': '1' }) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const content = '---\nname: smoke-skill\ndescription: Do the smoke thing. Use when the user says smoke.\n---\n\n1. Do it.\n';
  const i1 = await postJson('/api/skill-install', { name: 'smoke-skill', content, dir: tmp });
  ok('POST /api/skill-install ghi SKILL.md', i1.status === 200 && existsSync(join(tmp, '.claude', 'skills', 'smoke-skill', 'SKILL.md')));
  ok('POST /api/skill-install không ghi đè → 409', (await postJson('/api/skill-install', { name: 'smoke-skill', content, dir: tmp })).status === 409);
  ok('POST /api/skill-install tên path-traversal → 400', (await postJson('/api/skill-install', { name: '../evil', content, dir: tmp })).status === 400);
  ok('POST /api/skill-install frontmatter lệch tên → 400', (await postJson('/api/skill-install', { name: 'other', content, dir: tmp })).status === 400);
  ok('POST /api/skill-install thư mục tương đối → 400', (await postJson('/api/skill-install', { name: 'smoke-skill', content, dir: 'relative/dir' })).status === 400);
  ok('POST /api/skill-install thiếu x-brain → 403', (await postJson('/api/skill-install', { name: 'x', content, dir: tmp }, {})).status === 403);
  ok('POST /api/skill-draft thiếu ví dụ → 400', (await postJson('/api/skill-draft', { examples: [] })).status === 400);
  // Removing skills: the folder is moved (restorable), links/odd paths are refused. Real inventory is only probed with requests that must be refused.
  const { mkdirSync, writeFileSync, symlinkSync, readFileSync } = await import('node:fs');
  const { removeSkillFolder } = await import('../src/kit.mjs');
  const trash = join(tmp, 'trash'), mk = (n) => { mkdirSync(join(tmp, '.claude', 'skills', n), { recursive: true }); writeFileSync(join(tmp, '.claude', 'skills', n, 'SKILL.md'), content); return join(tmp, '.claude', 'skills', n, 'SKILL.md'); };
  const rm1 = removeSkillFolder(mk('to-remove'), { trashDir: trash });
  ok('removeSkillFolder chuyển vào thùng rác, khôi phục được', rm1.ok && !existsSync(join(tmp, '.claude', 'skills', 'to-remove')) && readFileSync(join(rm1.movedTo, 'SKILL.md'), 'utf8') === content);
  ok('removeSkillFolder từ chối đường dẫn không phải …/skills/<tên>/SKILL.md', removeSkillFolder(join(tmp, '.claude', 'skills', 'smoke-skill', 'other.md'), { trashDir: trash }).code === 'invalid'
    && removeSkillFolder(join(tmp, 'SKILL.md'), { trashDir: trash }).code === 'invalid');
  const real = mk('real-target'), linkName = join(tmp, '.claude', 'skills', 'linked');
  let linked = true; try { symlinkSync(join(tmp, '.claude', 'skills', 'real-target'), linkName, 'junction'); } catch { linked = false; }
  if (linked) {
    const rl = removeSkillFolder(join(linkName, 'SKILL.md'), { trashDir: trash });
    ok('removeSkillFolder gỡ symlink/junction: bỏ liên kết, thư mục đích còn nguyên, ghi LINK.txt', rl.ok && rl.link && !existsSync(linkName) && existsSync(real)
      && readFileSync(join(rl.movedTo, 'LINK.txt'), 'utf8').includes('real-target'));
  } else console.log('- bỏ qua test symlink (không tạo được junction)');
  ok('POST /api/skill-remove path ngoài danh sách → 404', (await postJson('/api/skill-remove', { path: real })).status === 404);
  ok('POST /api/skill-remove thiếu x-brain → 403', (await postJson('/api/skill-remove', { path: real }, {})).status === 403);
  const foreignCopy = skApi.body?.skills?.flatMap((s) => s.copies).find((c) => c.scope === 'plugin' || c.scope === 'synced');
  if (foreignCopy) ok('POST /api/skill-remove skill plugin/synced → 400, file còn nguyên', (await postJson('/api/skill-remove', { path: foreignCopy.path })).status === 400 && existsSync(foreignCopy.path));
  rmSync(tmp, { recursive: true, force: true });
}

// brain kit CLI against a throwaway project dir: add all → files exist; re-add → same; modified copy survives remove.
{
  const { mkdtempSync, existsSync, appendFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(join(tmpdir(), 'pb-kit-'));
  const kit = (...a) => spawnSync(process.execPath, ['--no-warnings', join(root, 'src', 'kit.mjs'), ...a, '--dir', tmp], { encoding: 'utf8' });
  const dry = kit('add', 'all', '--dry-run');
  ok('brain kit --dry-run không ghi gì', dry.status === 0 && dry.stdout.includes('sẽ thêm') && !dry.stdout.includes('đã thêm') && !existsSync(join(tmp, '.claude')));
  const add = kit('add', 'all');
  const dot = join(tmp, '.claude');
  ok('brain kit add all', add.status === 0 && existsSync(join(dot, 'skills', 'brain-recall', 'SKILL.md')) && existsSync(join(dot, 'skills', 'codify-correction', 'SKILL.md')) && existsSync(join(dot, 'skills', 'create-verification', 'SKILL.md')) && existsSync(join(dot, 'skills', 'prune-instructions', 'SKILL.md')) && existsSync(join(dot, 'skills', 'evidence-packet', 'SKILL.md')) && existsSync(join(dot, 'agents', 'code-reviewer.md')) && existsSync(join(dot, 'commands', 'recap.md')), add.stderr.trim());
  ok('brain kit add lần 2 → giống hệt', !kit('add', 'all').stdout.includes('đã thêm'));
  appendFileSync(join(dot, 'commands', 'recap.md'), '\nmine\n');
  const rm = kit('remove', 'all');
  ok('brain kit remove giữ file đã sửa', rm.status === 0 && existsSync(join(dot, 'commands', 'recap.md')) && !existsSync(join(dot, 'agents', 'code-reviewer.md')));
  ok('brain kit tên lạ → exit 1', kit('add', 'khong-co').status === 1);
  const agyAdd = kit('add', 'all', '--antigravity');
  ok('brain kit --antigravity chỉ cài skill vào .agents/skills', agyAdd.status === 0
    && existsSync(join(tmp, '.agents', 'skills', 'brain-recall', 'SKILL.md'))
    && !existsSync(join(tmp, '.agents', 'agents')) && !existsSync(join(tmp, '.agents', 'commands')), agyAdd.stderr.trim());
  rmSync(tmp, { recursive: true, force: true });
}

// Lines added per Edit/Write call, split code / doc / other by file extension.
{
  const { fileKind, addedLines } = await import('../src/ingest/ingest.mjs');
  ok('fileKind: code / doc / other', fileKind('C:/x/a.mjs') === 'code' && fileKind('C:/x/README.md') === 'doc' && fileKind('C:/x/pic.png') === 'other' && fileKind('a.SQLRPGLE') === 'code');
  ok('addedLines: Write đếm cả nội dung, bỏ \\n cuối', addedLines('Write', { content: 'a\nb\nc\n' }) === 3 && addedLines('Write', { content: '' }) === 0);
  ok('addedLines: Edit đếm new_string, MultiEdit cộng các edit', addedLines('Edit', { old_string: 'x\ny', new_string: 'x' }) === 1
    && addedLines('MultiEdit', { edits: [{ new_string: 'a\nb' }, { new_string: 'c' }] }) === 3 && addedLines('Read', {}) === 0);
}

// GitHub Copilot parsers against tiny synthetic fixtures (CLI events.jsonl + VS Code chat mutation log).
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { listCopilotSessions, parseCopilotCli, parseCopilotVscode } = await import('../src/ingest/copilot.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'pb-copilot-'));
  const cliDir = join(tmp, 'copilot', 'session-state', 's1');
  mkdirSync(cliDir, { recursive: true });
  const ev = (type, data, min) => JSON.stringify({ type, data, id: `${type}${min}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() });
  writeFileSync(join(cliDir, 'events.jsonl'), [
    ev('session.start', { context: { cwd: 'C:\\work\\demo' } }, 0),
    ev('user.message', { content: 'sửa lỗi token=abcdef123456' }, 1),
    ev('session.usage_record', { usage: { model: 'claude-sonnet-5.5', inputTokens: 1000, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 90,
      apiCallId: 'm1', copilotUsage: { totalNanoAiu: 2e9 } } }, 2),
    ev('assistant.message', {}, 2),
    ev('tool.execution_start', { toolName: 'edit', arguments: { path: 'C:\\work\\demo\\a.js' } }, 3),
    ev('tool.execution_complete', { success: false }, 3),
    ev('session.shutdown', { accountingSnapshot: { codeChanges: { linesAdded: 7, linesRemoved: 2 } } }, 4),
  ].join('\n'));
  const user = join(tmp, 'Code', 'User');
  const ws = join(user, 'workspaceStorage', 'h1');
  mkdirSync(join(ws, 'chatSessions'), { recursive: true });
  writeFileSync(join(ws, 'workspace.json'), JSON.stringify({ folder: pathToFileURL(join(tmp, 'demo-vs')).href }));
  writeFileSync(join(ws, 'chatSessions', 'c1.jsonl'), [
    { kind: 0, v: { creationDate: 1767225600000, requests: [] } },
    { kind: 2, k: ['requests'], v: [{ requestId: 'r1', timestamp: 1767225660000, modelId: 'copilot/gpt-5', message: { text: 'xin chào' }, response: [] }] },
    { kind: 2, k: ['requests', 0, 'response'], v: [{ kind: 'toolInvocationSerialized', toolId: 'copilot_readFile', isComplete: true }] },
    { kind: 2, k: ['requests', 0, 'response'], i: 0, v: [{ kind: 'textEditGroup', uri: { fsPath: '/x/b.ts' } }] },
    { kind: 1, k: ['requests', 0, 'promptTokens'], v: 500 },
    { kind: 1, k: ['requests', 0, 'copilotCredits'], v: 3 },
    { kind: 1, k: ['customTitle'], v: 'Chào' },
  ].map((x) => JSON.stringify(x)).join('\n'));
  const cfg = { copilotDir: join(tmp, 'copilot'), vscodeUserDirs: [user], costUnits: { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 } };
  const list = listCopilotSessions(cfg);
  ok('Copilot: liệt kê CLI + VS Code', list.length === 2 && list.some((x) => x.id === 'copilot-cli:s1') && list.some((x) => x.id === 'vscode:c1'), list.map((x) => x.id).join(','));
  const cli = await parseCopilotCli(list.find((x) => x.kind === 'cli'), cfg);
  const m = [...cli.msgs.values()][0];
  ok('Copilot CLI: prompt đã redact, token, chi phí, file, dòng code', cli.cwd === 'C:\\work\\demo' && cli.prompts[0]?.text.includes('***') && !cli.prompts[0].text.includes('abcdef')
    && m?.input === 10 && m.cache_read === 900 && Math.abs(m.cost - 0.02) < 1e-9 && m.model === 'copilot/claude-sonnet-5.5'
    && cli.files.has('C:/work/demo/a.js') && cli.toolErrors === 1 && cli.lines?.added === 7, JSON.stringify(m));
  const vs = parseCopilotVscode(list.find((x) => x.kind === 'vscode'), cfg);
  const v = [...vs.msgs.values()][0];
  ok('Copilot VS Code: replay mutation log', vs.customTitle === 'Chào' && vs.prompts[0]?.text === 'xin chào' && vs.files.has('/x/b.ts')
    && !vs.tools.copilot_readFile && v?.input === 500 && Math.abs(v.cost - 0.03) < 1e-9 && vs.cwd === join(tmp, 'demo-vs'), JSON.stringify({ t: vs.tools, cwd: vs.cwd }));
  rmSync(tmp, { recursive: true, force: true });
}

// Google Antigravity parser + extension scanner against synthetic fixtures (App + IDE transcripts & skills).
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { listAntigravitySessions, parseAntigravity } = await import('../src/ingest/antigravity.mjs');
  const { scanExtensions } = await import('../src/ingest/extensions.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'pb-agy-'));
  const gemini = join(tmp, 'gemini');
  const wsRoot = join(tmp, 'ws');
  const projDir = join(wsRoot, 'demo-app');
  const t1Dir = join(gemini, 'antigravity', 'brain', 'conv1', '.system_generated', 'logs');
  const t2Dir = join(gemini, 'antigravity-ide', 'brain', 'conv2', '.system_generated', 'logs');
  mkdirSync(t1Dir, { recursive: true }); mkdirSync(t2Dir, { recursive: true });
  const srcFile = join(projDir, 'src', 'app.js');
  const internalFile = join(gemini, 'antigravity', 'brain', 'conv1', 'plan.md');
  const skillFile = join(gemini, 'config', 'skills', 'agy-skill', 'SKILL.md');
  const projSkillFile = join(projDir, '.agents', 'skills', 'proj-agy', 'SKILL.md');
  mkdirSync(dirname(skillFile), { recursive: true }); mkdirSync(dirname(projSkillFile), { recursive: true });
  writeFileSync(skillFile, '---\nname: agy-skill\ndescription: Use when testing Antigravity global skills.\n---\n# Body\n');
  writeFileSync(projSkillFile, '---\nname: proj-agy\ndescription: Use when testing Antigravity project skills.\n---\n# Body\n');
  writeFileSync(join(t1Dir, 'transcript.jsonl'), [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-29T07:00:00Z',
      content: '<USER_REQUEST>\nsửa bug token=abcdef123456\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-29T07:00:05Z',
      model: 'gemini-4-neon-high', input_tokens: 1200, cache_read_tokens: 800, output_tokens: 150,
      tool_calls: [
        { name: 'read_file', args: { Path: JSON.stringify(skillFile) } },
        { name: 'edit_file', args: { Path: JSON.stringify(srcFile), Target: JSON.stringify('old\n'), Replacement: JSON.stringify('new1\nnew2\n') } },
        { name: 'write_file', args: { Path: JSON.stringify(internalFile), Content: JSON.stringify('# plan\n') } },
        { name: 'invoke_subagent', args: { TypeName: JSON.stringify('research'), Role: JSON.stringify('Codebase Researcher') } },
      ] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-11-29T07:00:10Z',
      content: 'Command exited with code 1.\nboom' },
    { step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-29T07:01:00Z',
      content: '<USER_REQUEST>\n/recap\n</USER_REQUEST>' },
  ].map((x) => JSON.stringify(x)).join('\n'));
  writeFileSync(join(t2Dir, 'transcript.jsonl'), JSON.stringify({
    step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-29T08:00:00Z',
    content: '<USER_REQUEST>\nhello ide\n</USER_REQUEST>',
  }) + '\n');
  const cfg = { antigravityDir: gemini, workspaceRoot: wsRoot, projectDepth: { '*': 1 }, claudeProjectsDir: join(tmp, 'claude', 'projects'),
    exclude: [], costUnits: { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 },
    modelPrices: { 'gemini-4': { input: 2.0, output: 12.0, cacheRead: 0.2, cacheWrite: 0 } } };
  const list = listAntigravitySessions(cfg);
  ok('Antigravity: liệt kê App + IDE', list.length === 2 && list.some((x) => x.id === 'antigravity:conv1') && list.some((x) => x.id === 'antigravity-ide:conv2'), list.map((x) => x.id).join(','));
  const agy = await parseAntigravity(list.find((x) => x.id === 'antigravity:conv1'), cfg);
  const m = [...agy.msgs.values()][0];
  const expectedCost = (1200 * 2.0 + 150 * 12.0 + 800 * 0.2) / 1e6;
  ok('Antigravity: prompt đã redact, model/token/cost ước tính, cwd, file, dòng code, skill/agent/command, lỗi',
    agy.prompts[0]?.text === 'sửa bug token=***' && agy.costSource === 'estimated' && m?.model === 'gemini-4-neon'
    && m.input === 1200 && m.cache_read === 800 && m.output === 150 && Math.abs(m.cost - expectedCost) < 1e-9
    && agy.cwd?.toLowerCase() === projDir.replace(/\\/g, '/').toLowerCase()
    && agy.files.has(srcFile.replace(/\\/g, '/')) && !agy.files.has(internalFile.replace(/\\/g, '/'))
    && agy.loc?.code === 2 && agy.lines?.added === 2 && agy.lines?.removed === 1
    && agy.subagents === 1 && agy.toolErrors === 1
    && agy.ext.some((x) => x.kind === 'skill' && x.name === 'agy-skill')
    && agy.ext.some((x) => x.kind === 'agent' && x.name === 'research')
    && agy.ext.some((x) => x.kind === 'command' && x.name === 'recap'), JSON.stringify({ cwd: agy.cwd, loc: agy.loc, ext: agy.ext }));
  const exts = scanExtensions(cfg, [projDir]);
  ok('Antigravity: quét skill global + project (.agents/skills)',
    exts.some((e) => e.name === 'agy-skill' && e.scope === 'user')
    && exts.some((e) => e.name === 'proj-agy' && e.scope === 'project' && e.project === 'demo-app'),
    exts.map((e) => `${e.name}:${e.scope}`).join(','));
  rmSync(tmp, { recursive: true, force: true });
}

// Kiro: credits from running totals (main + sub-agent), prompts, edits, skills against a synthetic session.
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { listKiroSessions, parseKiro } = await import('../src/ingest/kiro.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'pb-kiro-'));
  const dir = join(tmp, 'sessions', 'ws1', 'sess_k1'), cwd = join(tmp, 'ws', 'demo-app');
  mkdirSync(join(dir, 'sub-executions'), { recursive: true });
  const at = (s) => new Date(Date.UTC(2026, 11, 1, 1, 0, s)).toISOString();
  const jsonl = (rows) => rows.map(([s, payload], i) => JSON.stringify({ id: `r${i}`, timestamp: at(s), payload })).join('\n') + '\n{"partial';
  const split = (main, delegated, auxiliary = 0) => ({ type: 'session_metadata', key: 'creditSplit', value: { main, delegated, auxiliary } });
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ title: 'Demo', workspacePaths: [cwd], modelId: 'claude-opus-5.5' }));
  const summary = { type: 'usage_summary', promptTurnSummaries: [{ unit: 'credit', usage: 3.5 }] };
  const user = { type: 'user', content: 'sửa bug token=abcdef123456' };
  writeFileSync(join(dir, 'messages.jsonl'), jsonl([
    [0, user], [1, split(0, 0, 0.5)],
    [2, { type: 'assistant', content: 'x', reasoningModelId: 'qdev::claude-opus-5.5' }],
    [2, { type: 'tool_call', toolCallId: 'a', toolName: 'str_replace', args: { path: 'src/app.js', oldStr: 'old', newStr: 'new1\nnew2' } }],
    [3, { type: 'tool_result', toolCallId: 'a', success: true }],
    [3, { type: 'tool_call', toolCallId: 'b', toolName: 'fs_write', args: { path: 'src/fail.js', text: 'x\ny' } }],
    [4, { type: 'tool_result', toolCallId: 'b', success: false }],
    [4, { type: 'tool_call', toolCallId: 'c', toolName: 'load_resource', args: { id: 'skill::demo-skill' } }],
    [5, split(1, 0, 0.5)], [6, { type: 'sub_agent_start', subAgentName: 'miner', toolName: 'invoke_sub_agent' }],
    [9, split(1, 2, 0.5)], [10, summary],
  ]));
  writeFileSync(join(dir, 'sub-executions', 's1.jsonl'), jsonl([[8, { type: 'assistant', content: 'y', reasoningModelId: 'qdev::claude-sonnet-5.5' }]]));
  const cfg = { kiroDir: tmp, kiroUsdPerCredit: 0.04 };
  const list = listKiroSessions(cfg);
  const k = await parseKiro(list[0], cfg);
  const rows = [...k.msgs.values()], sum = (f, xs = rows) => xs.reduce((a, x) => a + x[f], 0);
  ok('Kiro: credit + chi phí theo model (agent chính / sub-agent), token = 0', list.length === 1 && list[0].id === 'kiro:k1'
    && Math.abs(sum('credits') - 3.5) < 1e-9 && Math.abs(sum('cost') - 0.14) < 1e-9 && sum('input') + sum('output') === 0
    && sum('credits', rows.filter((x) => x.model === 'claude-sonnet-5.5')) === 2, JSON.stringify(rows));
  ok('Kiro: prompt đã redact, chỉ tính edit thành công, skill/agent, lỗi', k.prompts[0]?.text === 'sửa bug token=***' && k.cwd === cwd
    && k.files.size === 1 && k.loc.code === 2 && k.lines?.removed === 1 && k.toolErrors === 1 && k.subagents === 1
    && k.ext.some((x) => x.kind === 'skill' && x.name === 'demo-skill') && k.ext.some((x) => x.kind === 'agent' && x.name === 'miner'), JSON.stringify({ loc: k.loc, ext: k.ext }));
  ok('Kiro: đổi đơn giá → signature đổi; kiroDir null → tắt', listKiroSessions({ ...cfg, kiroUsdPerCredit: 0.02 })[0].signature !== list[0].signature
    && listKiroSessions({ kiroDir: null }).length === 0);
  writeFileSync(join(dir, 'messages.jsonl'), jsonl([[0, user], [10, summary]]));
  const old = [...(await parseKiro(listKiroSessions(cfg)[0], cfg)).msgs.values()];
  ok('Kiro: không có creditSplit → dùng usage_summary', old.length === 1 && old[0].credits === 3.5, JSON.stringify(old));
  rmSync(tmp, { recursive: true, force: true });
}

// Claude Desktop Cowork: session listing + metadata (title, picked folder) against a synthetic local-agent-mode-sessions tree.
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { listCoworkSessions, asCowork, coworkRoots } = await import('../src/ingest/cowork.mjs');
  const tmp = mkdtempSync(join(tmpdir(), 'pb-cowork-'));
  const org = join(tmp, 'acct', 'org');
  const mk = (id, meta) => {
    const p = join(org, id, '.claude', 'projects', 'C--x-outputs');
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, 'cli-1.jsonl'), '{}\n');
    if (meta) writeFileSync(join(org, `${id}.json`), JSON.stringify(meta));
  };
  mk('local_a', { title: 'Sửa lỗi token=abcdef123456', userSelectedFolders: ['C:\\work\\demo'], emailAddress: 'x@y.z' });
  mk('local_b', null);
  mkdirSync(join(org, 'not-a-session'), { recursive: true });
  const list = listCoworkSessions({ coworkDirs: [tmp] });
  const a = list.find((x) => x.meta.folder), b = list.find((x) => !x.meta.folder);
  ok('Cowork: liệt kê phiên, title đã redact, folder, không giữ metadata khác', list.length === 2 && a?.meta.title === 'Sửa lỗi token=***'
    && a.meta.folder === 'C:\\work\\demo' && !('emailAddress' in a.meta) && b?.meta.title === null, JSON.stringify(list.map((x) => x.meta)));
  const ra = asCowork({ cwd: 'C:\\x\\outputs', customTitle: null }, a.meta), rb = asCowork({ cwd: 'C:\\x\\outputs', customTitle: null }, b.meta);
  ok('Cowork: source, project = folder đã chọn, (cowork) khi không có folder', ra.source === 'cowork' && ra.cwd === 'C:\\work\\demo'
    && !ra.project && ra.customTitle === a.meta.title && rb.project === '(cowork)' && rb.cwd === null);
  ok('Cowork: coworkDirs [] = tắt', coworkRoots({ coworkDirs: [] }).length === 0);
  rmSync(tmp, { recursive: true, force: true });
}

const search = await getJson('/api/search?q=a');
ok('GET /api/search', search.status === 200 && Array.isArray(search.body?.sessions) && Array.isArray(search.body?.summaries));
const plain = await getJson('/api/search?q=dinh'), accented = await getJson('/api/search?q=%C4%91%E1%BB%8Bnh');
const sig = (b) => JSON.stringify(['sessions', 'prompts', 'knowledge', 'summaries'].map((k) => b?.[k]?.length));
ok('search không phân biệt dấu (dinh = định)', plain.status === 200 && sig(plain.body) === sig(accented.body), sig(plain.body));
ok('search ký tự đặc biệt không lỗi', (await getJson('/api/search?q=%22%20OR%20*%20(')).status === 200);
const prof = await getJson('/api/profile');
ok('GET /api/profile chỉ user/feedback, không lộ path', prof.status === 200 && Array.isArray(prof.body)
  && prof.body.every((k) => ['user', 'feedback'].includes(k.type) && !('path' in k)), prof.body?.length);

// MCP server over stdio: handshake, tool list, one call per tool, unknown method.
{
  const reqs = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'test', limit: 3 } } },
    { id: 4, method: 'tools/call', params: { name: 'brain_project', arguments: { name: name ?? 'x' } } },
    { id: 5, method: 'tools/call', params: { name: 'brain_recent', arguments: { days: 30 } } },
    { id: 6, method: 'nope' },
    { id: 7, method: 'tools/call', params: { name: 'brain_profile', arguments: {} } },
    // time window in the far future → nothing; reversed window / bad date → tool error (not a protocol error)
    { id: 8, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'a', since: '2999-01-01' } } },
    { id: 9, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'a', since: '2026-02-30' } } },
    { id: 10, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'a', since: '2026-05-02', until: '2026-05-01' } } },
    { id: 11, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'a', days: 30, until: '2999-12-31' } } },
    // time cue inside the query → window applied and cue removed from the keywords
    { id: 12, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'a tháng 1/2999' } } },
    { id: 13, method: 'tools/call', params: { name: 'brain_related', arguments: { entity: 'README.md' } } },
    { id: 14, method: 'tools/call', params: { name: 'brain_related', arguments: { entity: 'zzz-khong-co.xyz' } } },
    // token budget: brief ids → brain_get expands them; max_chars caps the result; unknown id is not an error
    { id: 15, method: 'tools/call', params: { name: 'brain_recent', arguments: { days: 3650 } } },
    { id: 16, method: 'tools/call', params: { name: 'brain_get', arguments: { id: 's:00000000' } } },
    { id: 17, method: 'tools/call', params: { name: 'brain_project', arguments: { name: name ?? 'x', detail: 'full', max_chars: 500 } } },
    { id: 18, method: 'tools/call', params: { name: 'brain_search', arguments: { query: 'a', limit: 3, detail: 'full' } } },
  ].map((m) => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n';
  const r = spawnSync(process.execPath, ['--no-warnings', join(root, 'src', 'mcp.mjs')], { input: reqs, encoding: 'utf8', timeout: 20000 });
  const res = new Map(r.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((o) => [o.id, o]));
  const text = (i) => res.get(i)?.result?.content?.[0]?.text ?? '';
  ok('MCP initialize', res.get(1)?.result?.serverInfo?.name === 'personal-brain', r.stderr.trim().slice(0, 200));
  ok('MCP tools/list = 6 tool chỉ đọc', res.get(2)?.result?.tools?.length === 6 && res.get(2).result.tools.every((t) => t.annotations?.readOnlyHint));
  ok('MCP gọi đủ 6 tool', [3, 4, 5, 7, 11, 13, 14, 15, 16, 17, 18].every((i) => typeof res.get(i)?.result?.content?.[0]?.text === 'string' && !res.get(i).result.isError));
  ok('MCP brain_search since tương lai → không có kết quả', text(8).startsWith('Không tìm thấy') && text(8).includes('2999-01-01'), text(8).slice(0, 120));
  ok('MCP brain_search ngày sai / since > until → isError', res.get(9)?.result?.isError && res.get(10)?.result?.isError, `${text(9)} | ${text(10)}`);
  ok('MCP brain_search tự hiểu "tháng 1/2999"', text(12).includes('2999-01-01 → 2999-01-31') && text(12).includes('Không tìm thấy gì cho "a"'), text(12).slice(0, 160));
  ok('MCP brain_related trả kết quả / báo không thấy', text(13).length > 0 && text(14).startsWith('Không thấy'), `${text(13).slice(0, 80)} | ${text(14).slice(0, 80)}`);
  ok('MCP method lạ → -32601', res.get(6)?.error?.code === -32601);
  ok('MCP stdout chỉ có JSON-RPC', res.size === 18);
  ok('MCP mô tả tool ngắn (< 3500 ký tự tổng)', JSON.stringify(res.get(2)?.result?.tools ?? []).length < 6000
    && (res.get(2)?.result?.tools ?? []).reduce((a, t) => a + t.description.length, 0) < 3500);
  ok('MCP max_chars cắt kết quả', text(17).length <= 700 && (text(17).length < 500 || text(17).includes('cắt bớt')), text(17).length);
  ok('MCP brain_get id lạ → báo không có', text(16).startsWith('Không có mục'), text(16).slice(0, 80));
  const sid = /\b(s:[0-9a-f]{8})\b/.exec(text(15))?.[1];
  const got = sid ? spawnSync(process.execPath, ['--no-warnings', join(root, 'src', 'mcp.mjs')], { encoding: 'utf8', timeout: 20000,
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'brain_get', arguments: { id: sid } } }) + '\n' }).stdout : '';
  ok('MCP brain_recent có id → brain_get mở được session', !sid || /^# /.test(JSON.parse(got || '{}').result?.content?.[0]?.text ?? ''), sid ?? '(không có session)');
}

const settings = await getJson('/api/settings');
ok('GET /api/settings', settings.status === 200 && settings.body?.providers);
ok('settings không lộ API key', !JSON.stringify(settings.body ?? {}).match(/"(apiKey|key|dpapi)"\s*:/));

const csrf = await fetch(`${base}/api/refresh`, { method: 'POST' });
ok('POST thiếu x-brain → 403', csrf.status === 403);
const foreign = await fetch(`${base}/api/refresh`, { method: 'POST', headers: { 'x-brain': '1', origin: 'http://evil.example' } });
ok('POST Origin lạ → 403', foreign.status === 403);

const errors = log.split('\n').filter((l) => /error|lỗi|✗|^!/i.test(l));
ok('log server không có lỗi', !errors.length, errors.slice(0, 3).join(' | '));

// service.mjs (brain start/stop/status) against this port: stop our server, start it in the background, stop again.
if (!keep) {
  const svc = (...a) => spawnSync(process.execPath, ['--no-warnings', join(root, 'src', 'service.mjs'), ...a],
    { env: { ...process.env, BRAIN_PORT: String(port) }, encoding: 'utf8', timeout: 30000 });
  const alive = async () => { try { return (await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } };
  ok('service status → đang chạy', svc('status').stdout.includes('Đang chạy'));
  const st = svc('stop');
  ok('service stop', st.status === 0 && !(await alive()), st.stderr.trim());
  const sa = svc('start');
  const bg = await getJson('/api/status').catch(() => ({}));
  ok('service start → chạy nền', sa.status === 0 && bg.body?.background === true, (sa.stderr || '').trim());
  const sb = svc('stop');
  ok('service stop (nền)', sb.status === 0 && !(await alive()), sb.stderr.trim());
  if (await alive()) svc('stop'); // never leave a background server behind on a failed check
}

console.log(fails ? `\n${fails} kiểm tra thất bại` : '\n✓ smoke OK');
if (keep && !fails) { console.log(`Server vẫn chạy ở ${base} (Ctrl+C để dừng)`); srv.stdout.pipe(process.stdout); srv.stderr.pipe(process.stderr); }
else { stop(); process.exit(fails ? 1 : 0); }
