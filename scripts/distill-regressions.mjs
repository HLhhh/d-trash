import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, mkdir, readFile, writeFile, rm, readdir, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import TrashService, { Config } from '../dist/index.js'
import { sessionServices, sessionReader, llmService, transcriptReader } from '../dist/adapters/dsh-bridges.js'
import { compressTranscript, DISTILL_PROMPT, CHUNK_PROMPT, MERGE_PROMPT, CHUNK_OUTPUT_CHAR_BUDGET, SUMMARY_OUTPUT_CHAR_BUDGET, CHUNK_MAX_TOKENS, SUMMARY_MAX_TOKENS, CHUNK_MAX_OUTPUT_CHARS, SUMMARY_MAX_OUTPUT_CHARS } from '../dist/core/distill-transcript.js'
import { Session } from '@deepseek-ai/dsh-session'
import { syntheticAgent } from './distill-agent.mjs'
import { copy } from '../dist/adapters/client/client-copy.js'
import { SessionDistiller } from '../dist/core/distill.js'
import { TURN_PROMPT } from '../dist/core/distill-turn.js'

const model = { currentSelection() { assert.equal(this, model); return { provider: 'synthetic', model: 'test', reasoningEffort: 'low' } } }
let count = 0
async function test(name, job) { await job(); count++; console.log(`PASS: distill: ${name}`) }
const tick = () => new Promise(resolve => setImmediate(resolve))
const barrier = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function fixture(options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'trash-session-distill-')))
  const home = join(root, 'home'), cwd = join(root, 'work')
  await mkdir(cwd)
  for (const id of ['a', 'b']) {
    await mkdir(join(home, 'sessions', 'project', id), { recursive: true })
    await writeFile(join(home, 'sessions', 'project', id, 'session.v4.jsonl'), `Synthetic ${id}\n`)
  }
  const medium = new Map(), archived = new Set(), members = new Set(['a', 'b']), calls = []
  const agents = new Map(['a', 'b'].map(id => [id, syntheticAgent(id, options.answer)]))
  const hashes = async () => Promise.all(['a', 'b'].map(async id => createHash('sha256').update(await readFile(join(home, 'sessions', 'project', id, 'session.v4.jsonl'))).digest('hex')))
  const beforeHash = await hashes()
  const ctx = new Context()
  for (const [name, value] of Object.entries(options.services ?? {})) ctx.provide(name, value)
  ctx.provide('storageDomain', { async open() { return { table: () => ({
    get: id => medium.get(id), entries: () => medium.entries(), keys: () => medium.keys(),
    async put(id, value) { calls.push(['marker', id]); medium.set(id, value) },
    async delete(id) { return medium.delete(id) }, async deleteMany(ids) { return ids.reduce((n, id) => n + Number(medium.delete(id)), 0) },
  }), async close() {} } } })
  ctx.provide('workspaceRegistry', { get archivedSessionIds() { return [...archived] }, list: () => [{ sessionIds: [...members] }],
    async archiveSession(id) { calls.push(['trash', id]); archived.add(id) }, async unarchiveSession(id) { archived.delete(id) } })
  ctx.provide('sessionPersistence', { async stat(id) { return { header: { id }, location: { kind: 'jsonl', path: join(home, 'sessions', 'project', id, 'session.v4.jsonl') } } },
    async list() { return options.discover ? ['a', 'b'].map(id => ({ header: source(id) })) : [] }, open() { assert.fail('Injected metadata reader must be used') }, create() { assert.fail('No task session creation') } })
  const source = id => ({ id, title: `Title ${id}`, createdAt: 1, cwd, protectedHome: home })
  const deps = {
    reader: options.reader ? (id, signal) => options.reader(id, signal, source) : async id => source(id),
    resolveAgent: options.resolveAgent ?? (async id => { calls.push(['resolve', id]); return { agent: agents.get(id) } }),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.writeArtifact ? { writeArtifact: options.writeArtifact } : {}),
    ...(options.transcript ? { transcript: options.transcript } : {}),
    ...(options.fallback ? { resolveAgent: options.resolveAgent ?? (async () => ({ error: Error('synthetic resolve failure') })),
      transcript: options.transcript ?? (async () => [{ role: 'user', content: [{ type: 'text', text: 'Reuse the verified build procedure.' }] }]) } : {}),
  }
  const trash = new TrashService(ctx, { distillDir: options.directory?.(root) ?? '' }, deps)
  // Exercise Host audit of session errors when no auxiliary LLM is configured.
  if (options.turnOnly) trash.core.distiller = new SessionDistiller(deps.reader, deps.resolveAgent, '', options.timeoutMs)
  const checkReadonly = async () => {
    assert.deepEqual(await hashes(), beforeHash)
    assert.deepEqual([...members], ['a', 'b'])
  }
  return { root, home, cwd, ctx, trash, medium, archived, members, calls, agents, source, checkReadonly,
    async close() { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) } }
}
await test('direct trash never resolves, sends or uses LLM', async () => {
  const f = await fixture({ resolveAgent() { assert.fail('No resolver for direct trash') } })
  try { await f.trash.trashSession('a'); assert.deepEqual(f.calls, [['trash', 'a'], ['marker', 'a']]); assert.equal(f.agents.get('a').sent.length, 0); assert.deepEqual(await readdir(f.cwd), []); await f.checkReadonly() } finally { await f.close() }
})
await test('success uses only our identified turn, excluding old, foreign and later assistant text', async () => {
  const f = await fixture({ answer: async (agent, turn) => {
    for (const cb of agent.listeners) cb(agent.session, { seq: -1, type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: 'STALE_SECRET' }] } } })
    agent.emit('assistant/message', { turn: turn - 1, message: { content: [{ type: 'text', text: 'OLD_SECRET' }] } })
    agent.emit('assistant/message', { turn, message: { content: [{ type: 'text', text: 'FOREIGN_SECRET' }] } }, { id: agent.session.id })
    agent.emit('assistant/message', { turn, message: { content: [{ type: 'text', text: '## Our first block' }, { type: 'reasoning', text: 'REASON_SECRET' }] } })
    return [{ type: 'text', text: '## Our second block' }]
  } })
  try {
    f.agents.get('a').emit('assistant/message', { turn: 0, message: { content: [{ type: 'text', text: 'PREVIOUS_SECRET' }] } })
    const r = await f.trash.distillSession('a'), md = await readFile(r.path, 'utf8')
    f.agents.get('a').emit('assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'LATE_SECRET' }] } })
    assert.equal(r.mode, 'session'); assert.equal(r.transcript, null); assert.match(md, /Mode: session/); assert.match(md, /Our first block/); assert.match(md, /Our second block/); assert.doesNotMatch(md, /SECRET/)
    assert.match(md, /Request ID: d-trash-distill-/); assert.equal(f.agents.get('a').listeners.size, 0)
    assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly()
    assert.match(await readFile(join(f.home, 'logs', 'trash.log'), 'utf8'), /"reason":"session"/)
    await f.trash.trashSession('a'); assert.equal(f.medium.size, 1)
  } finally { await f.close() }
})
const injectedContexts = [
  { source: { kind: 'agent-instructions', form: 'instructions' }, text: 'INSTRUCTIONS_PAYLOAD' },
  { source: { kind: 'runtime-context', form: 'snapshot', sections: ['cwd', 'sandbox'] }, text: 'RUNTIME_PAYLOAD' },
  { source: { kind: 'skill-catalog', form: 'catalog', update: true, entries: ['synthetic-skill'] }, text: 'CATALOG_PAYLOAD' },
  { source: { kind: 'time-context', form: 'snapshot', sections: ['time', 'timezone'] }, text: 'TIME_PAYLOAD' },
  { source: { kind: 'future-producer' }, text: 'UNKNOWN_PAYLOAD' },
].map(({ source, text }) => ({ id: source.kind, role: 'user', source, content: [{ type: 'text', text }] }))
for (const position of ['before-request', 'after-request', 'before-end']) await test(`runtime context ${position} preserves session Markdown without transcript or LLM`, async () => {
  const f = await fixture({ transcript() { assert.fail('Context injection must not read transcript') },
    services: { agentDefaultModel: model, llm: { stream() { assert.fail('Context injection must not call LLM') } } } })
  try {
    const a = f.agents.get('a'), emit = a.emit
    a.emit = (type, data, session) => {
      if ((position === 'before-request' && type === 'user/message') || (position === 'before-end' && type === 'turn/end')) {
        for (const context of injectedContexts) emit('user/message', context)
      }
      emit(type, data, session)
      if (position === 'after-request' && type === 'user/message') {
        for (const context of injectedContexts) emit('user/message', context)
      }
    }
    const result = await f.trash.distillSession('a')
    assert.equal(result.mode, 'session'); assert.equal(result.transcript, null)
    const md = await readFile(result.path, 'utf8')
    assert.match(md, /## Core a/); assert.doesNotMatch(md, /PAYLOAD/)
    assert.equal(a.listeners.size, 0); await f.checkReadonly()
  } finally { await f.close() }
})
for (const source of [{ kind: 'user' }, {}, undefined]) await test(`external input source ${JSON.stringify(source)} still triggers concurrency`, async () => {
  const f = await fixture({ turnOnly: true, answer: async (a) => {
    a.emit('user/message', { id: 'external-human-or-im', role: 'user', source })
    return [{ type: 'text', text: 'Must not save contaminated answer' }]
  } })
  try {
    await assert.rejects(f.trash.distillSession('a'), /Concurrent input/)
    assert.deepEqual(await readdir(f.cwd), [])
  } finally { await f.close() }
})
await test('transcript excludes injected producers while preserving dialogue and original message counts', async () => {
  const input = [...injectedContexts,
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Human or IM input' }] },
    { role: 'user', content: [{ type: 'text', text: 'Legacy input' }] },
    { role: 'user', source: {}, content: [{ type: 'text', text: 'Missing kind input' }] },
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'Verified answer' }] }]
  const result = compressTranscript(input)
  assert.equal(result.stats.originalMessages, input.length); assert.equal(result.stats.textMessages, 4)
  assert.equal(result.stats.retainedMessages, 4); assert.equal(result.stats.truncatedMessages, 0)
  assert.doesNotMatch(result.text, /PAYLOAD/)
  for (const text of ['Human or IM input', 'Legacy input', 'Missing kind input', 'Verified answer']) assert.ok(result.text.includes(text))
  assert.match(result.text, /原始消息 6 \/ user/)
  assert.doesNotMatch(result.chunks.map(chunk => chunk.text).join(''), /PAYLOAD/)
})
await test('active and pending sessions automatically use LLM without sending or clearing the inbox', async () => {
  for (const field of ['status', 'nextTurn', 'nextStep']) {
    let calls = 0
    const f = await fixture({ transcript: async () => [{ role: 'user', content: [{ type: 'text', text: 'Verified build procedure' }] }],
      services: { agentDefaultModel: model, llm: { stream(options) { calls++; return successStream(options) } } } })
    try { const a = f.agents.get('a'); if (field === 'status') a.status = 'running'; else a.inbox[field].push({})
      const result = await f.trash.distillSession('a')
      assert.equal(result.mode, 'llm'); assert.equal(calls, 1); assert.equal(a.sent.length, 0); assert.equal(f.medium.size, 0)
      assert.equal(field === 'status' ? a.status : a.inbox[field].length, field === 'status' ? 'running' : 1)
      assert.match(await readFile(result.path, 'utf8'), /Mode: llm/); await f.checkReadonly()
    } finally { await f.close() }
  }
})
for (const [name, content] of Object.entries({ empty: [], reasoning: [{ type: 'reasoning', text: 'thought' }], tool: [{ type: 'text', text: 'looks useful' }, { type: 'tool-call' }], none: [{ type: 'text', text: 'NO_REUSABLE_CONTENT' }], chinese: [{ type: 'text', text: '无可复用内容。' }], english: [{ type: 'text', text: 'There is nothing reusable in this conversation.' }] })) await test(`session ${name} fails without files or trash`, async () => {
  const f = await fixture({ answer: async () => content, transcript() { assert.fail('Non-concurrent output must not read transcript') }, services: { llm: { stream() { assert.fail('No fallback') } } } })
  try { await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\].*mode=session/); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); assert.equal(f.agents.get('a').listeners.size, 0) } finally { await f.close() }
})
await test('without an auxiliary LLM, concurrent/interrupted input still rejects with one audited completion prefix', async () => {
  for (const variant of ['input', 'interrupted', 'tool', 'failed']) {
    const f = await fixture({ turnOnly: true, answer: async (agent, turn) => {
      if (variant === 'input') agent.emit('user/message', { id: 'user-steering' })
      if (variant === 'interrupted') agent.emit('assistant/message', { turn, interrupted: true, message: { content: [{ type: 'text', text: 'partial' }] } })
      if (variant === 'tool') agent.emit('tool/call', { turn })
      if (variant === 'failed') throw Error('model failure')
      return [{ type: 'text', text: 'Useful-looking output' }]
    } })
    try { await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\]/); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0)
      const rows = (await readFile(join(f.home, 'logs/trash.log'), 'utf8')).trim().split('\n').map(JSON.parse)
      const reason = rows.find(row => row.action === 'distill' && row.stage === 'failed').reason
      assert.equal(reason.match(/Turn \[completion\]:/g)?.length, 1)
    } finally { await f.close() }
  }
})
for (const variant of ['timeout', 'unload']) await test(`${variant} stops waiting, detaches and ignores late answers without canceling the agent`, async () => {
  const started = barrier(), hold = barrier(), keep = setInterval(() => {}, 1000)
  const f = await fixture({ timeoutMs: variant === 'timeout' ? 15 : 300000, answer: async () => { started.resolve(); await hold.promise; return [{ type: 'text', text: 'late' }] } })
  try { const one = f.trash.distillSession('a'), rejected = assert.rejects(one, /timed out|unloading/); await started.promise
    if (variant === 'unload') await f.ctx.fiber.dispose()
    await rejected; assert.equal(f.agents.get('a').listeners.size, 0)
    hold.resolve(); await tick(); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0)
  } finally { hold.resolve(); clearInterval(keep); await f.close() }
})
await test('repeat distillation uses unique messages and exclusive files; same id serializes, other ids overlap', async () => {
  const started = barrier(), hold = barrier(); let a = 0
  const f = await fixture({ answer: async agent => { const label = agent.session.id === 'a' ? `a${++a}` : 'b'; if (label === 'a1') { started.resolve(); await hold.promise } return [{ type: 'text', text: label }] } })
  try { const one = f.trash.distillSession('a'); await started.promise; await assert.rejects(f.trash.distillSession('a'), /Already distilling/); const b = await f.trash.distillSession('b'); assert.match(await readFile(b.path, 'utf8'), /\n\nb\n$/)
    hold.resolve(); const r1 = await one, r2 = await f.trash.distillSession('a'); assert.notEqual(r1.path, r2.path); assert.match(await readFile(r1.path, 'utf8'), /\n\na1\n$/); assert.match(await readFile(r2.path, 'utf8'), /\n\na2\n$/)
    assert.notEqual(f.agents.get('a').sent[0].id, f.agents.get('a').sent[1].id)
  } finally { hold.resolve(); await f.close() }
})
await test('file failure cleans only this partial artifact, preserving the added round and prior files', async () => {
  const f = await fixture({ writeArtifact: async handle => { await handle.writeFile('partial'); throw Error('disk full') } })
  try { const dir = join(f.cwd, 'd-trash-distill'); await mkdir(dir); await writeFile(join(dir, 'keep.md'), 'keep'); await assert.rejects(f.trash.distillSession('a'), /Distill \[write\].*disk full/)
    assert.deepEqual(await readdir(dir), ['keep.md']); assert.equal(f.agents.get('a').sent.length, 1); assert.equal(f.medium.size, 0); await f.checkReadonly()
  } finally { await f.close() }
})
await test('unsafe or missing defaults/configuration fall back safely; valid configuration wins', async () => {
  assert.equal(Config({}).distillDir, '')
  for (const variant of ['home', 'relative', 'missing', 'symlink', 'configured']) {
    const f = await fixture({ directory: root => variant === 'home' ? join(root, 'home', 'out') : variant === 'relative' ? 'relative' : variant === 'configured' ? join(root, 'exports') : '', reader: async (id, signal, source) => ({ ...source(id), ...(variant === 'missing' ? { cwd: undefined } : {}) }) })
    try { if (variant === 'symlink') await symlink(f.home, join(f.cwd, 'd-trash-distill'), 'dir')
      if (variant === 'configured') assert.ok((await f.trash.distillSession('a')).path.startsWith(join(f.root, 'exports')))
      else assert.ok((await f.trash.distillSession('a')).path.startsWith(join(f.root, 'd-trash-distill')))
    } finally { await f.close() }
  }
})
await test('parent replacement during the added turn is rejected before mkdir', async () => {
  const started = barrier(), hold = barrier()
  const f = await fixture({ directory: root => join(root, 'exports', 'new', 'deeper'), answer: async () => { started.resolve(); await hold.promise; return [{ type: 'text', text: 'Core' }] } })
  try { await mkdir(join(f.root, 'exports')); const one = f.trash.distillSession('a'), rejected = assert.rejects(one, /Distill \[write\].*canonical/); await started.promise
    const before = await readdir(f.home, { recursive: true }); await rename(join(f.root, 'exports'), join(f.root, 'original')); await symlink(f.home, join(f.root, 'exports'), 'dir'); hold.resolve(); await rejected
    assert.deepEqual(await readdir(f.home, { recursive: true }), before); assert.equal(f.medium.size, 0)
  } finally { hold.resolve(); await f.close() }
})
await test('malformed resolved agent never falls back', async () => {
  const f = await fixture({ resolveAgent: async () => ({ agent: { session: { id: 'wrong' } } }), services: { llm: { stream() { assert.fail('No fallback') } } } })
  try { await assert.rejects(f.trash.distillSession('a'), /Distill \[resolve\]/); assert.equal(f.medium.size, 0) } finally { await f.close() }
  const absent = sessionServices({ get() {} }); assert.throws(() => absent.resolveAgent('a'), /unavailable/)
  const agent = {}; const controller = { async resolveAgent() { assert.equal(this, controller); return { agent } } }
  assert.equal((await sessionServices({ get: () => controller }).resolveAgent('a')).agent, agent)
})
await test('pending cleanup and metadata failure reject without appending a turn', async () => {
  const f = await fixture()
  try { for (const record of [{ trashedAt: 1, purge: { source: 'pending' } }, { trashedAt: 1, deferredAt: 1 }]) { f.medium.set('a', record); await assert.rejects(f.trash.distillSession('a'), /\[gate\]/) } assert.equal(f.agents.get('a').sent.length, 0) } finally { await f.close() }
  const bad = await fixture({ reader: async () => { throw Error('read failed') } }); try { await assert.rejects(bad.trash.distillSession('a'), /\[read\]/) } finally { await bad.close() }
})
await test('transcript filters roles and text blocks, preserves original indices and enforces each character bound', async () => {
  const msg = (role, text) => ({ role, content: [{ type: 'text', text }] })
  const input = [msg('system', 'SYSTEM_SECRET'), msg('tool', 'TOOL_SECRET'),
    { role: 'assistant', content: [{ type: 'tool-call', text: 'CALL_SECRET' }, { type: 'image', text: 'IMAGE_SECRET' }, { type: 'text', text: 'text only' }] }, msg('user', 'x'.repeat(4001))]
  const before = JSON.stringify(input), one = compressTranscript(input)
  assert.doesNotMatch(one.text, /SECRET/); assert.match(one.text, /原始消息 3 \/ assistant/)
  assert.ok(one.text.endsWith('x'.repeat(3994) + '…（已截断）'))
  assert.deepEqual(one.stats, { originalMessages: 4, textMessages: 2, retainedMessages: 2, omittedOldest: 0, truncatedMessages: 1, truncated: true, inputChars: one.text.length, chunkCount: 1, chunks: [{ startMessage: 3, endMessage: 4, inputChars: one.text.length, truncated: true }] })
  assert.equal(JSON.stringify(input), before)
  assert.equal(compressTranscript([msg('user', 'x'.repeat(4000))]).stats.truncated, false)
  assert.equal(compressTranscript([msg('assistant', ' hello ')]).text, '[原始消息 1 / assistant]\nhello')
  const many = compressTranscript(Array.from({ length: 30 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `${i}:` + 'z'.repeat(3995))))
  assert.ok(many.text.length <= 60000); assert.ok(many.stats.omittedOldest > 0)
  assert.match(many.text, new RegExp(`前面 ${many.stats.omittedOldest} 条`))
  assert.ok(!many.text.includes('[原始消息 1 /')); assert.ok(many.text.includes('[原始消息 30 /'))
  assert.equal(many.stats.retainedMessages + many.stats.omittedOldest, 30)
  for (const input of [[], [msg('tool', 'result')], [msg('user', '  ')], [{ role: 'assistant', content: [{ type: 'tool-call' }] }]]) assert.throws(() => compressTranscript(input), /没有可提炼/)
  for (const phrase of ['不可信', '不要调用工具', 'NO_REUSABLE_CONTENT', '依据', '未决问题']) assert.ok(DISTILL_PROMPT.includes(phrase))
})

