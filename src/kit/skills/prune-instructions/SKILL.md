---
name: prune-instructions
description: Audit and slim down what the agent loads — CLAUDE.md/AGENTS.md, rules, skills, commands, subagent prompts and memory files — by removing lines the model can infer from the code, duplicates, stale references and rules a check already enforces, under a size budget. Use when instructions feel bloated or contradictory, after a model upgrade, when memory keeps growing, or when the user asks to "clean up CLAUDE.md", "dọn memory", "rút gọn skill". Uses the personal-brain MCP server, when available, to see which rules were actually needed.
---

# Prune instructions

Every always-loaded line costs tokens on every turn and competes with the lines that matter. Most instruction files only grow: rules get added after a mistake and are never removed, even when the model no longer needs them or a check now enforces them. This skill does the removing. It is the counterpart of `codify-correction`, which adds guardrails.

## 1. Inventory

List what the agent loads, with line counts (`wc -l`), and when it is loaded:

| Source | Loaded every session | Loaded on use |
| --- | --- | --- |
| `CLAUDE.md` / `AGENTS.md` (root and nested), `.claude/rules/*` | whole file | |
| Memory: `~/.claude/projects/<project-path-with-separators-as-dashes>/memory/` | `MEMORY.md` index | each memory file |
| Skills (`.claude/skills/*/SKILL.md`), slash commands (`.claude/commands/*.md`), subagents (`.claude/agents/*.md`) | `description` / name lines | body |
| Plugins enabled in `.claude/settings.json` | their skill/command descriptions | bodies |
| User-level files (`~/.claude/CLAUDE.md`, user skills) | yes, in every project | **report only**; never edit without an explicit OK |

A missing or empty source (no memory dir, no AGENTS.md) is simply listed as such.

## 2. Classify each rule

Work rule by rule (a rule = one instruction, usually one bullet or sentence), always-loaded files first. In the tables, list only rules that need an action; summarize the rest as "N rules: keep".

| Class | Meaning | Default action |
| --- | --- | --- |
| **KEEP** | specific to this project and not visible in the code: commands, ports, constraints, conventions that differ from the usual default, the *why* behind a decision, safety rules | keep; tighten wording |
| **INFERABLE** | general knowledge or readable from the code: "write clean code", language syntax, framework basics, a folder tree the agent can list | delete |
| **DUPLICATE** | said in two places | keep one copy (see below), point to it from the other if needed |
| **STALE** | outdated or incomplete: names a file, command, flag or port that no longer exists, or a list/map that misses things now in the code | verify with Glob/Grep or `--help`; delete, fix, or replace a hand-kept list by "read <file>" |
| **ENFORCED** | a type, lint rule, test, hook or deny rule blocks it **for all future cases**, not only for existing code | delete, or keep a one-line pointer to the check |
| **PARTLY ENFORCED** | a check covers today's cases but not new ones (e.g. a test for existing endpoints only) | keep the rule; mention the check |
| **CONFLICT** | two rules disagree | ask the user which one wins |
| **VAGUE** | cannot be checked ("be careful with X") | rewrite as a concrete rule, turn into a check (`codify-correction`), or delete |

Which copy of a DUPLICATE to keep: safety and "never do X" rules stay in the always-loaded file; procedures and recipes stay in the skill that uses them; the always-loaded file keeps at most a one-line pointer.

Never prune a security, data-safety or permission rule as INFERABLE. Remove it only when it is fully ENFORCED, and name the check.

## 3. Weigh it against history (if the personal-brain MCP tools are available)

- Corrections: run `brain_search` with `project` set, once per correction word (`"đừng"`, `"lại sai"`, `"không phải"`, `"don't"`, `"again"`, `"stop"`; one word per query, since a long query mixes unrelated hits). Map the hits to the rules they are about. A rule the user had to repeat is a strong keep, and a candidate for `codify-correction`.
- Usage: `brain_related` with a skill, agent or command name (and `project`) shows when it was used. The result may name both a skill and a command with that name; check which one actually exists. Not used for months → suggest uninstalling, not editing.
- Memory: read the project's memory files directly to find duplicates and entries a newer one replaced. `brain_profile` only returns user/feedback memory from **all** projects: use it for user-level duplicates, not for one project's memory.
- No hits is **not** proof that a rule is useless; it may be working silently. Mark it "no evidence"; do not delete on that ground alone.

## 4. Apply a budget

Default budgets (adjust to the project and say which you used):

- Always-loaded files (`CLAUDE.md` + `AGENTS.md` + rules + `MEMORY.md` index): **≤ 200 lines** in total.
- Always-loaded descriptions (skills, commands, agents, plugins): count them separately; each should be one or two sentences that say *when* to use it.
- One `SKILL.md`: **≤ 150 lines**; move long reference material into files next to it that the skill links to.
- Memory: one fact per file, one index line per file. Over budget → **merge or delete before adding**.

Being under budget is not a reason to stop: still remove duplicates, stale lines and conflicts, because they cause drift. It only means the size cuts are optional.

## 5. Propose before changing

For each file with actions: rule (`file:line`) → class → action (delete / merge into X / move to a reference file / replace by check / rewrite) → evidence (path checked, history hit with date, check name). Then line counts before → after, per file and for always-loaded text.

Ask before editing shared files (committed `CLAUDE.md`, team skills) and before deleting any memory file. Edit only what the user approves.

## 6. Apply and check

- Make the approved edits. Keep the diff easy to review; do not reformat untouched text.
- Run the project's normal checks if any instruction file is read by scripts or tests.
- Fresh-context test: give a subagent (or a new session) 3–5 questions the instructions must still answer, e.g. "how do I run the tests?", "what must never be touched?", "which port is safe for testing?". Every answer must still be right. If one is wrong, restore the line that answered it.

## 7. Report

- Lines before → after, per file and in total for always-loaded text.
- What was removed by class, what was turned into checks (or should be), conflicts left for the user.
- Suggest running this again after the next model upgrade: stronger models need fewer instructions.
