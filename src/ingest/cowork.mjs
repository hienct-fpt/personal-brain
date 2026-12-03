// Claude Desktop "Cowork" (local agent mode) sessions. Cowork runs Claude Code inside a per-session sandbox, so each
// session folder holds a normal Claude Code projects dir:
//   <root>/<account>/<org>/local_<id>.json                         metadata (title, userSelectedFolders, cliSessionId, …)
//   <root>/<account>/<org>/local_<id>/.claude/projects/<dir>/*.jsonl  Claude Code transcript (+ <id>/subagents/*.jsonl)
// Only the transcript and three metadata fields are read — never .credentials.json, audit.jsonl or the rest of the metadata.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { expandHome, redact } from '../core/lib.mjs';

const tryRead = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// Session roots: config `coworkDirs` (array), null = auto-detect, [] = off.
export function coworkRoots(cfg) {
  if (Array.isArray(cfg.coworkDirs)) return cfg.coworkDirs.map(expandHome).filter((d) => existsSync(d));
  const out = [];
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const roaming = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    // Store (MSIX) builds keep user data in %LOCALAPPDATA%\Claude-Data\<package>\, classic builds in %APPDATA%\Claude\
    for (const e of tryRead(join(local, 'Claude-Data'))) if (e.isDirectory()) out.push(join(local, 'Claude-Data', e.name, 'local-agent-mode-sessions'));
    out.push(join(roaming, 'Claude', 'local-agent-mode-sessions'));
  } else if (process.platform === 'darwin') out.push(join(homedir(), 'Library', 'Application Support', 'Claude', 'local-agent-mode-sessions'));
  else out.push(join(homedir(), '.config', 'Claude', 'local-agent-mode-sessions'));
  return out.filter((d) => existsSync(d));
}

// One entry per Cowork session: its Claude Code projects dir + the bits of metadata we keep.
export function listCoworkSessions(cfg) {
  const out = [];
  for (const root of coworkRoots(cfg)) {
    for (const acct of tryRead(root)) {
      if (!acct.isDirectory()) continue;
      for (const org of tryRead(join(root, acct.name))) {
        if (!org.isDirectory()) continue;
        const base = join(root, acct.name, org.name);
        for (const e of tryRead(base)) {
          if (!e.isDirectory() || !e.name.startsWith('local_')) continue;
          const projectsDir = join(base, e.name, '.claude', 'projects');
          if (!existsSync(projectsDir)) continue;
          let meta = {};
          try { meta = JSON.parse(readFileSync(join(base, `${e.name}.json`), 'utf8')); } catch {}
          const folder = (meta.userSelectedFolders ?? []).find((f) => typeof f === 'string' && f) ?? null;
          out.push({ projectsDir, meta: { title: meta.title ? redact(String(meta.title)).slice(0, 200) : null, folder } });
        }
      }
    }
  }
  return out;
}

// Turn a parsed Claude Code session (ingest.mjs parseSession) into a Cowork one: tag the source, use the folder the
// user picked as the project (the transcript cwd is the sandbox's outputs dir), prefer the Cowork title.
export function asCowork(r, meta) {
  r.source = 'cowork';
  r.cwd = meta.folder;
  if (!meta.folder) r.project = '(cowork)';
  if (meta.title) r.customTitle ??= meta.title;
  return r;
}
