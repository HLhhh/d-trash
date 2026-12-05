// STYLE.md exception: Promise/async-await and generic types retain the existing asynchronous contracts.
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { SessionDistiller, DistillError, distillFailureReason } from './distill.js';
import { dirname, isAbsolute, join } from 'node:path';
import { DistillFilesCatalog } from './distill-files.js';
import type { DistillFiles, DistillResult } from './types.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SessionPurger, PurgeError, type PurgeIntent } from './purge.js';
import { TrashErrorCode, DeferredError, type TrashRecord } from './types.js';
import type { TrashAction } from './operation-log.js';
import type { TrashPorts, TrashStore, TrashTable, StoredTrashRecord, OperationLogSink, ArchiveRegistry, SessionSnapshot } from './ports.js';

/** Host-independent owner of trash markers and their archive/restore operations. */
export class TrashCore {
    private readonly distillFiles: DistillFilesCatalog;
    private readonly distilling: Set<SessionId> = new Set<SessionId>();
    private readonly distiller: SessionDistiller;
    private readonly purger: SessionPurger;
    private readonly operationLog: OperationLogSink;
    private readonly action: AsyncLocalStorage<TrashAction> = new AsyncLocalStorage<TrashAction>();
    private domainPromise?: Promise<TrashStore>;
    private persistenceHome?: string;
    private readonly sessions: Map<SessionId, Promise<void>> = new Map<SessionId, Promise<void>>();
    private readonly writes: Set<Promise<void>> = new Set<Promise<void>>();
    private boundary: Promise<void> = Promise.resolve();
    private isStopped: boolean = false;
    private startupTimer?: ReturnType<typeof setTimeout>;
    private isStartupStarted: boolean = false;
    private readonly startupSettled: Set<SessionId> = new Set<SessionId>();
    public constructor(private readonly ports: TrashPorts, config: {
        distillDir: string;
    }) {
        this.purger = new SessionPurger((id: SessionId): Promise<SessionSnapshot | undefined> => ports.sessions().stat(id), (id: SessionId, stage: string): Promise<void> => this.report(id, stage, 'ok'), ports.systemTrash, ports.writeLease, ports.fileSystem);
        this.operationLog = ports.operationLog((id: SessionId | undefined): Promise<string> => this.logHome(id));
        const dependencies: import("./ports.js").DistillPorts = ports.distill;
        this.distiller = new SessionDistiller(dependencies.reader({ home: (id: SessionId): Promise<string> => this.purger.home(id), homeFromSource: (source: string): Promise<string> => this.purger.homeFromSource(source) }), dependencies.resolveAgent, config.distillDir, dependencies.timeoutMs, dependencies.writeArtifact, dependencies.llm, dependencies.transcript);
        this.distillFiles = new DistillFilesCatalog((): Promise<string> => this.logHome(), config.distillDir, async (): Promise<{
            directory: string;
            protectedHome: string;
        }[]> => {
            const directories: {
                directory: string;
                protectedHome: string;
            }[] = [];
            for (const snapshot of await ports.sessions().list()) {
                try {
                    const protectedHome: string = await this.purger.home(snapshot.header.id);
                    directories.push({ directory: join(dirname(protectedHome), 'd-trash-distill'), protectedHome });
                    if (snapshot.header.cwd && isAbsolute(snapshot.header.cwd)) {
                        directories.push({
                            directory: join(snapshot.header.cwd, 'd-trash-distill'), protectedHome
                        });
                    }
                }
                catch { /* an unvalidated session cannot authorize a directory scan */ }
            }
            return directories;
        }, (): void => this.warnDistillCatalog());
    }

    public async dispose(): Promise<void> {
        this.isStopped = true;
        this.distiller.dispose();
        clearTimeout(this.startupTimer);
        await Promise.all([...this.sessions.values()]);
        await this.exclusive(async (): Promise<void> => {
            // An unsuccessful open owns no handle; close failures still propagate.
            let opening: Promise<TrashStore | undefined> | undefined;
            if (this.domainPromise !== null && this.domainPromise !== undefined) {
                opening = this.domainPromise.catch((): undefined => undefined);
            }
            const domain: TrashStore | undefined = await opening;
            let closing: Promise<void> | undefined;
            if (domain !== null && domain !== undefined) {
                closing = domain.close();
            }
            await closing;
        });
    }

