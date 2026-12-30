// Shared helpers: paths, config, DB schema, redaction, project naming.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

// App directory = install directory. Code, config.json, secrets.json and brain.db all live here.
export const HOME = resolve(dirname(fileURLToPath(import.meta.url)), '..'); // this file lives in core/
export const DB_PATH = join(HOME, 'brain.db');
export const RUNS_DIR = join(HOME, 'runs'); // legacy: cwd of old `claude -p` runs → excluded from ingest

const DEFAULTS = {
  port: 4377,
  workspaceRoot: '~/workspace',
  claudeProjectsDir: '~/.claude/projects',
  copilotDir: '~/.copilot',     // GitHub Copilot CLI; null = don't read
  vscodeUserDirs: null,         // VS Code user dirs for Copilot Chat; null = auto-detect (stable + Insiders), [] = off
  antigravityDir: '~/.gemini',  // Google Antigravity (~/.gemini/{antigravity,antigravity-ide,antigravity-cli}); null = don't read
  kiroDir: '~/.kiro',           // Kiro IDE sessions (~/.kiro/sessions); null = don't read
  kiroUsdPerCredit: 0.04,       // Kiro records credits only; public add-on price = $0.04 / credit
  coworkDirs: null,             // Claude Desktop Cowork local-agent-mode-sessions dirs; null = auto-detect, [] = off
  projectDepth: { '*': 1 },
  aliases: [],
  exclude: ['(personal-brain)'],
  costUnits: { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 },
  // API list prices (USD / 1M tokens) used to estimate cost when transcripts report tokens without USD (e.g. Antigravity).
  modelPrices: {
    'gemini-4':         { input: 2.0,  output: 12.0, cacheRead: 0.20,  cacheWrite: 0 },
    'gemini-3.8-flash': { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 },
    'gemini-3-flash':   { input: 0.50, output: 3.0,  cacheRead: 0.05,  cacheWrite: 0 },
    'gemini-3':         { input: 2.0,  output: 12.0, cacheRead: 0.20,  cacheWrite: 0 },
    'gemini-2.5-pro':   { input: 1.25, output: 10.0, cacheRead: 0.125, cacheWrite: 0 },
    'gemini-2.5-flash': { input: 0.30, output: 2.50, cacheRead: 0.03,  cacheWrite: 0 },
    'gemini-2.0-flash': { input: 0.10, output: 0.40, cacheRead: 0.025, cacheWrite: 0 },
    'flash-lite':       { input: 0.10, output: 0.40, cacheRead: 0.01,  cacheWrite: 0 },
    'flash':            { input: 0.50, output: 3.0,  cacheRead: 0.05,  cacheWrite: 0 },
    'pro':              { input: 2.0,  output: 12.0, cacheRead: 0.20,  cacheWrite: 0 },
    'claude-opus':      { input: 15.0, output: 75.0, cacheRead: 1.50,  cacheWrite: 18.75 },
    'claude-sonnet':    { input: 3.0,  output: 15.0, cacheRead: 0.30,  cacheWrite: 3.75 },
    'claude-haiku':     { input: 0.80, output: 4.0,  cacheRead: 0.08,  cacheWrite: 1.0 },
  },
  refreshMinutes: 10,
};
const PATH_KEYS = ['workspaceRoot', 'claudeProjectsDir', 'copilotDir', 'antigravityDir', 'kiroDir'];
export const expandHome = (p) => (typeof p === 'string' && /^~(?=$|[\\/])/.test(p) ? homedir() + p.slice(1) : p);

// config.json (written by the installer from config.example.json) over built-in defaults; "~" expands to the user's home.
export function loadConfig() {
  const file = join(HOME, 'config.json');
  const user = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const cfg = { ...DEFAULTS, ...user, modelPrices: { ...DEFAULTS.modelPrices, ...(user.modelPrices ?? {}) } };
  for (const k of PATH_KEYS) cfg[k] = expandHome(cfg[k]);
  return cfg;
}

