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
     for main sessions mid-turn (`step > 1`) when the gauge reads watch or handoff level
     (occupied-context token thresholds; output shrink also escalates to handoff), with a
     cooldown.
2. **Human-side health signals**:
   - output-shrink indicator derived from recent assistant output tokens against a
     same-session baseline, rendered as a status light (green / yellow / red) with a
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

- Never rewrite history mid-session: all model-side signals are admitted pre-step
  messages or tool calls; checkpoint files are loaded at session start only.
- Mode changes apply immediately. Changing the tool list invalidates the cached prefix
  once, so a new session is recommended after switching modes.
- Keep every upstream test and translation intact; follow the repository's `AGENTS.md`
  for code style and tests.

## Implemented on `feat/bidirectional-gauge` (2026-12-21)

- **`agentSignal` switch** (new "Model Signal" settings group, 8 locales, default
  `tool-only`):
  - `off`: no model-facing tools, no injected messages.
  - `tool-only`: one read-only tool `context_gauge` returning health, the shared
    context-pressure projection, cumulative session cache hit, and the recent
    output-vs-baseline trend (later milestones add `context_handoff` and
    `context_memory` in the same non-`off` modes).
  - `event-opt-in`: the same tools plus one `agent/pre-step` message appended to
    `decision.messages` only for main sessions with `step > 1`, when text-bearing output
    is shrinking and pressure is at least 60%; cooldown is 8 session `seq` steps.
    Tool-only steps and interrupted assistant messages do not count toward the trend. The
    hint says "consider summarizing progress or wrapping up soon".
  - The host listens to `loader/volatile-update` and registers/disposes the tool
    immediately when the mode changes; both the mode listener and the pre-step listener
    are owned by the injected scope's effect so a service reload cannot duplicate hints.
    The tool is available to all agents; event hints are skipped in `subagent`-origin
    sessions. The tool list is part of the cached prefix, so switching modes changes that
    prefix once; a new session is recommended after switching.
  - Readings come from `assistant/message` usage via `session.snapshotEvents()`
    (incremental scan, last 32 outputs), the `contextPressure` and `contextTimeline`
    projections through the shared `occupancyOf` helper (the same occupancy formula and
    rounding as the Context panel), and cumulative session cache totals
    (`cacheRead / (input + cacheRead + cacheWrite)`); the tool labels the latter "session
    cache hit".
  - Event-mode hints are returned as admitted pre-step messages (`decision.messages`), so
    the agent loop places them at the tail; the system prompt and history are never
    rewritten.
- **Human-facing health light**:
  - Shared pure helpers `src/shared/gauge.ts::computeGaugeHealth` and `occupancyOf`; the
    same `HealthRow` component (`src/client/components/healthRow.tsx`) is rendered in the
    compact Context panel, the full Context tab's Current Context card (via
    `CurrentComposition`), and the `/context` modal, fed by `contextHealthOf` over the last
    21 requests.
  - Levels: watch at 60%+ pressure ("Context high"), handoff at 80%+ pressure or shrink
    at 60%+ pressure ("Consider handoff"). Output shrink = last 2 outputs at most 50% of
    the median of up to 8 prior outputs (baseline >= 60 tokens), counted only at 60%+
    pressure. The host feed counts only text-bearing assistant steps; the panel feed uses
    the recent `RequestRecord.output` values as-is, so panel shrink flags are gated only
    by pressure.
  - Rendered as healthy (green), context high (yellow + "Record a checkpoint"), or
    consider handoff (red + "Record a checkpoint"); unknown data hides the light.
  - Offline replay of 228 sessions (28,604 assistant steps): the pre-gate raw output-shrink
    flags were 2,573/28,568 (~9%), 83% on steps with no text output. After the 60% pressure
    gate the UI feed flags 85 steps (0.3%; 773 watch, 85 handoff); with the host's
    text-bearing filter, 31 shrink flags and 22 event triggers remain. Thresholds and the
    8-seq cooldown were constants at this point (configurable since 2026-12-22; see below).
