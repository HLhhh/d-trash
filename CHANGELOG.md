# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

[简体中文](./CHANGELOG_zh.md)

## [Unreleased]

### Fixed

- Distillation now saves completed source-session answers despite DSH runtime context injection, and excludes injected context from LLM transcripts. Real user/IM input and legacy messages still trigger concurrency checks; model/tool failure and fallback rules are unchanged. Synthetic timing/source regressions plus isolated build/full-suite/discovery/Electron checks cover the fix, and a 2026-12-06 desktop GUI run with the default model saved `Mode: session` Markdown before moving the session.

- LLM distillation now requests shorter summaries within explicit output budgets: chunk notes use at most 6 points/400 characters and single/merged summaries 800 characters, with increased token headroom. Budget consistency and defensive output-limit regressions plus isolated Electron E2E cover the change. Truncated notes still fail without partial files, and best-effort moves remain unchanged; live-model quality/cost acceptance remains separate.

- Distill and move to trash now attempts the move even when distillation fails, showing the failure stage/reason without inventing a file; move retries do not repeat distillation. Large LLM transcripts use bounded chunk extraction followed by a final summary, with chunk ranges/truncation in artifacts and receipts. Isolated regressions and installed-Electron E2E cover success-before-move and chunk-failure direct moves; real profile/session writes and live-model/GUI acceptance remain outside this delivery.

- Distillation now automatically uses a read-only LLM summary for busy sessions or concurrent/interrupted distillation turns. It excludes plugin prompts and contaminated turn content, labels artifacts/receipts/audits as LLM, and reports each Turn [phase] prefix once. Empty, reasoning-only, tool, no-reusable-content and model failures still stop without fallback. Synthetic regressions and installed-Electron checks cover busy/continuous-input success and prompt exclusion; no real profile or session writes, GUI/live-model acceptance remains separate.

- Distillation now falls back to a safe directory beside the stat-derived DSH home when its configured/default output is unusable, and the artifact list finds it after reload. Busy/concurrent turns use the read-only LLM fallback described above; only foreign input in the current turn contaminates the session answer. A/B regressions and the new macOS `npm run test:real` exercise an isolated installed-Electron profile, real Connection/Gateway/Typert/ClientModules, best-effort failure moves, persistent Markdown and native rename into temporary Trash. No real profile/session/Trash writes; real-model mode is opt-in and GUI/live-Agent/Windows acceptance remains separate.

### Changed

- Trash, restore, system-trash moves and distillation retain their behavior while all core code adopts explicit Java-style TypeScript types, access control, null checks and named helpers. Public contracts, error messages and asynchronous ordering stay unchanged; build, all 103 distillation groups/full regressions, isolated discovery/Electron E2E and pack checks validate the change without real profile/session writes.

- Trash, restore, system-trash moves and distillation keep their existing behavior and public entry points after an internal core/adapters split. The Host now delegates through typed ports; build/pack paths and regression fixtures follow the new layout. All 103 distillation groups, the full suite, installed rc.5 discovery and 10 isolated Electron E2E checks pass; no real profile/session writes, version/schema/locale unchanged. Windows-native, GUI and live-model acceptance remain separate.

- Users can now find the reviewed requirement-to-implementation changes and reasons in PLAN, with aligned bilingual usage docs: pre-move choices, source-session Q&A or automatic read-only LLM fallback, no agent selector or compaction call, copyable IDs, and Windows system-trash refusal. Dedicated skill/requirement outputs and real-model cost/quality acceptance remain outside the current delivery; this documentation-only review is checked with build/test.

- Distillation now closes the chooser immediately and continues in the background, with per-session progress, readable failures, retry/direct-move actions and duplicate protection. Audit failures retain specific stage and cause messages while normalizing echoed body text; the Trash panel scans real Markdown artifacts across validated directories, showing copyable paths, time, source mode and statistics after reload. Synthetic regressions cover turn failures without body leakage, concurrent UI operations and persisted artifact discovery; real-model/GUI and Windows-native acceptance remain pending.

- Distill before moving now adds a question and answer in the source session and saves only that identified turn after completion; late/invalid answers and file failures never trigger a move. Agent-resolution failure or the busy/concurrent conditions above use the LLM fallback, whose seeded-transcript inherited-count bug was diagnosed on a read-only copy of 16baf84c and fixed. Source modes, failure feedback, documentation and isolated regressions are updated; no profile or real-session writes, real-model/GUI acceptance pending, version remains 0.3.2.

## [0.3.2] - 2026-12-02

Distillation gains a bounded LLM fallback when no compaction provider is loaded, and a plan-to-code-to-assertion audit closes ten assertion gaps, fixes a real audit-log privacy leak and adds mutation checks. The three remaining gaps are Windows-native, real-model end-to-end and GUI acceptance.

### Fixed

