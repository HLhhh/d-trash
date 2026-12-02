import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, mkdir, readFile, writeFile, rm, readdir, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import TrashService, { Config } from '../dist/index.js'
import { sessionServices, sessionReader, llmService, transcriptReader } from '../dist/distill-host.js'
import { compressTranscript, DISTILL_PROMPT } from '../dist/distill-transcript.js'
import { Session } from '@deepseek-ai/dsh-session'
import { syntheticAgent } from './distill-agent.mjs'
import { copy } from '../dist/client-copy.js'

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
    async list() { return [] }, open() { assert.fail('Injected metadata reader must be used') }, create() { assert.fail('No task session creation') } })
  const source = id => ({ id, title: `Title ${id}`, createdAt: 1, cwd, protectedHome: home })
  const deps = {
    reader: options.reader ? (id, signal) => options.reader(id, signal, source) : async id => source(id),
    resolveAgent: options.resolveAgent ?? (async id => { calls.push(['resolve', id]); return { agent: agents.get(id) } }),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.writeArtifact ? { writeArtifact: options.writeArtifact } : {}),
    ...(options.fallback ? { resolveAgent: options.resolveAgent ?? (async () => ({ error: Error('synthetic resolve failure') })),
      transcript: options.transcript ?? (async () => [{ role: 'user', content: [{ type: 'text', text: 'Reuse the verified build procedure.' }] }]) } : {}),
  }
  const trash = new TrashService(ctx, { distillDir: options.directory?.(root) ?? '' }, deps)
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
await test('active and pending sessions explicitly reject without a send or fallback', async () => {
  for (const field of ['status', 'nextTurn', 'nextStep']) {
    const f = await fixture({ services: { llm: { stream() { assert.fail('No fallback') } } } })
    try { const a = f.agents.get('a'); if (field === 'status') a.status = 'running'; else a.inbox[field].push({})
      await assert.rejects(f.trash.distillSession('a'), /active or has pending input/); assert.equal(a.sent.length, 0); assert.equal(f.medium.size, 0); assert.deepEqual(await readdir(f.cwd), [])
    } finally { await f.close() }
  }
})
for (const [name, content] of Object.entries({ empty: [], reasoning: [{ type: 'reasoning', text: 'thought' }], tool: [{ type: 'text', text: 'looks useful' }, { type: 'tool-call' }], none: [{ type: 'text', text: 'NO_REUSABLE_CONTENT' }], chinese: [{ type: 'text', text: '无可复用内容。' }], english: [{ type: 'text', text: 'There is nothing reusable in this conversation.' }] })) await test(`session ${name} fails without files or trash`, async () => {
  const f = await fixture({ answer: async () => content })
  try { await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\].*mode=session/); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); assert.equal(f.agents.get('a').listeners.size, 0) } finally { await f.close() }
})
await test('concurrent user input, interrupted responses, tool events and failed end refuse the whole turn', async () => {
  for (const variant of ['input', 'interrupted', 'tool', 'failed']) {
    const f = await fixture({ answer: async (agent, turn) => {
      if (variant === 'input') agent.emit('user/message', { id: 'user-steering' })
      if (variant === 'interrupted') agent.emit('assistant/message', { turn, interrupted: true, message: { content: [{ type: 'text', text: 'partial' }] } })
      if (variant === 'tool') agent.emit('tool/call', { turn })
      if (variant === 'failed') throw Error('model failure')
      return [{ type: 'text', text: 'Useful-looking output' }]
    } })
    try { await assert.rejects(f.trash.distillSession('a'), /Distill \[turn\]/); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0) } finally { await f.close() }
  }
})
for (const variant of ['timeout', 'unload']) await test(`${variant} stops waiting, detaches and ignores late answers without canceling the agent`, async () => {
  const started = barrier(), hold = barrier(), keep = setInterval(() => {}, 1000)
  const f = await fixture({ timeoutMs: variant === 'timeout' ? 15 : 300000, answer: async () => { started.resolve(); await hold.promise; return [{ type: 'text', text: 'late' }] } })
  try { const one = f.trash.distillSession('a'), rejected = assert.rejects(one, /timed out|unloading/); await started.promise
    if (variant === 'unload') await f.ctx.fiber.dispose()
    await rejected; assert.equal(f.agents.get('a').listeners.size, 0)
    if (variant === 'timeout') await assert.rejects(f.trash.distillSession('a'), /active or has pending input/)
    hold.resolve(); await tick(); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0)
  } finally { hold.resolve(); clearInterval(keep); await f.close() }
})
await test('repeat distillation uses unique messages and exclusive files; same id serializes, other ids overlap', async () => {
  const started = barrier(), hold = barrier(); let a = 0
  const f = await fixture({ answer: async agent => { const label = agent.session.id === 'a' ? `a${++a}` : 'b'; if (label === 'a1') { started.resolve(); await hold.promise } return [{ type: 'text', text: label }] } })
  try { const one = f.trash.distillSession('a'); await started.promise; const two = f.trash.distillSession('a'), b = await f.trash.distillSession('b'); assert.match(await readFile(b.path, 'utf8'), /\n\nb\n$/)
    hold.resolve(); const [r1, r2] = await Promise.all([one, two]); assert.notEqual(r1.path, r2.path); assert.match(await readFile(r1.path, 'utf8'), /\n\na1\n$/); assert.match(await readFile(r2.path, 'utf8'), /\n\na2\n$/)
    assert.notEqual(f.agents.get('a').sent[0].id, f.agents.get('a').sent[1].id)
  } finally { hold.resolve(); await f.close() }
})
await test('file failure cleans only this partial artifact, preserving the added round and prior files', async () => {
  const f = await fixture({ writeArtifact: async handle => { await handle.writeFile('partial'); throw Error('disk full') } })
  try { const dir = join(f.cwd, 'd-trash-distill'); await mkdir(dir); await writeFile(join(dir, 'keep.md'), 'keep'); await assert.rejects(f.trash.distillSession('a'), /Distill \[write\].*disk full/)
    assert.deepEqual(await readdir(dir), ['keep.md']); assert.equal(f.agents.get('a').sent.length, 1); assert.equal(f.medium.size, 0); await f.checkReadonly()
  } finally { await f.close() }
})
await test('unsafe or missing output paths refuse before sending; configured directory works', async () => {
  assert.equal(Config({}).distillDir, '')
  for (const variant of ['home', 'relative', 'missing', 'symlink', 'configured']) {
    const f = await fixture({ directory: root => variant === 'home' ? join(root, 'home', 'out') : variant === 'relative' ? 'relative' : variant === 'configured' ? join(root, 'exports') : '', reader: async (id, signal, source) => ({ ...source(id), ...(variant === 'missing' ? { cwd: undefined } : {}) }) })
    try { if (variant === 'symlink') await symlink(f.home, join(f.cwd, 'd-trash-distill'), 'dir')
      if (variant === 'configured') assert.ok((await f.trash.distillSession('a')).path.startsWith(join(f.root, 'exports')))
      else { await assert.rejects(f.trash.distillSession('a'), /Distill \[path\]/); assert.equal(f.agents.get('a').sent.length, 0) }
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
await test('resolver failures alone may fall back; malformed resolved agent never falls back', async () => {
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
  assert.deepEqual(one.stats, { originalMessages: 4, textMessages: 2, retainedMessages: 2, omittedOldest: 0, truncatedMessages: 1, truncated: true, inputChars: one.text.length })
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

const model = { currentSelection() { assert.equal(this, model); return { provider: 'synthetic', model: 'test', reasoningEffort: 'low' } } }
function successStream(options) {
  assert.deepEqual(options.tools, []); assert.equal(options.provider, 'synthetic'); assert.equal(options.model, 'test'); assert.equal(options.reasoningEffort, 'low')
  assert.equal(options.system, DISTILL_PROMPT); assert.equal(options.messages.length, 1); assert.equal(options.sessionId, undefined)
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
    assert.equal(result.transcript.originalMessages, 1); assert.equal(result.transcript.retainedMessages, 1)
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
  'too-large': async function* () { yield { type: 'text-delta', index: 0, text: 'x'.repeat(60001) } },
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
console.log(`PASS: all ${count} distill groups; source-session turns and resolve-only LLM fallback (synthetic model/profile)`)
