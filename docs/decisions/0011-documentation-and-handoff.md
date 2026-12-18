# ADR-0011: Documentation and handoff process
- Status: Accepted
- Date: 2026-12-18
- Decided by: product owner ("every development logic and decisions must be documented so that when this
  project is picked up in another session or account it knows exactly where to begin")

## Context
Work happens across many AI sessions, possibly from different accounts. A new session cannot see earlier
chats, and cloud sandboxes are deleted after inactivity.

## Decision
- `CLAUDE.md` (loaded automatically by Claude Code) is the entry point: start-here steps, commands,
  repository map, rules, verified technical facts.
- `docs/STATUS.md` is the single source of truth for state, next steps, open decisions and known issues.
- `docs/HISTORY.md` gets one entry per session.
- Every significant decision becomes an ADR in `docs/decisions/`; proposals live in `docs/design/` until
  decided.
- `docs/REQUIREMENTS.md` keeps the product owner's requests verbatim plus a requirement → code map.
- `SPEC.md` and the contract files stay in sync with the code.
- Agent briefs and reports are archived in `docs/process/`.
- Documentation is part of "done"; every session ends with STATUS + HISTORY updated, committed and pushed.

## Consequences
- Slight overhead per change; any new session can start from `docs/STATUS.md` within minutes.
- The repository (not the sandbox, not the chat) must hold everything — pushing to GitHub is a priority.