    /** Return immediately; never await startup maintenance. */
    public start(): void {
        if (this.isStartupStarted || this.isStopped) {
            return;
        }
        this.isStartupStarted = true;
        this.scheduleStartup(0);
    }

    private scheduleStartup(delay: number): void {
        if (this.isStopped) {
            return;
        }
        this.startupTimer = setTimeout((): void => {
            if (this.isStopped) {
                return;
            }
            void this.retryDeferred().then((hasRetry: boolean): void => {
                if (hasRetry) {
                    this.scheduleStartup(Math.min(30000, Math.max(1000, delay * 2)));
                }
            }).catch(async (error: unknown): Promise<void> => {
                await this.action.run('startup', (): Promise<void> => this.report(null, 'scan', 'failed', error));
                this.scheduleStartup(Math.min(30000, Math.max(1000, delay * 2)));
            }).catch((): void => { });
        }, delay);
        this.startupTimer.unref();
    }

    private async retryDeferred(): Promise<boolean> {
        // Dependency/domain readiness may lag apply. Retry safely with backoff.
        this.workspaceRegistry();
        this.ports.sessions();
        const ids: SessionId[] = await this.exclusive(async (): Promise<SessionId[]> => [...(await this.domain()).table('trash').entries()]
            .filter(([id, record]: [
            SessionId,
            StoredTrashRecord
        ]): boolean => record.deferredAt !== undefined && !record.purge && !this.startupSettled.has(id))
            .map(([id]: [
            SessionId,
            StoredTrashRecord
        ]): SessionId => id));
        let hasRetry: boolean = false;
        for (const id of ids) {
            if (this.isStopped) {
                break;
            }
            await this.exclusive(async (): Promise<void> => {
                if (this.isStopped) {
                    return;
                }
                const record: StoredTrashRecord | undefined = (await this.domain()).table('trash').get(id);
                // Restore/list/re-trash can cancel between items. Receipts use recovery only.
                if (!record || record.deferredAt === undefined || record.purge) {
                    return;
                }
                try {
                    await this.operation('startup', id, (): Promise<boolean> => this.purgeSession(id));
                    this.startupSettled.add(id);
                }
                catch (error: unknown) {
                    if (error instanceof DeferredError) {
                        this.startupSettled.add(id);
                    }
                    else {
                        hasRetry = true;
                    } // includes a persistence service that is not ready yet
                }
            });
        }
        return hasRetry;
    }

    /**
     * Observable trash = marker ∩ archived. Native unarchive bypasses our lock;
     * listTrash reconciles markers left by later native writes. Check both sides
     * of put so a native unarchive during this operation is compensated now.
     */
    public async trashSession(sessionId: SessionId): Promise<void> {
        return this.forSession(sessionId, (): Promise<undefined> => this.operation('trashSession', sessionId, async (): Promise<undefined> => {
            const table: TrashTable = (await this.domain()).table('trash');
            const registry: ArchiveRegistry = this.workspaceRegistry();
            const current: StoredTrashRecord | undefined = table.get(sessionId);
            if (current !== null && current !== undefined && current.purge) {
                throw new PurgeError(sessionId, 'gate', 'Deletion is pending; retry moving to system trash');
            }
            const wasArchived: boolean = registry.archivedSessionIds.includes(sessionId);
            // A rejection can follow the archive commit (e.g. stopActivity). Leave
            // that archive intact and propagate the failure without adding a marker.
            await registry.archiveSession(sessionId, { stopActivity: true });
            function unarchived(): Error { return new Error('Session was unarchived while moving to trash'); }
            if (!registry.archivedSessionIds.includes(sessionId)) {
                return this.compensate(unarchived(), async (): Promise<void> => { await table.delete(sessionId); });
            }
            try {
                await table.put(sessionId, { trashedAt: Date.now() });
            }
            catch (error: unknown) {
                return this.compensate(error, async (): Promise<void> => {
                    // Never unarchive a committed marker, an existing native archive,
                    // or an unreadable/quarantined domain whose commit is uncertain.
                    if (!wasArchived && table.get(sessionId) === undefined) {
                        await registry.unarchiveSession(sessionId);
                    }
                });
            }
            if (!registry.archivedSessionIds.includes(sessionId)) {
                return this.compensate(unarchived(), async (): Promise<void> => { await table.delete(sessionId); });
            }
        }));
    }