export function saveConfig(cfg) {
  writeFileSync(join(HOME, 'config.json'), JSON.stringify(cfg, null, 2) + '\n');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ingest_state (
  session_id TEXT PRIMARY KEY, signature TEXT NOT NULL, ingested_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, cwd TEXT, title TEXT,
  started_at INTEGER, ended_at INTEGER, n_prompts INTEGER, n_turns INTEGER,
  cost_usd REAL, cost_source TEXT,            -- reported | estimated | none | copilot (AI credits) | kiro (credits × kiroUsdPerCredit)
  lines_added INTEGER, lines_removed INTEGER,
  tools TEXT, files_edited TEXT,             -- JSON
  tool_errors INTEGER, subagents INTEGER,
  source TEXT,                               -- claude (NULL) | cowork | copilot-cli | copilot-vscode | antigravity | antigravity-ide | antigravity-cli | kiro
  lines_code INTEGER, lines_doc INTEGER, lines_other INTEGER);  -- lines added by Edit/Write calls, by file type (NULL = not measured)
CREATE INDEX IF NOT EXISTS ix_sessions_project ON sessions(project, started_at);

CREATE TABLE IF NOT EXISTS prompts (
  session_id TEXT, ts INTEGER, project TEXT, text TEXT);
CREATE INDEX IF NOT EXISTS ix_prompts_project ON prompts(project, ts);

-- 1 row per API message (deduped by message id)
CREATE TABLE IF NOT EXISTS usage (
  msg_id TEXT PRIMARY KEY, session_id TEXT, project TEXT, ts INTEGER, day TEXT, model TEXT,
  input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER,
  units REAL, cost_usd REAL,
  credits REAL);                             -- Kiro credits (NULL = source does not bill in Kiro credits)
CREATE INDEX IF NOT EXISTS ix_usage_day ON usage(day);
CREATE INDEX IF NOT EXISTS ix_usage_session ON usage(session_id);

-- per-session per-model totals reported by Claude Code (cost-state)
CREATE TABLE IF NOT EXISTS model_cost (
  session_id TEXT, model TEXT, cost_usd REAL, input INTEGER, output INTEGER,
  cache_read INTEGER, cache_write INTEGER, PRIMARY KEY (session_id, model));

CREATE TABLE IF NOT EXISTS knowledge (
  path TEXT PRIMARY KEY, project TEXT, name TEXT, description TEXT, content TEXT, mtime INTEGER);

-- skills / agents / slash commands found on disk (user, synced, plugin, per-project .claude/); rebuilt every ingest
CREATE TABLE IF NOT EXISTS extensions (
  path TEXT PRIMARY KEY, kind TEXT, name TEXT, scope TEXT, project TEXT,
  description TEXT, outline TEXT, meta TEXT, content TEXT, size INTEGER, mtime INTEGER);

-- 1 row per skill call / subagent launch / slash command found in transcripts
CREATE TABLE IF NOT EXISTS ext_usage (
  session_id TEXT, project TEXT, ts INTEGER, kind TEXT, name TEXT);
CREATE INDEX IF NOT EXISTS ix_ext_usage_session ON ext_usage(session_id);
CREATE INDEX IF NOT EXISTS ix_ext_usage_name ON ext_usage(kind, name);

CREATE TABLE IF NOT EXISTS summaries (
  project TEXT PRIMARY KEY, generated_at INTEGER, model TEXT, content TEXT);

-- derived entity graph: regex-extracted files / tickets / code identifiers / skills·agents·commands per unit
-- (unit = session id or memory-file path); rebuilt together with search_fts (entities.mjs rebuildEntities)
CREATE TABLE IF NOT EXISTS entities (
  unit TEXT, unit_kind TEXT, project TEXT, ts INTEGER, kind TEXT, key TEXT, name TEXT, n INTEGER);
CREATE INDEX IF NOT EXISTS ix_entities_key ON entities(key);
CREATE INDEX IF NOT EXISTS ix_entities_unit ON entities(unit);

-- derived full-text index over sessions/prompts/knowledge/summaries (rebuilt by query.mjs rebuildSearchIndex)
CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  kind UNINDEXED, ref UNINDEXED, project UNINDEXED, ts UNINDEXED, title UNINDEXED, raw UNINDEXED, text,
  tokenize = 'unicode61 remove_diacritics 2');
