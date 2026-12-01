import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, mkdir, readFile, writeFile, rm, readdir, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import TrashService, { Config } from '../dist/index.js'
import { compactionServices, sessionReader } from '../dist/distill-host.js'
import { Session } from '@deepseek-ai/dsh-session'
import { copy } from '../dist/client-copy.js'

let count = 0
async function test(name, job) { await job(); count++; console.log(`PASS: distill: ${name}`) }
const tick = () => new Promise(resolve => setImmediate(resolve))
const barrier = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function fixture(options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'trash-compaction-')))
  const home = join(root, 'home'), cwd = join(root, 'work')
  await mkdir(cwd)
  for (const id of ['a', 'b']) {
    await mkdir(join(home, 'sessions', 'project', id), { recursive: true })
    await writeFile(join(home, 'sessions', 'project', id, 'session.v4.jsonl'), `Synthetic ${id}\n`)
  }
  const medium = new Map(), archived = new Set(), members = new Set(['a', 'b']), calls = []
  const sessions = new Map(['a', 'b'].map(id => [id, Session.create(id)]))
  const agents = new Map([...sessions].map(([id, session]) => [id, { session, options: Object.freeze({ provider: 'synthetic', model: 'synthetic' }),
    async runMaintenance(task) { calls.push(['maintenance', id]); return task(new AbortController().signal) },
    send() { assert.fail('No new turn or prompt') }, cancel() { assert.fail('Do not cancel the source agent') } }]))
  const before = [...sessions].map(([id, s]) => [id, JSON.stringify(s.snapshotEvents())])
  const hashes = async () => Promise.all(['a', 'b'].map(async id => createHash('sha256').update(await readFile(join(home, 'sessions', 'project', id, 'session.v4.jsonl'))).digest('hex')))
  const beforeHash = await hashes()
  const ctx = new Context()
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
    compaction: options.compaction ?? { async compactNow(agent, signal) {
      calls.push(['compact', agent.session.id]); signal.throwIfAborted()
      return agent.runMaintenance(async () => ({ summary: [{ type: 'text', text: `## Core ${agent.session.id}` }] }))
    } },
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.writeArtifact ? { writeArtifact: options.writeArtifact } : {}),
  }
  const trash = new TrashService(ctx, { distillDir: options.directory?.(root) ?? '' }, deps)
  const checkReadonly = async () => {
    assert.deepEqual(await hashes(), beforeHash)
    assert.deepEqual([...sessions].map(([id, s]) => [id, JSON.stringify(s.snapshotEvents())]), before)
    assert.deepEqual([...members], ['a', 'b'])
  }
  return { root, home, cwd, ctx, trash, medium, archived, members, calls, agents, source, checkReadonly,
    async close() { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) } }
}
await test('direct trash never resolves or compacts; existing archive/marker operation is unchanged', async () => {
  const f = await fixture({ resolveAgent() { assert.fail('No resolver for direct trash') }, compaction: { compactNow() { assert.fail('No compaction for direct trash') } } })
  try { await f.trash.trashSession('a'); assert.deepEqual(f.calls, [['trash', 'a'], ['marker', 'a']]); assert.deepEqual(await readdir(f.cwd), []); await f.checkReadonly() }
  finally { await f.close() }
})
await test('summary Markdown completes before trash; compaction alone preserves session/marker/archive/membership', async () => {
  const f = await fixture()
  try {
    const result = await f.trash.distillSession('a')
    assert.equal(result.mode, 'compaction'); assert.match(result.path, /\d{4}-\d{2}-\d{2}-a-distill\.md$/)
    const md = await readFile(result.path, 'utf8')
    for (const field of ['Session ID: "a"', 'Title: "Title a"', 'Session time:', 'Generated at:', 'Distillation type: session core', '## Core a']) assert.ok(md.includes(field), field)
    assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly()
    const audit = (await readFile(join(f.home, 'logs', 'trash.log'), 'utf8')).trim().split('\n').map(JSON.parse)
    assert.deepEqual(audit.map(x => [x.action, x.stage, x.result]), [['distill', 'started', 'ok'], ['distill', 'completed', 'ok']])
    assert.equal(audit[1].reason, 'compaction'); assert.ok(!JSON.stringify(audit).includes('Core a'))
    await f.trash.trashSession('a'); assert.equal(f.medium.has('a'), true)
    assert.deepEqual(f.calls, [['resolve', 'a'], ['compact', 'a'], ['maintenance', 'a'], ['trash', 'a'], ['marker', 'a']])
  } finally { await f.close() }
})
await test('compaction rejects/errors/null/empty results create nothing, never trash; retry or explicitly trash directly', async () => {
  for (const kind of ['reject', 'null', 'empty', 'image']) {
    let fail = true
    const f = await fixture({ compaction: { async compactNow() {
      if (!fail) return { summary: [{ type: 'text', text: 'Recovered' }] }
      if (kind === 'reject') throw Error('provider refused')
      return kind === 'null' ? null : { summary: kind === 'empty' ? [] : [{ type: 'image', text: 'not a summary' }] }
    } } })
    try {
      await assert.rejects(f.trash.distillSession('a'), /Distill \[compaction\]/)
      assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly()
      assert.match(await readFile(join(f.home, 'logs', 'trash.log'), 'utf8'), /"stage":"failed".*Distill \[compaction\]/)
      fail = false; assert.match(await readFile((await f.trash.distillSession('a')).path, 'utf8'), /Recovered/)
      await f.trash.trashSession('a'); assert.equal(f.medium.has('a'), true)
    } finally { await f.close() }
  }
})
await test('resolveAgent thrown/domain failure or wrong identity never compacts or writes', async () => {
  for (const resolveAgent of [async () => { throw Error('resolve failed') }, async () => ({ error: Error('not found') }), async () => ({ agent: { session: { id: 'wrong' } } })]) {
    const f = await fixture({ resolveAgent, compaction: { compactNow() { assert.fail('No compaction') } } })
    try { await assert.rejects(f.trash.distillSession('a'), /Distill \[resolve\]/); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly() }
    finally { await f.close() }
  }
})
await test('file write failure removes this partial file, leaves source unchanged and does not trash', async () => {
  const f = await fixture({ async writeArtifact(handle) { await handle.writeFile('partial'); throw Error('injected disk full') } })
  try {
    await assert.rejects(f.trash.distillSession('a'), /Distill \[write\].*disk full/)
    assert.deepEqual(await readdir(join(f.cwd, 'd-trash-distill')), []); assert.equal(f.medium.size, 0); assert.equal(f.archived.size, 0); await f.checkReadonly()
  } finally { await f.close() }
})
await test('same session serializes; two sessions overlap without mixing summaries or overwriting files', async () => {
  const hold = barrier(), started = barrier(), order = []; let a = 0
  const f = await fixture({ compaction: { async compactNow(agent) {
    const id = agent.session.id, label = id === 'a' ? `a${++a}` : 'b'; order.push(label)
    if (label === 'a1') { started.resolve(); await hold.promise }
    return { summary: [{ type: 'text', text: label }] }
  } } })
  try {
    const one = f.trash.distillSession('a'); await started.promise
    const two = f.trash.distillSession('a'), b = await f.trash.distillSession('b')
    assert.deepEqual(order, ['a1', 'b']); assert.match(await readFile(b.path, 'utf8'), /\n\nb\n$/)
    hold.resolve(); const [r1, r2] = await Promise.all([one, two]); assert.notEqual(r1.path, r2.path)
    assert.match(await readFile(r1.path, 'utf8'), /\n\na1\n$/); assert.match(await readFile(r2.path, 'utf8'), /\n\na2\n$/)
    assert.deepEqual(order, ['a1', 'b', 'a2']); await f.checkReadonly()
  } finally { hold.resolve(); await f.close() }
})
await test('unload cancels active/queued tasks; late summary cannot create a file or trash', async () => {
  const hold = barrier(), started = barrier()
  const f = await fixture({ compaction: { async compactNow() { started.resolve(); await hold.promise; return { summary: [{ type: 'text', text: 'late' }] } } } })
  try {
    const one = f.trash.distillSession('a').catch(e => e), two = f.trash.distillSession('a').catch(e => e)
    await started.promise; await f.ctx.fiber.dispose()
    assert.match(String(await one), /unloading/); assert.match(String(await two), /unloading/)
    hold.resolve(); await tick(); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0); await f.checkReadonly()
  } finally { hold.resolve(); await f.close() }
})
await test('timeout is explicit and ignores late completion', async () => {
  const hold = barrier()
  const f = await fixture({ timeoutMs: 10, compaction: { compactNow: () => hold.promise } })
  const keepAlive = setTimeout(() => {}, 1000)
  try { await assert.rejects(f.trash.distillSession('a'), /timed out/); hold.resolve({ summary: [{ type: 'text', text: 'late' }] }); await tick(); assert.deepEqual(await readdir(f.cwd), []); assert.equal(f.medium.size, 0) }
  finally { clearTimeout(keepAlive); await f.close() }
})
await test('configured output and unsafe/missing paths reject before resolving', async () => {
  assert.equal(Config({}).distillDir, '')
  for (const variant of ['configured', 'home', 'relative', 'missing', 'symlink']) {
    const f = await fixture({ directory: root => variant === 'home' ? join(root, 'home', 'out') : variant === 'relative' ? 'relative' : variant === 'configured' ? join(root, 'exports') : '',
      reader: async (id, signal, source) => ({ ...source(id), ...(variant === 'missing' ? { cwd: undefined } : {}) }) })
    try {
      if (variant === 'symlink') await symlink(f.home, join(f.cwd, 'd-trash-distill'), process.platform === 'win32' ? 'junction' : 'dir')
      if (variant === 'configured') assert.ok((await f.trash.distillSession('a')).path.startsWith(join(f.root, 'exports')))
      else { await assert.rejects(f.trash.distillSession('a'), /Distill \[path\]/); assert.deepEqual(f.calls, []) }
      await f.checkReadonly()
    } finally { await f.close() }
  }
})
await test('parent replaced during compaction is refused before mkdir; protected home gains no entries', async () => {
  for (const nested of [false, true]) {
    const started = barrier(), hold = barrier()
    const f = await fixture({ directory: root => join(root, 'work', 'exports', ...(nested ? ['new', 'deeper'] : ['new'])),
      compaction: { async compactNow() { started.resolve(); await hold.promise; return { summary: [{ type: 'text', text: 'Core' }] } } } })
    try {
      const parent = join(f.cwd, 'exports'), original = join(f.cwd, 'original-exports')
      await mkdir(parent); await writeFile(join(parent, 'keep.txt'), 'keep')
      const task = f.trash.distillSession('a'); await started.promise
      const before = (await readdir(f.home, { recursive: true })).sort()
      await rename(parent, original); await symlink(f.home, parent, process.platform === 'win32' ? 'junction' : 'dir'); hold.resolve()
      await assert.rejects(task, /Distill \[write\].*canonical directory/)
      assert.deepEqual((await readdir(f.home, { recursive: true })).sort(), before); await f.checkReadonly()
      assert.equal(await readFile(join(original, 'keep.txt'), 'utf8'), 'keep'); assert.equal(f.medium.size, 0)
    } finally { hold.resolve(); await f.close() }
  }
})
await test('metadata reader is read-only, never derives transcript, closes after errors', async () => {
  let closed = 0, fail = false
  const reader = sessionReader(() => ({ async open(id, access) {
    assert.equal(id, 'metadata'); assert.equal(access, 'read')
    return { header: { createdAt: 1, cwd: '/synthetic/work' }, async read() { if (fail) throw Error('decode failed'); return { events: [{ type: 'session/title', data: { title: 'Metadata only' } }] } }, async close() { closed++ } }
  } }), async () => '/synthetic/home')
  assert.deepEqual(await reader('metadata', new AbortController().signal), { id: 'metadata', title: 'Metadata only', createdAt: 1, cwd: '/synthetic/work', protectedHome: '/synthetic/home' }); assert.equal(closed, 1)
  fail = true; await assert.rejects(reader('metadata', new AbortController().signal), /decode/); assert.equal(closed, 2)
})
await test('production bridge preserves agent identity and method receivers; missing services explicitly fail', async () => {
  const agent = { session: { id: 'source' }, options: {}, runMaintenance() { assert.fail('Engine owns maintenance') } }
  const services = { sessionController: { async resolveAgent(id) { assert.equal(this, services.sessionController); assert.equal(id, 'source'); return { agent } } },
    compaction: { async compactNow(found, signal) { assert.equal(this, services.compaction); assert.equal(found, agent); signal.throwIfAborted(); return { summary: [{ type: 'text', text: 'Core' }] } } } }
  const bridge = compactionServices({ get: name => services[name] })
  const found = await bridge.resolveAgent('source'); assert.equal(found.agent, agent)
  assert.deepEqual(await bridge.compaction.compactNow(found.agent, new AbortController().signal), { summary: [{ type: 'text', text: 'Core' }] })
  const absent = compactionServices({ get() {} })
  assert.throws(() => absent.resolveAgent('source'), /unavailable/); assert.throws(() => absent.compaction.compactNow(agent, new AbortController().signal), /unavailable/)
  for (const key of Object.keys(copy.en).filter(key => key.startsWith('distill') || key === 'trashDirect')) { assert.ok(copy.en[key]); assert.ok(copy.zh[key]); assert.notEqual(copy.en[key], copy.zh[key]) }
})
await test('pending cleanup gate rejects; failed metadata read is audited; audit failure never changes success', async () => {
  const f = await fixture()
  try {
    for (const record of [{ trashedAt: 1, purge: { source: 'pending' } }, { trashedAt: 1, deferredAt: 1 }]) {
      f.medium.set('a', record); await assert.rejects(f.trash.distillSession('a'), /\[gate\]/); assert.deepEqual(f.calls, [])
    }
    f.medium.clear(); f.trash.operationLog.locateHome = async () => { throw Error('audit unavailable') }; f.trash.operationLog.home = undefined; f.trash.operationLog.fallback = () => { throw Error('fallback unavailable') }
    assert.equal((await f.trash.distillSession('a')).mode, 'compaction')
  } finally { await f.close() }
  const failed = await fixture({ reader: async () => { throw Error('metadata read failed') } })
  try { await assert.rejects(failed.trash.distillSession('a'), /Distill \[read\]/); assert.match(await readFile(join(failed.home, 'logs', 'trash.log'), 'utf8'), /"stage":"failed".*metadata read failed/); assert.equal(failed.medium.size, 0) }
  finally { await failed.close() }
})
console.log(`PASS: distill ${count} groups (synthetic sessions; compaction/resolveAgent injected; no real model/profile)`)