    /** Remove the marker before unarchiving; restore it only if still archived. */
    public async restoreSession(sessionId: SessionId): Promise<void> {
        return this.forSession(sessionId, (): Promise<undefined> => this.operation('restoreSession', sessionId, async (): Promise<undefined> => {
            const table: TrashTable = (await this.domain()).table('trash');
            const registry: ArchiveRegistry = this.workspaceRegistry();
            const record: StoredTrashRecord | undefined = table.get(sessionId);
            if (record !== null && record !== undefined && record.purge) {
                throw new PurgeError(sessionId, 'gate', 'Deletion is pending; session cannot be restored');
            }
            if (record !== null && record !== undefined && record.deferredAt !== undefined) {
                const { deferredAt: _, ...original } = record;
                await table.put(sessionId, original);
                return; // Cancel queued deletion; keep the session in ordinary trash.
            }
            await table.delete(sessionId);
            try {
                await registry.unarchiveSession(sessionId);
            }
            catch (error: unknown) {
                return this.compensate(error, async (): Promise<void> => {
                    // A post-commit rejection must not reintroduce an active marker.
                    if (record !== undefined && registry.archivedSessionIds.includes(sessionId)) {
                        await table.put(sessionId, record);
                    }
                });
            }
        }));
    }

    /** Move to system trash, fenced against all other plugin operations and recovery. */
    public async removeFromTrash(sessionId: SessionId): Promise<boolean> {
        return this.exclusive((): Promise<boolean> => this.operation('removeFromTrash', sessionId, async (): Promise<boolean> => {
            await this.recoverStaging();
            return this.purgeSession(sessionId);
        }));
    }

    /** Each item commits independently; failures retain markers and name their stages. */
    public async emptyTrash(): Promise<number> {
        let deleted: number = 0;
        let failed: number = 0;
        let deferred: number = 0;
        return this.exclusive((): Promise<number> => this.operation('emptyTrash', null, async (): Promise<number> => {
            await this.recoverStaging();
            const ids: SessionId[] = [...(await this.domain()).table('trash').keys()];
            const failures: unknown[] = [];
            for (const id of ids) {
                try {
                    if (await this.operation('emptyTrash', id, (): Promise<boolean> => this.purgeSession(id))) {
                        deleted++;
                    }
                }
                catch (error: unknown) {
                    if (error instanceof DeferredError) {
                        deferred++;
                    }
                    else {
                        failures.push(error);
                        failed++;
                    }
                }
            }
            if (failures.length) {
                throw new AggregateError(failures, `Move to system trash: ${deleted} deleted, ${failed} failed, ${deferred} queued: ${failures.map(String).join('; ')}`);
            }
            if (deferred) {
                throw new DeferredError(`Move to system trash: ${deleted} deleted, 0 failed, ${deferred} queued`, undefined);
            }
            return deleted;
        }, 'summary', (): string => `${deleted} deleted, ${failed} failed, ${deferred} queued`));
    }