- **Handoff suggestions (M2, 2026-12-21)**:
  - Shared `src/shared/handoffSuggestion.ts` models the suggestion lifecycle:
    watch/handoff health activates a suggestion, an active suggestion follows the health
    level without refreshing its seq, healthy/unknown clears it, and a dismissed or
    cooldown memory suppresses new suggestions until `seq - lastSeq >= cooldown`
    (8 by default via `HANDOFF_SUGGESTION_COOLDOWN_SEQS`, configurable via
    `gaugeSuggestionCooldownSeqs`). The host reading is the same text-filtered
    `gaugeReadingOf` output used by `context_gauge`, so tool-only and interrupted steps
    do not count toward output shrink.
  - Host `POST /api/dsh-context/handoff` gains `suggestion` and `dismiss` actions. They
    read the live session from the `sessions` service, skip `subagent`-origin sessions,
    read pressure through `tokenMeter` and `ctx.sessionProjections`, and keep per-session
    memory in a 64-entry map. Missing, broken, or seq-less sources return an unavailable
    value instead of an error. Dismiss is idempotent: it only starts a cooldown from an
    active memory, so repeated dismissals and multiple surfaces do not extend it.
    Confirming a handoff records the same cooldown on the host for that session. At this
    milestone the memory was process-local and started fresh after a plugin reload
    (persisted since 2026-12-23; see below).
  - Client `HandoffEntry` takes optional `health` and `seq` props. When `health` is
    supplied it queries the host suggestion on every session/health-level/seq change
    (the host reading decides whether a suggestion shows; the client health level is not
    a gate). An active suggestion renders as a non-blocking strip below the health row
    with wording for pressure, shrink, and handoff, plus a Dismiss action. Dismiss is
    optimistic and silent on failure, and a suggestion query for the same session waits
    for an in-flight dismiss so an older request cannot resurrect an ignored suggestion.
    Suggestion results carry their session id, so switching sessions hides the previous
    suggestion immediately and switching away clears it, and stale responses or failures
    are dropped. Confirming a handoff hides the strip and invalidates in-flight queries;
    the host has already recorded the cooldown. The compact panel, full
    Context tab, and `/context` modal pass the health level and latest seq; 8 locales
    cover the new strings. The strip wraps under the health row at narrow widths.
  - Known limitation: the health light itself still renders the panel-derived
    `contextHealthOf` reading (M1 behavior), while suggestion activation uses the
    text-filtered host gauge. When the two readings disagree, the suggestion strip
    follows the host reading; the light color is not changed by this milestone.
  - Tests: `tests/shared/handoffSuggestion.spec.ts` plus additions in
    `tests/host/handoff.spec.ts`, `tests/client/handoff.spec.ts`, and
    `tests/client/components/handoff.spec.ts`.
  - Not included yet: model-facing handoff wording (the `[gauge]` hint stays neutral),
    persistence of suggestion memory across plugin reloads (added 2026-12-23), and
    compaction / goal / todo triggers.
- **Read-only `context_handoff` tool (M1 wrap-up, 2026-12-22)**:
  - `src/host/handoffTool.ts` registers a read-only model tool, `context_handoff`,
    alongside `context_gauge` whenever `agentSignal` is not `off`; it
    is disposed with the gauge tool when the mode switches to `off`.
  - The tool resolves the workspace from `session.header.cwd`, reuses `readHandoffFile`
    (regular-file and symlink checks), and returns the front-matter status,
    `handoff_id`, content hash, stale flag, and clipped `title`, `goal`, `state`, and
    `next action` lines. Invalid handoffs return their first three issues and any
    front-matter handoff id; missing files return the path; lookup, read, and format
    failures return `{ ok: false }` text. Nothing is written.
  - Session staleness: the first existing `HANDOFF.md` hash per session is kept in a
    64-entry bounded map inside the tool instance; later hash changes (or a removed
    file) return `stale: true` plus a note to start a new session, and restoring the
    original content clears it. The baseline is recorded on the first tool call, not at
    session start, and resets when the tool is re-registered (mode off/on, plugin
    reload).
  - Tests: `tests/host/handoffTool.spec.ts`; `tests/host/agentSignal.spec.ts` covers
    both tools, per-tool registration failures, reloads, and disposal.
