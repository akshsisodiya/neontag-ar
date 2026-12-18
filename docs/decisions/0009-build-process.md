# ADR-0009: Contracts first, parallel module engineers, resumable agents
- Status: Accepted
- Date: 2026-12-17
- Decided by: engineering

## Context
The proof of concept was built by several AI engineers working in parallel in one directory. Runs can be
interrupted (usage limits stopped two build attempts).

## Decision
- Write the contracts first: `SPEC.md`, `shared/constants.ts`, `shared/protocol.ts`, `client/src/types.ts`.
- Module engineers (vision, effects/audio, server, gameplay, app shell) work in parallel with strict file
  ownership, each verifying its module in its own browser harness (`client/dev/`), on its own ports.
- An integration engineer then owns the whole tree: cross-module fixes, end-to-end tests, deployment files,
  README.
- Review: independent finders per area plus adversarial verifiers, then fixers.
- Every agent keeps a status log after each milestone so an interrupted run resumes instead of restarting.
- Agent briefs and final reports are archived in `docs/process/`.

## Consequences
- Contract deviations discovered during the build are recorded (ADR-0010) and the SPEC updated.
- Dev harness pages remain in `client/dev/` for debugging single modules.