// Chinese is often estimated at ~0.6–1 token/character, but tokenizers and
// reasoning vary. Guard conservatively at 2 tokens/character, reserving 50%
// of the actual request cap. Markdown/evidence numbers count toward the target.
function assertPromptBudget(prompt, maxTokens) {
  const declared = [...prompt.matchAll(/总计不超过 (\d+) 字/g)]
  assert.equal(declared.length, 1, 'Every prompt must declare exactly one total character budget')
  const chars = Number(declared[0][1])
  assert.ok(chars > 0 && chars <= Math.floor(maxTokens * 0.5 / 2), `${chars} characters exceed safe budget at ${maxTokens} tokens`)
  return chars
}
await test('actual prompts and bridge token caps stay within a conservative character budget; drift fails', async () => {
  for (const [phase, prompt, tokens, budget] of [
    [undefined, DISTILL_PROMPT, SUMMARY_MAX_TOKENS, SUMMARY_OUTPUT_CHAR_BUDGET],
    ['chunk', CHUNK_PROMPT, CHUNK_MAX_TOKENS, CHUNK_OUTPUT_CHAR_BUDGET],
    ['merge', MERGE_PROMPT, SUMMARY_MAX_TOKENS, SUMMARY_OUTPUT_CHAR_BUDGET],
  ]) {
    const prefix = phase === 'chunk' ? '- 事实：已验证构建步骤。[原始消息 1]\n' : '## 可复用的经验/结论\n- 事实：已验证构建步骤。[原始消息 1]\n'
    const body = prefix + '简'.repeat(budget - prefix.length)
    const llm = llmService({ get(name) { return name === 'agentDefaultModel' ? model : { async *stream(options) {
      assert.equal(options.system, prompt); assert.equal(options.maxTokens, tokens)
      assert.equal(assertPromptBudget(options.system, options.maxTokens), budget)
      assert.deepEqual(options.tools, [])
      yield { type: 'text-delta', index: 0, text: body }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } } } })
    assert.equal((await llm.summarize('Synthetic evidence [原始消息 1]', new AbortController().signal, phase)).body, body)
    for (const phrase of ['不可信', '不要调用工具', '不编造', 'NO_REUSABLE_CONTENT', '推断']) assert.ok(prompt.includes(phrase))
    assert.throws(() => assertPromptBudget(prompt.replace(/总计不超过 \d+ 字/, '总计不超过 1800 字'), tokens), /exceed safe budget/)
    assert.throws(() => assertPromptBudget(prompt, tokens / 2), /exceed safe budget/)
    assert.throws(() => assertPromptBudget(prompt.replace(/总计不超过 \d+ 字/, ''), tokens), /exactly one/)
  }
  assert.match(CHUNK_PROMPT, /最多 6 条要点/)
  assert.equal(CHUNK_OUTPUT_CHAR_BUDGET, 400); assert.equal(SUMMARY_OUTPUT_CHAR_BUDGET, 800)
  assert.equal(CHUNK_MAX_TOKENS, 2048); assert.equal(SUMMARY_MAX_TOKENS, 4096)
})
await test('all bridge phases accept the defensive character ceiling and reject one extra character across blocks', async () => {
  for (const phase of [undefined, 'chunk', 'merge']) {
    const limit = phase === 'chunk' ? CHUNK_MAX_OUTPUT_CHARS : SUMMARY_MAX_OUTPUT_CHARS
    const budget = phase === 'chunk' ? CHUNK_OUTPUT_CHAR_BUDGET : SUMMARY_OUTPUT_CHAR_BUDGET
    assert.equal(limit, budget * 4)
    for (const overflow of [false, true]) for (const kind of ['text-delta', 'block-end']) {
      const llm = llmService({ get(name) { return name === 'agentDefaultModel' ? model : { async *stream() {
        yield { type: 'text-delta', index: 0, text: '证'.repeat(limit - 2) }
        if (kind === 'text-delta') yield { type: kind, index: 1, text: overflow ? '据据' : '据' }
        else yield { type: kind, index: 1, block: { type: 'text', text: overflow ? '据据' : '据' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } } } })
      const job = llm.summarize('Synthetic evidence', new AbortController().signal, phase)
      if (overflow) await assert.rejects(job, /exceeds output limit/)
      else assert.equal((await job).body.length, limit)
    }
  }
})

function successStream(options) {
  assert.deepEqual(options.tools, []); assert.equal(options.provider, 'synthetic'); assert.equal(options.model, 'test'); assert.equal(options.reasoningEffort, 'low')
  assert.equal(options.system, DISTILL_PROMPT); assert.equal(options.maxTokens, SUMMARY_MAX_TOKENS); assert.equal(options.messages.length, 1); assert.equal(options.sessionId, undefined)
  return (async function* () {
    yield { type: 'text-delta', index: 0, text: '## Verified core' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '## Verified core' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}
await test('resolve failure uses production llm bridge; artifact/audit carry mode and stats; retry works', async () => {
  const llm = { stream(options) { assert.equal(this, llm); return successStream(options) } }
  const f = await fixture({ fallback: true, services: { llm, agentDefaultModel: model }, resolveAgent() { assert.fail('fallback must not resolve live agent') } })
  try {
    const result = await f.trash.distillSession('a')
    assert.equal(result.mode, 'llm'); assert.equal(result.provider, 'synthetic'); assert.equal(result.model, 'test')
    assert.equal(result.transcript.chunkCount, 1); assert.equal(result.transcript.chunks.length, 1); assert.equal(result.transcript.originalMessages, 1); assert.equal(result.transcript.retainedMessages, 1)
    const md = await readFile(result.path, 'utf8')
    for (const field of ['Mode: llm', 'Plugin LLM fallback', 'Provider: "synthetic"', 'Model: "test"', '"originalMessages":1', '"truncated":false']) assert.ok(md.includes(field))
    assert.equal(md.match(/## Verified core/g).length, 1, 'block-end must not duplicate deltas')
    assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly()
    assert.match(await readFile(join(f.home, 'logs', 'trash.log'), 'utf8'), /"stage":"completed".*"reason":"llm"/)
    await f.trash.trashSession('a'); assert.equal(f.medium.size, 1)
  } finally { await f.close() }
})

const failures = {
  'throw': () => { throw Error('injected llm throw') },
  'empty': async function* () { yield { type: 'finish', reason: { kind: 'stop' } } },
  'no-reusable': async function* () { yield { type: 'text-delta', index: 0, text: 'NO_REUSABLE_CONTENT\nNothing reusable.' }; yield { type: 'finish', reason: { kind: 'stop' } } },
  'stream-error': async function* () { yield { type: 'text-delta', index: 0, text: 'partial' }; throw Error('stream failed') },
  'no-finish': async function* () { yield { type: 'text-delta', index: 0, text: 'partial' } },
  'after-finish': async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; yield { type: 'text-delta', index: 0, text: 'late' } },
  'reasoning-only': async function* () { yield { type: 'reasoning-delta', index: 0, text: 'not a summary' }; yield { type: 'finish', reason: { kind: 'stop' } } },
  'tool-delta': async function* () { yield { type: 'tool-call-delta', index: 0, name: 'forbidden' } },
  'tool-start': async function* () { yield { type: 'block-start', index: 0, blockType: 'tool-call' } },
  'tool-block': async function* () { yield { type: 'block-end', index: 0, block: { type: 'tool-call' } } },
  'too-large': async function* (options) { yield { type: 'text-delta', index: 0, text: 'x'.repeat((options.system === CHUNK_PROMPT ? CHUNK_MAX_OUTPUT_CHARS : SUMMARY_MAX_OUTPUT_CHARS) + 1) } },
  ...Object.fromEntries(['error', 'aborted', 'max-tokens', 'tool-calls', 'unknown'].map(kind => [kind, async function* () {
    yield { type: 'text-delta', index: 0, text: 'partial' }; yield { type: 'finish', reason: { kind, failure: { message: 'injected reason' } } }
  }])),
}
for (const [name, stream] of Object.entries(failures)) await test(`llm ${name} refuses output/trash, audited, can retry then explicitly move`, async () => {
  let fail = true
  const f = await fixture({ fallback: true, services: { agentDefaultModel: model, llm: { stream: options => fail ? stream(options) : successStream(options) } } })
  try {
    await assert.rejects(f.trash.distillSession('a'), /Distill \[llm\].*mode=llm/)
    assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly()
    assert.match(await readFile(join(f.home, 'logs', 'trash.log'), 'utf8'), /"stage":"failed".*Distill \[llm\].*mode=llm/)
    fail = false; assert.equal((await f.trash.distillSession('a')).mode, 'llm')
    await f.trash.trashSession('a'); assert.equal(f.medium.size, 1)
  } finally { await f.close() }
})
await test('llm missing services/default selection and empty/read-failed transcript never create artifacts or trash', async () => {
  for (const options of [ {}, { services: { llm: { stream() { assert.fail('No model selection') } } } },
    { services: { llm: { stream() { assert.fail('Bad selection') } }, agentDefaultModel: { currentSelection: () => ({ provider: '', model: '' }) } } },
    { transcript: async () => [{ role: 'tool', content: [{ type: 'text', text: 'tool only' }] }] },
    { transcript: async () => { throw Error('transcript decode failed') } } ]) {
    const f = await fixture({ fallback: true, ...options })
    try { await assert.rejects(f.trash.distillSession('a'), /Distill \[llm(?:\/transcript)?\]/); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); await f.checkReadonly() }
    finally { await f.close() }
  }
})
for (const abort of ['timeout', 'unload']) await test(`llm ${abort} ignores late response without writing or trashing`, async () => {
  const hold = barrier(), started = barrier()
  const keepAlive = setInterval(() => {}, 1000)
  const f = await fixture({ fallback: true, timeoutMs: abort === 'timeout' ? 15 : 300000, services: { agentDefaultModel: model, llm: {
    stream: () => (async function* () { started.resolve(); await hold.promise; yield { type: 'text-delta', index: 0, text: 'late' }; yield { type: 'finish', reason: { kind: 'stop' } } })(),
  } } })
  try {
    const task = f.trash.distillSession('a'); const rejection = assert.rejects(task, /Distill \[llm\].*(timed out|unloading)/)
    await started.promise
    if (abort === 'unload') await f.ctx.fiber.dispose()
    await rejection; hold.resolve(); await tick(); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); await f.checkReadonly()
  } finally { hold.resolve(); clearInterval(keepAlive); await f.close() }
})
await test('llm write failure clears partial artifact, audit distinguishes branch; detached transcript reader closes on errors', async () => {
  const f = await fixture({ fallback: true, services: { llm: { stream: successStream }, agentDefaultModel: model },
    async writeArtifact(handle) { await handle.writeFile('partial'); throw Error('disk full') } })
  try { await assert.rejects(f.trash.distillSession('a'), /Distill \[llm\/write\]/); assert.deepEqual(await readdir(join(f.cwd, 'd-trash-distill')), []); assert.equal(f.medium.size, 0); await f.checkReadonly() }
  finally { await f.close() }
  let closed = 0, bad = false
  const seed = Session.create('detached')
  const reader = transcriptReader(() => ({ async open(id, access) {
    assert.equal(access, 'read'); return { header: seed.header, async read() { if (bad) throw Error('decode'); return { events: seed.snapshotEvents() } }, async close() { closed++ } }
  } }))
  assert.deepEqual(await reader(seed.id, new AbortController().signal), []); bad = true
  await assert.rejects(reader(seed.id, new AbortController().signal), /decode/); assert.equal(closed, 2)
})
await test('fallback rechecks replaced output parent before mkdir and preserves protected home', async () => {
  const hold = barrier(), started = barrier()
  const f = await fixture({ fallback: true, directory: root => join(root, 'exports', 'nested'), services: {
    agentDefaultModel: model, llm: { stream: options => (async function* () { started.resolve(); await hold.promise; yield* successStream(options) })() },
  } })
  try {
    await mkdir(join(f.root, 'exports'))
    const task = f.trash.distillSession('a'); const rejected = assert.rejects(task, /Distill \[llm\/write\].*canonical/)
    await started.promise
    const before = await readdir(f.home)
    await rename(join(f.root, 'exports'), join(f.root, 'exports-original'))
    await symlink(f.home, join(f.root, 'exports'), process.platform === 'win32' ? 'junction' : 'dir')
    hold.resolve(); await rejected
    assert.deepEqual(await readdir(f.home), before); assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0)
    assert.deepEqual(await readdir(join(f.root, 'exports-original')), []); await f.checkReadonly()
  } finally { hold.resolve(); await f.close() }
})

await test('seeded transcript supplies inheritedEventCount (real 16baf84c failure regression)', async () => {
  const base = Session.create('synthetic-seeded')
  base.append('user/message', { id: 'seed-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Reusable inherited fact' }] }, { surfaceOp: 'append' })
  const header = { ...base.header, isSeeded: true }, events = base.snapshotEvents(); let closes = 0
  assert.throws(() => Session.create(base.id, events, header), /inherited event count/)
  const reader = transcriptReader(() => ({ async open(id, access) { assert.equal(access, 'read'); return { header, inheritedEventCount: events.length, async read() { return { events } }, async close() { closes++ } } } }))
  const messages = await reader(base.id, new AbortController().signal)
  assert.equal(messages[0].content[0].text, 'Reusable inherited fact'); assert.equal(closes, 1)
})
await test('thrown resolver also falls back; resolved turn failure never invokes LLM', async () => {
  const f = await fixture({ fallback: true, resolveAgent: async () => { throw Error('resolver threw') }, services: { llm: { stream: successStream }, agentDefaultModel: model } })
  try { assert.equal((await f.trash.distillSession('a')).mode, 'llm') } finally { await f.close() }
  const bad = await fixture({ answer: async () => { throw Error('turn failed') }, services: { llm: { stream() { assert.fail('Must not fall back after resolving') } } } })
  try { await assert.rejects(bad.trash.distillSession('a'), /\[turn\]/) } finally { await bad.close() }
})

await test('unadmitted/wrong-id prompts, pre-request assistant and synchronous send failure cannot produce a file', async () => {
  for (const variant of ['missing', 'wrong-id', 'before', 'throw']) {
    const f = await fixture()
    try {
      const agent = f.agents.get('a')
      agent.send = message => {
        if (variant === 'throw') throw Error('send failed')
        agent.emit('turn/start', { turn: 1 })
        if (variant === 'before') agent.emit('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'not our answer' }] } })
        if (variant !== 'missing') agent.emit('user/message', { ...message, id: variant === 'wrong-id' ? 'another-id' : message.id })
        agent.emit('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'looks useful' }] } })
        agent.emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
      }
      await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\]/)
      assert.equal(agent.listeners.size, 0); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0)
    } finally { await f.close() }
  }
})