- **Manual HANDOFF flow (M1, 2026-12-21)**:
  - Shared protocol `src/shared/handoff.ts`: front matter and nine English sections
    (`Goal`, `State`, `Done`, `Verified`, `Decisions`, `Blockers & Assumptions`,
    `Next action (single)`, `Do not`, `Pointers`); at most 30 non-empty body lines and
    8 KB; evidence pointers on Done items; one concrete next action; TODO placeholders,
    vague next actions, and secret patterns are rejected.
  - Host `src/host/handoff.ts`: `POST /api/dsh-context/handoff` with `status`, `draft`,
    and `confirm`. `draft` builds a deterministic skeleton from the observed session
    (id, seq, title, last user request, workspace, git state). `confirm` completes and
    validates the edited markdown, archives the old `HANDOFF.md` under
    `.dsh/handoff/archive/`, atomically replaces `<workspace>/HANDOFF.md`, enforces the
    base-hash conflict check, serializes writes per workspace, and rejects symlink or
    escaped paths. It returns the handoff id/hash and the visible new-session start
    message.
  - Client `src/client/components/handoffEntry.tsx` + `src/client/handoff.ts`: a
    "Record checkpoint" button in the compact Context panel, the full Context tab's
    Current Context card, and the `/context` modal; an editable draft modal with
    regenerate/cancel/confirm, validation and conflict errors, and a copyable
    new-session message after success; 8 locales.
  - Limits: automatic new-session creation, `MEMORY.md`, RAGFlow, 10-session offline
    replay, and session-start hash recording are still pending. `status.stale` compares
    only a caller-supplied expected hash; drafts report `stale: false`.
- **Review fixes**: listener cleanup on injected-service reloads, pre-step messages via
  `decision.messages`, pressure/occupancy aligned with the Context panel, `snapshotEvents`
  instead of the deprecated `eventAt`, subagent and interrupted-step filtering, neutral
  model-facing wording, and per-language settings copy that says changes apply immediately.
- **Live check (2026-12-21)**: installed into the desktop profile from a local `link:`
  through the plugin manager. The bundle applied (`application: applied`, enabled), and a
  real `context_gauge` call returned `healthy`, `45.5%` pressure, `99%` session cache hit,
  and `417, 262` recent outputs vs a `1905` baseline. The host log reported
  `Plugin enable dsh-context: applied` and completed projection backfill for 279 sessions.
  The user's screenshot confirmed the full Context dashboard and the compact Context
  card's green health light render. The same row is now also rendered by
  `CurrentComposition` (full Context tab and `/context` modal); mode switching and
  event-mode triggers still need a real-session check.
  The renderer log had repeated React #185 subscriber errors since long before this
  install, so they are not specific to this fork.
- **Live addendum (2026-12-21/22)**: the user confirmed the first live handoff drill: a
  yellow health light and the suggestion strip at 68.2% pressure
  ("Context is at 68%. Consider recording a checkpoint." with Dismiss) led to recording
  `HANDOFF.md` and starting the current session from it. After the plugin was reloaded
  on 2026-12-22, `context_gauge` returned `healthy` at 37.4% pressure with 98% session
  cache hit; mode switching and the `event-opt-in` trigger still need a live check, and
  `context_handoff` has unit coverage only so far.
- **Tests**: `tests/shared/gauge.spec.ts`, `tests/host/agentSignal.spec.ts`,
  `tests/shared/handoff.spec.ts`, `tests/host/handoff.spec.ts`,
  `tests/client/handoff.spec.ts`, `tests/client/components/handoff.spec.ts`, plus updates
  to config, settings, and context panel specs. Compatibility notes for these additions
  are in `docs/compatibility.md`.
- **Not included yet**: auto new-session creation, RAGFlow adapter, compaction / goal /
  todo triggers, session-start handoff/MEMORY hash recording (both tools record
  baselines on their first call), an in-plugin `MEMORY.md` editor, and live
  mode-switching / event-trigger checks.
