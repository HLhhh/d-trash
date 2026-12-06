// STYLE.md exception: Promise/async-await and generic types retain the existing asynchronous contracts.
import { mkdir, lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { DistillResult, TranscriptStats } from './types.js';
import { CHUNK_MAX_OUTPUT_CHARS, SUMMARY_MAX_OUTPUT_CHARS, compressTranscript, type TranscriptReader, type TranscriptExclusions, type CompressedTranscript } from './distill-transcript.js';
export interface DistillSource {
    id: SessionId;
    title: string;
    createdAt: number;
    cwd?: string;
    /** Validated persistence home; artifacts must stay outside it. */
    protectedHome?: string;
}

export type { ResolveAgent } from './distill-turn.js';
import { distillTurn, DistillTurnError, validateSummary, type ResolveAgent, type DistillAgent } from './distill-turn.js';
export interface DistillLlm {
    summarize(text: string, signal: AbortSignal, phase?: 'chunk' | 'merge'): Promise<{
        body: string;
        provider: string;
        model: string;
    }>;
}

export type ArtifactWriter = (handle: FileHandle, content: string, signal: AbortSignal) => Promise<void>;
export type DistillReader = (id: SessionId, signal: AbortSignal) => Promise<DistillSource>;
export class DistillError extends Error {
    public constructor(public readonly stage: string, id: SessionId, reason: unknown, public readonly mode?: DistillResult['mode']) {
        super(`Distill [${stage}] (${id})${getModeDescription(mode)}: ${describeError(reason)}`, { cause: reason });
    }
}
/** Keep diagnostic messages/causes; discard body-bearing fields and echoed payloads. */
export function distillFailureReason(error: unknown): string {
    const seen: Set<unknown> = new Set<unknown>(), messages: string[] = [], payloads: Set<string> = new Set<string>();
    function collectPayload(value: unknown, visited: Set<unknown> = new Set<unknown>()): void {
        if (visited.has(value)) {
            return;
        }
        visited.add(value);
        if (typeof value === 'string' && value.trim()) {
            payloads.add(value);
        }
        else if (value && typeof value === 'object') {
            for (const property of Object.values(Object.getOwnPropertyDescriptors(value))) {
                if ('value' in property) {
                    collectPayload(property.value, visited);
                }
            }
        }
    }
    let value: unknown = error;
    while (value !== undefined && !seen.has(value)) {
        seen.add(value);
        let object: {
            message?: unknown;
            cause?: unknown;
        } | undefined;
        if (isErrorObject(value)) {
            object = value;
        }
        if (object) {
            for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(object))) {
                if (/^(transcript|summary|prompt|response|body|content|credential|apiKey|token)$/i.test(key) && 'value' in property) {
                    collectPayload(property.value);
                }
            }
        }
        try {
            if (object !== null && object !== undefined && typeof object.message === 'string') {
                messages.push(object.message);
            }
            else if (typeof value === 'string') {
                messages.push(value);
            }
            else {
                messages.push('Unknown distillation error');
            }
        }
        catch {
            messages.push('Error message unavailable');
        }
        try {
            if (object !== null && object !== undefined) {
                value = object.cause;
            }
            else {
                value = undefined;
            }
        }
        catch {
            messages.push('Error cause unavailable');
            break;
        }
    }
    const normalized: string[] = [];
    for (let message of messages) {
        for (const payload of [...payloads].sort((a: string, b: string): number => b.length - a.length)) {
            message = message.split(payload).join('[body omitted]');
        }
        // A provider may append labelled text or a Markdown/transcript block to its diagnosis.
        message = message.replace(/\b(?:transcript|summary|prompt|response\s*body|body|content|credential|api[_ -]?key|token)\s*[:=][\s\S]*/gi, '[body omitted]')
            .replace(/\r?\n(?=(?:#{1,6}\s|```|(?:user|assistant|system)\s*:))[\s\S]*/gi, ' [body block omitted]');
        if (!normalized.some((previous: string): boolean => previous.includes(message))) {
            normalized.push(message);
        }
    }
    return normalized.join('; cause: ') || 'Unknown distillation error';
}
/** Abort waiting even for a defective injected service; consume late rejection. */
export async function abortable<T>(job: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        void job.catch((): void => { });
        signal.throwIfAborted();
    }
    let listener: (() => void) | undefined;
    const aborted: Promise<never> = new Promise<never>((_: (value: PromiseLike<never>) => void, reject: (reason?: unknown) => void): void => {
        listener = function rejectAborted(): void { reject(signal.reason); };
        signal.addEventListener('abort', listener, { once: true });
    });
    try {
        return await Promise.race([job, aborted]);
    }
    finally {
        if (listener !== undefined) {
            signal.removeEventListener('abort', listener);
        }
    }
}

function isWithin(parent: string, child: string): boolean {
    const tail: string = relative(parent, child);
    return !tail || (!tail.startsWith(`..${sep}`) && tail !== '..' && !isAbsolute(tail));
}
/** Re-evaluate the nearest existing parent before any directory creation.
 * A rejected path is only reported; never guess which directories to remove.
 */
export async function validateOutputParent(directory: string, protectedHome?: string, isExistingRequired: boolean = false): Promise<void> {
    let parent: string = directory;
    for (;;) {
        try {
            await lstat(parent);
            break;
        }
        catch (error: unknown) {
            if (isExistingRequired || getErrorCode(error) !== 'ENOENT') {
                throw error;
            }
            const upper: string = resolve(parent, '..');
            if (upper === parent) {
                throw error;
            }
            parent = upper;
        }
    }
    if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory()) {
        throw new Error('Output parent must be a canonical directory');
    }
    if (protectedHome && (isWithin(protectedHome, directory) || isWithin(protectedHome, parent))) {
        throw new Error('Output must be outside the DSH persistence home');
    }
}
/** Initial selection only; every candidate keeps the same canonical/home gates. */
export async function selectDistillDirectory(source: DistillSource, configured: string = ''): Promise<string> {
    const candidates: string[] = [];
    if (configured) {
        candidates.push(configured);
    }
    else if (source.cwd && isAbsolute(source.cwd)) {
        candidates.push(join(source.cwd, 'd-trash-distill'));
    }
    if (source.protectedHome) {
        candidates.push(join(dirname(source.protectedHome), 'd-trash-distill'));
    }
    const failures: unknown[] = [];
    for (const candidate of candidates) {
        try {
            if (!isAbsolute(candidate)) {
                throw new Error('distillDir must be an absolute path');
            }
            const directory: string = resolve(candidate);
            await validateOutputParent(directory, source.protectedHome);
            return directory;
        }
        catch (error: unknown) {
            failures.push(error);
        }
    }
    throw new Error('产物默认目录位于 DSH 持久化目录内或不可用，请配置 distillDir 到绝对目录 / Output directory is protected or unavailable; configure an absolute distillDir outside the DSH persistence home', { cause: new AggregateError(failures, failures.map(String).join('; ')) });
}
/** In-session question + artifact lifecycle. No marker/Workspace write APIs. */
export class SessionDistiller {
    private readonly stop: AbortController = new AbortController();
    public constructor(private readonly read: DistillReader, private readonly resolveAgent: ResolveAgent, private readonly directory: string = '', private readonly timeoutMs: number = 300000, private readonly writeArtifact: ArtifactWriter = writeDefaultArtifact, private readonly llm?: DistillLlm, private readonly readTranscript?: TranscriptReader) { }
    private readFallbackTranscript(id: SessionId, signal: AbortSignal, exclusions?: TranscriptExclusions): ReturnType<TranscriptReader> {
        if (this.readTranscript !== null && this.readTranscript !== undefined) {
            return this.readTranscript(id, signal, exclusions);
        }
        throw new TypeError('this.readTranscript is not a function');
    }