- Distill before moving now works without a loaded compaction service by summarizing a filtered, bounded user/assistant transcript with the default DSH LLM model. Official compaction remains preferred; source mode and compression counts are visible in Markdown and file receipts. Empty input, failed/incomplete output and no reusable content stop without moving or inventing files. Synthetic failure/compression regressions and installed rc.5 discovery with a read-only desktop-profile probe use LLM substitutes; real-model and GUI acceptance remain pending.

- Trash lifecycle and retry guarantees now have a plan-to-code-to-assertion audit in TESTPLAN.md, with isolated mutation checks and regressions for stale reads, row cleanup, native handle closure, legacy receipts and distillation failures. Distillation failures keep provider error details in the Client instead of writing potential transcript or credentials to audit logs. Current protocol/version wording is corrected; real-model, GUI and Windows native acceptance remain separate.

## [0.3.1] - 2026-12-01

macOS can move sessions to Trash on systems where ~/.Trash is writable but not readable, and distillation was rebuilt: it is now offered before a session moves to Trash and uses DSH context compaction instead of a separate agent run.

### Fixed

- macOS Move to system trash and Empty Trash now work when `.Trash` is writable but directory open is denied. The preferred dirfd move remains; permission/capability open failures use synchronous path/identity checks followed by atomic exclusive rename, without an await gap or copy/delete fallback. This fallback cannot prevent another process replacing the parent and does not provide dirfd-level protection. Synthetic-home regressions cover injected EPERM, complete payloads, replacement refusal, both exclusive-rename branches and retries; real Trash GUI acceptance remains pending.

### Changed

- Move to Trash now asks whether to distill the session core first using DSH context compaction, saving Markdown before moving. Direct move skips compaction; failures explicitly allow retry or a separate direct-move choice, without silently moving or inventing output. Saved file paths remain available in the panel until reload. The old panel button, agent selector and transcript-prompt path are removed. Bilingual synthetic regressions cover cancellation, failures, file writes, concurrency and session-state preservation; installed rc.5 discovery verifies the contract, while real-model and GUI acceptance remain pending.

## [0.3.0] - 2026-12-01

Windows native moves stay disabled until a proven recycle-only contract exists; macOS moves sessions to its Trash. Trash rows show a copyable session ID, and any row can be distilled into Markdown with an agent preset chosen per run.

### Fixed

- Windows Move to system trash and Empty Trash now refuse native moves without changing session payloads, even when read-only bin preflight succeeds. The former Shell deletion path is removed: official `FOFX_RECYCLEONDELETE` documentation does not establish source preservation when recycling is unavailable. Path/volume/bin gates, correct ABI and retry receipts remain; seam regressions cover HRESULT success ranges, refusal, retries, batch failures and no removal notifications. Windows native refusal acceptance remains pending; no COM deletion is implemented.
- macOS moves now bind the destination to an opened, identity-checked Trash directory and use exclusive `renameatx_np` relative to its handle. Synthetic-home native regressions replace the parent with a symlink or new directory and verify the payload reaches only the held directory. A concurrently renamed original directory may be outside the current system Trash UI.
- Distillation rechecks the nearest existing output parent after the agent returns and before creating directories, then checks the final directory. Replacing that parent with a protected-home symlink during the agent wait is refused before adding entries there; regressions compare all home entries and source hashes. Rejected directories are not guessed at or deleted; checks are not an atomic filesystem transaction.

### Added

- Trash rows now show a compact monospace session ID with the full ID on hover and one-click copying. Clipboard failures show a readable reason and select the full ID in a read-only field for manual copying. English/Chinese feedback, full IDs (including `im-link:` IDs), fallback, timed confirmation and unmount cleanup are covered by Client regressions; Host APIs and deletion behavior are unchanged.

- Trash rows now offer per-run agent selection to distill a read-only conversation into Markdown, with inline progress, retry and a selectable file path. The output directory is configurable (default: source cwd/d-trash-distill); unavailable execution services offer an explicitly labelled manual prompt export. Isolated rc.5 probes and bilingual regressions cover source-state preservation, source-lock coexistence, concurrency and cancellation; real model/preset and GUI acceptance remain pending.

### Changed

- Sessions can now be moved to macOS Trash, including Empty Trash, for system-level recovery; Windows native moves are disabled pending a proven recycle-only contract. Same-volume native moves retain safety gates, retryable source-only intents and legacy staging recovery; unsupported platforms and cross-volume moves are refused without a copy/delete fallback. macOS uses no Finder automation and does not guarantee Put Back metadata. English/Chinese UI and docs are aligned; isolated regression coverage includes failures, crashes, busy queues, legacy receipts and batch summaries. Real macOS Trash GUI and Windows native refusal acceptance remain pending.

- Documentation: the earlier phase 4 Windows GUI delete flow is recorded as maintainer-verified on 2026-11-25 (install, sidebar entry, Move to Trash, Restore, Delete forever and Empty Trash on native Windows). The six Windows-only native regression cases and the rc.2 Desktop GUI remain unrun; the compatibility tables, plan and project notes state that boundary.

