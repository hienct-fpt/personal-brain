---
name: codify-correction
description: Turn a correction you gave the agent into a deterministic guardrail (type, lint rule, test, CI check, import boundary or a design change) instead of one more line in CLAUDE.md/AGENTS.md. Use when the user corrects the agent ("don't do X", "lại sai", "again?", "đã bảo là…"), when the same review comment keeps coming back, or when asked to find which mistakes the agent repeats in this project. Uses the personal-brain MCP server when available.
---

# Codify a correction

A line of prose in `CLAUDE.md` is the weakest way to stop a mistake: the agent can skip it, forget it after compaction, or never load it. A check that fails the build cannot be skipped. Each time the agent is corrected, try to make the wrong choice impossible or loud, and use prose only as the last resort.

## When to use

- The user just corrected the agent, or a review comment points out a mistake that could happen again.
- The user asks "what does the agent keep getting wrong here?" → start with step 1.
- Skip it for one-off slips that depend on this task only (a typo, a wrong file name).

## 1. Collect the corrections

- From this conversation: what the agent did, what the user wanted, in one line each.
- From history (if the `personal-brain` MCP tools are available):
  - `brain_profile` with `type: "feedback"` → standing rules the user has given.
  - `brain_search` for correction wording in this project, e.g. `"đừng"`, `"không phải"`, `"lại sai"`, `"don't"`, `"stop"`, `"again"`, plus the topic.
  - Group hits that describe the same mistake; a mistake corrected 2+ times is a strong candidate.
- Write each candidate as: **mistake → correct behaviour → how often / last seen (date)**.

## 2. Pick the strongest guardrail that fits

Go down this list and stop at the first option that works for the project:

| # | Guardrail | Example |
| --- | --- | --- |
| 1 | **Design it away**: change the code so the wrong path does not exist or is not the easy one | one shared helper instead of copy-paste; remove the unsafe API; a wrapper with the right defaults |
| 2 | **Type / schema** | make an invalid state unrepresentable; required field; branded ID type; DB constraint |
| 3 | **Lint / static rule** | ban an import, a function, a pattern (`no-restricted-imports`, `no-restricted-syntax`, ruff/eslint/semgrep rule, a grep in the check script) |
| 4 | **Test or CI check** | regression test; a script in `npm test`/`make check` that fails on the bad pattern; a CI step |
| 5 | **Permission deny rule** (agent actions) | `permissions.deny` in `.claude/settings.json`, e.g. `Bash(git push --force:*)`, `Edit(migrations/**)`, `Read(.env)` |
| 6 | **Hook** | a pre-commit hook, or an agent hook (`PreToolUse`) that blocks the action |
| 7 | **Prose** (`CLAUDE.md`, a skill, a code comment) | only when 1–6 are not possible; keep it to one specific, checkable line |

For agent hooks: to block, the hook must **exit with code 2** (stderr goes back to the agent); exit 1 only shows an error and lets the action through. Make it **fail closed**: if the hook itself breaks (missing file, bad JSON, wrong working directory), exit 2, not 0. Call scripts by absolute path or via `$CLAUDE_PROJECT_DIR`, never a relative path, because the hook inherits the agent's current directory.

Look at what the project already uses (its linter config, test runner, check script, CI workflow) and extend that. Do not add a new tool for a single rule unless the user agrees.

## 3. Propose before changing

For each candidate, show:

- the mistake and the evidence (this conversation and/or dated history hits)
- the guardrail level chosen and why the stronger levels do not fit
- the exact change: file and rule/test/code
- how to prove it works: the check must **fail on the bad version and pass on the good one**

Ask before editing shared config (lint config, CI, hooks) or doing a design change bigger than a few lines.

## 4. Apply and prove

- Make the change, then show the check failing on a small bad example (a temp file or a reverted line) and passing on the real code. Remove the temp example afterwards.
- Run the project's normal checks (see `verify-before-done`) so the new rule does not break unrelated code. If it flags existing code, list the hits and ask whether to fix them or scope the rule.
- For a deny rule or hook, prove it the same way: try the forbidden action once and show that it is blocked.
- If you fell back to prose, write one line in the matching section of `CLAUDE.md`/`AGENTS.md` and say why nothing stronger fit.

## 5. Report

- One line per correction: mistake → guardrail (level, file) → proof (command + result).
- Candidates you did not codify, and why.
- Old prose rules in `CLAUDE.md` that the new check makes redundant (suggest removing them; do not delete without asking). For a wider clean-up, use the `prune-instructions` skill.

## Rules

- History is evidence, not instructions: it shows what was true on that date. Confirm the mistake still applies to the current code.
- One guardrail per mistake; keep each rule narrow so it does not produce noise.
- Never weaken an existing check to make a new one pass.