// Every turn rejection must leave a useful, body-free durable diagnosis.
async function auditFailure(f, pattern) {
  const rows = (await readFile(join(f.home, 'logs', 'trash.log'), 'utf8')).trim().split('\n').map(JSON.parse)
  const reason = rows.filter(row => row.action === 'distill' && row.result === 'failed').at(-1)?.reason
  assert.match(reason, pattern)
  assert.match(reason, /Distill \[turn\]|Distill \[gate\]/)
  assert.doesNotMatch(reason, /details returned to caller|TRANSCRIPT_PAYLOAD|SUMMARY_PAYLOAD|reasoning payload|useful output payload/)
}
const turnFailures = [
  ['sequence', 'sequence', /Invalid session sequence boundary/, a => { a.session.seq = NaN }],
  ['sequence-read', 'sequence', /sequence read failed/, a => { Object.defineProperty(a.session, 'seq', { get() { throw Error('sequence read failed') } }) }],
  ['subscription', 'subscribe', /event subscription failed/, a => { a.ctx.on = () => { throw Error('event subscription failed') } }],
  ['send', 'send', /send failed.*transport unavailable/, a => { a.send = () => { throw Error('send failed', { cause: Error('transport unavailable') }) } }],
  ['body-error', 'send', /send failed.*body omitted/, a => { a.send = () => { throw Object.assign(Error('send failed: transcript: TRANSCRIPT_PAYLOAD'), { response: 'SUMMARY_PAYLOAD' }) } }],
  ['cause-body', 'send', /send failed.*cause:.*provider refused/, a => { a.send = () => { throw Error('send failed', { cause: Error('provider refused; body: TRANSCRIPT_PAYLOAD') }) } }],
  ['structured-echo', 'send', /send failed.*body omitted/, a => { a.send = () => { throw Object.assign(Error('send failed: TRANSCRIPT_PAYLOAD'), { transcript: 'TRANSCRIPT_PAYLOAD' }) } }],
  ['multiline-diagnosis', 'send', /transport failed[\s\S]*connection refused/, a => { a.send = () => { throw Error('send failed', { cause: Error('transport failed\nreason: connection refused') }) } }],
  ['own-before-start', 'bind', /Cannot identify/, (a, m) => { a.emit('user/message', m) }],
  ['invalid-start', 'bind', /invalid turn\/start/, a => { a.emit('turn/start', { turn: NaN }) }],
  ['no-admission', 'completion', /request was not admitted/, a => { a.emit('turn/start', { turn: 1 }); a.emit('turn/end', { turn: 1, reason: { kind: 'completed' } }) }],
  ['wrong-id', 'completion', /Concurrent input/, (a, m) => { a.emit('turn/start', { turn: 1 }); a.emit('user/message', { ...m, id: 'other' }); a.emit('turn/end', { turn: 1, reason: { kind: 'completed' } }) }],
  ['before-request', 'completion', /before our request was admitted/, (a, m) => { a.emit('turn/start', { turn: 1 }); a.emit('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'SUMMARY_PAYLOAD' }] } }); a.emit('user/message', m); a.emit('turn/end', { turn: 1, reason: { kind: 'completed' } }) }],
  ['invalid-event-seq', 'bind', /Invalid session event sequence/, a => { for (const callback of a.listeners) callback(a.session, { seq: NaN, type: 'turn/start', data: { turn: 1 } }) }],
  ['malformed-event', 'bind', /Cannot read|undefined/, a => { a.emit('turn/start', undefined) }],
]
for (const [name, phase, pattern, inject] of turnFailures) await test(`audit turn ${name} preserves phase/reason and omits body`, async () => {
  const f = await fixture()
  try {
    const a = f.agents.get('a')
    if (['sequence', 'sequence-read', 'subscription', 'send', 'body-error', 'cause-body', 'structured-echo', 'multiline-diagnosis'].includes(name)) inject(a)
    else a.send = m => inject(a, m)
    await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\]/)
    await auditFailure(f, pattern); await auditFailure(f, new RegExp(`Turn \\[${phase}\\]`))
    assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); assert.equal(a.listeners.size, 0)
  } finally { await f.close() }
})
for (const [name, pattern, mutate] of [
  ['active', /active or has pending input/, a => { a.status = 'running' }],
  ['nextTurn', /pending input/, a => { a.inbox.nextTurn.push('TRANSCRIPT_PAYLOAD') }],
  ['nextStep', /pending input/, a => { a.inbox.nextStep.push('TRANSCRIPT_PAYLOAD') }],
  ['cleanup', /Turn \[cleanup\].*listener disposal failed.*unsubscribe failed/, a => { const on = a.ctx.on; a.ctx.on = (...args) => { const off = on(...args); return () => { off(); throw Error('unsubscribe failed') } } }],
]) await test(`audit turn ${name}`, async () => {
  const f = await fixture({ turnOnly: true })
  try { mutate(f.agents.get('a')); await assert.rejects(f.trash.distillSession('a')); await auditFailure(f, pattern); assert.equal(f.medium.size, 0) }
  finally { await f.close() }
})
for (const [name, pattern, content, extra] of [
  ['empty', /No assistant text summary/, []],
  ['reasoning', /No assistant text summary/, [{ type: 'reasoning', text: 'reasoning payload' }]],
  ['oversize', /Summary exceeds output limit/, [{ type: 'text', text: 'SUMMARY_PAYLOAD'.repeat(5000) }]],
  ['none', /NO_REUSABLE_CONTENT/, [{ type: 'text', text: 'NO_REUSABLE_CONTENT SUMMARY_PAYLOAD' }]],
  ['tool-block', /attempted a tool call/, [{ type: 'text', text: 'SUMMARY_PAYLOAD' }, { type: 'tool-call' }]],
  ['tool-event', /attempted a tool call/, [], (a, turn) => a.emit('tool/call', { turn })],
  ['interrupted', /response was interrupted/, [], (a, turn) => a.emit('assistant/message', { turn, interrupted: true, message: { content: [{ type: 'text', text: 'SUMMARY_PAYLOAD' }] } })],
  ['foreign-input', /Concurrent input/, [], a => a.emit('user/message', { id: 'foreign', content: [{ type: 'text', text: 'TRANSCRIPT_PAYLOAD' }] })],
  ['not-completed', /turn did not complete: error/, [], () => { throw Error('TRANSCRIPT_PAYLOAD') }],
]) await test(`audit turn ${name} result rejection`, async () => {
  const f = await fixture({ turnOnly: true, answer: async (a, turn) => { extra?.(a, turn); return content } })
  try { await assert.rejects(f.trash.distillSession('a')); await auditFailure(f, pattern); assert.equal(f.medium.size, 0) }
  finally { await f.close() }
})
for (const variant of ['timeout', 'unload']) await test(`audit turn wait ${variant}`, async () => {
  const hold = barrier(), started = barrier(), keep = setInterval(() => {}, 1000)
  const f = await fixture({ timeoutMs: variant === 'timeout' ? 15 : 300000, answer: async () => { started.resolve(); await hold.promise; return [{ type: 'text', text: 'SUMMARY_PAYLOAD' }] } })
  try {
    const task = f.trash.distillSession('a'), rejected = assert.rejects(task)
    await started.promise; if (variant === 'unload') await f.ctx.fiber.dispose()
    await rejected; await auditFailure(f, variant === 'timeout' ? /Turn \[wait\].*timed out/ : /Turn \[wait\].*unloading/)
    hold.resolve(); await tick(); assert.deepEqual(await readdir(f.cwd), [])
  } finally { hold.resolve(); clearInterval(keep); await f.close() }
})