    public async distillSession(sessionId: SessionId): Promise<DistillResult> {
        if (this.distilling.has(sessionId)) {
            const error: DistillError = new DistillError('gate', sessionId, 'Already distilling this session; wait for the running task');
            await this.operationLog.write('distill', sessionId, 'failed', 'failed', distillFailureReason(error));
            throw error;
        }
        this.distilling.add(sessionId);
        try {
            return await this.forSession(sessionId, async (): Promise<DistillResult> => {
                await this.operationLog.write('distill', sessionId, 'started', 'ok');
                try {
                    if (this.isStopped) {
                        throw new Error('Trash Host is unloading');
                    }
                    const record: StoredTrashRecord | undefined = (await this.domain()).table('trash').get(sessionId);
                    if (record !== null && record !== undefined && (record.purge || record.deferredAt !== undefined)) {
                        throw new Error('Session has pending cleanup');
                    }
                    const result: DistillResult = await this.distiller.run(sessionId);
                    try {
                        await this.distillFiles.remember(dirname(result.path), await this.logHome(sessionId));
                    }
                    catch {
                        this.warnDistillCatalog();
                    }
                    await this.operationLog.write('distill', sessionId, 'completed', 'ok', result.mode);
                    return result;
                }
                catch (error: unknown) {
                    let failure: DistillError;
                    if (error instanceof DistillError) {
                        failure = error;
                    }
                    else {
                        failure = new DistillError('gate', sessionId, error);
                    }
                    let reason: string;
                    try {
                        reason = distillFailureReason(failure);
                    }
                    catch {
                        reason = `Distill [${failure.stage}]: error reason could not be normalized`;
                    }
                    await this.operationLog.write('distill', sessionId, 'failed', 'failed', reason);
                    throw failure;
                }
            }, true);
        }
        finally {
            this.distilling.delete(sessionId);
        }
    }

    private warnDistillCatalog(): void {
        try {
            this.ports.warn('Saved distill artifact, but directory catalog update failed');
        }
        catch { /* best effort */ }
    }

    public async listDistillFiles(): Promise<DistillFiles> {
        return this.distillFiles.list();
    }

    private async report(sessionId: SessionId | null, stage: string, result: string, error?: unknown): Promise<void> {
        let action: TrashAction | undefined = this.action.getStore();
        if (action === null || action === undefined) {
            action = 'removeFromTrash';
        }
        await this.operationLog.write(action, sessionId, stage, result, error);
    }

    private operation<T>(action: TrashAction, id: SessionId | null, job: () => Promise<T>, stage: string = 'complete', reason?: () => string): Promise<T> {
        return this.action.run(action, async (): Promise<T> => {
            let sessionId: SessionId | undefined;
            if (id !== null && id !== undefined) {
                sessionId = id;
            }
            await this.operationLog.prepare(sessionId);
            try {
                const result: Awaited<T> = await job();
                let description: string | undefined;
                if (reason !== null && reason !== undefined) {
                    description = reason();
                }
                await this.report(id, stage, 'ok', description);
                return result;
            }
            catch (error: unknown) {
                let result: string = 'failed';
                if (error instanceof DeferredError) {
                    result = 'deferred';
                }
                await this.report(id, stage, result, error);
                throw error;
            }
        });
    }

