const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const { createHash, randomUUID } = require('node:crypto')
const root = path.resolve(__dirname, '..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
const temporary = fs.realpathSync(process.env.DSH_E2E_TEMP)
const sandbox = require('./e2e-sandbox.cjs')(temporary)
const installed = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
const home = path.join(temporary, 'home'), directory = path.join(home, 'profiles', 'desktop')
const sourceProfile = process.env.DSH_PROFILE_DIR
const realModel = process.argv.includes('--real-model')
const checks = [], contexts = [], mounts = [], sources = new Map(), agents = new Map(), modes = new Map(), wire = []
const protectedFiles = ['package.json', 'cordis.patch.yml', 'cordis.yml', 'pnpm-lock.yaml'].map(name => path.join(sourceProfile, name))
const hashes = () => protectedFiles.map(file => [file, fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null])
const before = hashes()
let host, browser, panel, api, registry, persistence, resolution, entries
const tick = () => new Promise(resolve => setImmediate(resolve))
const url = dir => pathToFileURL(dir).href + '/'
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const text = tree => tree?.type === 'style' ? '' : tree && typeof tree === 'object' ? (tree.children || []).map(text).join(' ') : tree === false || tree == null ? '' : String(tree)
async function until(test, label) {
  const deadline = Date.now() + (realModel ? 310_000 : 15_000)
  while (Date.now() < deadline) {
    for (const agent of agents.values()) if (agent.error) throw agent.error
    if (await test()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  throw Error(`Timeout: ${label}`)
}
async function check(name, run) {
  try { const evidence = await run(); checks.push({ name, passed: true, evidence }) }
  catch (error) { checks.push({ name, passed: false, error: error.stack }); throw error }
}
async function bootHost(seed = false) {
  const { Context } = installed('@deepseek-ai/cordis')
  const boot = installed('@deepseek-ai/dsh-app-boot')
  host = new Context(); contexts.push(host); host.baseUrl = url(directory)
  await host.plugin(installed('@deepseek-ai/cordis-plugin-loader').default)
  new boot.PluginPackages(host, { resolution })
  new (installed('@deepseek-ai/dsh-client-connection').HostConnectionService)(host, [], undefined)
  host.provide('remoteAccess', { decide() { assert.fail('Owner invocation must not need external policy') } })
  const names = ['dsh-storage', 'dsh-storage-json', 'dsh-storage-domain', 'dsh-session-persistence-jsonl']
  const initial = entries.filter(row => names.some(name => row.name === `@deepseek-ai/${name}`)).map(row => ({ ...row,
    ...(row.name.endsWith('storage-json') ? { config: { root: path.join(home, 'storages') } } : {}),
    ...(row.name.endsWith('persistence-jsonl') ? { config: { root: path.join(home, 'sessions'), compression: 'none' } } : {}) }))
  if (seed) {
    const seedContext = new Context(); contexts.push(seedContext)
    await installed('@deepseek-ai/dsh-session-persistence-jsonl').apply(seedContext, { root: path.join(home, 'sessions'), compression: 'none' })
    persistence = seedContext.get('sessionPersistence')
    const { Session } = installed('@deepseek-ai/dsh-session')
    for (const id of ['direct', 'success', 'concurrent', 'path', 'empty']) {
      const base = Session.create(`e2e-${id}`)
      const session = Session.create(base.id, undefined, { ...base.header, cwd: home })
      session.append('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic test: save Markdown before archiving; retain workspace files.' }] }, { surfaceOp: 'append' })
      const writer = await persistence.create(session.header)
      try { await writer.append(session.snapshotEvents()); await writer.flush() } finally { await writer.close() }
      sources.set(session.id, (await persistence.stat(session.id)).location.path)
    }
    await seedContext.fiber.dispose()
  }
  // Selected desktop composition only: no unrelated plugin or network listener starts.
  const selectedNames = ['dsh-workspace', 'dsh-typert-registry', 'dsh-typert-loader', 'dsh-api-gateway', 'dsh-client-modules', 'dsh-llm'].map(name => `@deepseek-ai/${name}`).concat(manifest.name)
  await boot.mountRootInclude(host, path.join(directory, 'cordis.yml'), [{ insert: [...initial, ...entries.filter(row => selectedNames.includes(row.name)).map(row => row.name === manifest.name ? { ...row, config: { distillDir: '' } } : row)] }])
  await host.loader.await()
  await until(() => host.get('trash') && host.get('workspaceRegistry') && host.get('typert')?.local.get('trash/distillSession'), 'Host/Typert readiness')
  persistence = host.get('sessionPersistence'); assert.ok(persistence)
  registry = host.get('workspaceRegistry')
  const trash = host.get('trash')
  // Mandatory fixture seam installed before ANY operation: native rename, temporary .Trash only.
  const { NativeSystemTrash } = await import('../dist/system-trash.js')
  trash.purger.systemTrash = new NativeSystemTrash('darwin', () => temporary)
  assert.equal(process.platform, 'darwin', 'This journey requires real macOS rename; other platforms fail explicitly')
  const llm = host.get('llm')
  const { LlmAdapter } = installed('@deepseek-ai/dsh-llm')
  class Adapter extends LlmAdapter {
    async *stream(options) {
      assert.deepEqual(options.tools, [])
      let body = '## Verified workflow\nSave Markdown before archiving.\n\n## Evidence\nThe synthetic user requested that order.\n\n## Open questions\nNone.'
      if (realModel) {
        const response = await fetch(process.env.DSH_E2E_MODEL_URL, { method: 'POST', signal: options.signal,
          headers: { Authorization: `Bearer ${process.env.DSH_E2E_MODEL_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: process.env.DSH_E2E_MODEL, messages: options.messages, tools: [], stream: false }) })
        if (!response.ok) throw Error(`Real model HTTP ${response.status}`)
        body = (await response.json()).choices?.[0]?.message?.content
        if (typeof body !== 'string') throw Error('Real model returned no text')
      }
      yield { type: 'text-delta', index: 0, text: body }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  llm.registerAdapter(['e2e'], new Adapter())
  host.provide('sessionController', { async resolveAgent(id) {
    let agent = agents.get(id)
    if (!agent) {
      const handle = await persistence.open(id, 'read')
      let session, persistedCursor
      try { const { events } = await handle.read(); persistedCursor = events.length; session = installed('@deepseek-ai/dsh-session').Session.create(id, events, handle.header, handle.inheritedEventCount) }
      finally { await handle.close() }
      let turn = 0
      agent = { session, ctx: host, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, sent: [], options: { provider: 'e2e', model: realModel ? process.env.DSH_E2E_MODEL : 'deterministic' },
        send(message, target, wakeup) {
          assert.equal(target, 'next-turn'); assert.equal(wakeup, true)
          agent.sent.push(message.id); agent.status = 'running'
          agent.job = (async () => {
            const writer = await persistence.open(id, 'write')
            const append = async (type, data, surface = false) => {
              const event = session.append(type, data, ...(surface ? [{ surfaceOp: 'append' }] : []))
              for (const published of session.snapshotEvents().filter(e => e.seq >= persistedCursor)) host.emit('session/event', session, published)
              persistedCursor = session.seq
              await writer.flush()
            }
            const current = ++turn
            try {
              await append('turn/start', { turn: current }); await append('step/start', { turn: current, step: 1 }); await append('user/message', message, true)
              if (modes.get(id) === 'concurrent') await append('user/message', { ...message, id: randomUUID() }, true)
              let body = ''
              if (modes.get(id) !== 'empty') for await (const chunk of llm.stream({ provider: 'e2e', model: agent.options.model, messages: [
                { role: 'user', content: [{ type: 'text', text: 'Synthetic test: save Markdown before archiving; retain workspace files.' }] }, message], tools: [], signal: new AbortController().signal })) {
                if (chunk.type === 'text-delta') body += chunk.text
              }
              await append('assistant/message', { turn: current, step: 1, stream: [], message: { id: randomUUID(), role: 'assistant', source: { kind: 'model', provider: 'e2e', model: agent.options.model }, content: body ? [{ type: 'text', text: body }] : [] } }, true)
              await append('step/end', { turn: current, step: 1 })
              await append('turn/end', { turn: current, reason: { kind: 'completed' } })
            } catch (error) { await append('turn/end', { turn: current, reason: { kind: 'error', error: { message: error.message } } }) }
            finally { await writer.close(); agent.status = 'idle' }
          })()
          void agent.job.catch(error => { agent.error = error })
        }, cancel() { assert.fail('Shared agent must never be cancelled') } }
      agents.set(id, agent)
    }
    return { agent }
  } })
}
async function bootClient() {
  const { Context } = installed('@deepseek-ai/cordis')
  browser = new Context(); contexts.push(browser)
  const slots = new Map(), dictionaries = JSON.parse(fs.readFileSync(path.join(root, 'locale/zh.json'))).trash
  const t = (key, values = {}) => Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), dictionaries[key])
  const harness = require('./client-harness.cjs')(t)
  const model = { snapshot: { archivedSessionIds: registry.archivedSessionIds, pinnedSessionIds: [] }, listeners: new Set(),
    getSnapshot() { return this.snapshot }, subscribe(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb) },
    replaceArchived(ids) { this.snapshot = { ...this.snapshot, archivedSessionIds: ids }; for (const cb of this.listeners) cb() },
    replacePinned(ids) { this.snapshot = { ...this.snapshot, pinnedSessionIds: ids }; for (const cb of this.listeners) cb() } }
  browser.provide('workspaces', { list: model })
  browser.provide('remote.workspace', { async *follow() { yield { type: 'baseline', value: { archivedSessionIds: registry.archivedSessionIds, pinnedSessionIds: [] } } } })
  new (installed('@deepseek-ai/dsh-typert-registry').TypertRegistry)(browser)
  const connection = host.get('connection')
  const handler = connection.createSharedFetchHandler('/api')
  installed('@deepseek-ai/dsh-client-connection/client').installConnection(browser, { interactions: 'none', transport: {
    async fetch(route, init) {
      const envelope = JSON.parse(init.body)
      wire.push({ endpoint: envelope.method, payload: clone(envelope.payload) })
      // Physical Fetch carrier only; BOTH Connection RPC implementations and
      // envelope/schema/correlation checks remain installed production code.
      return handler.fetch(new Request(`http://127.0.0.1/${route}`, init), connection.browserPeer)
    },
  } })
  installed('@deepseek-ai/dsh-api-gateway/client').apply(browser)
  browser.provide('slots', { inject(name, register) { register() }, register(options, component) { slots.set(options.name === 'main' ? 'trash-main' : options.id, { options, component }) } })
  browser.provide('locale', { register() { return () => {} }, bind: () => t, getSnapshot: () => ({ active: 'zh' }) })
  const modules = host.get('clientModules'); assert.ok(modules.graph().entries.some(row => row.id === manifest.name))
  let definition
  vm.runInNewContext(fs.readFileSync(modules.clientPath(manifest.name), 'utf8'), { window: { __ModuleLoader__: { load(value) { definition = value } }, setTimeout, clearTimeout }, AbortController })
  const fiber = browser.plugin(definition.factory(() => harness.React)); await fiber
  assert.deepEqual([...slots.keys()].sort(), ['trash', 'trash-action', 'trash-main', 'trash-menu'])
  api = slots.get('trash-main').options.inject().trash
  panel = harness.mount(slots.get('trash-main'), { useSessions: f => f({ byId: {} }), useWorkspaces: f => f({ archivedSessionIds: registry.archivedSessionIds, items: registry.list().map(w => ({ workspaceId: w.id, title: w.title, sessionIds: w.sessionIds })) }) }); mounts.push(panel)
  panel.render()
  return { harness, slots, t, choose(id, key) {
    const action = harness.mount(slots.get('trash-action'), { sessionId: id }); mounts.push(action)
    harness.find(action.render(), n => n.type === 'button').props.onClick()
    const button = harness.find(action.render(), n => n.type === 'button' && text(n) === t(key)); assert.ok(button); button.props.onClick()
    if (key === 'distillAndTrash') assert.equal(harness.find(action.render(), n => n.props.role === 'dialog'), undefined)
    action.unmount()
  }, retry(id) {
    const group = harness.find(panel.render(), n => n.props.className === 'trash-panel-confirm' && text(n).includes(id)); assert.ok(group)
    assert.ok(text(group).includes(t('distillRetryHint')))
    const button = harness.find(group, n => n.type === 'button' && text(n) === t('distillRetry')); assert.equal(button.props.className, 'trash-retry'); button.props.onClick()
  } }
}
async function rows() { const result = await api.listTrash(); assert.equal(result.ok, true); return result.value }
async function assertUntouched(id) { assert.equal((await rows()).some(([key]) => key === id), false); assert.equal(registry.archivedSessionIds.includes(id), false); assert.ok(registry.list().some(w => w.sessionIds.includes(id))); assert.ok(fs.existsSync(sources.get(id))) }
async function main() {
  assert.ok(process.versions.electron)
  const { NativeSystemTrash } = await import('../dist/system-trash.js')
  const nativeMove = NativeSystemTrash.prototype.move
  NativeSystemTrash.prototype.move = function (source, ...args) {
    assert.equal(this.userHome(), temporary, 'Native Trash MUST be explicitly redirected before every move')
    assert.ok(source.startsWith(path.join(home, 'sessions') + path.sep), 'Native source MUST be synthetic')
    return nativeMove.call(this, source, ...args)
  }
  const boot = installed('@deepseek-ai/dsh-app-boot')
  fs.mkdirSync(path.join(directory, 'node_modules'), { recursive: true })
  fs.mkdirSync(path.join(temporary, '.Trash'))
  fs.copyFileSync(path.join(sourceProfile, 'cordis.patch.yml'), path.join(directory, 'cordis.patch.yml'))
  fs.writeFileSync(path.join(directory, 'cordis.yml'), '[]\n')
  const original = JSON.parse(fs.readFileSync(path.join(sourceProfile, 'package.json')))
  // Only official desktop base/web and this checkout: no other user plugin runs.
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', manifest.name]
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'd-trash-e2e-profile', private: true, dependencies: { [manifest.name]: `link:${root}` }, dsh: { profile: { bundles } } }))
  assert.ok(original.dsh.profile.bundles.includes('@deepseek-ai/dsh-base'))
  fs.symlinkSync(root, path.join(directory, 'node_modules', manifest.name), 'dir')
  const installAnchor = path.join(process.env.DSH_INSTALL_DIR, 'package.json')
  const profile = boot.loadProfileDirectory('d-trash-e2e', directory, installAnchor)
  resolution = await boot.createRuntimeResolution({ installAnchor, profile, home })
  entries = boot.composeEntries([boot.readProfilePatches('d-trash-e2e', { name: profile.name, dir: directory, patchPath: profile.patchPath, installAnchor, startedBundles: bundles, cwd: home, home, overlays: [] }, profile)])
  await check('temporary desktop profile boot + installed Host/Typert/ClientModules', async () => { await bootHost(true); return { platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node, dsh: installed('@deepseek-ai/dsh/package.json').version, copiedPatch: true, linkedCheckout: true, realModel } })
  let client = await bootClient()
  await check('Client direct trash retains logs and workspace membership', async () => {
    client.choose('e2e-direct', 'trashDirect')
    await until(async () => (await rows()).some(([id]) => id === 'e2e-direct'), 'direct trash')
    assert.ok(registry.archivedSessionIds.includes('e2e-direct')); assert.ok(registry.list().some(w => w.sessionIds.includes('e2e-direct'))); assert.ok(fs.existsSync(sources.get('e2e-direct'))); assert.equal(agents.has('e2e-direct'), false)
    return { marker: true, archived: true, workspaceRetained: true, sourceRetained: true, sends: 0 }
  })
  await check('Client saves Markdown before automatic trash; protected cwd fallback', async () => {
    client.choose('e2e-success', 'distillAndTrash')
    await until(async () => (await rows()).some(([id]) => id === 'e2e-success'), 'automatic trash')
    await agents.get('e2e-success').job
    const files = (await api.listDistillFiles()).value.files, file = files.find(x => x.sessionId === 'e2e-success'); assert.ok(file)
    assert.equal(path.dirname(file.path), path.join(temporary, 'd-trash-distill'))
    const md = fs.readFileSync(file.path, 'utf8'); for (const field of ['Session ID', 'Title', 'Session time', 'Generated at', 'Mode: session', 'Source', 'Provider', 'Model', 'Transcript compression: not applicable', `Request ID: ${agents.get('e2e-success').sent[0]}`, 'Distillation type']) assert.ok(md.includes(field), field)
    assert.ok(md.includes('- Session ID: '+JSON.stringify('e2e-success')))
    assert.equal(file.transcript, null); assert.ok(fs.existsSync(sources.get('e2e-success'))); assert.ok(registry.list().some(w => w.sessionIds.includes('e2e-success')))
    const audit = fs.readFileSync(path.join(home, 'logs/trash.log'), 'utf8').trim().split('\n').map(JSON.parse)
    const completed = audit.findIndex(x => x.sessionId === 'e2e-success' && x.action === 'distill' && x.stage === 'completed')
    assert.ok(completed >= 0); assert.ok(audit.findIndex(x => x.sessionId === 'e2e-success' && x.action === 'trashSession' && x.stage === 'complete') > completed)
    return { markdownFieldsValidated: true, savedBeforeTrash: true, marker: true, archived: true, workspaceRetained: true, sourceRetained: true, path: file.path, mode: file.mode, requestId: agents.get('e2e-success').sent[0] }
  })
  for (const kind of ['concurrent', 'path', 'empty']) await check(`Client ${kind} failure retains state; one-click idle retry rechecks gates`, async () => {
    const id = `e2e-${kind}`
    // Block the validated fallback with a file; configured cwd is protected.
    const output = path.join(temporary, 'd-trash-distill'), parked = path.join(temporary, 'parked-output')
    if (kind === 'path') { fs.renameSync(output, parked); fs.writeFileSync(output, 'synthetic path denial') } else modes.set(id, kind)
    client.choose(id, 'distillAndTrash')
    const expected = kind === 'concurrent' ? /Concurrent input/ : kind === 'path' ? /请配置 distillDir/ : /No assistant text summary/
    await until(() => expected.test(text(panel.render())), `${kind} failure UI`)
    await agents.get(id)?.job; await assertUntouched(id)
    assert.equal((await api.listDistillFiles()).value.files.some(file => file.sessionId === id), false)
    if (kind === 'path') { assert.equal(agents.has(id), false); fs.unlinkSync(output); fs.renameSync(parked, output) }
    else {
      const agent = agents.get(id); assert.equal(agent.status, 'idle')
      agent.inbox.nextTurn.push({ id: 'pending-current-input' }); client.retry(id)
      await until(() => /pending input/.test(text(panel.render())), 'retry busy admission'); assert.equal(agent.sent.length, 1); await assertUntouched(id)
      agent.inbox.nextTurn.length = 0
    }
    modes.delete(id); client.retry(id)
    await until(async () => (await rows()).some(([key]) => key === id), 'retry automatic trash'); await agents.get(id).job
    assert.ok(registry.archivedSessionIds.includes(id))
    if (kind !== 'path') { const sent = agents.get(id).sent; assert.equal(sent.length, 2); assert.notEqual(sent[0], sent[1]) }
    const audit = fs.readFileSync(path.join(home, 'logs/trash.log'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.ok(audit.some(x => x.sessionId === id && x.action === 'distill' && x.stage === 'failed' && expected.test(x.reason)))
    assert.ok(audit.some(x => x.sessionId === id && x.action === 'distill' && x.stage === 'completed'))
    return { sessionId: id, rejectedWithoutMarkerArchiveOrFile: true, retainedMembershipAndSource: true, pendingRetryRefusedWithoutSend: kind !== 'path', retryCompletedAndTrashed: true, requestIds: agents.get(id).sent, failure: audit.find(x => x.sessionId === id && x.action === 'distill' && x.stage === 'failed').reason }
  })
  await check('removeFromTrash uses real macOS exclusive rename into temporary .Trash', async () => {
    const id = 'e2e-direct', source = path.dirname(sources.get(id)), beforeFiles = fs.readdirSync(source)
    const digest = dir => fs.readdirSync(dir).map(name => [name, createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex')])
    const beforeDigest = digest(source), identity = fs.statSync(source)
    const result = await api.removeFromTrash(id); assert.equal(result.ok, true); assert.equal(result.value, true)
    assert.equal(fs.existsSync(source), false)
    const destinations = fs.readdirSync(path.join(temporary, '.Trash')); assert.equal(destinations.length, 1)
    const destination = path.join(temporary, '.Trash', destinations[0])
    assert.deepEqual(fs.readdirSync(destination), beforeFiles)
    assert.deepEqual(digest(destination), beforeDigest)
    assert.equal(fs.statSync(destination).ino, identity.ino); assert.equal(fs.statSync(destination).dev, identity.dev)
    assert.equal(registry.archivedSessionIds.includes(id), false); assert.equal(registry.list().some(w => w.sessionIds.includes(id)), false); assert.equal((await rows()).some(([key]) => key === id), false)
    const audit = fs.readFileSync(path.join(home, 'logs/trash.log'), 'utf8').trim().split('\n').map(JSON.parse).filter(x => x.sessionId === id && x.action === 'removeFromTrash')
    let stageIndex = -1
    for (const stage of ['gate', 'locked', 'recheck', 'intent', 'moved-to-trash', 'unlocked', 'detach', 'unarchive', 'marker', 'removed', 'projection', 'complete']) {
      const next = audit.findIndex((x, index) => index > stageIndex && x.stage === stage && x.result === 'ok')
      assert.ok(next > stageIndex, stage); stageIndex = next
    }
    return { destination: path.join(temporary, '.Trash', destinations[0]), sourceAbsent: true, lockRetained: true, dev: identity.dev, ino: identity.ino, payloadHashesMatch: true, fileCount: beforeFiles.length, stages: audit.map(row => row.stage) }
  })
  await check('full Host/Client reload preserves disk artifacts, archive and markers', async () => {
    const files = (await api.listDistillFiles()).value.files; assert.equal(files.length, 4)
    for (const a of agents.values()) await a.job
    for (const mount of mounts.splice(0)) mount.unmount()
    await browser.fiber.dispose(); await host.fiber.dispose(); agents.clear()
    await bootHost(); client = await bootClient()
    const reloaded = await api.listDistillFiles(); assert.equal(reloaded.ok, true); assert.deepEqual(reloaded.value.files, files)
    assert.equal((await rows()).length, 4)
    await until(() => text(panel.render()).includes(path.basename(files[0].path)), 'reloaded Client artifact view')
    // Discovery remains independent of the best-effort directory registry.
    fs.unlinkSync(path.join(home, 'logs/trash-distill-directories.jsonl')); host.get('trash').distillFiles.directories.clear()
    assert.deepEqual((await api.listDistillFiles()).value.files, files)
    assert.ok(wire.some(x => x.endpoint === 'trash/distillSession')); assert.ok(wire.some(x => x.endpoint === 'trash/removeFromTrash'))
    return { artifacts: files.length, markers: 4, rpcEndpoints: [...new Set(wire.map(x => x.endpoint))], transport: 'generated Client → installed Connection client envelopes → local Fetch Request/Response carrier → installed HostConnection routing → Gateway → strict Typert → Host' }
  })
}
let failure
main().catch(error => { failure = error.stack }).finally(async () => {
  try {
    for (const a of agents.values()) await a.job
    for (const mount of mounts) mount.unmount()
    for (const ctx of contexts.reverse()) await ctx.fiber.dispose()
    assert.deepEqual(hashes(), before, 'Real desktop profile files changed')
    assert.deepEqual(sandbox.blocked, [], 'Attempted a write outside the fixture')
    checks.push({ name: 'real profile unchanged; no writes outside temporary tree; fixture cleaned', passed: true, evidence: { outsideWriteAttempts: sandbox.blocked.length, profileHashesUnchanged: true } })
  } catch (error) { failure ||= error.stack; checks.push({ name: 'safety/teardown', passed: false, error: error.stack }) }
  finally {
    sandbox.restore(); fs.rmSync(temporary, { recursive: true, force: true })
    console.log('E2E_RESULT ' + JSON.stringify({ passed: !failure, checks, error: failure, cleaned: !fs.existsSync(temporary), realModel, acceptance: ['Review all PASS evidence', 'Confirm idle guidance and retry affordance in authorized test UI', 'Confirm selectable artifact paths and reload visibility'], boundaries: ['Electron Node mode; no graphical desktop window/visual QA', 'Synthetic sender with installed Session/Cordis/JSONL and LlmRuntime adapter', 'Local Fetch carrier uses installed Connection client/Host RPC routing and Gateway; no fake RPC results or RPC overrides', 'Temporary native macOS Trash only; no real system Trash or profile mutations'] }))
    process.exitCode = failure ? 1 : 0
  }
})