- The changelog is now bilingual: `CHANGELOG.md` (English) and `CHANGELOG_zh.md` (简体中文) are maintained as one record with matching structure and order. Every change must add an `[Unreleased]` entry to both files; the release checklist (version bump, tag, GitHub Release) is recorded in `AGENTS.md`.

## [0.2.0] - 2026-11-25

Windows support, deferred deletion for sessions DSH keeps loaded, audit-log
rotation, a Client cleanup notification so deleted conversations stop
reappearing under Ungrouped, and DSH 0.2.2-rc.2 compatibility.

### Fixed

- Successful physical deletion and ghost cleanup now best-effort emit the public `api-session/removed(sessionId)` event after marker removal, clearing stale Client catalog rows that could reappear under Ungrouped. Failed/deferred deletion and staging-only recovery never notify; listener exceptions record `removed/warning` without changing successful results or Empty Trash counts. Added 14 synthetic-home boundary regressions and installed rc.5 Host Gateway → Client event pump/catalog → Workspace tree reproductions (row present before delivery, absent afterward; failure/queue retain it). Notifications remain non-replayed best effort; no core/profile changes or real-session acceptance.
- Busy session write leases carry the stable `[D_TRASH_SESSION_LOCK_BUSY] ` prefix in underlying lock errors. The deferred-deletion workflow below supersedes the earlier manual restart/retry advice and counting busy sessions as failures. Audit unlock reporting explicitly requires an acquired, successfully released lease; real-lease/audit and exact-prefix Client regressions verify this boundary.
- Delete/empty now cleans ghost records re-created from stale Client lists when the first persistence `stat` explicitly returns `undefined` and marker/archive gates pass. Cleanup skips log deletion, records `logs-absent`, detaches current owners, unarchives, removes the marker, and attempts projection cleanup using a validated home. Thrown stat errors (including I/O failures), unreliable snapshots, and missing locations during later locked rechecks still refuse cleanup. Existing purge receipt validation/recovery is preserved. Added isolated ghost, refusal, interleaving, and recovery regressions for Node and installed Electron discovery.

### Added

- Deferred deletion for lock-busy sessions: private marker `deferredAt`, stable `[D_TRASH_DEFERRED] ` queue acknowledgements, bilingual pending/status UI, and Restore cancellation that keeps ordinary Trash state. Background Host startup maintenance retries through the existing purge gates and write leases; still-busy sessions remain queued, readiness failures retry with backoff, and purge receipts remain separate. Audit adds `deferred` and `startup`; Empty Trash distinguishes deleted, failed, and queued counts. Synthetic-home and Client regressions cover restart, cancellation, readiness, failures, receipts, and summaries.
- Size-based audit rotation with fixed 4 MiB / three-archive retention, rotation records, safe file validation, and best-effort logger fallback. Added threshold, eviction, exact-line retention, failure/retry, concurrent rotation, and late old-handle regressions.
- Windows write exclusion compatible with JSONL's named kernel semaphore via Koffi 3.1.1, without requiring `session.lock`.
- Bounded Windows sharing-violation retries with identity/archive checks and durable retry receipts; explicit platform test skips and cross-platform discovery launcher.
- Packed rc.2/rc.5 API and isolated build/test compatibility matrix, official-lease interoperability probes, and Windows self-check instructions.

### Changed

- DSH peer lower bound is now `^0.2.2-rc.2`; development versions remain pinned to rc.5. No rc.2 Desktop GUI or native Windows acceptance is claimed.
- Location and audit logging no longer depend on a lock file; POSIX deletion still requires the existing official flock inode. Windows never loads that addon.

## [0.1.0] - 2026-11-22

### Added

- Host-owned Trash markers, native archive integration, restore, reconciliation, and serialized operations (phase 1).
- Session context-menu and hover actions, generated Typert Remote integration, and English/Chinese UI (phase 2).
- A global sidebar/panel entry, current workspace labels, shared Client state, refresh, and inline deletion confirmation (phase 3).
- Permanent local JSONL session log deletion and Empty Trash with official flock, validated same-device rename staging, durable receipts, crash recovery, and retryable partial failures (phase 4).
- Best-effort persistent JSONL audit logs with operation stages and failure reasons.
- Isolated Host/Client, filesystem, recovery, audit-log, and installed-runtime discovery regressions.
- MIT license, bilingual installation and usage documentation, public repository metadata, and built `dist/` artifacts for git/directory distribution.

### Changed

- Replaced the local placeholder package identity with `d-trash`; Client registration and test fixtures derive the package identity from the manifest or generated contribution.
- Declared caret peer ranges while keeping development dependency versions pinned; DSH 0.2.2-rc.5 remains the verified boundary.

The 0.1.0 entry records delivered functionality and repository preparation. 0.2.0 is the first tagged public release; npm publication is a separate step.
