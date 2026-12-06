# d-trash

[简体中文](./README_zh.md) · [Technical details](./docs/DETAIL.md) · [Changelog](./CHANGELOG.md) · [Releases](https://github.com/HLhhh/d-trash/releases)

GitHub primary repository · [Gitee mirror](https://gitee.com/huang-lin-java/d-trash)

A session recycle bin for DeepSeek Harness (DSH), with restore and moving local session logs to system trash.

Windows supports ordinary Move to Trash, Restore and Distill; native Move to system trash and Empty Trash currently refuse safely. See [platform details](./docs/DETAIL.md#p52-manual-acceptance).

## Why

Long session histories make the sidebar hard to navigate. Native archiving hides sessions but does not provide a separate recycle bin. `d-trash` adds a place to review those sessions, restore them, or move their local logs to system trash.

## Features

- **Move to Trash** from a session's context menu or hover action; keep its logs and workspace membership.
- **Restore** a session by unarchiving it and keeping its current workspace position.
- **Move to system trash** after confirmation; move the whole local session log directory to macOS Trash, then clean necessary registry records. Windows native moves currently refuse safely and retain the source and retry receipt.
- **Queue busy sessions** for automatic system-trash move retries after restarting DSH; Restore cancels the queue.
- **Empty Trash** across workspaces, with separate moved, queued, and failed counts.
- **Distill before moving**: choose **Distill and move to trash / Move directly / Cancel**. Distillation prefers a question and answer in the source session; agent-resolution failure or identified busy/concurrent/interrupted turns automatically use a filtered, read-only summary with the default DSH model. A successful distillation saves Markdown before moving; a failed distillation still moves directly and shows its stage/reason. There is no agent selector.
- **Audit operations** in a local JSONL log, with stages and failure reasons.

The global panel lists sessions newest first, with titles, current workspaces, and English/Chinese UI text. Each row shows a compact session ID, exposes the full ID on hover, and copies the full ID; clipboard failures offer a selected read-only field for manual copying.

## Installation

Supports DSH **0.2.2-rc.2 and rc.5** and Node **`^22.19.0 || >=24.0.0`**. The repository includes built `dist/` files.

For a local checkout:

```sh
git clone https://github.com/HLhhh/d-trash.git
cd d-trash
npm install
```

Use the committed `dist/` directly. If you edit the source or need to regenerate it, run `npm install && npm run build` once before installation.

In DSH, open **Plugins → Add plugin** and enter the checkout's absolute directory path (run `pwd` in the checkout to obtain it). Once the GitHub repository is public, you can instead enter the git spec **`github:HLhhh/d-trash`**.

An agent can use **`plugin_manager` → `install_bundle`**, with `target` set to the same absolute directory or git spec. Select the intended profile and follow the manager's activation/restart result. Installation changes that profile for all its sessions.

These instructions do not assume an npm release; do not use a bare `d-trash` registry install until this project's npm ownership and publication are confirmed.

## Usage

| Entry | Action |
| --- | --- |
| Session context menu → Move to Trash | Choose Distill and move to trash, Move directly, or Cancel |
| Session row → hover trash icon | Show the same three choices before moving |
| Left sidebar → Trash | Open the global recycle bin panel |
| Panel row → Copy ID | Copy the full session ID; use manual copying if the clipboard is unavailable |
| Panel → Restore | Return a session to the normal session list |
| Panel → Move to system trash | Confirm moving that session's local logs to system trash |
| Panel → Empty Trash | Confirm moving all Trash sessions to system trash |
| Before moving → Distill and move to trash | Generate through source-session Q&A or the read-only LLM fallback, save Markdown to the validated output directory (see config below), then archive and add the marker |
| Panel → Refresh | Reload the list and workspace projection |
| Panel → Refresh artifacts | Scan saved Markdown independently of trash entries |

Deletion requires inline confirmation; Cancel or Escape dismisses it. A queued session shows “Pending move to system trash (automatically retries after restarting DSH)”. Restore cancels its queue and keeps it archived in Trash with its logs and workspace membership; a later Restore uses the ordinary unarchive behavior. Once moving to system trash has started and a purge receipt exists, Restore is disabled. On macOS, retry Move to system trash to finish cleanup. On Windows, native moves remain disabled and the source/receipt is retained; retrying does not bypass that refusal.

## Distillation

Click **Move to Trash** in the session menu or hover action and choose **Distill and move to trash / Move directly / Cancel**. The dialog explains that distillation **may add a question and answer to the source session**, or automatically use a filtered, read-only LLM summary when the agent is unavailable, busy or receives concurrent input. Escape or clicking outside cancels before execution. Move directly uses the existing archive/marker operation without distillation. The chooser closes immediately when distillation starts. Progress and failures appear in the Trash panel, independently of the session list; other sessions and actions remain usable. Repeated clicks on the same session report that it is already distilling. The panel has a retry action for failed moves, without a new-session distill button or agent selector.

The plugin resolves the session agent and sends a structured distillation request using its own conversation context. It does not call DSH compaction or create a separate preset task. The result is a session-core Markdown summary (task, reusable conclusions with evidence, pitfalls and open questions); dedicated operation-record, skill-draft and new-requirement outputs are not provided, and skills are not installed automatically. It records a unique message ID and event position before sending, waits for that turn to complete, and saves only that turn's assistant text. Busy sessions with active or pending input automatically use the read-only LLM path without sending a question. Foreign input in the distillation turn or an interrupted response also switches to that path, so sessions with continuous external input can still be distilled. Empty, reasoning-only, tool-calling, model-error or no-reusable-content responses fail without switching distillation mode. Distill and move to trash always attempts the move: success saves Markdown first; failure still moves directly and displays “Distillation failed; moved directly to trash” with its stage/reason, without inventing a file.

Agent-resolution failure, busy admission or identified turn concurrency/interruption uses **mode=llm**: a read-only, filtered user/assistant transcript is summarized with the default DSH model, with tools disabled, at most 4000 characters per message and 60000 overall. Oldest messages are omitted with notice. Seeded/forked transcripts preserve the inherited event count. The plugin excludes its own distillation prompts and identified historical distillation turns. After turn concurrency, it reconstructs only the log prefix before sending, excluding the attempted question, contaminated input/answer and late messages. Mixed tool/model failures still prevent fallback; other failures do not switch modes. The main path is **mode=session**, with no invented transcript statistics. Both the file and receipts show the actual source; LLM receipts include filtering counts and chunk statistics. The filtered transcript is split at original message boundaries into at most 8 chunks of 12000 characters including framing. One chunk uses one structured summary; multiple chunks first extract bounded facts, conclusions, pitfalls and open questions with original message numbers, then merge them into structured Markdown. Transcripts and extracted notes are untrusted data, with no tools or instruction execution. Any chunk or final merge failure rejects the entire distillation without saving intermediate notes; the move still proceeds. Files and receipts label chunked summaries and show each chunk’s original message range, character count and truncation/omission status. Older artifacts retain unknown chunk counts.

The LLM output budget is now explicit: chunk extraction has at most 6 points and 400 characters with 2048 tokens; single and merged summaries have at most 800 characters with 4096 tokens. Targets include headings, evidence numbers, punctuation and whitespace in every language. Defensive output caps are 1600/3200 UTF-16 characters, allowing model variation without relaxing those prompt targets. A regression checks actual prompts against actual request caps using 2 tokens per character and a 50% reserve; this is an estimate, not a guarantee for every model.

Even nonempty chunk output ending in `max-tokens` is rejected: missing evidence or qualifications could mislead the final merge. Completed notes are discarded and no partial artifact is saved; the move still proceeds with the failure stage/reason. This can spend time/tokens without producing a summary. Higher token caps may increase cost/latency, and shorter summaries may omit secondary details. Real-model quality/cost acceptance remains separate.

Default output is **`<source session cwd>/d-trash-distill/<date>-<shortid>-distill.md`** (UTC); repeats receive unique filenames and request IDs. Markdown includes source metadata, mode, provider/model, request ID or transcript statistics, and the answer. The **Distillation artifacts** panel section scans real files and shows filenames, selectable full paths, generation time, source mode and available filtering statistics. **Refresh artifacts** scans again, independently of trash entry refresh/empty. Configured output, validated source cwd directories and a persistent directory catalog are combined so different cwd locations remain discoverable after reload. If the later move fails, the file remains; task Retry reuses it and only retries the move. Generation failure still attempts a direct move and keeps a visible failure receipt. A failed move reports a move error; **Retry** repeats only the move, retaining any saved file and distillation error.

| Host config | Default | Meaning |
| --- | --- | --- |
| `distillDir` | `""` | Prefer a valid absolute configured directory; otherwise use `<cwd>/d-trash-distill` when unconfigured. If that choice is unsafe or cwd is missing/invalid, fall back to `<parent-of-stat-derived-home>/d-trash-distill`. Every candidate must be canonical and outside the persistence home; if none works, the error asks you to configure distillDir. The artifact list discovers the fallback after reload too. |

Parents are checked before generation, again before directory creation, and afterward. Exclusive file creation protects prior results; failed partial files are cleaned up best effort. Rejected directories are never guessed at or deleted. These checks are not an atomic filesystem transaction against arbitrary concurrent renames. Five-minute timeout or Host unload stops waiting and discards late results; the plugin does not cancel or destroy the shared agent. **An already sent question and answer can remain or continue even after failure.** Retrying a failed move does not generate another summary or send another question. A fresh distillation request checks all gates and uses a new request ID when idle, or the read-only LLM path when busy. Task progress survives row/panel unmounts within the Client lifetime. Full Client reload does not resume task orchestration: a saved file remains discoverable, but an interrupted Client cannot later auto-move the session. Directory catalog updates are best effort; without a reliable stat-derived home after Host restart, catalog/configured-directory discovery reports a warning rather than guessing a home. No artifacts are deleted by emptying Trash. Audit failures record specific phase and error/cause messages, normalize labelled/structured body echoes, and never serialize arbitrary response fields or stack traces. Review generated content before reuse. Changes in token cost and output quality have not been validated with real models.

Installed rc.5 discovery verifies the public send contract, real Session/Cordis events and JSONL/LLM protocols with synthetic senders/adapters. Isolated regressions cover turn ownership, cancellation, failures, mode, seeded transcripts and direct moves. The real 16baf84c log was only read into a temporary copy to diagnose the inherited-count bug; its hash was unchanged. Real-model quality, live-agent end-to-end, full GUI and Windows acceptance remain pending; the rc.2/rc.5 compatibility boundary is unchanged. See [technical details and manual acceptance](./docs/DETAIL.md#p53-manual-acceptance).

## How it works

The Host service is the only writer of Trash state. Ordinary visible Trash is **`marker ∩ archived`**: native Archive never creates a Trash marker. Native unarchive removes a session from that intersection; the next Host list reconciles its stale marker. Native Archive and Pin behavior is preserved.

Moving to system trash requires a validated JSONL session path and matching filesystem identity. The Host acquires backend-compatible write exclusion: official `flock` on an existing `session.lock` on POSIX, or the backend-named kernel semaphore via Koffi on Windows. It persists a source-only move intent, rechecks identity and archive/marker gates, moves the whole directory to same-volume system trash, confirms the source is absent, and releases the lease. It then clears workspace membership, archive state and marker, and attempts projection-cache cleanup. macOS first tries opening and validating `.Trash` with `O_DIRECTORY|O_NOFOLLOW`, then uses exclusive `renameatx_np` relative to that directory handle. In this branch, parent replacement cannot redirect the target; renaming the held directory can leave it outside the current Trash UI. If open is denied or unsupported on a writable but unreadable Trash, it finishes the source recheck, synchronously revalidates canonical paths, directory types, dev/ino and same-device identity, and calls exclusive `renamex_np` with no intervening await. This fallback provides synchronous checks plus atomic rename; it cannot pin the parent against another process replacing it. Neither branch uses Finder/osascript or permission-request APIs. Windows native moves are disabled: the official `FOFX_RECYCLEONDELETE` documentation does not establish source preservation when recycling is unavailable. Read-only path/volume/bin gates remain, but even successful preflight refuses; no COM delete operation is queued or executed. Unsupported platforms, cross-volume moves and unavailable native trash are rejected; there is no copy or physical-delete fallback.

Failed cleanup keeps durable receipts for retry. Recovery checks the source: if present with the same identity, cancel the unmoved intent and repeat all gates; if absent, continue record cleanup without guessing the system destination. Old staging receipts remain recoverable: validate them and move any remaining directory to system trash on macOS; Windows refuses and retains the payload and receipt. Never recursively delete it. Pending diagnostics stay visible independently of the ordinary Trash intersection.

If a stale Client list moves an already deleted session back to Trash, a first `stat` returning exactly `undefined` allows record cleanup while its marker exists and it remains archived. The Host skips log deletion, detaches current owning workspaces, unarchives, removes the marker, and attempts projection cleanup; delete returns `true`, and empty counts it as a success. Audit stage `logs-absent` explains this case. A thrown `stat` error (including I/O errors), a mismatched header id, a non-JSONL snapshot, or a relative/missing location still refuses cleanup. Existing purge receipts always follow receipt validation and recovery. Projection cleanup uses a previously validated stat/source home or another reliable session; without one it records a warning, and audit logging falls back to the Host logger.

After moving to system trash or ghost cleanup commits the marker removal, the Host best-effort emits the public `api-session/removed(sessionId)` event. The verified installed rc.5 Host transport forwards it to the real Client catalog, removing the stale row that would otherwise reappear under Ungrouped. Failed or queued deletion never sends it; notification errors only record `removed/warning` and preserve deletion success.

See [DETAIL.md](./docs/DETAIL.md) and [PLAN.md](./PLAN.md) for the full protocol and recovery boundaries.

## Compatibility

| Component | Requirement / verified boundary |
| --- | --- |
| DSH | Isolated API/build/test matrix: **0.2.2-rc.2 and rc.5**; DSH peers `^0.2.2-rc.2`; installed discovery on rc.5 |
| Cordis | Peer `^4.1.0` |
| Native filesystem support | POSIX: `@deepseek-ai/node-addon-system` peer `^0.1.2`; Windows: bundled dependency `koffi` 3.1.1 |
| Node.js | `^22.19.0 || >=24.0.0` |
| Host platform | 5.2 review fixes: macOS native dirfd/path-fallback moves, injected open denial and parent-replacement regressions use an injected temporary user home; Windows native moves refuse safely (no COM deletion). macOS real Trash GUI and Windows native refusal acceptance remain pending. Earlier phase 4 Windows flow: maintainer-verified in the DSH desktop GUI on 2026-11-25 (install, sidebar entry, Move to Trash, Restore, Delete forever, Empty Trash). The Windows-only native regression cases are not run yet. |
| Session backend | JSONL only for moving to system trash; POSIX requires an existing lock file; Windows needs no lock file; unreliable paths/identity or unavailable native exclusion are rejected |

The earlier phase 4 Windows GUI delete flow was verified by the maintainer on 2026-11-25; this does not verify 5.2 system trash behavior; the Windows-only native regressions and the rc.2 Desktop GUI were not run. [Windows self-check commands](./docs/DETAIL.md#windows-self-check) and [5.2 manual acceptance steps](./docs/DETAIL.md#p52-manual-acceptance) use temporary synthetic homes only.

Peer ranges allow compatible updates; they do not mean later DSH versions have been tested. Recheck Client workspace projection and native locking after upgrading.

## Known limitations

- Client removal notifications are best effort and are not replayed after disconnection. `removed/ok` confirms local emission, not Client receipt; an earlier throwing Host listener can prevent forwarding. The official catalog re-reads on reconnect. Native later re-additions, retained subagent lineage, and search synchronization remain DSH-owned. The new transport/catalog probe uses installed rc.5 with synthetic data; the probe itself is not GUI or Windows acceptance.
- Loaded/entered sessions can remain locked by DSH. Delete/Empty queues lock-busy sessions without changing their logs, archive state, or workspace membership. Restart DSH to let the Host retry automatically; if a session is still busy it stays queued for the next restart, and Move to system trash can also retry manually. Startup maintenance runs in the background, retries unavailable services with backoff, and reports other errors by stage. There is no public unload/close API; the plugin never releases another owner’s handle, bypasses a lease, unlinks a live lock file, or steals a lock.
- Attachments, workspace files, Git worktrees, artifacts, server logs, backups, and other plugins' snapshots remain.
- On macOS with writable but unreadable `.Trash`, moves fall back to synchronous validation plus atomic exclusive rename. All path and identity checks remain, but this is not cross-process strong consistency or dirfd-level protection: another process can replace the parent between validation and rename. When a directory handle is available, the stronger dirfd branch remains preferred. Failures never trigger copying or permanent deletion.
- Logs remain recoverable at the system level until the user or OS clears system trash. The plugin cannot detect that clearing and makes no irrecoverability guarantee. macOS Put Back metadata is not guaranteed; manual restoration to the original path may be needed. System restoration does not recreate cleared plugin/native registry records. Windows currently refuses native moves even if its conservative fixed-local-volume and same-volume-bin preflight succeeds; retrying cannot enable recycling in this version. Ordinary Move to Trash, Restore, Distill and absent-log record cleanup remain available. Search results still depend on DSH synchronization; cache cleanup failures are warnings.
- Trash sessions remain archived, so native views configured to show archived/all sessions can still display them.
- Operations are not a cross-service or cross-process transaction. Crash recovery uses durable receipts; power-loss-safe directory `fsync` is not guaranteed. Unknown staging directories without receipts are left alone.
- Audit logging is best effort: rotate before the next append after exceeding 4 MiB, keeping three archives (`trash.log.1`–`.3`). About 16 MiB of history is retained, with possible overshoot; missing records do not prove an operation did not happen.

## Audit log

The log is **`<home>/logs/trash.log`**, normally **`~/.dsh/logs/trash.log`**. The Host derives and validates `home` from the persistence stat/source path, not from the `DSH_HOME` environment variable. For a custom home, use that home in the commands below.

Each JSONL line contains **`ts`**, **`action`**, **`sessionId`**, **`stage`**, **`result`**, and **`reason`**. `ts` is ISO time; `reason` is `null` when there is no reason, and empty-trash summaries use `sessionId: null`. Actions include `trashSession`, `restoreSession`, `removeFromTrash`, `emptyTrash`, `recovery`, `startup`, `log-rotate`, and `distill`. Queue acknowledgement records `deferred/ok`; Empty Trash summaries distinguish deleted, failed, and queued counts. The stable `[D_TRASH_DEFERRED] ` wire prefix is shown as a queued status instead of a deletion failure.

```sh
tail -F ~/.dsh/logs/trash.log
grep -h '"result":"failed"' ~/.dsh/logs/trash.log ~/.dsh/logs/trash.log.[123]
grep -h '"action":"recovery"' ~/.dsh/logs/trash.log ~/.dsh/logs/trash.log.[123]
```

The fixed constants are `MAX_BYTES = 4 * 1024 * 1024` and `KEEP = 3`; no environment configuration is needed. Rotation runs inside the process's shared per-path queue, removes `.3`, shifts archives in reverse order, and creates a 0600 active file (POSIX). A `log-rotate` record describes the file numbers and result. Only the oldest retained generation is intentionally discarded; retained lines are moved without truncation.

This is not cross-process strong consistency: another instance holding an old handle may continue writing complete lines into the rotated file, making `.1` larger. A short-lived `trash.log.rotate` directory coordinates cooperating rotators; a busy or crash-left guard causes bounded waiting and logger fallback, without automatic takeover. See [DETAIL.md](./docs/DETAIL.md) for recovery and concurrency boundaries. Archive globs may report missing files before the first rotations.

Log failures fall back to the Host logger and do not change the operation's result. This file is diagnostic evidence, not the deletion receipt store.

## Automated installed-runtime E2E

On macOS with DSH installed:

```sh
npm run build
npm test
npm run test:real -- --report /tmp/d-trash-e2e-result.json
```

`test:real` launches the installed Electron in Node mode with a temporary desktop profile, copies the desktop patch, links this checkout, and boots only the required services against synthetic JSONL sessions and storage. Installed Connection client/Host RPC, Gateway, Typert and ClientModules stay real; a local Fetch carrier and hook renderer drive the bundled Client. The deterministic sender/LLM adapter covers direct move, save-before-auto-trash, continuous concurrent input and busy admission automatically falling back to LLM (with source labels and prompt exclusion), path/empty failures with one-click retry, native macOS rename into a **temporary** `.Trash`, and full Host/Client reload. JSON and PASS/FAIL output include state, metadata and audit assertions; any failure or missing prerequisite exits nonzero. Temporary data is removed even if the child fails. No install_bundle, real-profile/session writes or real `~/.Trash` access.

Defaults locate `/Applications/DeepSeek Harness.app` and `~/.dsh/profiles/desktop`. Override `DSH_NODE_EXECUTABLE`, `DSH_INSTALL_DIR` (the installed `app.asar/dsh` directory) and `DSH_PROFILE_DIR` for another installation; the profile is read only. Reports must be under a temporary directory; without `--report`, the report is `d-trash-e2e-result.json` under the OS temporary directory.

For an optional real-model run, supply `DSH_E2E_MODEL_URL` (a chat/completions endpoint), `DSH_E2E_MODEL`, and `DSH_E2E_MODEL_API_KEY` in your environment, then run `npm run test:real -- --real-model`. Only synthetic prompts go through the installed LlmRuntime and an adapter making the model request; real profile credentials are never loaded. This can incur model charges and is not part of the default run. The synthetic sender remains in use; neither mode proves live Agent driving or desktop GUI appearance. See [technical coverage and acceptance](./docs/DETAIL.md#e2e-real).

## License

[MIT](./LICENSE) · Copyright (c) 2026 HLhhh.
