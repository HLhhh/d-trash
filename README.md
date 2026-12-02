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
- **Distill before moving**: save Markdown with DSH context compaction, or a filtered-transcript LLM summary when compaction is unavailable, then move to Trash.
- **Audit operations** in a local JSONL log, with stages and failure reasons.

The global panel lists sessions newest first, with titles, current workspaces, and English/Chinese UI text.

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
| Panel → Restore | Return a session to the normal session list |
| Panel → Move to system trash | Confirm moving that session's local logs to system trash |
| Panel → Empty Trash | Confirm moving all Trash sessions to system trash |
| Before moving → Distill and move to trash | Save Markdown in `<session cwd>/d-trash-distill` (or `distillDir`), then archive and add the marker |
| Panel → Refresh | Reload the list and workspace projection |

Deletion requires inline confirmation; Cancel or Escape dismisses it. A queued session shows “Pending move to system trash (automatically retries after restarting DSH)”. Restore cancels its queue and keeps it archived in Trash with its logs and workspace membership; a later Restore uses the ordinary unarchive behavior. Once moving to system trash has started and a purge receipt exists, Restore is disabled. On macOS, retry Move to system trash to finish cleanup. On Windows, native moves remain disabled and the source/receipt is retained; retrying does not bypass that refusal.

## Distillation

Click **Move to Trash** in the session menu or hover action. The dialog asks **“Distill the core of this session first?”** with **Distill and move to trash / Move directly / Cancel**. Escape or clicking outside cancels before execution. Move directly uses the existing archive/marker operation without compaction. There is no Distill button or agent selector in the Trash panel.

Distillation uses DSH context compaction when available, resolving the source live agent and preserving the host's model/policy and normal compaction writes. If compaction is unavailable, the plugin reads the session without loading an Agent and asks DSH's LLM service using the current default model to summarize a filtered transcript: only user/assistant text, at most 4000 characters per message and 60000 overall, dropping oldest messages with an explicit notice. Tools, attachments and system content are excluded. Empty input, failed/incomplete output and NO_REUSABLE_CONTENT stop the flow. No separate task session is created. Markdown must be saved successfully **before** moving to Trash.

The Markdown contains session ID/title/time, generation time, source mode, provider/model, transcript statistics and the session core. File receipts display the source and original/retained message counts with truncation status; official compaction owns its input statistics. Default output: **`<source session cwd>/d-trash-distill/<date>-<shortid>-distill.md`** (UTC date); repeated names gain a unique suffix. Progress appears in the dialog. Missing services, busy/no useful range, model/resolve failures, timeout or file errors explicitly stop the flow. Retry, Cancel, or choose **Still move directly**; failures never silently move the session or create a placeholder summary. A saved file remains if the later move fails, and its path appears with that error. Saved files also remain listed at the top of the Trash panel until the Client reloads; select a path to copy it.

| Host config | Default | Meaning |
| --- | --- | --- |
| `distillDir` | `""` | Empty uses the source session cwd plus `d-trash-distill`; otherwise an absolute directory. Required if the source has no cwd. Symlink/noncanonical paths and output under DSH’s persistence home are refused. |

Output parents are checked before resolving/compacting, after compaction and before directory creation; the final directory is checked afterward. Rejected directories are never guessed at or deleted. These checks are not an atomic filesystem transaction against arbitrary concurrent renames. Tasks time out after five minutes and receive cancellation on Host unload; the shared source agent is not destroyed. A failed file write does not roll back DSH's own compaction records. Review generated content before reuse.

Installed rc.5 discovery verifies real JSONL/transcript reads and the LLM stream protocol with a substitute adapter. A read-only desktop-profile probe confirms the missing compaction branch reaches the production fallback using an injected stream, without calling a real model or changing profile files. Bilingual isolated regressions cover failure, retry and source/statistics receipts. Real-model quality, full GUI and Windows acceptance remain pending; the rc.2/rc.5 compatibility boundary is unchanged. See [technical details and manual acceptance](./docs/DETAIL.md#p53-manual-acceptance).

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

Each JSONL line contains **`ts`**, **`action`**, **`sessionId`**, **`stage`**, **`result`**, and **`reason`**. `ts` is ISO time; `reason` is `null` when there is no reason, and empty-trash summaries use `sessionId: null`. Actions include `trashSession`, `restoreSession`, `removeFromTrash`, `emptyTrash`, `recovery`, `startup`, and `log-rotate`. Queue acknowledgement records `deferred/ok`; Empty Trash summaries distinguish deleted, failed, and queued counts. The stable `[D_TRASH_DEFERRED] ` wire prefix is shown as a queued status instead of a deletion failure.

```sh
tail -F ~/.dsh/logs/trash.log
grep -h '"result":"failed"' ~/.dsh/logs/trash.log ~/.dsh/logs/trash.log.[123]
grep -h '"action":"recovery"' ~/.dsh/logs/trash.log ~/.dsh/logs/trash.log.[123]
```

The fixed constants are `MAX_BYTES = 4 * 1024 * 1024` and `KEEP = 3`; no environment configuration is needed. Rotation runs inside the process's shared per-path queue, removes `.3`, shifts archives in reverse order, and creates a 0600 active file (POSIX). A `log-rotate` record describes the file numbers and result. Only the oldest retained generation is intentionally discarded; retained lines are moved without truncation.

This is not cross-process strong consistency: another instance holding an old handle may continue writing complete lines into the rotated file, making `.1` larger. A short-lived `trash.log.rotate` directory coordinates cooperating rotators; a busy or crash-left guard causes bounded waiting and logger fallback, without automatic takeover. See [DETAIL.md](./docs/DETAIL.md) for recovery and concurrency boundaries. Archive globs may report missing files before the first rotations.

Log failures fall back to the Host logger and do not change the operation's result. This file is diagnostic evidence, not the deletion receipt store.

## License

[MIT](./LICENSE) · Copyright (c) 2026 HLhhh.
