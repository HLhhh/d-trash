// Installed rc.5 evidence. Synthetic JSONL only; no profile or model calls.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
module.exports = async (installed, emit) => {
  const { Context } = installed('@deepseek-ai/cordis')
  const { Session } = installed('@deepseek-ai/dsh-session')
  const persistencePlugin = installed('@deepseek-ai/dsh-session-persistence-jsonl')
  const { sessionReader, compactionServices, transcriptReader, llmService } = await import('../dist/distill-host.js')
  const { SessionDistiller } = await import('../dist/distill.js')
  const ctx = new Context()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trash-compaction-evidence-')))
  let writer
  try {
    const compactionDir = path.dirname(installed.resolve('@deepseek-ai/dsh-compaction/package.json'))
    const controllerDir = path.dirname(installed.resolve('@deepseek-ai/dsh-api-session-controller/package.json'))
    const contract = fs.readFileSync(path.join(compactionDir, 'src/index.ts'), 'utf8')
    const types = fs.readFileSync(path.join(compactionDir, 'src/types.ts'), 'utf8')
    const controller = fs.readFileSync(path.join(controllerDir, 'src/index.ts'), 'utf8')
    assert.match(contract, /interface ManualCompactAgentContext extends CompactionAgentContext/)
    assert.match(contract, /runMaintenance<T>\(task: \(signal: AbortSignal\) => Promise<T>\): Promise<T>/)
    assert.match(contract, /abstract compactNow\(\s*agent: ManualCompactAgentContext,\s*signal: AbortSignal,/)
    assert.match(types, /summary: ContentBlock\[\]/)
    assert.match(controller, /resolveAgent\(sessionId: SessionId\): Promise<ApiSessionAgentResult>/)
    emit('distill-installed-contract', { manualContext: 'session + options + runMaintenance', resolveAgent: 'Promise<{agent}|{error}>', compactNow: 'Promise<CompactionResult|null>', summary: 'ContentBlock[]' })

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
      const fallback = new SessionDistiller(reader, () => { assert.fail('No resolve') }, compactionServices(llmContext).compaction,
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

    // Controller and compaction are explicit seams, not a live profile Agent.
    let calls = 0, maintenance = 0
    const agent = { session: seed, options: { provider: 'synthetic', model: 'synthetic' },
      async runMaintenance(task) { maintenance++; return task(new AbortController().signal) } }
    ctx.provide('sessionController', { async resolveAgent(id) { assert.equal(id, seed.id); return { agent } } })
    ctx.provide('compaction', { async compactNow(found, signal) {
      assert.equal(found, agent); calls++
      return found.runMaintenance(async () => { signal.throwIfAborted(); return { summary: [{ type: 'text', text: '## Synthetic core' }] } })
    } })
    const bridge = compactionServices(ctx)
    const distiller = new SessionDistiller(reader, bridge.resolveAgent, bridge.compaction)
    const result = await distiller.run(seed.id)
    assert.equal(result.mode, 'compaction'); assert.match(fs.readFileSync(result.path, 'utf8'), /## Synthetic core/)
    assert.equal(calls, 1); assert.equal(maintenance, 1)
    assert.deepEqual(fs.readFileSync(snapshot.location.path), before)
    distiller.dispose()
    emit('distill-installed-bridge', { productionBridge: true, productionArtifactWriter: true, compactionAndResolveAgent: 'injected; no model or profile', identityPreserved: true, maintenanceOnce: true, markdown: true })

    // Exercise the actual installed backend's idle gate without a model.
    const { BasicCompactionEngine } = installed('@deepseek-ai/dsh-compaction-basic')
    const backendContext = new Context()
    try {
      const engine = new BasicCompactionEngine(backendContext, { auto: false })
      assert.throws(() => engine.compactNow({ ...agent, runMaintenance() { throw Error('active') } }, new AbortController().signal), /idle agent/)
      backendContext.provide('tokenMeter', { measure() { return { nodes: [] } } })
      const emptyAgent = { ...agent, session: Session.create('synthetic-empty') }
      assert.equal(await engine.compactNow(emptyAgent, new AbortController().signal), null)
      emit('distill-installed-basic-gates', { actualBasicCompaction: true, activeAgentRefused: true, noUsefulRange: null, tokenMeter: 'injected; empty session', modelCalled: false })
    } finally { await backendContext.fiber.dispose() }
  } finally {
    await writer?.close(); await ctx.fiber.dispose(); fs.rmSync(root, { recursive: true, force: true })
  }
}