- **10-session replay of handoff suggestions (M2 wrap-up, 2026-12-22)**:
  - Method: replayed 10 main sessions from the local v4 session store (41,677 events,
    5,138 assistant steps, 1,551 text-bearing steps, 897 user messages). `pressurePct`
    was rebuilt from provider usage and the fork's `contextTimeline` fold; every seq was
    evaluated through `computeGaugeHealth`, `handoffSuggestionStateOf` and
    `dismissHandoffSuggestion`. Two counterfactuals were recorded per session: no user
    action, and dismiss-on-show. Subagent sessions were excluded.
  - Sample: eight sessions whose provider prompt reached 60%+ (max 60.4–70.7%, five with
    compaction) plus two controls (53.6% over 240 steps; 36.1% over 843 steps with two
    compactions).
  - Results: suggestions activated in all eight 60%+ sessions and neither control (12
    natural activations, 20 natural state transitions); all six sessions that reached
    handoff did so through shrink at 60.0–68.7%, while the 80% pressure threshold was
    never reached. Dismiss-on-show produced 724 shows and 5,025 cooldown-suppressed
    seqs; seven sessions re-showed after a minimum gap of exactly 8 seq (115–161 shows in
    the four longest sessions). Replaying only at assistant steps still produced 544
    shows.
  - Manual review: of the eight first triggers, four were mid-task (15–101 user
    messages still followed), three were late (3–5 followed), and one
    (`session-79c1569e`, 60.1% at turn 38/38) arrived after the user's last message with
    only 27 watch seqs left (four dismiss shows). `session-eafd4356` showed a 7-seq
    re-show gap when pressure dipped to 59.9% (healthy cleared the suggestion memory)
    and returned to 60.0% one event later.
  - Limit: pressure is rebuilt from provider usage plus the fork fold, not from the
    persisted DSH projection cache; suggestions were queried after every seq without UI
    batching; handoff writes and `context_handoff` staleness were not exercised.
- **Configurable gauge thresholds and cooldowns (M2 wrap-up, 2026-12-22)**:
  - New volatile plugin config fields with defaults: `gaugeWatchTokens` (1–9,999,999,
    default 400,000), `gaugeHandoffTokens` (2–10,000,000, default 650,000),
    `gaugeSuggestionCooldownSeqs` (0–10000, default 8), and `gaugeEventCooldownSeqs`
    (0–10000, default 8).
    `src/shared/gaugeConfig.ts` reads plain or volatile refs, rounds and clamps values,
    and keeps the handoff threshold at least one point above watch; `gaugeThresholdsOf`
    maps them onto `GaugeThresholds` (the shrink ratio, minimum baseline, streak, and
    baseline window stay constants).
  - Host: `gaugeReadingOf`/`gaugeReadingText`, the `context_gauge` tool, the
    `event-opt-in` pre-step hint, and the handoff suggestion route read the config on
    every call, so changes apply live; the suggestion cooldown uses
    `gaugeSuggestionCooldownSeqs` and the event hint uses `gaugeEventCooldownSeqs`. The
    configured watch token count is also the floor for output-shrink detection and the
    level-based `event-opt-in` hint; the earlier percent fields
    (`gaugeWatchPressure`/`gaugeHandoffPressure`) were replaced on 2026-12-23.
  - Client: the settings card has a "Thresholds & cooldown" group with four number rows
    (8 locales); a number input commits clamped integers on blur/Enter or unmount. The
    compact panel, full Context tab, and `/context` modal subscribe to the settings store
    via `useGaugeThresholds` and pass the live thresholds to `contextHealthOf`.
  - Ranges (`GAUGE_CONFIG_LIMITS`) are shared by the config schema, normalization,
    settings parsing, and number rows.
  - The gauge config fields are `.loose()` like the other volatile preferences, so the
    volatile ref objects the loader passes at runtime pass Config resolution at load;
    runtime readers still clamp the raw values.
  - Tests: new `tests/shared/gaugeConfig.spec.ts` and
    `tests/client/contextHealth.spec.ts`, plus config, agentSignal, handoff route,
    settings, and settings-card updates.