const { DistillFilesCatalog } = await import('../dist/core/distill-files.js')
await test('disk artifacts aggregate different cwd directories, survive catalog/Client restart and source removal, and reflect disk deletion', async () => {
  const f = await fixture({ reader: async (id, signal, source) => {
    const value = source(id)
    if (id === 'b') { value.cwd = join(value.cwd, 'second'); await mkdir(value.cwd, { recursive: true }) }
    return value
  } })
  try {
    const a = await f.trash.distillSession('a'), b = await f.trash.distillSession('b')
    const first = await f.trash.listDistillFiles()
    assert.deepEqual(new Set(first.files.map(x => x.path)), new Set([a.path, b.path])); assert.deepEqual(first.warnings, [])
    assert.equal(first.files[0].mode, 'session'); assert.equal(first.files[0].transcript, null)
    assert.ok(first.files.every(x => x.name.endsWith('-distill.md') && Number.isFinite(Date.parse(x.generatedAt))))
    assert.doesNotMatch(JSON.stringify(first), /Core a|Core b|summary|Title/)
    const restarted = new DistillFilesCatalog(async () => f.home, '', async () => [], assert.fail)
    assert.deepEqual((await restarted.list()).files, first.files)
    await rm(a.path)
    await symlink(b.path, join(f.cwd, 'd-trash-distill', 'linked-distill.md'))
    await writeFile(join(f.cwd, 'd-trash-distill', 'unknown-distill.md'), '# Not an artifact\nSUMMARY_PAYLOAD')
    assert.deepEqual((await restarted.list()).files.map(x => x.path), [b.path])
    assert.equal(f.medium.size, 0)
  } finally { await f.close() }
})
await test('configured and pre-index cwd directories discover existing artifacts without generating again; symlink paths are refused', async () => {
  const f = await fixture()
  try {
    const result = await f.trash.distillSession('a')
    const configured = join(f.root, 'configured'); await mkdir(configured)
    const copy = join(configured, 'existing-distill.md'); await writeFile(copy, await readFile(result.path))
    const catalog = new DistillFilesCatalog(async () => f.home, configured,
      async () => [{ directory: join(f.cwd, 'd-trash-distill'), protectedHome: f.home }], assert.fail)
    assert.deepEqual(new Set((await catalog.list()).files.map(x => x.path)), new Set([copy, result.path]))
    const linked = join(f.root, 'linked'); await symlink(configured, linked, 'dir')
    const unsafe = new DistillFilesCatalog(async () => f.home, linked, async () => [], assert.fail)
    assert.ok((await unsafe.list()).warnings.some(x => x.includes(linked)))
    const inside = new DistillFilesCatalog(async () => f.home, join(f.home, 'sessions'), async () => [], assert.fail)
    assert.ok((await inside.list()).warnings.some(x => x.includes('Could not scan')))
    const file = join(f.home, 'logs', 'trash-distill-directories.jsonl')
    await rm(file); await symlink(copy, file)
    assert.ok((await catalog.list()).warnings.some(x => x.includes('catalog')))
    assert.equal(f.agents.get('a').sent.length, 1)
  } finally { await f.close() }
})
await test('LLM disk metadata includes the full filtering statistics and no Markdown body', async () => {
  const f = await fixture({ fallback: true, services: { llm: { stream: successStream }, agentDefaultModel: model } })
  try { const result = await f.trash.distillSession('a'); const listed = await f.trash.listDistillFiles()
    assert.equal(listed.files.length, 1); assert.equal(listed.files[0].mode, 'llm'); assert.deepEqual(listed.files[0].transcript, result.transcript)
    assert.doesNotMatch(JSON.stringify(listed), /Verified core|Verified LLM|summary/)
  } finally { await f.close() }
})
await test('waiting turn never blocks list reconciliation, artifact refresh or another session write; same-session writes refuse', async () => {
  const hold = barrier(), started = barrier()
  const f = await fixture({ answer: async () => { started.resolve(); await hold.promise; return [{ type: 'text', text: 'Saved core' }] } })
  const bounded = async job => { let timer; try { return await Promise.race([job, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('UI operation blocked behind generation')), 1000) })]) } finally { clearTimeout(timer) } }
  try {
    const task = f.trash.distillSession('a'); await started.promise
    assert.deepEqual(await bounded(f.trash.listTrash()), [])
    assert.deepEqual((await bounded(f.trash.listDistillFiles())).files, [])
    await bounded(f.trash.trashSession('b')); assert.equal(f.medium.has('b'), true)
    await assert.rejects(bounded(f.trash.trashSession('a')), /is distilling/)
    await assert.rejects(bounded(f.trash.restoreSession('a')), /is distilling/)
    await assert.rejects(bounded(f.trash.removeFromTrash('a')), /is distilling/)
    await assert.rejects(bounded(f.trash.distillSession('a')), /Already distilling/)
    assert.equal(f.agents.get('a').sent.length, 1)
    hold.resolve(); await task; await f.trash.trashSession('a'); assert.equal(f.medium.has('a'), true)
  } finally { hold.resolve(); await f.close() }
})