    /** Use already-open receipts after rename, otherwise obtain an actual stat.
     * list supplies candidate ids only; it never authorizes a guessed log path.
     */
    private async logHome(id?: SessionId): Promise<string> {
        // Reuse only a home previously validated from stat/source, including when
        // a stale Client re-trashes a session whose logs have already been deleted.
        if (this.persistenceHome) {
            return this.persistenceHome;
        }
        let opening: Promise<TrashStore | undefined> | undefined;
        if (this.domainPromise !== null && this.domainPromise !== undefined) {
            opening = this.domainPromise.catch((): undefined => undefined);
        }
        const domain: TrashStore | undefined = await opening;
        let table: TrashTable | undefined;
        if (domain !== null && domain !== undefined) {
            table = domain.table('trash');
        }
        let source: string | undefined;
        if (id !== undefined && table !== null && table !== undefined) {
            const record: StoredTrashRecord | undefined = table.get(id);
            if (record !== null && record !== undefined && record.purge !== null && record.purge !== undefined) {
                source = record.purge.source;
            }
        }
        if (source) {
            try {
                return this.persistenceHome = await this.purger.homeFromSource(source);
            }
            catch { /* try stat */ }
        }
        if (id !== undefined) {
            try {
                return this.persistenceHome = await this.purger.home(id);
            }
            catch { /* try other evidence */ }
        }
        let entries: Iterable<[
            SessionId,
            StoredTrashRecord
        ]> = [];
        if (table !== null && table !== undefined) {
            const stored: IterableIterator<[
                SessionId,
                StoredTrashRecord
            ]> = table.entries();
            if (stored !== null && stored !== undefined) {
                entries = stored;
            }
        }
        for (const [candidate, record] of entries) {
            try {
                if (record.purge) {
                    return this.persistenceHome = await this.purger.homeFromSource(record.purge.source);
                }
                else {
                    return this.persistenceHome = await this.purger.home(candidate);
                }
            }
            catch { /* another receipt/session may still locate this Host's home */ }
        }
        const persistence: import("./ports.js").SessionLocator | undefined = this.ports.optionalSessions();
        if (persistence) {
            for (const snapshot of await persistence.list()) {
                try {
                    return this.persistenceHome = await this.purger.home(snapshot.header.id);
                }
                catch { /* skip unreliable locations */ }
            }
        }
        throw new Error('No reliable stat-derived home for operation log');
    }

    /** Any purge/empty first resumes durable intents, including move-before-crash.
     * deleteStaged validates the sibling staging path for every receipt; invalid
     * (including legacy in-root) targets keep their marker for diagnosis.
     */
    private async recoverStaging(): Promise<void> {
        const table: TrashTable = (await this.domain()).table('trash');
        for (const [id, record] of [...table.entries()]) {
            if (!record.purge) {
                continue;
            }
            const intent: {
                source: string;
                dev: string;
                ino: string;
                moving: true;
            } | {
                source: string;
                target: string;
                dev: string;
                ino: string;
                logsDeleted: boolean;
                deleting: boolean;
                moving?: true;
            } = { ...record.purge };
            await this.action.run('recovery', async (): Promise<void> => {
                await this.operationLog.prepare(id);
                try {
                    const result: Awaited<ReturnType<SessionPurger['deleteStaged']>> = await this.purger.deleteStaged(id, intent, (purge: PurgeIntent): Promise<void> => table.put(id, { ...record, purge: { ...purge } }));
                    if (result.status === 'unmoved') {
                        const { purge: _, ...original } = record;
                        await table.put(id, original);
                    }
                    await this.report(id, 'recovery', result.status);
                }
                catch (error: unknown) {
                    await this.report(id, 'recovery', 'failed', error);
                }
            });
        }
    }

