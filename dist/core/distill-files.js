// STYLE.md exception: Promise/async-await and generic types retain the existing asynchronous contracts.
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { validateOutputParent } from './distill.js';
/** A directory catalog, never an authority for file existence or safe paths. */
export class DistillFilesCatalog {
    home;
    configured;
    discover;
    warning;
    directories = new Map();
    constructor(home, configured, discover, warning) {
        this.home = home;
        this.configured = configured;
        this.discover = discover;
        this.warning = warning;
    }
    async registry(isCreating) {
        const home = await this.home();
        if (await realpath(home) !== home || !(await lstat(home)).isDirectory()) {
            throw new Error('Unsafe distill catalog home');
        }
        const logs = join(home, 'logs');
        if (isCreating) {
            await mkdir(logs, { recursive: true, mode: 0o700 });
        }
        if (await realpath(logs) !== logs || !(await lstat(logs)).isDirectory()) {
            throw new Error('Unsafe distill catalog directory');
        }
        const path = join(logs, 'trash-distill-directories.jsonl');
        const handle = await open(path, getCatalogFlags(isCreating), 0o600);
        try {
            if (!(await handle.stat()).isFile() || await realpath(path) !== path) {
                throw new Error('Unsafe distill catalog file');
            }
            return { handle, home };
        }
        catch (error) {
            await handle.close();
            throw error;
        }
    }
    async remember(directory, protectedHome) {
        this.directories.set(directory, protectedHome);
        try {
            await validateOutputParent(directory, protectedHome, true);
            const { handle } = await this.registry(true);
            try {
                await handle.writeFile(JSON.stringify({ directory }) + '\n');
            }
            finally {
                await handle.close();
            }
        }
        catch (error) {
            try {
                this.warning(error);
            }
            catch { /* warning is best effort */ }
        } // A saved artifact remains a success.
    }
    async list() {
        const warnings = [];
        const directories = new Map(this.directories);
        let home;
        try {
            const registry = await this.registry(false);
            home = registry.home;
            try {
                for (const line of (await registry.handle.readFile('utf8')).split('\n').filter(Boolean)) {
                    try {
                        const record = JSON.parse(line);
                        if (!record || typeof record !== 'object' || !('directory' in record) || typeof record.directory !== 'string' || !isAbsolute(record.directory)) {
                            throw new Error('Invalid catalog record');
                        }
                        directories.set(resolve(record.directory), home);
                    }
                    catch {
                        warnings.push('Invalid distill directory catalog record');
                    }
                }
            }
            finally {
                await registry.handle.close();
            }
        }
        catch (error) {
            if (getErrorCode(error) !== 'ENOENT') {
                warnings.push('Could not read distill directory catalog');
            }
        }
        try {
            if (home === null || home === undefined) {
                home = await this.home();
            }
        }
        catch { /* each discovered directory has its validated home */ }
        if (home) {
            directories.set(join(dirname(home), 'd-trash-distill'), home);
        }
        if (this.configured) {
            if (!isAbsolute(this.configured)) {
                warnings.push('distillDir must be an absolute path');
            }
            else if (home) {
                directories.set(resolve(this.configured), home);
            }
            else {
                warnings.push('Cannot validate distillDir without a stat-derived home');
            }
        }
        try {
            for (const entry of await this.discover()) {
                directories.set(entry.directory, entry.protectedHome);
            }
        }
        catch {
            warnings.push('Could not discover all session output directories');
        }
        const files = [];
        for (const [directory, protectedHome] of directories) {
            try {
                await validateOutputParent(directory, protectedHome, true);
                for (const entry of await readdir(directory, { withFileTypes: true })) {
                    if (!entry.isFile() || !entry.name.endsWith('-distill.md')) {
                        continue;
                    }
                    const path = join(directory, entry.name);
                    let handle;
                    try {
                        handle = await open(path, constants.O_RDONLY | getPlatformFlags());
                        if (!(await handle.stat()).isFile() || await realpath(path) !== path) {
                            throw new Error('Not a canonical regular artifact');
                        }
                        // Stop at the header boundary; never return Markdown body text.
                        const stream = handle.createReadStream({ autoClose: false });
                        const lines = createInterface({ input: stream, crlfDelay: Infinity });
                        const fields = new Map();
                        let isFirst = true, isHeaderComplete = false;
                        try {
                            for await (const line of lines) {
                                if (isFirst) {
                                    isFirst = false;
                                    if (line !== '# Session distillation') {
                                        break;
                                    }
                                }
                                if (line === '- Distillation type: session core') {
                                    isHeaderComplete = true;
                                    break;
                                }
                                for (const name of ['Session ID', 'Mode', 'Generated at', 'Transcript compression']) {
                                    if (line.startsWith(`- ${name}: `)) {
                                        fields.set(name, line.slice(name.length + 4));
                                    }
                                }
                            }
                        }
                        finally {
                            lines.close();
                            stream.destroy();
                        }
                        if (!isHeaderComplete) {
                            continue;
                        }
                        function field(name) { return fields.get(name); }
                        const mode = field('Mode'), generatedAt = field('Generated at');
                        if ((mode !== 'session' && mode !== 'llm') || !generatedAt || !Number.isFinite(Date.parse(generatedAt))) {
                            continue;
                        }
                        const sessionId = JSON.parse(getJsonField(fields, 'Session ID'));
                        if (typeof sessionId !== 'string') {
                            continue;
                        }
                        let transcript = null;
                        if (mode === 'llm') {
                            const value = JSON.parse(getJsonField(fields, 'Transcript compression'));
                            if (!isTranscriptStats(value)) {
                                throw new Error('Invalid artifact statistics');
                            }
                            transcript = value;
                        }
                        files.push({ path, name: basename(path), generatedAt, sessionId, mode, transcript });
                    }
                    catch {
                        warnings.push(`Could not read artifact metadata: ${path}`);
                    }
                    finally {
                        let closing;
                        if (handle !== null && handle !== undefined) {
                            closing = handle.close();
                        }
                        await closing;
                    }
                }
            }
            catch (error) {
                if (getErrorCode(error) !== 'ENOENT') {
                    warnings.push(`Could not scan distill directory: ${directory}`);
                }
            }
        }
        return { files: files.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || a.path.localeCompare(b.path)), warnings };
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
function getJsonField(fields, name) {
    const value = fields.get(name);
    if (value !== null && value !== undefined) {
        return value;
    }
    return 'null';
}
/** Type guard exception: preserve the existing metadata validation and order. */
function isTranscriptStats(value) {
    if (!value || typeof value !== 'object') {
        return false;
    }
    if (!['originalMessages', 'textMessages', 'retainedMessages', 'omittedOldest', 'truncatedMessages', 'inputChars'].every((key) => hasStatistic(value, key) && Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) {
        return false;
    }
    if (!('truncated' in value) || typeof value.truncated !== 'boolean') {
        return false;
    }
    // Old disk artifacts have neither field; never invent historical chunk counts.
    if (!('chunkCount' in value) && !('chunks' in value)) {
        return true;
    }
    if (!('chunkCount' in value) || !Number.isSafeInteger(value.chunkCount) || Number(value.chunkCount) < 1 || Number(value.chunkCount) > 8
        || !('chunks' in value) || !Array.isArray(value.chunks) || value.chunks.length !== value.chunkCount) {
        return false;
    }
    let previousEnd = 0, characters = 0;
    for (const chunk of value.chunks) {
        if (!isTranscriptChunkStats(chunk) || chunk.startMessage <= previousEnd || !('originalMessages' in value) || chunk.endMessage > Number(value.originalMessages)) {
            return false;
        }
        previousEnd = chunk.endMessage;
        characters += chunk.inputChars;
    }
    return 'inputChars' in value && characters + 2 * (value.chunks.length - 1) === value.inputChars;
}
/** Dynamic-key type guard is required for parsed JSON; it performs the same `in` check. */
function hasStatistic(value, key) { return key in value; }
function getCatalogFlags(isCreating) {
    let flags;
    if (isCreating) {
        flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND;
    }
    else {
        flags = constants.O_RDONLY;
    }
    return flags | getPlatformFlags();
}
function getPlatformFlags() {
    if (process.platform === 'win32') {
        return 0;
    }
    return constants.O_NOFOLLOW | constants.O_NONBLOCK;
}
function isTranscriptChunkStats(value) {
    if (!value || typeof value !== 'object') {
        return false;
    }
    if (!['startMessage', 'endMessage', 'inputChars'].every((key) => hasStatistic(value, key) && Number.isSafeInteger(value[key]) && Number(value[key]) > 0)) {
        return false;
    }
    return hasStatistic(value, 'startMessage') && hasStatistic(value, 'endMessage') && Number(value.endMessage) >= Number(value.startMessage)
        && hasStatistic(value, 'inputChars') && Number(value.inputChars) <= 12000 && 'truncated' in value && typeof value.truncated === 'boolean';
}