- **Workspace `MEMORY.md` support (M2 wrap-up, 2026-12-23)**:
  - `src/shared/memory.ts` validates the user-maintained `<workspace>/MEMORY.md` index:
    non-empty, at most 200 lines and 32 KiB, no secrets (the handoff secret scan), and
    extracts sorted `MEMORY.<topic>.md` references. Topic files are not loaded
    automatically; the model reads them with its normal file tools when needed.
  - New read-only tool `context_memory` (`src/host/memoryTool.ts`) is registered with
    `context_gauge` and `context_handoff` in every non-`off` mode (same injected tools
    scope, which requires `tools`, `sessions`, and `tokenMeter` like the other two). It
    resolves the workspace from `session.header.cwd`, rejects symlinks/non-files, returns
    the path, hash, line/byte counts, topics, and the memory text (clipped at 8000
    characters), or the validation issues for an invalid file.
  - Once a session successfully reads `MEMORY.md`, its hash is kept in a 64-entry map per
    tool instance; later edits or removal return `stale: true` with a new-session note and
    do not reload the changed text. Restoring the original hash reads normally again. An
    invalid first read records no baseline, so fixing the file before the first valid read
    still works. The baseline is recorded on the first valid tool call rather than at
    session start and resets when the tool is re-registered.
  - The handoff `confirm` new-session message adds a `Long-term memory: <path>` line when
    a readable `MEMORY.md` exists; missing or unreadable memory is ignored without
    failing the confirm.
  - Not included: an in-plugin `MEMORY.md` editor/draft/confirm flow (the file stays
    user-maintained), automatic writes, automatic topic loading, and RAGFlow.
- **Persisted handoff suggestion memory (M2 wrap-up, 2026-12-23)**:
  - `src/host/suggestionStore.ts` persists the bounded (64-session) suggestion memory map
    as versioned JSON under `<DSH_HOME or ~/.dsh>/storages/dsh-context/handoff-suggestions.json`
    with an atomic tmp+rename save; loaded entries are validated, deduped, and capped to
    the last 64; missing/corrupt files and load/save failures are ignored.
  - `watchHandoffRoute` accepts `suggestionMemoryStore` (the plugin passes the disk store
    from `index.ts`; tests inject fakes). Memory loads on route setup and is saved only
    when an entry actually changes (activation, level change, dismiss, confirm cooldown,
    recovery clear), so suggestion polling does not churn the file.
  - Plugin reloads / DSH restarts keep the dismiss/cooldown state across sessions.
  - Tests: new `tests/shared/memory.spec.ts`, `tests/host/memoryTool.spec.ts`, and
    `tests/host/suggestionStore.spec.ts`; `tests/host/handoff.spec.ts`,
    `tests/host/agentSignal.spec.ts`, and `tests/shared/handoff.spec.ts` extended.

