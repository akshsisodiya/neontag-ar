# ADR-0016: GitHub issues are the work tracker for every session and account
- Status: Accepted
- Date: 2026-12-18
- Decided by: product owner (issues as the tracker); engineering (labels, claiming, branches and pull requests)

## Context
The owner works on this project from more than one Claude account. A cloud session's own task list, its
scratch files and its chat disappear with the session, and a session on another account cannot see them.
`docs/STATUS.md` records the state, but a task list inside a file cannot show who is working on what, gives
no thread per task, and conflicts when two sessions edit it.

## Decision
- Every unit of work is an issue in `akshsisodiya/neontag-ar`: tasks, bugs, decisions for the owner, and
  actions only the owner can do. Work found during a session becomes a new issue, not a note in a file.
- Sessions pick work from the open issues labelled `ready`: the one the owner named, else highest priority
  (`P1` → `P3`), then milestone order (Phase 1 — POC hardening → Deployment → Phase 2), then lowest number.
- Claiming: swap `ready` for `in-progress` and comment (date, branch). An `in-progress` issue with no activity
  for more than 24 hours may be taken over after a comment.
- Finishing: branch `claude/issue-<number>-<slug>` from `main`, pull request whose body says
  `Closes #<number>`; the owner merges. Stopping early: push, comment where it stands, set `ready` or
  `blocked` again.
- Decisions are issues labelled `decision`: the owner answers in a comment; a session records the answer
  (ADR + `docs/STATUS.md`) and closes the issue.
- Labels: kind (`task`, `bug`, `decision`, `owner-action`, `documentation`), status (`ready`, `blocked`,
  `in-progress`), priority (`P1`–`P3`), area (`area:*`). Milestones group the phases.
- Every issue body has the sections Context / Task / Acceptance criteria / References / Dependencies, so it
  can be worked from GitHub alone.
- `docs/STATUS.md` keeps the summary (state, decisions with issue links, known limitations) and no longer
  keeps its own task list. `docs/HISTORY.md` still gets one entry per session; ADRs still record decisions.
- Claude Code cloud sessions reach GitHub through REST only (GraphQL is blocked there), so the documented
  commands use `gh api repos/akshsisodiya/neontag-ar/...` instead of `gh issue` / `gh pr` / `gh label`.

## Alternatives considered
- **Task list in `docs/STATUS.md` only** (the previous practice): no claiming, no per-task thread, merge
  conflicts between sessions.
- **GitHub Projects board**: managing it needs the GraphQL API, which cloud sessions cannot use; issues,
  labels and milestones are enough for this project's size.
- **Each session's own task list**: invisible to other sessions and accounts.

## Consequences
- Any Claude account with GitHub linked and the repository attached can continue the work; reading the
  backlog works without either, because the repository is public.
- Issues are public: they must not contain personal data, secrets or AI model identifiers.
- Until the owner merges a pull request, `main` does not contain its changes: sessions branch from `main` and
  check open pull requests for overlapping work.
- The first backlog was built from `docs/STATUS.md`, `docs/deployment.md`, the phase-2 design, the module
  reports and code TODOs (see `docs/HISTORY.md`, 2026-12-18).