    private async purgeSession(sessionId: SessionId): Promise<boolean> {
        if (this.distilling.has(sessionId)) {
            throw new PurgeError(sessionId, 'gate', 'Session is distilling; wait for the running task');
        }
        const table: TrashTable = (await this.domain()).table('trash');
        const registry: ArchiveRegistry = this.workspaceRegistry();
        let record: StoredTrashRecord | undefined = table.get(sessionId);
        let home: string | undefined;
        let stage: string = 'gate';
        try {
            if (!record) {
                throw new Error('Session is not in trash');
            }
            if (!record.purge) {
                const original: StoredTrashRecord = record;
                function gate(): void {
                    if (!table.get(sessionId) || !registry.archivedSessionIds.includes(sessionId)) {
                        throw new Error('Session must be in trash and still archived');
                    }
                }
                const moved: string = await this.purger.move(sessionId, gate, async (purge: PurgeIntent): Promise<void> => {
                    const { deferredAt: _, ...started } = original;
                    await table.put(sessionId, { ...started, purge: { ...purge } });
                });
                if (moved === 'logs-absent') {
                    await this.report(sessionId, 'logs-absent', 'ok', 'stat returned undefined; local logs already absent; cleaning records only');
                }
                record = table.get(sessionId);
                if (record === undefined) {
                    throw new TypeError("Cannot read properties of undefined (reading 'purge')");
                }
                if (record === null) {
                    throw new TypeError("Cannot read properties of null (reading 'purge')");
                }
            }
            if (record.purge) {
                stage = 'moved-to-trash';
                const intent: {
                    source: string;
                    dev: string;
                    ino: string;
                    moving: true;
                } | {
                    source: string;
                    target: string;
                    dev: string;
                    ino: string;
                    logsDeleted: boolean;
                    deleting: boolean;
                    moving?: true;
                } = { ...record.purge };
                const startedRecord: StoredTrashRecord = record;
                const result: Awaited<ReturnType<SessionPurger['deleteStaged']>> = await this.purger.deleteStaged(sessionId, intent, (purge: PurgeIntent): Promise<void> => table.put(sessionId, { ...startedRecord, purge: { ...purge } }));
                if (result.status !== 'deleted') {
                    throw new Error('Move did not commit; retry moving to system trash');
                }
                home = result.home;
            }
            stage = 'detach';
            const failures: unknown[] = [];
            for (const workspace of registry.list()) {
                try {
                    if (!workspace.sessionIds.includes(sessionId)) {
                        continue;
                    }
                    await workspace.detachSession(sessionId);
                    await this.report(sessionId, 'detach', 'ok');
                }
                catch (error: unknown) {
                    failures.push(error);
                    await this.report(sessionId, 'detach', 'failed', error);
                }
            }
            if (failures.length) {
                throw new AggregateError(failures, failures.map(String).join('; '));
            }
            stage = 'unarchive';
            await registry.unarchiveSession(sessionId);
            await this.report(sessionId, stage, 'ok');
            stage = 'marker';
            await table.delete(sessionId);
            await this.report(sessionId, stage, 'ok');
            await this.notifyRemoved(sessionId);
            try {
                let projectionHome: string;
                if (home === null || home === undefined) {
                    projectionHome = await this.logHome(sessionId);
                }
                else {
                    projectionHome = home;
                }
                await this.purger.clearProjection(sessionId, projectionHome);
                await this.report(sessionId, 'projection', 'ok');
            }
            catch (error: unknown) {
                await this.report(sessionId, 'projection', 'warning', error);
            }
            return true;
        }
        catch (error: unknown) {
            let failure: PurgeError;
            if (error instanceof PurgeError) {
                failure = error;
            }
            else {
                failure = new PurgeError(sessionId, stage, error);
            }
            await this.report(sessionId, failure.stage, 'failed', failure);
            const current: StoredTrashRecord | undefined = table.get(sessionId);
            if (failure.stage === 'lock' && failure.code === TrashErrorCode.SessionLockBusy
                && current && !current.purge && registry.archivedSessionIds.includes(sessionId)) {
                try {
                    let deferredAt: number | undefined = current.deferredAt;
                    if (deferredAt === null || deferredAt === undefined) {
                        deferredAt = Date.now();
                    }
                    await table.put(sessionId, { ...current, deferredAt });
                }
                catch (saveError: unknown) {
                    const rejected: PurgeError = new PurgeError(sessionId, 'deferred', saveError);
                    await this.report(sessionId, 'deferred', 'failed', rejected);
                    throw rejected;
                }
                await this.report(sessionId, 'deferred', 'ok', failure);
                throw new DeferredError(`Queued for deletion after DSH restart: ${failure.message}`, failure);
            }
            throw failure;
        }
    }

    /** Both system-trash and absent-log cleanup reach here only after marker commit.
     * This is a notification, not a registry mutation or a deletion receipt.
     */
    private async notifyRemoved(sessionId: SessionId): Promise<void> {
        try {
            this.ports.removal.emit('api-session/removed', sessionId);
        }
        catch (error: unknown) {
            await this.report(sessionId, 'removed', 'warning', error);
            return;
        }
        await this.report(sessionId, 'removed', 'ok');
    }