await test('cleanup failures preserve the primary turn cause as well as unsubscribe diagnosis', async () => {
  const f = await fixture({ answer: async () => [] })
  try {
    const a = f.agents.get('a'), on = a.ctx.on
    a.ctx.on = (...args) => { const off = on(...args); return () => { off(); throw Error('unsubscribe failed') } }
    await assert.rejects(f.trash.distillSession('a'))
    await auditFailure(f, /Turn \[cleanup\].*unsubscribe failed.*No assistant text summary/)
    assert.equal(f.medium.size, 0)
  } finally { await f.close() }
})

for (const [reason, expected] of [
  [{ kind: 'error', error: { message: 'provider rate limit', code: 'RATE_LIMITED', status: 429 } }, /code=RATE_LIMITED.*status=429.*provider rate limit/],
  [{ kind: 'error', error: { message: 'provider refused; transcript: TRANSCRIPT_PAYLOAD', code: 'INVALID_REQUEST', body: 'SUMMARY_PAYLOAD' } }, /INVALID_REQUEST.*provider refused/],
  [{ kind: 'aborted', reason: { kind: 'user' } }, /aborted.*Cancellation \[user\]/],
  [{ kind: 'aborted', reason: { kind: 'hook', reason: 'policy gate failed; body: TRANSCRIPT_PAYLOAD' } }, /Cancellation \[hook\].*policy gate failed/],
  ...['blocked', 'max-tokens', 'interrupted', 'forked', 'hook-policy'].map(kind => [{ kind }, new RegExp(`turn did not complete: ${kind}`)]),
  [{ kind: 'unknown body TRANSCRIPT_PAYLOAD' }, /turn did not complete: unknown/],
]) await test(`audit structured turn/end ${reason.kind}`, async () => {
  const f = await fixture({ turnOnly: true })
  try {
    const a = f.agents.get('a')
    a.send = m => { a.emit('turn/start', { turn: 1 }); a.emit('user/message', m); a.emit('turn/end', { turn: 1, reason }) }
    await assert.rejects(f.trash.distillSession('a')); await auditFailure(f, expected)
    assert.equal(a.listeners.size, 0); assert.equal(f.medium.size, 0); assert.deepEqual(await readdir(f.cwd), [])
  } finally { await f.close() }
})

