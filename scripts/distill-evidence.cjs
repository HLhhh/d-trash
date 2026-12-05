// Installed rc.5 evidence. Synthetic JSONL only; no profile or model calls.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
module.exports = async (installed, emit) => {
  const { Context } = installed('@deepseek-ai/cordis')
  const { Session } = installed('@deepseek-ai/dsh-session')
  const persistencePlugin = installed('@deepseek-ai/dsh-session-persistence-jsonl')
  const { sessionReader, sessionServices, transcriptReader, llmService } = await import('../dist/adapters/dsh-bridges.js')
  const { SessionDistiller } = await import('../dist/core/distill.js')
  const ctx = new Context()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trash-session-evidence-')))
  let writer
  try {
    const agentDir = path.dirname(installed.resolve('@deepseek-ai/dsh-agent/package.json'))
    const controllerDir = path.dirname(installed.resolve('@deepseek-ai/dsh-api-session-controller/package.json'))
    const contract = fs.readFileSync(path.join(agentDir, 'src/runtime-types.ts'), 'utf8')
    const controller = fs.readFileSync(path.join(controllerDir, 'src/index.ts'), 'utf8')
    assert.match(contract, /send\(message: UserMessage, target: InboxTarget, wakeup: boolean\): void/)
    assert.match(controller, /resolveAgent\(sessionId: SessionId\): Promise<ApiSessionAgentResult>/)
    emit('distill-installed-contract', { source: 'installed rc.5', send: 'UserMessage,next-turn,true', end: 'durable turn/end; not whenIdle' })

    const home = path.join(root, 'home')
    await persistencePlugin.apply(ctx, { root: path.join(home, 'sessions'), compression: 'none' })
    const persistence = ctx.get('sessionPersistence')
    const base = Session.create('synthetic-source')
    const seed = Session.create(base.id, undefined, { ...base.header, cwd: root })
    seed.append('user/message', { id: 'synthetic-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic verified workflow: build then test.' }] }, { surfaceOp: 'append' })
    writer = await persistence.create(seed.header)
    await writer.append(seed.snapshotEvents()); await writer.flush()
    const snapshot = await persistence.stat(seed.id)
    const before = fs.readFileSync(snapshot.location.path)
    const reader = sessionReader(() => persistence, async () => home)
    const metadata = await reader(seed.id, new AbortController().signal)
    assert.equal(metadata.title, seed.id); assert.equal(metadata.cwd, root)
    assert.equal('transcript' in metadata, false)
    assert.deepEqual(fs.readFileSync(snapshot.location.path), before)
    emit('distill-installed-metadata', { realJsonl: true, readOnlyHandle: true, noTranscript: true, logUnchanged: true })

    const llmContext = new Context()
    try {
      const runtime = new (installed('@deepseek-ai/dsh-llm').LlmRuntime)(llmContext)
      // Use the actual installed stream/adapter protocol with a synthetic adapter.
      const { LlmAdapter } = installed('@deepseek-ai/dsh-llm')
      class StubAdapter extends LlmAdapter {
        async *stream(options) {
          assert.deepEqual(options.tools, []); assert.match(options.messages[0].content[0].text, /Synthetic verified workflow/)
          yield { type: 'text-delta', index: 0, text: '## Synthetic LLM summary' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      runtime.registerAdapter(['synthetic'], new StubAdapter())
      llmContext.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'synthetic', model: 'stub' }) })
      const fallback = new SessionDistiller(reader, async () => ({ error: Error('synthetic resolve failure') }),
        '', 300000, undefined, llmService(llmContext), transcriptReader(() => persistence))
      try {
        const result = await fallback.run(seed.id)
        assert.equal(result.mode, 'llm'); assert.equal(result.transcript.originalMessages, 1)
        assert.match(fs.readFileSync(result.path, 'utf8'), /Synthetic LLM summary/)
        assert.deepEqual(fs.readFileSync(snapshot.location.path), before)
        emit('distill-installed-llm-protocol', { realLlmRuntime: true, realJsonl: true, detachedTranscript: true, logUnchanged: true,
          adapter: 'synthetic substitute', mode: result.mode, modelCalled: false })
      } finally { fallback.dispose() }
    } finally { await llmContext.fiber.dispose() }

    // A synthetic sender commits validated events through the installed Session;
    // actual Cordis subscription/removal and production resolver/artifact adapter.
    const agent = { session: seed, options: { provider: 'synthetic', model: 'synthetic' }, status: 'idle',
      inbox: { nextTurn: [], nextStep: [] }, ctx,
      send(message, target, wakeup) {
        assert.equal(target, 'next-turn'); assert.equal(wakeup, true)
        const append = (type, data, opts) => { const event = seed.append(type, data, ...(opts ? [opts] : [])); ctx.emit('session/event', seed, event) }
        append('turn/start', { turn: 1 })
        append('user/message', message, { surfaceOp: 'append' })
        append('assistant/message', { turn: 1, step: 1, stream: [], message: { id: 'synthetic-answer', role: 'assistant', content: [{ type: 'text', text: '## Synthetic source-session answer' }] } }, { surfaceOp: 'append' })
        append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      }, cancel() { assert.fail('Do not cancel shared Agent') } }
    ctx.provide('sessionController', { async resolveAgent(id) { assert.equal(id, seed.id); return { agent } } })
    const bridge = sessionServices(ctx)
    const distiller = new SessionDistiller(reader, bridge.resolveAgent)
    try {
      const result = await distiller.run(seed.id)
      assert.equal(result.mode, 'session'); assert.match(fs.readFileSync(result.path, 'utf8'), /Synthetic source-session answer/)
      assert.deepEqual(fs.readFileSync(snapshot.location.path), before)
      emit('distill-installed-bridge', { productionResolverAndWriter: true, realSessionAndCordisEvents: true, sender: 'synthetic; no live Agent or model', mode: result.mode })
    } finally { distiller.dispose() }
    const { DistillFilesCatalog } = await import('../dist/core/distill-files.js')
    const snapshots = await persistence.list()
    assert.equal(snapshots.find(x => x.header.id === seed.id).header.cwd, root)
    const catalog = new DistillFilesCatalog(async () => home, path.join(root, 'd-trash-distill'), async () => [], assert.fail)
    const files = await catalog.list()
    assert.equal(files.files.length, 2); assert.deepEqual(files.warnings, [])
    await catalog.remember(path.join(root, 'd-trash-distill'), home)
    const restarted = new DistillFilesCatalog(async () => home, '', async () => [], assert.fail)
    assert.deepEqual((await restarted.list()).files, files.files)
    emit('distill-installed-file-catalog', { metadataList: true, diskFiles: files.files.length, persistedDirectoryRestart: true, markdownBodiesReturned: false })

  } finally {
    await writer?.close(); await ctx.fiber.dispose(); fs.rmSync(root, { recursive: true, force: true })
  }
}
