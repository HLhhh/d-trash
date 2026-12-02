// Synthetic public Agent/event protocol shared by regressions; never a real model.
export function syntheticAgent(id, answer = async () => [{ type: 'text', text: `## Core ${id}` }]) {
  const listeners = new Set(), sent = []
  let turn = 0
  const agent = { session: { id, seq: 0 }, options: { provider: 'synthetic', model: 'synthetic' }, status: 'idle',
    inbox: { nextTurn: [], nextStep: [] }, sent, listeners,
    ctx: { on(name, listener) { if (name !== 'session/event') throw Error(name); listeners.add(listener); return () => listeners.delete(listener) } },
    emit(type, data, session = agent.session) { const event = { seq: agent.session.seq++, type, data }; for (const cb of listeners) cb(session, event) },
    send(message, target, wakeup) {
      if (target !== 'next-turn' || !wakeup) throw Error('wrong send')
      sent.push(message); agent.status = 'running'; const own = ++turn
      agent.emit('turn/start', { turn: own }); agent.emit('user/message', message)
      void Promise.resolve().then(() => answer(agent, own, message)).then(content => {
        if (content) agent.emit('assistant/message', { turn: own, message: { content } })
        agent.emit('turn/end', { turn: own, reason: { kind: 'completed' } }); agent.status = 'idle'
      }, () => { agent.emit('turn/end', { turn: own, reason: { kind: 'error' } }); agent.status = 'idle' })
    }, cancel() { throw Error('Never cancel shared source agent') },
  }
  return agent
}