- **Token thresholds, level-based hints, and the model draft tool (2026-12-23)**
  - The gauge thresholds now count occupied context tokens instead of a percentage of
    the context window: `gaugeWatchTokens` (default 400,000) and `gaugeHandoffTokens`
    (default 650,000), with handoff kept at least one token above watch. Unknown config
    keys merge through, so old percent values are ignored after the rename.
  - `GaugeHealth` carries the occupied `tokens` alongside `pressurePct`; the level is
    decided by tokens (watch at `watchTokens`, handoff at `handoffTokens` or a text-output
    shrink once at `watchTokens`); a zero-token reading with no pressure percentage and no
    outputs stays `unknown`.
  - `shouldInjectGauge` now fires at watch or handoff level rather than shrink only. The
    hint names the next step: at watch, `record a handoff draft with
    context_handoff_draft before continuing`; at handoff, `... then suggest starting a
    new session`. The cooldown (`gaugeEventCooldownSeqs`) and the main-session /
    `step > 1` gates are unchanged. `gaugeReadingText` shows
    `pressure: <tokens> tokens (<pct>%)` and appends the hint when the level is watch or
    handoff.
  - New model-facing tool `context_handoff_draft` (`src/host/handoffDraftTool.ts`) is
    registered with the other tools in every non-`off` mode. It validates the full
    markdown with `parseHandoff`, writes `<workspace>/HANDOFF.draft.md` atomically, and
    never touches `HANDOFF.md`; invalid drafts return the issues without writing, and
    write failures return an error text.
  - The handoff route's `draft` action returns a valid `HANDOFF.draft.md` when present
    and otherwise falls back to the generated draft; `baseHash` still refers to the
    current `HANDOFF.md`, so confirming the draft works as before.
  - Client: `contextHealthOf` takes tokens and the percentage; the settings store and
    rows rename to `gaugeWatchTokens`/`gaugeHandoffTokens`, and all 8 locale labels and
    hints describe token thresholds and the draft tool.
  - Tests: new `tests/host/handoffDraftTool.spec.ts`; updated gauge, gaugeConfig,
    agentSignal, handoff, handoffSuggestions, backfill-sliced, dna, settingsCard,
    contextHealth, useGaugeThresholds, handoffSuggestion, contextPanel, handoff UI, and
    overviewCard specs. A targeted coverage run over the 21 affected/stub specs passed
    407 tests (5 skipped) with every changed source file at 100%.
  - Live: on 2026-12-23 the `event-opt-in` tail hint fired twice in a real session
    (`context-gauge` messages at seq 3813 and 3822, 66% pressure, cooldown honoured), and
    the model read them. The token-threshold trigger and the draft tool are not
    live-verified yet.

## Local verification notes (2026-12-21)

- Node 24.22.3, pnpm 11.28.5; `bun` is not installed on this machine.
- pnpm's `devEngines.runtime` tries to download Bun during install and fails here with a
  TLS certificate error. For local verification only, `devEngines` was temporarily removed,
  dependencies were installed with `pnpm install --no-frozen-lockfile --ignore-scripts`,
  and `package.json` / `pnpm-lock.yaml` were restored afterwards.
- `pnpm run build` succeeds with tsdown (`lib/index.js`, `lib/client.js`).
- Full vitest suite: 154 files, 3527 passed, 140 skipped. Full coverage: 275 files at
  100% per file (statements, branches, functions, lines).
- Bun 1.5.0 was fetched into `.tmp` only for verification and added to PATH:
  `bun lint`, `bun check --no-script -p tsconfig.tests.json --incremental`, and the
  composite `pnpm run check --full` (lint + typecheck + coverage) pass. Local `tsc`
  passes for both the source and test configs.

## Status

- [x] fork imported, dependencies installed for local verification
- [x] build, lint, typecheck, and full tests pass; coverage is 100% per file
- [x] `agentSignal` config + settings UI
- [x] health light / output-shrink signal (compact card, full Context tab, /context modal)
- [x] manual HANDOFF flow (M1): record button, editable draft/confirm, atomic HANDOFF.md
  write + archive, first-session message copy
- [x] HANDOFF M2 suggestions: health-light / output-shrink triggers, 8-seq cooldown,
  dismiss, and live-session text-filtered readings
- [x] read-only `context_handoff` tool (M1 wrap-up): HANDOFF status, summary, stale
  note, and session baseline map
- [x] HANDOFF M2 wrap-up: 10-session offline replay of handoff suggestions (2026-12-22)
- [x] HANDOFF M2 wrap-up: configurable gauge thresholds and suggestion/event cooldowns
  (2026-12-22)
- [x] HANDOFF M2 wrap-up: workspace MEMORY.md support via read-only `context_memory` tool
  (2026-12-23)
- [x] HANDOFF M2 wrap-up: persisted handoff suggestion memory across reloads (2026-12-23)
- [ ] HANDOFF M1/M2 wrap-up: auto new session, session-start handoff hash recording,
  and live mode-switching / event-trigger verification
- [ ] RAGFlow adapter