    private getLlm(): DistillLlm {
        if (this.llm !== null && this.llm !== undefined) {
            return this.llm;
        }
        if (this.llm === null) {
            throw new TypeError("Cannot read properties of null (reading 'summarize')");
        }
        throw new TypeError("Cannot read properties of undefined (reading 'summarize')");
    }

    public dispose(): void { this.stop.abort(new Error('Trash Host is unloading')); }
    public async run(id: SessionId): Promise<DistillResult> {
        const controller: AbortController = new AbortController();
        const timer: NodeJS.Timeout = setTimeout((): void => controller.abort(new Error('Distillation timed out')), this.timeoutMs);
        timer.unref();
        const stopSignal: AbortSignal = this.stop.signal;
        function stopping(): void { controller.abort(stopSignal.reason); }
        this.stop.signal.addEventListener('abort', stopping, { once: true });
        if (this.stop.signal.aborted) {
            stopping();
        }
        const signal: AbortSignal = controller.signal;
        let stage: string = 'read';
        let mode: DistillResult['mode'] | undefined;
        try {
            signal.throwIfAborted();
            const source: DistillSource = await abortable(this.read(id, signal), signal);
            if (source.id !== id) {
                throw new Error('Reader returned a different session');
            }
            stage = 'path';
            const directory: string = await selectDistillDirectory(source, this.directory);
            stage = 'resolve';
            let found: Awaited<ReturnType<ResolveAgent>> | undefined;
            try {
                found = await abortable<Awaited<ReturnType<ResolveAgent>>>(Promise.resolve().then((): ReturnType<ResolveAgent> => this.resolveAgent(id)), signal);
                signal.throwIfAborted();
                if ('error' in found) {
                    throw found.error;
                }
            }
            catch (error: unknown) {
                signal.throwIfAborted();
                if (!this.llm || !this.readTranscript) {
                    throw error;
                }
                mode = 'llm';
            }
            let body: string = '', provider: string | undefined, model: string | undefined, requestId: string | undefined;
            let transcript: DistillResult['transcript'] = null;
            let exclusions: TranscriptExclusions | undefined;
            if (mode !== 'llm') {
                mode = 'session';
                let agent: DistillAgent | undefined;
                if (found && 'agent' in found) {
                    agent = found.agent;
                }
                if (!agent || (agent.session === null || agent.session === undefined || agent.session.id !== id) || !agent.options || !agent.ctx || !agent.inbox || typeof agent.send !== 'function') {
                    throw new Error('Session controller did not resolve an Agent for this session');
                }
                stage = 'turn';
                try {
                    const result: {
                        body: string;
                        requestId: string;
                    } = await distillTurn(agent, signal);
                    signal.throwIfAborted();
                    body = result.body;
                    requestId = result.requestId;
                    provider = agent.options.provider;
                    model = agent.options.model;
                }
                catch (error: unknown) {
                    if (signal.aborted || !(error instanceof DistillTurnError) || !error.fallback || !this.llm || !this.readTranscript) {
                        throw error;
                    }
                    exclusions = error.fallback;
                    mode = 'llm';
                }
            }
            if (mode === 'llm') {
                stage = 'llm/transcript';
                await validateOutputParent(directory, source.protectedHome);
                signal.throwIfAborted();
                const compressed: CompressedTranscript = compressTranscript(await abortable(this.readFallbackTranscript(id, signal, exclusions), signal), exclusions);
                transcript = compressed.stats;
                signal.throwIfAborted();
                stage = 'llm';
                await validateOutputParent(directory, source.protectedHome);
                signal.throwIfAborted();
                let input: string = compressed.text;
                let phase: 'merge' | undefined;
                if (compressed.chunks.length > 1) {
                    const notes: string[] = [];
                    for (const [index, chunk] of compressed.chunks.entries()) {
                        stage = `llm/chunk/${index + 1}`;
                        await validateOutputParent(directory, source.protectedHome);
                        signal.throwIfAborted();
                        const extracted: Awaited<ReturnType<DistillLlm['summarize']>> = await abortable(this.getLlm().summarize(chunk.text, signal, 'chunk'), signal);
                        signal.throwIfAborted();
                        validateSummary(extracted.body);
                        if (extracted.body.length > CHUNK_MAX_OUTPUT_CHARS) {
                            throw new Error('LLM chunk notes exceed output limit');
                        }
                        notes.push(`[分段 ${index + 1}/${compressed.chunks.length}; 原始消息 ${chunk.stats.startMessage}-${chunk.stats.endMessage}; truncated=${chunk.stats.truncated}]\n${extracted.body.trim()}`);
                    }
                    input = notes.join('\n\n');
                    phase = 'merge';
                    stage = 'llm/merge';
                    await validateOutputParent(directory, source.protectedHome);
                    signal.throwIfAborted();
                }
                const summary: {
                    body: string;
                    provider: string;
                    model: string;
                } = await abortable(this.getLlm().summarize(input, signal, phase), signal);
                signal.throwIfAborted();
                if (summary.body.length > SUMMARY_MAX_OUTPUT_CHARS) {
                    throw new Error('LLM summary exceeds output limit');
                }
                body = summary.body.trim();
                provider = summary.provider;
                model = summary.model;
                validateSummary(body);
            }
            if (mode === 'llm') {
                stage = 'llm/write';
            }
            else {
                stage = 'write';
            }
            signal.throwIfAborted();
            // The answer may take minutes: do not reuse the earlier path check.
            await validateOutputParent(directory, source.protectedHome);
            signal.throwIfAborted();
            await mkdir(directory, { recursive: true, mode: 0o700 });
            await validateOutputParent(directory, source.protectedHome, true);
            const now: string = new Date().toISOString();
            const shortId: string = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || createHash('sha256').update(id).digest('hex').slice(0, 12);
            const stem: string = `${now.slice(0, 10)}-${shortId}`;
            // An exclusive file keeps earlier results intact, including other Hosts.
            let file: string = join(directory, `${stem}-distill.md`);
            let handle: FileHandle;
            try {
                handle = await open(file, 'wx', 0o600);
            }
            catch (error: unknown) {
                if (getErrorCode(error) !== 'EEXIST') {
                    throw error;
                }
                file = join(directory, `${stem}-${randomUUID()}-distill.md`);
                handle = await open(file, 'wx', 0o600);
            }
            try {
                signal.throwIfAborted();
                await this.writeArtifact(handle, `# Session distillation\n\n- Session ID: ${JSON.stringify(id)}\n- Title: ${JSON.stringify(source.title)}\n- Session time: ${new Date(source.createdAt).toISOString()}\n- Generated at: ${now}\n- Mode: ${mode}\n- Source: ${getArtifactSource(mode)}\n- Provider: ${JSON.stringify(getSelectedName(provider))}\n- Model: ${JSON.stringify(getSelectedName(model))}\n- Transcript compression: ${getTranscriptDescription(transcript)}\n- Summarization: ${getSummarizationDescription(transcript)}\n- Request ID: ${getRequestDescription(requestId)}\n- Distillation type: session core\n\n${body}\n`, signal);
                signal.throwIfAborted();
                await handle.close();
                signal.throwIfAborted();
            }
            catch (error: unknown) {
                await handle.close().catch((): void => { });
                await unlink(file).catch((): void => { });
                throw error;
            }
            return { path: file, mode, provider, model, transcript, summary: body.slice(0, 240) };
        }
        catch (error: unknown) {
            throw new DistillError(stage, id, error, mode);
        }
        finally {
            clearTimeout(timer);
            this.stop.signal.removeEventListener('abort', stopping);
        }
    }
}
/** Type guard exception: a non-nullish JavaScript value permits property lookup,
 * including boxed primitives. Do not probe `code` here: preserve getters and lookup order.
 */
