---
name: evidence-packet
description: Build an evidence packet for a change — what changed, why (the request and decisions, from this session and Personal Brain history), how it was verified, impact and remaining risks — then write the PR description, handoff note or change report only from that packet, with every claim traced to a source. Use when opening a pull request, writing a change or investigation report, handing work over, or when the user asks "write the PR description", "viết mô tả PR", "báo cáo thay đổi".
---

# Evidence packet

A reviewer cannot re-read the whole session. Give them the evidence, not a context dump and not a confident summary: each claim in the description should point to something they can check in under a minute. Collect the evidence first, then write from it, and never write a sentence the evidence does not support.

## 1. Fix the scope

- The change = committed + uncommitted + untracked work, unless the user says otherwise:
  - `git diff <base>` (base = the default branch unless told otherwise) shows the branch's commits **and** uncommitted edits together;
  - `git status --short` lists untracked files, which no `git diff` shows: read them directly.
- `git log <base>..HEAD` for the commits. Their message bodies often record the reasons behind a change: use them as a decision source.
- Look for a ticket ID in the branch name or messages (`ABC-123`, `#123`). No ticket → use 2–3 keywords from the branch name and commit subjects for the history searches below.
- If the user gives a ticket, issue or report text, use it as the request.
- Decide what is **out of scope** (local settings, scratch files, unrelated edits). Ask if unsure, and list the excluded files in the reply.

## 2. Collect the packet

Number every item (`E1`, `E2`, …) so the write-up can cite it.

| Section | What to collect | Where from |
| --- | --- | --- |
| **Request** | the goal in the requester's own words (short quote), who asked | this conversation, the ticket; `brain_search` / `brain_related` with the ticket ID or keywords for earlier sessions |
| **Changes** | what changed, **grouped by kind of change**: one entry per kind with one representative before/after (for a new file: a 3–10 line excerpt or a one-line description) and the list of files it applies to | the diff, untracked files |
| **Decisions** | each choice made, the alternatives, the reason, the date | this conversation; commit message bodies; `brain_related` on the main changed files; `brain_project` for recorded decisions |
| **Verification** | each command or runtime check, its result, **whether it covers the changed behaviour** (yes / partly / no), and who saw it: `observed` here, or `reported` (by the user or another agent; quote them) | what was actually run in this session (see `verify-before-done`); run the checks now if nothing was run and you are allowed to |
| **Impact** | callers of changed functions, changed API / config / schema / data format, migrations, docs updated or not | Grep the call sites; the diff |
| **Risks / open items** | anything unverified, known limitations, follow-ups, TODOs added | all of the above |
| **Missing** | anything the write-up needs that has no source | mark `MISSING: <what>` |

History from Personal Brain tells you what was said or decided on a date, not what is true now. Confirm it against the current code before using it as a fact. A hit from another project or folder is fine when it is clearly the same request; note where it came from. If the history has nothing, say "no history found" once; do not stretch unrelated hits to fill a section.

Mark every item you concluded rather than saw (an impact you reasoned out but did not grep or run) as `(inferred)`, in any section.

## 3. Write from the packet only

Default PR description (adapt to the repo's template if `.github/pull_request_template.md` exists):

```markdown
## Summary
<1–3 sentences: what and why> [E1]

## Changes
- <kind of change> — <files> [E3]

## Why this way
- <decision> — <reason>; considered <alternative> [E5]

## Verification
| Check | Result | Covers the change? | Evidence |
| --- | --- | --- | --- |
| `<command>` | pass | yes / partly / no | [E7] |

Evidence level: <observed / tested / static only / not verified> — <what was not exercised>

## Impact and risks
- <impact or risk> [E9]

## Not done / open
- <item>
```

For a handoff note or change report, keep the same sections in the reader's language and drop the PR-only parts.

Rules for the text:

- Every sentence in Summary, Why and Verification cites at least one `E#`. If no item supports it, remove the sentence or write `MISSING: …`. Do not fill gaps with plausible reasons.
- Every entry in Changes and Impact also cites an `E#`; inferred ones keep their `(inferred)` mark.
- Never list a check as passed unless it was run and seen passing. A result reported by someone else is written as reported, with who reported it. A check from an earlier session counts only if its result is in the packet with a date, and the code has not changed since.
- Keep the `E#` references in the draft you show the user. Remove them, or move the packet into a collapsed `<details>` block, only if the user prefers.

## 4. Self-check before handing it over

- Every changed or untracked file in scope appears under some entry in Changes; everything else is in the excluded list.
- Numbers and names in the text match the packet (file counts, test counts, endpoints).
- No secrets, tokens, internal hostnames or customer or personal names, especially in a public repository. Ask if unsure.
- Every `MISSING` item is listed in the reply so the user can fill it.

## 5. Deliver

Show the description, followed by the packet so the user can check it. Write it to a file only when the user gives a path or the project has a convention for this. Do not create the PR, push or post comments unless the user asks.
