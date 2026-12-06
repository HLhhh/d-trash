// STYLE.md exception: Promise/async-await and generic types retain the existing asynchronous contracts.
import { mkdir, lstat, open, realpath, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CHUNK_MAX_OUTPUT_CHARS, SUMMARY_MAX_OUTPUT_CHARS, compressTranscript } from './distill-transcript.js';
import { distillTurn, DistillTurnError, validateSummary } from './distill-turn.js';
export class DistillError extends Error {
    stage;
    mode;
    constructor(stage, id, reason, mode) {
        super(`Distill [${stage}] (${id})${getModeDescription(mode)}: ${describeError(reason)}`, { cause: reason });
        this.stage = stage;
        this.mode = mode;
    }
}
/** Keep diagnostic messages/causes; discard body-bearing fields and echoed payloads. */
export function distillFailureReason(error) {
    const seen = new Set(), messages = [], payloads = new Set();
    function collectPayload(value, visited = new Set()) {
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
    let value = error;
    while (value !== undefined && !seen.has(value)) {
        seen.add(value);
        let object;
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
    const normalized = [];
    for (let message of messages) {
        for (const payload of [...payloads].sort((a, b) => b.length - a.length)) {
            message = message.split(payload).join('[body omitted]');
        }
        // A provider may append labelled text or a Markdown/transcript block to its diagnosis.
        message = message.replace(/\b(?:transcript|summary|prompt|response\s*body|body|content|credential|api[_ -]?key|token)\s*[:=][\s\S]*/gi, '[body omitted]')
            .replace(/\r?\n(?=(?:#{1,6}\s|```|(?:user|assistant|system)\s*:))[\s\S]*/gi, ' [body block omitted]');
        if (!normalized.some((previous) => previous.includes(message))) {
            normalized.push(message);
        }
    }
    return normalized.join('; cause: ') || 'Unknown distillation error';
}
/** Abort waiting even for a defective injected service; consume late rejection. */
export async function abortable(job, signal) {
    if (signal.aborted) {
        void job.catch(() => { });
        signal.throwIfAborted();
    }
    let listener;
    const aborted = new Promise((_, reject) => {
        listener = function rejectAborted() { reject(signal.reason); };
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
function isWithin(parent, child) {
    const tail = relative(parent, child);
    return !tail || (!tail.startsWith(`..${sep}`) && tail !== '..' && !isAbsolute(tail));
}
/** Re-evaluate the nearest existing parent before any directory creation.
 * A rejected path is only reported; never guess which directories to remove.
 */
export async function validateOutputParent(directory, protectedHome, isExistingRequired = false) {
    let parent = directory;
    for (;;) {
        try {
            await lstat(parent);
            break;
        }
        catch (error) {
            if (isExistingRequired || getErrorCode(error) !== 'ENOENT') {
                throw error;
            }
            const upper = resolve(parent, '..');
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
export async function selectDistillDirectory(source, configured = '') {
    const candidates = [];
    if (configured) {
        candidates.push(configured);
    }
    else if (source.cwd && isAbsolute(source.cwd)) {
        candidates.push(join(source.cwd, 'd-trash-distill'));
    }
    if (source.protectedHome) {
        candidates.push(join(dirname(source.protectedHome), 'd-trash-distill'));
    }
    const failures = [];
    for (const candidate of candidates) {
        try {
            if (!isAbsolute(candidate)) {
                throw new Error('distillDir must be an absolute path');
            }
            const directory = resolve(candidate);
            await validateOutputParent(directory, source.protectedHome);
            return directory;
        }
        catch (error) {
            failures.push(error);
        }
    }
    throw new Error('产物默认目录位于 DSH 持久化目录内或不可用，请配置 distillDir 到绝对目录 / Output directory is protected or unavailable; configure an absolute distillDir outside the DSH persistence home', { cause: new AggregateError(failures, failures.map(String).join('; ')) });
}
/** In-session question + artifact lifecycle. No marker/Workspace write APIs. */
export class SessionDistiller {
    read;
    resolveAgent;
    directory;
    timeoutMs;
    writeArtifact;
    llm;
    readTranscript;
    stop = new AbortController();
    constructor(read, resolveAgent, directory = '', timeoutMs = 300000, writeArtifact = writeDefaultArtifact, llm, readTranscript) {
        this.read = read;
        this.resolveAgent = resolveAgent;
        this.directory = directory;
        this.timeoutMs = timeoutMs;
        this.writeArtifact = writeArtifact;
        this.llm = llm;
        this.readTranscript = readTranscript;
    }
    readFallbackTranscript(id, signal, exclusions) {
        if (this.readTranscript !== null && this.readTranscript !== undefined) {
            return this.readTranscript(id, signal, exclusions);
        }
        throw new TypeError('this.readTranscript is not a function');
    }
    getLlm() {
        if (this.llm !== null && this.llm !== undefined) {
            return this.llm;
        }
        if (this.llm === null) {
            throw new TypeError("Cannot read properties of null (reading 'summarize')");
        }
        throw new TypeError("Cannot read properties of undefined (reading 'summarize')");
    }
    dispose() { this.stop.abort(new Error('Trash Host is unloading')); }
    async run(id) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('Distillation timed out')), this.timeoutMs);
        timer.unref();
        const stopSignal = this.stop.signal;
        function stopping() { controller.abort(stopSignal.reason); }
        this.stop.signal.addEventListener('abort', stopping, { once: true });
        if (this.stop.signal.aborted) {
            stopping();
        }
        const signal = controller.signal;
        let stage = 'read';
        let mode;
        try {
            signal.throwIfAborted();
            const source = await abortable(this.read(id, signal), signal);
            if (source.id !== id) {
                throw new Error('Reader returned a different session');
            }
            stage = 'path';
            const directory = await selectDistillDirectory(source, this.directory);
            stage = 'resolve';
            let found;
            try {
                found = await abortable(Promise.resolve().then(() => this.resolveAgent(id)), signal);
                signal.throwIfAborted();
                if ('error' in found) {
                    throw found.error;
                }
            }
            catch (error) {
                signal.throwIfAborted();
                if (!this.llm || !this.readTranscript) {
                    throw error;
                }
                mode = 'llm';
            }
            let body = '', provider, model, requestId;
            let transcript = null;
            let exclusions;
            if (mode !== 'llm') {
                mode = 'session';
                let agent;
                if (found && 'agent' in found) {
                    agent = found.agent;
                }
                if (!agent || (agent.session === null || agent.session === undefined || agent.session.id !== id) || !agent.options || !agent.ctx || !agent.inbox || typeof agent.send !== 'function') {
                    throw new Error('Session controller did not resolve an Agent for this session');
                }
                stage = 'turn';
                try {
                    const result = await distillTurn(agent, signal);
                    signal.throwIfAborted();
                    body = result.body;
                    requestId = result.requestId;
                    provider = agent.options.provider;
                    model = agent.options.model;
                }
                catch (error) {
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
                const compressed = compressTranscript(await abortable(this.readFallbackTranscript(id, signal, exclusions), signal), exclusions);
                transcript = compressed.stats;
                signal.throwIfAborted();
                stage = 'llm';
                await validateOutputParent(directory, source.protectedHome);
                signal.throwIfAborted();
                let input = compressed.text;
                let phase;
                if (compressed.chunks.length > 1) {
                    const notes = [];
                    for (const [index, chunk] of compressed.chunks.entries()) {
                        stage = `llm/chunk/${index + 1}`;
                        await validateOutputParent(directory, source.protectedHome);
                        signal.throwIfAborted();
                        const extracted = await abortable(this.getLlm().summarize(chunk.text, signal, 'chunk'), signal);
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
                const summary = await abortable(this.getLlm().summarize(input, signal, phase), signal);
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
            const now = new Date().toISOString();
            const shortId = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || createHash('sha256').update(id).digest('hex').slice(0, 12);
            const stem = `${now.slice(0, 10)}-${shortId}`;
            // An exclusive file keeps earlier results intact, including other Hosts.
            let file = join(directory, `${stem}-distill.md`);
            let handle;
            try {
                handle = await open(file, 'wx', 0o600);
            }
            catch (error) {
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
            catch (error) {
                await handle.close().catch(() => { });
                await unlink(file).catch(() => { });
                throw error;
            }
            return { path: file, mode, provider, model, transcript, summary: body.slice(0, 240) };
        }
        catch (error) {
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
function isErrorPropertyReceiver(error) {
    return error !== null && error !== undefined;
}
function getErrorCode(error) {
    if (isErrorPropertyReceiver(error)) {
        return error.code;
    }
    if (error === null) {
        throw new TypeError("Cannot read properties of null (reading 'code')");
    }
    throw new TypeError("Cannot read properties of undefined (reading 'code')");
}
/** Type guard exception: the former structural annotation did not inspect properties. */
function isErrorObject(value) {
    return value !== null && typeof value === 'object';
}
function writeDefaultArtifact(handle, content, signal) {
    return handle.writeFile(content, { encoding: 'utf8', signal });
}
function getArtifactSource(mode) {
    if (mode === 'session') {
        return 'Source session question and answer';
    }
    return 'Plugin LLM fallback (filtered transcript)';
}
function getSelectedName(value) {
    if (value !== null && value !== undefined) {
        return value;
    }
    return 'unknown (host selected)';
}
function getTranscriptDescription(transcript) {
    if (transcript) {
        return JSON.stringify(transcript);
    }
    return 'not applicable (source session context)';
}
function getRequestDescription(requestId) {
    if (requestId !== null && requestId !== undefined) {
        return requestId;
    }
    return 'not applicable (llm)';
}
function describeError(error) {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}
function getModeDescription(mode) {
    if (mode) {
        return ` [mode=${mode}]`;
    }
    return '';
}
function getSummarizationDescription(transcript) {
    if (transcript === null) {
        return 'source session context';
    }
    if (transcript.chunkCount !== undefined && transcript.chunkCount > 1) {
        return `chunked summary / 分段总结 (${transcript.chunkCount} chunks)`;
    }
    return 'single chunk summary (1 chunk)';
}
