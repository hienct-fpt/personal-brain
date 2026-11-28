---
name: create-verification
description: Write (or refresh) the project's verification recipe in .claude/verification.md — how to start the app, drive it (browser, API, CLI, simulator), where logs and data live, test data, and a feature map of UI paths — so agents can check a change in the running app instead of guessing. Use when setting up a project for agent work, when an agent could not verify a change at runtime, or when verification.md is missing or out of date.
---

# Create a verification recipe

An agent can only be trusted as far as it can check its own work. Lint and unit tests show the code compiles; they do not show the feature works. This skill writes down, once, how to see the app actually running, so `verify-before-done` and `bugfix-flow` can use it every time.

Output: `.claude/verification.md` in the project root. Every command in it must have been **run by you** while writing it.

## 1. Find how the project runs

Read, do not invent: `CLAUDE.md`/`AGENTS.md`/`README.md`, `package.json` scripts, `Makefile`/`justfile`, `pyproject.toml`, `docker-compose*.yml`, `.env.example`, `.vscode/launch.json`, `.claude/launch.json`, CI workflows. Note what the project is: web app, API, CLI, desktop (Electron/Tauri), mobile, library, batch job.

## 2. Try it yourself

- Start the app the way the docs say. Use a **non-default port** if the user may already be running it, and never touch production data or the user's own config.
- Drive it once, end to end, with the right tool for the kind of project:
  - web UI → the browser tools (navigate, read the page, click, screenshot, console and network)
  - API → `curl`/HTTP calls against the dev server
  - CLI / batch → run the command on sample input and read the output files
  - desktop → the app's dev mode; Electron can be driven over CDP (`--remote-debugging-port`)
  - mobile → simulator/emulator commands
- Find where the evidence is: log files or stdout, the dev database and a read-only way to query it, generated files, metrics/traces.
- Stop what you started. If something does not work, write down exactly what failed instead of guessing a workaround.

## 3. Write `.claude/verification.md`

Keep it short and copy-pasteable. Use this outline:

```markdown
# Verification recipe
_Last checked: YYYY-MM-DD_

## Start / stop
- start: `<command>` → ready when `<log line / URL responds>`
- port: <n> (do not use <n>: the user's own instance)
- stop: `<command or Ctrl+C>`

## Drive it
- <how to open / call / run it, with one working example>

## Evidence
- logs: <path or command>
- data: <read-only query command>
- other: <screenshots, output files, traces>

## Test data
- <seed command, fixture files, test accounts from seed/example config — never real credentials>

## Feature map
| Feature | Entry (URL / menu / command) | Key selectors / endpoints | Notes |
| --- | --- | --- | --- |

## Do not
- <production URLs, shared databases, destructive commands, ports in use>
```

The **feature map** lets an agent turn a vague report ("the export button does nothing") into a path it can open. List the main features with how to reach them and the stable selectors (`data-testid`, ids, routes) or endpoints. Ten good rows beat a full inventory.

## 4. Hook it up

- Add one line to `CLAUDE.md`/`AGENTS.md`: `Runtime verification: see .claude/verification.md.` (ask first if the file is shared and you have not edited it in this session).
- If a step needs a missing piece (no seed data, no stable selectors, no way to query the DB), list it as a follow-up; adding it makes every later check cheaper.

## Refreshing

When a command in the file fails, or the app gains a feature, fix that section, re-run it, and update `_Last checked_`. Do not leave commands you could not run; mark them `UNVERIFIED: <why>` instead.