    /** Reconcile normal markers; retain purge receipts as retryable diagnostics. */
    public async listTrash(): Promise<Array<[
        SessionId,
        TrashRecord
    ]>> {
        // Keep the admitted call's dependency available while disposal waits for it.
        const registry: ArchiveRegistry = this.workspaceRegistry();
        // Share concurrent first opens (including failures) before taking the
        // write fence. Cleanup must not delete a later trashSession's new marker.
        const opening: Promise<TrashStore> = this.domain();
        return this.exclusive(async (): Promise<[
            SessionId,
            {
                deferred?: boolean;
                purgePending?: boolean;
                trashedAt: number;
                workspaceId?: string;
                titleSnapshot?: string;
            }
        ][]> => {
            const table: TrashTable = (await opening).table('trash');
            for (;;) {
                const archived: Set<SessionId> = new Set(registry.archivedSessionIds);
                const entries: [
                    SessionId,
                    StoredTrashRecord
                ][] = [...table.entries()];
                const stale: SessionId[] = entries.filter(([id, record]: [
                    SessionId,
                    StoredTrashRecord
                ]): boolean => !record.purge && !archived.has(id)).map(([id]: [
                    SessionId,
                    StoredTrashRecord
                ]): SessionId => id);
                if (!stale.length) {
                    return entries.map(([id, record]: [
                        SessionId,
                        StoredTrashRecord
                    ]): [
                        SessionId,
                        {
                            deferred?: boolean;
                            purgePending?: boolean;
                            trashedAt: number;
                            workspaceId?: string;
                            titleSnapshot?: string;
                        }
                    ] => {
                        const { purge, deferredAt, ...visible } = record;
                        let purgeFields: {
                            purgePending?: boolean;
                        } = {};
                        if (purge) {
                            purgeFields = { purgePending: true };
                        }
                        let deferredFields: {
                            deferred?: boolean;
                        } = {};
                        if (deferredAt !== undefined && !purge) {
                            deferredFields = { deferred: true };
                        }
                        return [id, { ...visible, ...purgeFields, ...deferredFields }];
                    });
                }
                await table.deleteMany(stale);
                // Native unarchive can run during persistence; check again before
                // returning. Plugin writes remain fenced for the complete cleanup.
            }
        });
    }

    private domain(): Promise<TrashStore> {
        if (this.domainPromise) {
            return this.domainPromise;
        }
        const opening: Promise<TrashStore> = Promise.resolve().then((): Promise<TrashStore> => this.ports.openTable())
            .catch((error: unknown): never => {
            if (this.domainPromise === opening) {
                this.domainPromise = undefined;
            }
            throw error;
        });
        this.domainPromise = opening;
        return opening;
    }

    /** Register synchronously so later calls cannot overtake an awaiting job. */
    private forSession<T>(sessionId: SessionId, job: () => Promise<T>, isBackground: boolean = false): Promise<T> {
        if (!isBackground && this.distilling.has(sessionId)) {
            return Promise.reject(new Error('Session is distilling; wait for the running task'));
        }
        const result: Promise<T> = Promise.all([this.boundary, this.sessions.get(sessionId)]).then(job);
        const settled: Promise<void> = result.then((): void => { }, (): void => { });
        this.sessions.set(sessionId, settled);
        if (!isBackground) {
            this.writes.add(settled);
        }
        void settled.then((): void => {
            this.writes.delete(settled);
            if (this.sessions.get(sessionId) === settled) {
                this.sessions.delete(sessionId);
            }
        });
        return result;
    }

    /** Fence earlier writes; generation waits remain outside the mutation boundary. */
    private exclusive<T>(job: () => Promise<T>): Promise<T> {
        const result: Promise<T> = Promise.all([this.boundary, ...this.writes]).then(job);
        this.boundary = result.then((): void => { }, (): void => { });
        return result;
    }

    private async compensate(error: unknown, rollback: () => Promise<void>): Promise<never> {
        try {
            await rollback();
        }
        catch (recoveryError: unknown) {
            throw new AggregateError([error, recoveryError], 'Trash operation and compensation failed', { cause: error });
        }
        throw error;
    }

    private workspaceRegistry(): ArchiveRegistry {
        return this.ports.archives();
    }
}