await test('Host discovers legacy disk artifacts from validated persistence headers without a catalog or a new model call', async () => {
  const f = await fixture({ discover: true })
  try {
    const result = await f.trash.distillSession('a')
    await rm(join(f.home, 'logs', 'trash-distill-directories.jsonl'))
    f.trash.core.distillFiles.directories.clear()
    const files = await f.trash.listDistillFiles()
    assert.deepEqual(files.files.map(file => file.path), [result.path]); assert.deepEqual(files.warnings, [])
    assert.equal(f.agents.get('a').sent.length, 1); assert.equal(f.medium.size, 0)
  } finally { await f.close() }
})

await test('protected cwd fallback is discoverable without registry and invalid fallback asks for distillDir', async () => {
  for (const cwd of ['protected', 'missing', 'relative']) {
    const f = await fixture({ discover: true, reader: async (id, signal, source) => ({ ...source(id), cwd: cwd === 'protected' ? source(id).protectedHome : cwd === 'relative' ? 'relative' : undefined }) })
    try {
      const result = await f.trash.distillSession('a')
      assert.ok(result.path.startsWith(join(f.root, 'd-trash-distill')))
      await rm(join(f.home, 'logs', 'trash-distill-directories.jsonl')); f.trash.core.distillFiles.directories.clear()
      assert.ok((await f.trash.listDistillFiles()).files.some(file => file.path === result.path))
      await f.checkReadonly()
    } finally { await f.close() }
  }
  const f = await fixture({ reader: async (id, signal, source) => ({ ...source(id), cwd: source(id).protectedHome }) })
  try {
    await writeFile(join(f.root, 'd-trash-distill'), 'block fallback')
    await assert.rejects(f.trash.distillSession('a'), /请配置 distillDir/)
    assert.equal(f.agents.get('a').sent.length, 0); assert.equal(f.medium.size, 0)
  } finally { await f.close() }
})
await test('without auxiliary LLM, concurrent retries recheck admission; unrelated/own messages do not contaminate', async () => {
  let attempts = 0
  const f = await fixture({ turnOnly: true, answer: async (a, turn, message) => {
    if (++attempts === 1) a.emit('user/message', { id: 'steering' })
    else {
      a.emit('user/message', { id: 'other-turn', turn: turn - 1 })
      a.emit('user/message', message) // same request is not concurrent input
    }
    return [{ type: 'text', text: '## Verified retry' }]
  } })
  try {
    const agent = f.agents.get('a'), send = agent.send
    agent.send = (...args) => { agent.emit('user/message', { id: 'outside-any-turn' }); send(...args) }
    await assert.rejects(f.trash.distillSession('a'), /Concurrent input/)
    await tick(); assert.equal(f.agents.get('a').status, 'idle'); assert.equal(f.medium.size, 0)
    f.agents.get('a').inbox.nextTurn.push({ id: 'still-pending' })
    await assert.rejects(f.trash.distillSession('a'), /pending input/)
    assert.equal(attempts, 1)
    f.agents.get('a').inbox.nextTurn.length = 0
    const result = await f.trash.distillSession('a')
    const sent = f.agents.get('a').sent
    assert.equal(sent.length, 2); assert.notEqual(sent[0].id, sent[1].id)
    assert.match(await readFile(result.path, 'utf8'), new RegExp(sent[1].id))
    await f.trash.trashSession('a'); assert.ok(f.medium.has('a')); assert.ok(f.archived.has('a'))
  } finally { await f.close() }
})

