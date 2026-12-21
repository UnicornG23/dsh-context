# Fork notes: dsh-context → bidirectional context gauge

This repository is a small-scope experimental fork of
[dsh-context](https://github.com/bowenliang123/dsh-context) (Apache-2.0), imported from
upstream `main` at version `0.97.0` on 2026-12-21.

- Import commit: `5f432e0` (`chore: import dsh-context 0.97.0 as fork base`)
- Work branch: `feat/bidirectional-gauge`
- Upstream project: <https://github.com/bowenliang123/dsh-context>
- License: Apache-2.0 (see `LICENSE`); upstream attribution is kept in `README.md`, `NOTICE`
  files and package metadata.

## Why

Reuse dsh-context's context-insight UI as the human-facing dashboard of a bidirectional
context gauge, while keeping model-side prompt injection as close to zero as possible.

## Planned changes (small scope)

1. **`agentSignal` mode switch** (host config + settings UI):
   - `off`: pure human dashboard; no extra tool, no injected text.
   - `tool-only` (default): register one small read-only tool so the model can ask for the
     gauge on demand; no automatic tail messages.
   - `event-opt-in`: `tool-only` plus an opt-in `agent/pre-step` tail hint that fires only
     when triggers match (high context pressure + sustained output shrink + active task),
     with a cooldown.
2. **Human-side health signals**:
   - output-shrink indicator derived from recent assistant output tokens against a
     same-session baseline, rendered as a status light (grey / yellow / red) with a
     "record checkpoint" suggestion. No model-facing text is added for this signal in the
     default mode.
3. **Checkpoint protocol** (later):
   - `MEMORY.md` frozen at session start (never hot-reloaded mid-session) + a short
     `HANDOFF.md`; manual "record checkpoint" action; open a new session from the handoff
     while keeping the old one.
4. **RAGFlow adapter** (later):
   - index checkpoint notes into RAGFlow; surface `RAG_META` / `STALE_WARN` metadata in
     the UI; retrieval by tool or by opt-in event injection.

## Design constraints

- Never rewrite history mid-session: all model-side signals are tail appends or tool
  calls; checkpoint files are loaded at session start only.
- Mode changes that alter the tool schema should take effect in a new session, because
  changing the tool list invalidates the cached prefix once.
- Keep every upstream test and translation intact; follow the repository's `AGENTS.md`
  for code style and tests.

## Local verification notes (2026-12-21)

- Node 24.22.3, pnpm 11.28.5; `bun` is not installed on this machine.
- pnpm's `devEngines.runtime` tries to download Bun during install and fails here with a
  TLS certificate error. For local verification only, `devEngines` was temporarily removed,
  dependencies were installed with `pnpm install --no-frozen-lockfile --ignore-scripts`,
  and `package.json` / `pnpm-lock.yaml` were restored afterwards.
- `pnpm run build` succeeds with tsdown (`lib/index.js`, `lib/client.js`).
- A targeted test run (`tests/host/stepIdentity.spec.ts`) passed under vitest.
- The full `pnpm run check` gate (lint/typecheck/coverage) has not been run in this
  environment yet.

## Status

- [x] fork imported, dependencies installed for local verification
- [x] build passes; targeted tests pass
- [ ] `agentSignal` config + settings UI
- [ ] health light / output-shrink signal
- [ ] checkpoint protocol
- [ ] RAGFlow adapter