`;

export function openDb() {
  mkdirSync(HOME, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  // migrations
  const cols = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name));
  if (!cols.has('tool_errors')) db.exec('ALTER TABLE sessions ADD COLUMN tool_errors INTEGER');
  if (!cols.has('subagents')) db.exec('ALTER TABLE sessions ADD COLUMN subagents INTEGER');
  if (!cols.has('source')) db.exec('ALTER TABLE sessions ADD COLUMN source TEXT');
  for (const c of ['lines_code', 'lines_doc', 'lines_other']) if (!cols.has(c)) db.exec(`ALTER TABLE sessions ADD COLUMN ${c} INTEGER`);
  const ucols = new Set(db.prepare('PRAGMA table_info(usage)').all().map((c) => c.name));
  if (!ucols.has('credits')) db.exec('ALTER TABLE usage ADD COLUMN credits REAL');
  // memory-file frontmatter type: user | feedback | project | reference (NULL = not declared)
  const kcols = new Set(db.prepare('PRAGMA table_info(knowledge)').all().map((c) => c.name));
  if (!kcols.has('type')) db.exec('ALTER TABLE knowledge ADD COLUMN type TEXT');
  return db;
}

// Claude Code auto-memory types. user + feedback = about the person (apply across projects); project + reference = project-bound.
export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'];
export const PROFILE_TYPES = ['user', 'feedback'];

const SECRET_RE = /((?:api[_-]?key|token|password|passwd|secret|bearer)\s*[:=]?\s*["']?)[^\s"']{6,}/gi;
const KEY_RE = /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g;
export function redact(text) {
  return String(text ?? '').replace(SECRET_RE, '$1***').replace(KEY_RE, '***');
}

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');

export function projectOf(cwd, cfg) {
  const p = norm(cwd);
  if (!p) return '(unknown)';
  if (p.toLowerCase().startsWith(norm(RUNS_DIR).toLowerCase())) return '(personal-brain)';
  for (const a of cfg.aliases ?? []) if (new RegExp(a.match, 'i').test(p)) return a.project;
  const root = norm(cfg.workspaceRoot);
  if (p.toLowerCase() === root.toLowerCase()) return '(workspace)';
  if (!p.toLowerCase().startsWith(root.toLowerCase() + '/')) return '(other) ' + p.split('/').slice(-1)[0];
  const segs = p.slice(root.length + 1).split('/');
  const depth = cfg.projectDepth?.[segs[0]] ?? cfg.projectDepth?.['*'] ?? 1;
  return segs.slice(0, depth).join('/');
}

export function isExcluded(project, cfg) {
  return (cfg.exclude ?? []).some((x) => project.startsWith(x));
}

export function localDay(ms) {
  const d = new Date(ms);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

const DOC_EXT = /\.(md|mdx|txt|rst|adoc|docx?|pptx?|xlsx?|pdf|csv)$/i;
const CODE_EXT = /\.(m?[jt]sx?|py|java|kt|go|rs|cs|php|rb|sh|ps1|cmd|bat|sql|html?|css|scss|json|ya?ml|toml|ipynb|rpg\w*|sqlrpgle|cbl|cob|clp?)$/i;
export const fileKind = (p) => (DOC_EXT.test(p) ? 'doc' : CODE_EXT.test(p) ? 'code' : 'other');
export const countLines = (s) => (typeof s === 'string' && s ? s.replace(/\n$/, '').split('\n').length : 0);