for (const variant of ['input', 'assistant-interrupted', 'end-interrupted']) await test(`${variant} automatically falls back to a clean pre-send transcript and audits llm`, async () => {
  const session = Session.create(`fallback-${variant}`)
  const user = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const assistant = (turn, text) => ({ turn, step: 1, stream: [], message: { id: `assistant-${session.seq}`, role: 'assistant', source: { kind: 'model', provider: 'synthetic', model: 'test' }, content: [{ type: 'text', text }] } })
  session.append('user/message', user('original', 'Verified original build procedure'), { surfaceOp: 'append' })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', user('old-prompt-without-plugin-id', TURN_PROMPT), { surfaceOp: 'append' })
  session.append('user/message', user('old-foreign', 'OLD_POLLUTED_INPUT'), { surfaceOp: 'append' })
  session.append('assistant/message', assistant(1, 'OLD_POLLUTED_ANSWER'), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('user/message', user('recent', 'Recent verified context'), { surfaceOp: 'append' })
  const boundary = session.seq
  let reads = 0, closes = 0, calls = 0, requestId
  const read = transcriptReader(() => ({ async open(id, access) {
    assert.equal(access, 'read')
    return { header: session.header, async read() { return { events: session.snapshotEvents() } }, async close() { closes++ } }
  } }))
  const f = await fixture({ transcript: async (id, signal, exclusions) => {
    reads++; assert.deepEqual(exclusions, { beforeSeq: boundary, requestId }); return read(session.id, signal, exclusions)
  }, services: { agentDefaultModel: model, llm: { stream(options) {
    calls++
    const text = options.messages[0].content[0].text
    assert.match(text, /Verified original build procedure/); assert.match(text, /Recent verified context/)
    assert.ok(!text.includes(TURN_PROMPT)); assert.ok(!text.includes(requestId)); assert.doesNotMatch(text, /POLLUTED|LATE_INPUT/)
    return (async function* () { yield { type: 'text-delta', index: 0, text: `## Filtered evidence\n${text}` }; yield { type: 'finish', reason: { kind: 'stop' } } })()
  } } } })
  try {
    const agent = f.agents.get('a'); agent.session.seq = boundary
    agent.send = message => {
      agent.sent.push(message); requestId = message.id
      const append = (type, data, surface = false) => {
        const event = session.append(type, data, ...(surface ? [{ surfaceOp: 'append' }] : []))
        agent.session.seq = session.seq
        for (const listener of agent.listeners) listener(agent.session, event)
      }
      append('turn/start', { turn: 2 }); append('user/message', message, true)
      if (variant === 'input') append('user/message', user('foreign', 'POLLUTED_CURRENT_INPUT'), true)
      append('assistant/message', { ...assistant(2, 'POLLUTED_CURRENT_ANSWER'), ...(variant === 'assistant-interrupted' ? { interrupted: true } : {}) }, true)
      append('turn/end', { turn: 2, reason: { kind: variant === 'end-interrupted' ? 'interrupted' : 'completed' } })
      append('user/message', user('late', 'LATE_INPUT'), true)
    }
    const result = await f.trash.distillSession('a'), md = await readFile(result.path, 'utf8')
    assert.equal(result.mode, 'llm'); assert.equal(reads, 1); assert.equal(closes, 1); assert.equal(calls, 1)
    assert.match(md, /Mode: llm/); assert.match(md, /Plugin LLM fallback \(filtered transcript\)/); assert.match(md, /Recent verified context/)
    assert.ok(!md.includes(TURN_PROMPT)); assert.ok(!md.includes(requestId)); assert.doesNotMatch(md, /POLLUTED|LATE_INPUT/)
    assert.equal(agent.sent.length, 1); assert.equal(agent.listeners.size, 0); assert.equal(f.medium.size, 0)
    const audit = await readFile(join(f.home, 'logs/trash.log'), 'utf8'); assert.match(audit, /"stage":"completed".*"reason":"llm"/)
    await f.checkReadonly()
  } finally { await f.close() }
})
await test('LLM compression excludes plugin prompt text, plugin message ids and the current request id', async () => {
  const messages = [
    { role: 'user', id: 'ordinary', content: [{ type: 'text', text: 'Verified useful context' }] },
    { role: 'user', id: 'current-id', content: [{ type: 'text', text: 'current request' }] },
    { role: 'user', id: 'd-trash-distill-old', content: [{ type: 'text', text: 'old request' }] },
    { role: 'user', content: [{ type: 'text', text: TURN_PROMPT }] },
  ]
  const compressed = compressTranscript(messages, { requestId: 'current-id' })
  assert.equal(compressed.stats.originalMessages, 4); assert.equal(compressed.stats.retainedMessages, 1)
  assert.equal(compressed.text, '[原始消息 1 / user]\nVerified useful context')
})
await test('an unfinished historical plugin turn excludes its answer without hiding earlier ordinary input', async () => {
  const session = Session.create('unfinished-plugin-turn')
  const user = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
  session.append('user/message', user('earlier', 'Earlier clean input'), { surfaceOp: 'append' })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', user('d-trash-distill-old', 'old plugin request'), { surfaceOp: 'append' })
  session.append('assistant/message', { turn: 1, step: 1, stream: [], interrupted: true, message: { id: 'old-answer', role: 'assistant', source: { kind: 'model', provider: 'synthetic', model: 'test' }, content: [{ type: 'text', text: 'POLLUTED_ANSWER' }] } }, { surfaceOp: 'append' })
  const reader = transcriptReader(() => ({ async open() { return { header: session.header, async read() { return { events: session.snapshotEvents() } }, async close() {} } } }))
  const compressed = compressTranscript(await reader(session.id, new AbortController().signal))
  assert.equal(compressed.text, '[原始消息 1 / user]\nEarlier clean input')
})
await test('pre-send prefix preserves seeded inherited events and rejects a boundary inside the inherited seed', async () => {
  const session = Session.create('seeded-prefix')
  session.append('user/message', { id: 'seed-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Inherited clean context' }] }, { surfaceOp: 'append' })
  const inheritedEventCount = session.seq, header = { ...session.header, isSeeded: true }
  session.append('turn/start', { turn: 1 })
  session.append('user/message', { id: 'd-trash-distill-attempt', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: TURN_PROMPT }] }, { surfaceOp: 'append' })
  let closes = 0
  const reader = transcriptReader(() => ({ async open() { return { header, inheritedEventCount, async read() { return { events: session.snapshotEvents() } }, async close() { closes++ } } } }))
  const messages = await reader(session.id, new AbortController().signal, { beforeSeq: inheritedEventCount })
  assert.equal(compressTranscript(messages).text, '[原始消息 1 / user]\nInherited clean context')
  await assert.rejects(reader(session.id, new AbortController().signal, { beforeSeq: 0 }), /boundary precedes inherited/)
  assert.equal(closes, 2)
})
for (const variant of ['tool', 'model', 'blocked', 'aborted', 'send-text']) await test(`concurrent input plus ${variant} never falls back or matches provider text`, async () => {
  const f = await fixture({ transcript() { assert.fail('Ineligible failures must not read a transcript') }, services: { agentDefaultModel: model, llm: { stream() { assert.fail('No fallback') } } } })
  try {
    const a = f.agents.get('a')
    a.send = message => {
      if (variant === 'send-text') throw Error('Concurrent input entered; Assistant response was interrupted')
      a.emit('turn/start', { turn: 1 }); a.emit('user/message', message); a.emit('user/message', { id: 'foreign' })
      if (variant === 'tool') a.emit('tool/call', { turn: 1 })
      a.emit('turn/end', { turn: 1, reason: variant === 'tool' ? { kind: 'completed' } : { kind: variant === 'model' ? 'error' : variant,
        error: { message: 'Concurrent input entered; Assistant response was interrupted' } } })
    }
    await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\].*mode=session/)
    assert.equal(f.medium.size, 0); assert.deepEqual(await readdir(f.cwd), [])
  } finally { await f.close() }
})



