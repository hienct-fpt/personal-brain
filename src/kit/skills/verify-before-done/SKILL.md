---
name: verify-before-done
description: Checklist to verify a change before saying it is done — run the project's own lint/test/build commands, check the behaviour in the running app (UI, API, CLI output, logs, data), review the diff, and report results with an honest evidence level. Use after editing code, before committing, or when the user asks to "test", "verify", "check".
---

# Verify before done

Static checks show the code builds; they do not show the change works. You are the one who has to verify it — do not hand that to the user, and do not trust a conclusion (yours or a subagent's) that no evidence backs up.

## 0. Size the risk

Decide how deep to go before you start, and say which tier you picked:

| Tier | Typical change | Required |
| --- | --- | --- |
| **Low** | docs, comments, copy/labels, styling, test-only changes | static checks (step 2) + diff review (step 4) |
| **Medium** | logic in one module, a new endpoint/screen, a bug fix | all steps, including runtime (step 3) with one edge case |
| **High** | schema or data migration, auth/permissions, deleting or rewriting data, money, concurrency, config used in production, release/deploy scripts, a change spread across many modules | all steps, a failure-path check at runtime, **and** an independent review by a fresh context (the `code-reviewer` agent if installed) before calling it done |

When unsure, pick the higher tier. If the change touches several tiers, use the highest.

## 1. Find the project's checks

Look in this order and use what exists — do not invent commands:

- `.claude/verification.md` — the project's runtime recipe (start, drive, logs, feature map). If it is missing and the change is user-visible, consider the `create-verification` skill.
- `CLAUDE.md` / `AGENTS.md` / `README.md` (a "Commands" or "Development" section)
- `package.json` scripts (`test`, `lint`, `check`, `typecheck`, `build`)
- `Makefile`, `justfile`, `pyproject.toml` / `tox.ini`, `Cargo.toml`, `go.mod`, `*.sln` / `*.csproj`, `pom.xml` / `build.gradle`
- CI config (`.github/workflows/*.yml`) — it shows what must pass

## 2. Run the static checks

- Fastest first (syntax/lint/typecheck), then unit tests, then build.
- Run only what is relevant if the full suite is very slow, and say which parts you skipped.

## 3. Check the behaviour at runtime

Skip only when the change cannot be observed by running anything (pure docs, comments, types-only refactor) — and say so.

- Start the app as the recipe/docs say, on a non-default port if the user may be running their own instance. Never use production data or the user's own config.
- Exercise **the changed behaviour itself**, not just "it starts":
  - UI → open the page, do the action, read the result (page text, screenshot), check the browser console and network for errors
  - API → call the endpoint with a real request; check status, body and side effects
  - CLI / batch → run on sample input; inspect the output files
  - data → query the dev database read-only to confirm what was written
  - performance → measure before and after with the same command
- Try one edge or failure case (empty input, wrong input, the case from the bug report).
- Read the logs for errors or warnings that the change introduced.
- Stop whatever you started.

When a screenshot, trace or log is ambiguous, say so and look for a second, more direct signal — do not read a conclusion into it.

## 4. Review the diff

- `git diff` / `git status`: only intended files changed, no debug output, no secrets, no stray generated files.
- Public API, config keys or schema changed → docs and migrations updated?

## 5. Report

- The risk tier, and for **High** the reviewer's findings and what you did about each.
- Each check: command → pass/fail. On failure, the first relevant error (`file:line`) and your assessment.
- What you did at runtime and what you saw (the request and response, the page text, the output line).
- An **evidence level** for the change as a whole:
  - **observed** — the changed behaviour was seen working in the running app
  - **tested** — automated tests that cover the change passed, but it was not run by hand
  - **static only** — lint/typecheck/build passed; behaviour not exercised
  - **not verified** — say why (no way to run it, missing dependency, needs credentials)
- Never claim something passed that you did not run. If a check could not run, say why.
- If you had to correct the same kind of mistake more than once, suggest turning it into a check (`codify-correction` skill).
- Opening a PR or handing the work over next? This report is the Verification part of the `evidence-packet` skill.
