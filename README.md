# Personal Brain

A local dashboard that pulls together what you have done with **Claude Code** (including **Claude Desktop Cowork** sessions), **GitHub Copilot** (Copilot CLI + VS Code Copilot Chat) **Google Antigravity** (App, IDE and CLI) and **Kiro** (IDE), plus a read-only MCP server so any of them can look things up in that history:

- **Projects**: what you are working on, what is done, decisions, knowledge. Includes an activity heatmap, a weekly timeline, a Kanban board and AI summaries.
- **AI usage**: which AI tools you used (Claude Code, Cowork, Copilot, Antigravity, Kiro — prompts, sessions, cost, last use; also shown as badges on each project), tokens, models, cost by day / project / model / hour of day; cache hit rate, tool errors, subagents. An **AI usage effectiveness** card shows 4 boxes: cost per 1,000 code lines, active hours per 1,000 code lines (both colored against your own projects, P25/P75), rework and tool-error rate. The per-project figures are on each project page. Each project page also shows **hours per 1,000 code lines** (time working with AI: gaps between API calls ≤ 30 min; shown next to the IPA/SEC median of 3.76 SLOC/person-hour ≈ 266 h/KLOC, which covers all 5 phases and all people, so it is a reference, not a like-for-like comparison) and **$ per 1,000 code lines** (lines added by Edit/Write, documents like `.md`/`.docx` excluded, so doc-heavy projects are not flattered). Only Claude Code sessions are measured; after upgrading, the first ingest re-reads all transcripts once to fill it.
- **💡 Optimization tips**: warns when Opus dominates cost (with estimated savings from switching to Sonnet), heavy subagent use, many tool errors, low cache hit rate, long expensive sessions, repeated prompts; each item comes with a concrete action.
- **🧩 Skills**: which skills, subagents and slash commands exist on your machine (user, claude.ai-synced, plugins, every project's `.claude/`) and which ones you actually use — call counts, sessions, last use, projects — each with a content summary (frontmatter description + heading outline). On top, **🩺 Skill health** tells you what to do about them: skills that are never used (and the context tokens they cost every session), description lint (too vague, no "use when…", too long, near-duplicates), and **new-skill candidates** — prompts you keep retyping — with a "Soạn skill" button that has your AI provider draft a `SKILL.md` you can edit and install (never overwrites). A "Gỡ" button moves an unused skill to `removed-skills/` in the app folder (restorable). For a symlinked/junctioned skill only the link is removed — the linked folder is never touched and its path is saved in `LINK.txt`. Plugin and claude.ai-synced skills are never touched.
- **Personal knowledge for Claude**: Claude Code can search your past sessions, prompts, memory files and AI summaries from any project via MCP.

Data is read straight from Claude Code transcripts (`~/.claude/projects`), Claude Desktop Cowork sessions (`local-agent-mode-sessions`), Copilot CLI sessions (`~/.copilot/session-state`), VS Code Copilot Chat history (`<VS Code user dir>/workspaceStorage/*/chatSessions`), Google Antigravity transcripts (`~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl`) and Kiro sessions (`~/.kiro/sessions`), stored in SQLite (`node:sqlite`) and **stays on your machine**.
AI summaries are optional and support Anthropic (Claude), OpenAI, Google Gemini, Azure OpenAI and OpenAI-compatible APIs (OpenRouter, DeepSeek, Groq, Ollama…).

The dashboard UI is in Vietnamese.

## Requirements

- Node.js **>= 22.5** (needs the `node:sqlite` module)
- Claude Code has run on this machine before (`~/.claude/projects` exists)
- Windows: API keys are encrypted with DPAPI. macOS/Linux: keys are stored in a `0600` file.

## Install

Source: <https://github.com/hienct-fpt/personal-brain>

Windows:

```bat
git clone https://github.com/hienct-fpt/personal-brain.git
cd personal-brain
install.cmd
```

macOS/Linux:

```sh
git clone https://github.com/hienct-fpt/personal-brain.git
cd personal-brain
node scripts/install.mjs
```

Without git: download the [ZIP file](https://github.com/hienct-fpt/personal-brain/archive/refs/heads/main.zip), extract it and run `install.cmd` (or `node scripts/install.mjs`) in the extracted folder. This copy cannot be upgraded with `git pull`; for a new version, download the ZIP again and install over it.

The installer does the following:

1. Checks Node.js / npm.
2. Copies `src/` into the install directory (default `~/.personal-brain`), then runs `npm ci --omit=dev`.
3. Creates `config.json` from `config.example.json` if the install directory has none.
4. Writes `version.json` (version + git commit).
5. Edits `~/.claude/settings.json` (with a `.bak` backup):
   - adds a **SessionEnd** hook: each session is saved into `brain.db` as soon as it ends, even if the dashboard is not running;
   - raises `cleanupPeriodDays` to at least **365**, so Claude Code does not delete transcripts after 30 days.
6. Registers the read-only MCP server `personal-brain` with `claude mcp add --scope user`, so Claude Code can query the brain. Skipped if the `claude` command is not available.
   It is also added (with a `.bak` backup) to `~/.copilot/mcp-config.json` (Copilot CLI), the VS Code user `mcp.json` (stable and Insiders), and `~/.gemini/config/mcp_config.json` (Google Antigravity) and `claude_desktop_config.json` (Claude Desktop chat + Cowork; restart the app to load it), if those are installed.
7. Puts a `brain` command on PATH: `%LOCALAPPDATA%\Microsoft\WindowsApps\brain.cmd` on Windows, `~/.local/bin/brain` on macOS/Linux.
8. Reads the transcripts for the first time.

```mermaid
flowchart TD
  A([install.cmd / node scripts/install.mjs]) --> B{"Node >= 22.5,<br/>node:sqlite, npm?"}
  B -- no --> X([Stop with an error])
  B -- yes --> C["Copy src/ → install dir<br/>(remove old code files via manifest)"]
  C --> D["npm ci --omit=dev"]
  D --> E{"config.json exists?"}
  E -- no --> E1["Create from config.example.json"] --> F
  E -- yes --> F["Write version.json"]
  F --> G["Edit ~/.claude/settings.json (.bak backup)<br/>SessionEnd hook + cleanupPeriodDays ≥ 365"]
  G --> G2["claude mcp add personal-brain<br/>(user scope, read-only)"]
  G2 --> G3["Add personal-brain to Copilot CLI, VS Code,<br/>Antigravity & Claude Desktop mcp configs (if present)"]
  G3 --> H["Put brain command on PATH"]
  H --> I["First ingest"]
  I --> J{"Old server running?"}
  J -- "in background" --> J1["Restart it"] --> Z
  J -- "in a window" --> J2["Remind: Ctrl+C, then run brain"] --> Z
  J -- no --> Z([Done])
```

| Option | Meaning |
| --- | --- |
| `--dir <path>` | Install directory (default `~/.personal-brain`) |
| `--retention <days>` | Minimum value for `cleanupPeriodDays` (default 365; `0` = leave unchanged) |
| `--no-hook` | Do not register the SessionEnd hook |
| `--no-shim` | Do not create the `brain` command |
| `--no-mcp` | Do not register the `personal-brain` MCP server (anywhere) |
| `--no-copilot` | Do not register it for Copilot CLI / VS Code |
| `--no-antigravity` | Do not register it for Google Antigravity (`~/.gemini/config/mcp_config.json`) |
| `--no-desktop` | Do not register it for Claude Desktop / Cowork (`claude_desktop_config.json`) |
| `--no-ingest` | Do not read transcripts after installing |
| `--dry-run` | Only print what would happen, change nothing |

**Upgrade** to the latest version on GitHub. Run in the cloned folder:

```sh
git pull
install.cmd                  # macOS/Linux: node scripts/install.mjs
```

Only code files are replaced; `config.json`, `secrets.json`, `brain.db` and logs are kept.
A dashboard running in the background is restarted automatically; one running in a terminal window must be stopped (Ctrl+C) and started again with `brain`. Check the installed version with `brain version`.

**Uninstall**: `uninstall.cmd` (macOS/Linux: `node scripts/uninstall.mjs`) removes the hook, the `personal-brain` MCP server (Claude Code, Copilot CLI, VS Code, Antigravity, Claude Desktop) and the `brain` command, and deletes the code but keeps your data. Add `--purge` to delete the data too.
You can then delete the cloned folder.

```mermaid
flowchart LR
  subgraph up["Upgrade"]
    U1[git pull] --> U2[install.cmd] --> U3["Replace code files<br/>keep config.json, secrets.json, brain.db, logs"] --> U4["brain restart"]
  end
  subgraph rm["Uninstall"]
    R1[uninstall.cmd] --> R2["Remove SessionEnd hook<br/>+ MCP server + brain command"] --> R3{"--purge?"}
    R3 -- no --> R4["Delete code, keep data"]
    R3 -- yes --> R5["Delete the whole install dir"]
  end
```

## Usage

```text
brain                      open the dashboard in this terminal window  →  http://localhost:4377
brain start                run the dashboard in the background (no window needed; log: server.log in the install dir)
brain stop | restart       stop / restart the server (after upgrading: brain restart)
brain status               is the server running, which version, does it start at logon
brain autostart on|off     start in the background at Windows logon
brain ingest [--full]      read new transcripts (--full: re-read everything)
brain summarize "<proj>"   AI summary for one project
brain version              installed version
brain kit                  list the starter kit (sample skills / agents / slash commands)
brain kit add <name…|all>  copy them into ./.claude  (--dir <project>, --user = ~/.claude, --antigravity = .agents/ or ~/.gemini/config, --force, --dry-run)
brain kit remove <name…>   remove them again (only unmodified copies unless --force)
```

**Search** (search box on the dashboard): SQLite FTS5 over session titles, prompts, knowledge, AI summaries and skill/agent/command descriptions. Accent-insensitive ("quyet dinh" matches "quyết định"), prefix matching, ranked by relevance.

### Starter kit (`brain kit`)

Sample skills, subagents and slash commands you can copy into any project's `.claude/` (or `~/.claude` with `--user`). Run `brain kit add …` from the project folder; existing or locally modified files are never overwritten without `--force`, and `remove` only deletes unmodified copies. The 🧩 Skills tab shows where each item is already installed.

| Kind | Name | What it does |
| --- | --- | --- |
| skill | `brain-recall` | pulls prior context for the current project from Personal Brain (MCP) before non-trivial work |
| skill | `bugfix-flow` | reproduce → isolate → fix root cause → regression check → honest report |
| skill | `verify-before-done` | sizes the risk (low/medium/high), runs the project's own lint/test/build, checks the change in the running app, reviews the diff, reports an evidence level; high-risk changes get an independent review |
| skill | `create-verification` | writes `.claude/verification.md`: how to start and drive the app, logs, test data, and a feature map of UI paths |
| skill | `prune-instructions` | trims CLAUDE.md/AGENTS.md, skills and memory under a size budget: drops what the model can infer, duplicates, stale references and rules a check already enforces (uses the brain to see which rules were really needed) |
| skill | `evidence-packet` | collects what changed, why (from the session and the brain), how it was verified and the risks, then writes the PR description or handoff note with every claim tied to that evidence |
| skill | `codify-correction` | turns a correction you gave the agent (also repeated ones found in the brain) into a type, lint rule, test or CI check instead of another CLAUDE.md line |
| agent | `code-reviewer` | read-only review of uncommitted changes (sonnet) |
| agent | `test-runner` | runs checks, returns a compact pass/fail summary (haiku) |
| agent | `brain-researcher` | searches your history via the MCP tools, returns a dated brief (haiku) |
| command | `/brain [topic]` | brief on the current project: current work, decisions, open items, recent sessions |
| command | `/recap [file]` | session recap for handoff (goal, done, decisions, verified, next) |
| command | `/check [scope]` | run the project's checks and summarize |
| command | `/commit-msg` | draft a commit message from the staged diff (does not commit) |

### Ask the brain from Claude Code (MCP)

The installer registers the MCP server `personal-brain` (user scope, read-only), so Claude Code in **any project** can look up your work history:

| Tool | For questions like | Returns |
| --- | --- | --- |
| `brain_search(query, project?, kinds?, since?, until?, days?, limit?, detail?)` | "how did I fix the CSRF bug last time?", "what did I decide about X in October?" | best-matching prompts / sessions / knowledge / AI summaries / installed skills·agents·commands, with excerpt and date. Ranked by relevance with a boost for recent items; `since`/`until` (`YYYY-MM-DD`) or `days` limit the time window. Without them, a time cue written in the query ("tuần trước", "tháng 9", "3 ngày qua", "last month", "2026-10"…) is detected and applied. `detail: brief` (default) = one line per hit with a short id; `full` = longer excerpts, and the first 5 prompt hits come with the prompt just before/after in the same session |
| `brain_get(id)` | expand one hit | full content behind an id from the other tools: `s:…` session with all its prompts, `p:…` prompt with 2 neighbours each side, `k:…` memory file, `m:…` AI summary, `x:…` skill/agent/command |
| `brain_related(entity, project?, limit?)` | "what usually changes together with `query.mjs`?", "where did I work on ticket ABC-123?" | files, tickets, skills/agents/commands and `identifiers` that co-occur with the entity in the same sessions/memories (weighted, common ones damped), plus the sessions that mention it |
| `brain_project(name?, detail?)` | "where is project X at, what did we decide?" | brief (default): headline, current work, open items, latest decisions, memory names, 5 recent sessions and hot files, with ids. `full`: plus the done list, memory contents and latest prompts. Empty `name` = current project |
| `brain_recent(days?, project?)` | "what did I work on this week?" | sessions grouped by day, with prompt count and cost |
| `brain_profile(type?, detail?)` | "how does this user like to work?" | memories of type `user` (who you are) and `feedback` (how you want Claude to work), gathered from every project. brief = name + description with ids, `full` = with content |

Just ask normally in Claude Code; Claude calls the tools when needed. Check with `claude mcp get personal-brain` or `/mcp` inside Claude Code.
Register manually (if you installed with `--no-mcp`, or `claude` was not available at install time):

```sh
claude mcp add --scope user personal-brain -- node --no-warnings "<install dir>/mcp.mjs"
```

**GitHub Copilot**, **Google Antigravity** and **Claude Desktop (chat + Cowork)** use the same tools: the installer adds `personal-brain` to `~/.copilot/mcp-config.json`, the VS Code user `mcp.json`, `~/.gemini/config/mcp_config.json` and `claude_desktop_config.json`. Manual entries:

```jsonc
// ~/.copilot/mcp-config.json
{ "mcpServers": { "personal-brain": { "type": "local", "command": "node", "args": ["--no-warnings", "<install dir>/mcp.mjs"], "tools": ["*"] } } }
// VS Code: Command Palette → "MCP: Open User Configuration"
{ "servers": { "personal-brain": { "type": "stdio", "command": "node", "args": ["--no-warnings", "<install dir>/mcp.mjs"] } } }
// Google Antigravity: ~/.gemini/config/mcp_config.json
{ "mcpServers": { "personal-brain": { "command": "node", "args": ["--no-warnings", "<install dir>/mcp.mjs"] } } }
// Claude Desktop / Cowork: Settings → Developer → Edit Config (Windows: %APPDATA%/Claude/ or, Store build, %LOCALAPPDATA%/Claude-Data/<package>/; macOS: ~/Library/Application Support/Claude/)
{ "mcpServers": { "personal-brain": { "command": "<absolute path to node>", "args": ["--no-warnings", "<install dir>/mcp.mjs"] } } }
```

`brain_project` gives the richest answer once the project has an AI summary (`brain summarize "<project>"`).

**Token budget.** Tool descriptions are short English (they sit in every agent context). Results default to a brief form with short ids — the agent expands only what it needs with `brain_get` — and every result is capped by `max_chars` (default 6,000 characters, any tool). When the client is Claude Code, `brain_profile` / `brain_project` leave out the current project's memories, since Claude Code already loads that project's `MEMORY.md`; Copilot and Antigravity still get them.
Note: tool results go into Claude's context, i.e. through the Claude API like everything else in the session.

Data flow:

```mermaid
flowchart LR
  T["Claude Code transcripts<br/>~/.claude/projects"] --> I["ingest/ingest.mjs"]
  CP["Copilot CLI ~/.copilot/session-state<br/>VS Code chatSessions"] -->|"copilot.mjs"| I
  AG["Antigravity transcripts<br/>~/.gemini/antigravity*/brain"] -->|"antigravity.mjs"| I
  KR["Kiro sessions<br/>~/.kiro/sessions"] -->|"kiro.mjs"| I
  CW["Cowork sessions<br/>local-agent-mode-sessions/**/.claude/projects"] -->|"cowork.mjs"| I
  H["SessionEnd hook"] --> I
  I --> DB[("brain.db<br/>+ FTS5 index")]
  DB --> S["server.mjs<br/>127.0.0.1:4377"] --> UI["Dashboard"]
  S -->|"on start + periodically + ↻ button"| I
  S -->|"optional"| AI["AI summary<br/>(selected provider)"]
  DB --> M["mcp.mjs (stdio, read-only)"] --> CC["Claude Code · Copilot · Antigravity<br/>brain_search / brain_get / brain_related<br/>brain_project / brain_recent / brain_profile"]
```

**Language:** the dashboard speaks Vietnamese, English and Japanese — pick it in the box at the top right (stored as `uiLang` in `config.json`). The AI summary and drafted-skill language follows it. Dashboard text, optimization tips and API error messages are translated; the `brain` CLI output and MCP results stay Vietnamese; MCP tool descriptions are English (fewer tokens).

To use AI summaries (in the dashboard's **⚙ Cài đặt** / Settings tab):

```mermaid
flowchart LR
  A["⚙ Settings"] --> B["Choose a provider"] --> C["Enter API key"] --> D["Fetch model list"] --> E["Save & verify"] --> F["Use this provider"]
```

## Configuration (`config.json` in the install dir)

| Key | Meaning |
| --- | --- |
| `workspaceRoot` | Folder containing your projects (default `~/workspace`) |
| `projectDepth` | How many folder levels make up a project, e.g. `{ "*": 1, "clients": 2 }` → `clients/acme-app` |
| `aliases` | `[{ "match": "<regex on cwd>", "project": "<name>" }]` to group temporary folders into one project |
| `exclude` | Project-name prefixes that are not recorded and never sent to an AI |
| `port`, `refreshMinutes` | Server port, interval for re-reading transcripts |
| `copilotDir` | Copilot CLI home (default `~/.copilot`); `null` = don't read Copilot CLI sessions |
| `vscodeUserDirs` | VS Code user dirs to read Copilot Chat from; `null` (default) = auto-detect stable + Insiders, `[]` = off |
| `antigravityDir` | Google Antigravity root dir (default `~/.gemini`, scans `antigravity`, `antigravity-ide`, `antigravity-cli`); `null` = off |
| `kiroDir` | Kiro home (default `~/.kiro`, reads `sessions/`); `null` = off |
| `kiroUsdPerCredit` | USD per Kiro credit (default `0.04`, the public add-on price; credits included in Pro…Power work out to `0.02`). Changing it recomputes old sessions on the next ingest |
| `coworkDirs` | Claude Desktop Cowork `local-agent-mode-sessions` dirs; `null` (default) = auto-detect (`%LOCALAPPDATA%/Claude-Data/*/`, `%APPDATA%/Claude/`, macOS `~/Library/Application Support/Claude/`), `[]` = off |
| `modelPrices` | Optional USD / 1M token overrides (`{ input, output, cacheRead, cacheWrite }`) for estimating cost of sources without reported USD (e.g. Antigravity) |

GitHub Copilot notes: Copilot sessions are tagged *Copilot CLI* / *Copilot VS Code* in the dashboard and in MCP results, and their models are shown as `copilot · <model>`. Cost = AI credits × $0.01 (the rate Copilot publishes model prices in). Older VS Code chats did not record credits or tokens, so they count as $0. Copilot sessions are picked up by the periodic refresh (there is no SessionEnd hook for Copilot).

Claude Desktop Cowork notes: Cowork runs Claude Code in a sandbox, so each session folder holds a normal Claude Code transcript, read with the same parser and tagged *Cowork*. The project is the folder you picked for the session (sessions without one go to `(cowork)`), and the title comes from Cowork. Only the transcript and the session's title/folder are read — never the sandbox's credentials or audit log. Transcripts carry no `cost-state`, so cost is estimated from tokens (on a Max/Pro plan this is an API-price equivalent, not what you pay). Cowork sessions are picked up by the periodic refresh.

Google Antigravity notes: Antigravity sessions are tagged *Antigravity* / *Antigravity IDE* / *Antigravity CLI*; effort suffixes (`-low` / `-medium` / `-high`) are stripped from model names so they merge with the same models from other tools. Transcripts record prompts, tokens (`input_tokens`, `cache_read_tokens`, `output_tokens` — implicit caching has no separate `cache_write` field), models, tool calls, subagents, skill reads, edited files and code lines; cost is estimated from tokens using API list prices (`modelPrices`, tagged `est.`). Skills in `~/.gemini/config/skills/`, `~/.gemini/skills/`, `~/.agents/skills/` and project `.agents/` / `.agent/` folders are included in the 🧩 Skills inventory. Antigravity sessions are picked up by the periodic refresh.

Kiro notes: sessions are tagged *Kiro*. Kiro writes **credits, not tokens**, so token columns are 0 and cost = credits × `kiroUsdPerCredit` (an estimate, not your invoice). Credits come from the running `creditSplit` totals after each request, including sub-agents and the turn in progress; sub-agent credits are attributed to the model of the sub-agent active at that moment (approximate when several run in parallel). Prompts, tool calls, skills, sub-agents, edited files and code lines are recorded too. Kiro sessions are picked up by the periodic refresh.

## Development

```bat
git clone https://github.com/hienct-fpt/personal-brain.git
cd personal-brain
npm install
npm run dev        :: run the server from src/ (dev data is created in src/, gitignored)
npm run check      :: syntax-check every .mjs, the dashboard script, JSON
npm run smoke      :: dev server on port 4399, call every API, check CSRF and the MCP server, then stop (--keep: leave it running)
npm test           :: check + smoke — run before committing
npm run db -- "SELECT …"   :: read-only query on the dev DB (--installed: installed DB, --tables, --schema <table>)
install.cmd        :: install the working copy into ~/.personal-brain
```

Working with Claude Code: `CLAUDE.md` describes the repo rules. `.claude/` contains:

| Type | Name | Use for |
| --- | --- | --- |
| Skill | `pb-coding` | adding features: code map, recipes for DB columns / APIs / MCP tools / config / providers |
| Skill | `pb-testing` | verifying changes: check, smoke, data, UI, installer |
| Skill | `pb-bugfix` | fixing bugs: reproduce, isolate by layer, prevent regressions |
| Command | `/pb-check` | run `npm test` + show git status |
| Command | `/pb-feature <description>` | build a feature end-to-end |
| Command | `/pb-fix <bug>` | fix a bug following the process |
| Command | `/pb-db <question / SQL>` | query `brain.db` |
| Command | `/pb-install` | test, then install the working copy |
| Command | `/pb-release <patch\|minor\|x.y.z>` | bump version, tag, push |

Layout:

```text
src/
  server.mjs           HTTP server + API                          (entry point)
  mcp.mjs              read-only MCP server (stdio) for Claude Code (entry point)
  service.mjs          brain start|stop|restart|status|autostart  (entry point)
  hook-sessionend.mjs  SessionEnd hook → background ingest        (entry point)
  kit.mjs, kit/        starter kit: brain kit list|add|remove + its sample files
  core/
    lib.mjs            config, DB schema, secret redaction, project naming
    secrets.mjs        API key storage (DPAPI on Windows)
  ingest/
    ingest.mjs         transcripts + memory files → brain.db
    copilot.mjs        GitHub Copilot sources: Copilot CLI events.jsonl, VS Code chatSessions (.json / .jsonl mutation log)
    antigravity.mjs    Google Antigravity sources: App, IDE and CLI brain/<id>/.system_generated/logs/transcript.jsonl
    kiro.mjs           Kiro sessions: session.json, messages.jsonl, sub-executions/*.jsonl (credits, no tokens)
    cowork.mjs         Claude Desktop Cowork sessions: per-session .claude/projects + title / picked folder
    extensions.mjs     skills / agents / slash commands on disk
    skills.mjs         skill health + new-skill candidates (query/); draft-skill.mjs drafts a SKILL.md (ai/)
  query/
    query.mjs          shared queries: FTS5 index + search, project brief, recent sessions
    entities.mjs       entity extraction + co-occurrence for brain_related
  ai/
    summarize.mjs      project summary with the selected provider
    providers.mjs      Anthropic SDK, OpenAI, Gemini, Azure OpenAI, OpenAI-compatible
  public/index.html    dashboard (plain JS + SVG)
  brain.cmd            the brain command
  config.example.json  sample config
scripts/  install.mjs, uninstall.mjs, check.mjs, smoke.mjs, db.mjs
docs/PLAN.md           plan and design decisions
```

## Security

- The server listens on `127.0.0.1` only. POST requests need the `x-brain: 1` header and the server's own Origin (CSRF protection).
- API keys are never sent to the browser. Secrets in prompts are redacted before storage.
- The MCP server is read-only and talks over stdio only (no network port).
- Copilot data is only read (never modified). Prompts from Copilot go through the same secret redaction; tool output and file contents are not stored.
- AI summaries send session titles, prompts and project memory to the provider you choose. Add sensitive projects to `exclude` to prevent this.

## Bugs & feedback

Open an issue at <https://github.com/hienct-fpt/personal-brain/issues>. Include the version (`brain version`), OS, Node.js version and any error log (`ingest-hook.log` / `server.log` in the install dir).
Before sending, make sure the log contains no sensitive prompts or paths.

## License

[MIT](LICENSE) © 2026 hienct-fpt