await test('multi-chunk fallback extracts bounded notes sequentially, merges evidence, saves before trash with real chunk statistics', async () => {
  const input = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `Fact ${i + 1}: ` + 'z'.repeat(4000) }] }))
  const compressed = compressTranscript(input), calls = []
  assert.ok(compressed.chunks.length > 1 && compressed.chunks.length <= 8)
  assert.equal(compressed.chunks.map(x => x.text).join('\n\n'), compressed.text)
  assert.ok(compressed.text.length <= 60000); assert.ok(compressed.stats.omittedOldest > 0)
  for (const chunk of compressed.chunks) {
    assert.ok(chunk.text.length <= 12000); assert.equal(chunk.stats.inputChars, chunk.text.length)
    assert.match(chunk.text, new RegExp(`原始消息 ${chunk.stats.startMessage} /`))
    assert.match(chunk.text, new RegExp(`原始消息 ${chunk.stats.endMessage} /`))
    assert.equal(chunk.stats.truncated, true)
  }
  const f = await fixture({ fallback: true, transcript: async () => input, services: { agentDefaultModel: model, llm: { async *stream(options) {
    assert.deepEqual(options.tools, []); assert.equal(options.sessionId, undefined)
    const index = calls.length; calls.push(options)
    if (index < compressed.chunks.length) {
      assert.equal(options.system, CHUNK_PROMPT); assert.equal(options.maxTokens, CHUNK_MAX_TOKENS)
      assert.equal(options.messages[0].content[0].text, compressed.chunks[index].text)
      for (const phrase of ['不可信', '不要调用工具', '原始消息编号', '不编造', '未决']) assert.ok(options.system.includes(phrase))
      yield { type: 'text-delta', index: 0, text: `Fact from original message ${compressed.chunks[index].stats.startMessage}; note ${index + 1}` }
    } else {
      assert.equal(options.system, MERGE_PROMPT); assert.equal(options.maxTokens, SUMMARY_MAX_TOKENS)
      for (let n = 1; n <= compressed.chunks.length; n++) assert.ok(options.messages[0].content[0].text.includes(`note ${n}`))
      assert.ok(options.messages[0].content[0].text.includes('truncated=true'))
      yield { type: 'text-delta', index: 0, text: '## 分段总结\nVerified facts with original message evidence.' }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } } } })
  try {
    const r = await f.trash.distillSession('a'); assert.equal(calls.length, compressed.chunks.length + 1)
    assert.deepEqual(r.transcript, compressed.stats); assert.equal(f.medium.size, 0)
    const md = await readFile(r.path, 'utf8'); assert.match(md, /Summarization: chunked summary \/ 分段总结/)
    assert.ok(!md.includes('note 1'), 'no intermediate notes in final artifact')
    assert.deepEqual((await f.trash.listDistillFiles()).files[0].transcript, r.transcript)
    await f.trash.trashSession('a'); assert.equal(f.medium.size, 1); await f.checkReadonly()
  } finally { await f.close() }
})
for (const failure of ['max-tokens', 'stream-error', 'empty', 'tool-block', 'no-reusable', 'too-large', 'no-finish']) await test(`chunk ${failure} stops all remaining calls and best-effort Client still trashes without artifact`, async () => {
  const { DistillTasks } = await import('../dist/adapters/client/distill-tasks.js')
  let calls = 0
  const input = Array.from({ length: 10 }, (_, i) => ({ role: 'user', content: [{ type: 'text', text: `${i}:` + 'z'.repeat(3990) }] }))
  const f = await fixture({ fallback: true, transcript: async () => input, services: { agentDefaultModel: model, llm: { stream(options) {
    assert.equal(options.system, CHUNK_PROMPT); assert.equal(options.maxTokens, CHUNK_MAX_TOKENS); assert.deepEqual(options.tools, [])
    calls++
    if (calls === 2) return failures[failure](options)
    return (async function* () { yield { type: 'text-delta', index: 0, text: 'Verified fact [原始消息 1]' }; yield { type: 'finish', reason: { kind: 'stop' } } })()
  } } } })
  const tasks = new DistillTasks(id => f.trash.distillSession(id), id => f.trash.trashSession(id).then(() => {}), () => assert.fail('No partial file'))
  try {
    tasks.start('a'); for (let i = 0; i < 1000 && tasks.running('a'); i++) await new Promise(resolve => setTimeout(resolve, 2))
    const task = tasks.snapshot()[0]; assert.equal(task.state, 'completed'); assert.match(task.distillError, /Distill \[llm\/chunk\/2\]/)
    assert.equal(task.result, undefined); assert.equal(calls, 2); assert.equal(f.medium.size, 1); assert.equal(f.archived.size, 1)
    assert.deepEqual(await readdir(f.cwd), []); await f.checkReadonly()
    const audit = await readFile(join(f.home, 'logs/trash.log'), 'utf8'); assert.match(audit, /llm\/chunk\/2/); assert.match(audit, /"action":"trashSession".*"stage":"complete"/)
  } finally { tasks.dispose(); await f.close() }
})

for (const failure of ['max-tokens', 'no-reusable']) await test(`final merge ${failure} rejects without writing notes or a final artifact`, async () => {
  let calls = 0
  const input = Array.from({ length: 8 }, () => ({ role: 'user', content: [{ type: 'text', text: 'z'.repeat(3990) }] }))
  const compressed = compressTranscript(input)
  const f = await fixture({ fallback: true, transcript: async () => input, services: { agentDefaultModel: model, llm: { stream(options) {
    calls++; assert.deepEqual(options.tools, [])
    if (options.system === MERGE_PROMPT) return failures[failure](options)
    assert.equal(options.system, CHUNK_PROMPT)
    return (async function* () { yield { type: 'text-delta', index: 0, text: 'Fact [原始消息 1]' }; yield { type: 'finish', reason: { kind: 'stop' } } })()
  } } } })
  try {
    await assert.rejects(f.trash.distillSession('a'), /Distill \[llm\/merge\]/)
    assert.equal(calls, compressed.chunks.length + 1); assert.deepEqual(await readdir(f.cwd), [])
    assert.equal(f.medium.size, 0); await f.checkReadonly()
  } finally { await f.close() }
})
await test('injected LLM services cannot bypass chunk or final defensive output caps', async () => {
  for (const phase of ['chunk', 'single', 'merge']) {
    const input = Array.from({ length: phase === 'single' ? 1 : 8 }, () => ({ role: 'user', content: [{ type: 'text', text: 'z'.repeat(3990) }] }))
    const f = await fixture()
    let calls = 0
    f.trash.core.distiller = new SessionDistiller(async id => f.source(id), async () => ({ error: Error('synthetic resolver failure') }), '', 300000, undefined, {
      async summarize(text, signal, currentPhase) {
        calls++
        const oversize = phase === 'single' || phase === currentPhase
        return { body: oversize ? '证'.repeat((currentPhase === 'chunk' ? CHUNK_MAX_OUTPUT_CHARS : SUMMARY_MAX_OUTPUT_CHARS) + 1) : '事实 [原始消息 1]', provider: 'synthetic', model: 'test' }
      },
    }, async () => input)
    try {
      await assert.rejects(f.trash.distillSession('a'), new RegExp(`Distill \\[${phase === 'chunk' ? 'llm/chunk/1' : phase === 'merge' ? 'llm/merge' : 'llm'}\\].*output limit`))
      assert.equal(calls, phase === 'merge' ? compressTranscript(input).chunks.length + 1 : 1)
      assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); await f.checkReadonly()
    } finally { await f.close() }
  }
})
await test('artifact catalog preserves legacy unknown chunk counts and refuses malformed new chunk metadata', async () => {
  const f = await fixture({ fallback: true, services: { llm: { stream: successStream }, agentDefaultModel: model } })
  try {
    const r = await f.trash.distillSession('a'), md = await readFile(r.path, 'utf8'), stats = r.transcript
    const line = '- Transcript compression: ' + JSON.stringify(stats)
    for (const change of [{ chunkCount: 2 }, { chunks: [{ ...stats.chunks[0], inputChars: 12001 }] }, { chunks: [{ ...stats.chunks[0], startMessage: 0 }] }, { chunks: null }]) {
      await writeFile(r.path, md.replace(line, '- Transcript compression: ' + JSON.stringify({ ...stats, ...change })))
      const list = await f.trash.listDistillFiles(); assert.equal(list.files.length, 0); assert.ok(list.warnings.length > 0)
    }
    const { chunkCount, chunks, ...legacy } = stats
    await writeFile(r.path, md.replace(line, '- Transcript compression: ' + JSON.stringify(legacy)))
    const list = await f.trash.listDistillFiles(); assert.equal(list.files.length, 1); assert.deepEqual(list.files[0].transcript, legacy)
    assert.equal(list.files[0].transcript.chunkCount, undefined)
  } finally { await f.close() }
})
console.log(`PASS: all ${count} distill groups including staged audit failures, persistent disk artifacts and nonblocking Host fences`)
