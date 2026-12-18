# Process records

Historical records of how the proof of concept was built (ADR-0009). They explain the reasoning behind the
code; they are **not** the source of truth — the code, `SPEC.md`, the contracts and the ADRs are.

- `briefs/` — the orchestration scripts that briefed the AI module engineers: role, owned files, requirements,
  required verification. `build-attempt-1.workflow.js` is the first run (stopped by a usage limit);
  `build-attempts-2-3.workflow.js` is the resumed run (vision + effects finished in attempt 2; gameplay,
  app shell and integration in attempt 3). `review.workflow.js` is the review + fix pass (4 areas: find →
  adversarial verify → fix; not completed yet — see `docs/STATUS.md`). They reference paths in the build
  sandbox that no longer exist.
- `reports/` — each module engineer's final report: what was built, test results, browser verification,
  integration notes for other modules, and known issues. The server report was written by the lead after the
  server engineer was interrupted with only manual checks left.

When starting new work, read `docs/STATUS.md` first; come here for module-level background and gotchas.