function isErrorPropertyReceiver(error: unknown): error is {
    code?: unknown;
} {
    return error !== null && error !== undefined;
}

function getErrorCode(error: unknown): unknown {
    if (isErrorPropertyReceiver(error)) {
        return error.code;
    }
    if (error === null) {
        throw new TypeError("Cannot read properties of null (reading 'code')");
    }
    throw new TypeError("Cannot read properties of undefined (reading 'code')");
}
/** Type guard exception: the former structural annotation did not inspect properties. */
function isErrorObject(value: unknown): value is {
    message?: unknown;
    cause?: unknown;
} {
    return value !== null && typeof value === 'object';
}

function writeDefaultArtifact(handle: FileHandle, content: string, signal: AbortSignal): Promise<void> {
    return handle.writeFile(content, { encoding: 'utf8', signal });
}

function getArtifactSource(mode: DistillResult['mode']): string {
    if (mode === 'session') {
        return 'Source session question and answer';
    }
    return 'Plugin LLM fallback (filtered transcript)';
}

function getSelectedName(value: string | null | undefined): string {
    if (value !== null && value !== undefined) {
        return value;
    }
    return 'unknown (host selected)';
}

function getTranscriptDescription(transcript: DistillResult['transcript']): string {
    if (transcript) {
        return JSON.stringify(transcript);
    }
    return 'not applicable (source session context)';
}

function getRequestDescription(requestId: string | null | undefined): string {
    if (requestId !== null && requestId !== undefined) {
        return requestId;
    }
    return 'not applicable (llm)';
}

function describeError(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}

function getModeDescription(mode?: DistillResult['mode']): string {
    if (mode) {
        return ` [mode=${mode}]`;
    }
    return '';
}

function getSummarizationDescription(transcript: TranscriptStats | null): string {
    if (transcript === null) {
        return 'source session context';
    }
    if (transcript.chunkCount !== undefined && transcript.chunkCount > 1) {
        return `chunked summary / 分段总结 (${transcript.chunkCount} chunks)`;
    }
    return 'single chunk summary (1 chunk)';
}
