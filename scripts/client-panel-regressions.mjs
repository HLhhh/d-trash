import assert from 'node:assert/strict'
import { PurgeError } from '../dist/core/purge.js'
import { SESSION_LOCK_BUSY_PREFIX, DEFERRED_PREFIX, TrashErrorCode } from '../dist/types.js'
import { copy } from '../dist/adapters/client/client-copy.js'

export async function runPanelRegressions({ entries, mount, find, tick, records, archived,
  panelCalls, panelFailures, panelFiles, setLanguage, clientArchived, clientArchiveCalls, clientArchiveControl, hostRemote,
  browser, timers, timerDelays }) {
  const sidebar = entries.get('trash')
  const panel = entries.get('trash-main')
  assert.equal(sidebar.options.name, 'sidebar.panellist')
  assert.equal(panel.options.name, 'main')
  assert.equal(sidebar.options.id, 'trash')
  assert.equal(panel.options.key, sidebar.options.id)
  assert.equal(panel.options.locale, 'trash')
  setLanguage('en')
  assert.equal(sidebar.options.label(), 'Trash')
  setLanguage('zh')
  assert.equal(sidebar.options.label(), '回收站', 'label thunk must read the current language')
  const icon = mount(sidebar, { size: 22, active: true })
  assert.equal(find(icon.render(), x => x.type === 'svg').props.width, 22)
  icon.unmount()
  setLanguage('en')

  const summaries = {}
  const selectorIds = []
  const useSessions = selector => selector({ byId: new Proxy(summaries, {
    get(target, id) { selectorIds.push(id); return target[id] },
  }) })
  const workspaces = [{ workspaceId: 'work-one', title: 'Workspace One', sessionIds: ['snapshot', 'live-menu'] }]
  let archiveSnapshot = []
  const useWorkspaces = selector => {
    const next = [...clientArchived]
    if (next.length !== archiveSnapshot.length || next.some((id, i) => id !== archiveSnapshot[i])) archiveSnapshot = next
    return selector({ archivedSessionIds: archiveSnapshot, items: workspaces })
  }
  const setup = () => mount(panel, { useSessions, useWorkspaces })
  const all = (tree, test) => {
    if (!tree || typeof tree !== 'object') return []
    return [...(test(tree) ? [tree] : []), ...(tree.children ?? []).flatMap(child => all(child, test))]
  }
  const text = tree => {
    if (tree === null || tree === undefined || tree === false) return ''
    if (typeof tree !== 'object') return String(tree)
    return (tree.children ?? []).map(text).join(' ')
  }
  const button = (tree, label) => {
    const result = find(tree, x => x.type === 'button' && text(x) === label)
    assert.ok(result, `missing button ${label}`)
    return result
  }
  const row = (tree, title) => {
    const result = find(tree, x => x.type === 'li' && text(x).includes(title))
    assert.ok(result, `missing row ${title}`)
    return result
  }
  const group = tree => {
    const result = find(tree, x => x.props.role === 'group')
    assert.ok(result, 'confirmation must appear')
    return result
  }
  const callsOf = method => panelCalls.filter(call => call[0] === method)
  const assertAlert = (tree, pattern) => assert.match(text(find(tree, x => x.props.role === 'alert')), pattern)
  const seed = (id, record = {}) => {
    records.set(id, { trashedAt: 1_700_000_000_000, ...record }); archived.add(id)
    clientArchived.add(id)
  }

  // Both move entries ask before any RPC; the panel has no distill control.
  for (const language of ['en', 'zh']) {
    setLanguage(language)
    const t = key => copy[language][key]
    records.clear(); archived.clear(); clientArchived.clear(); panelCalls.length = 0
    seed('panel-without-distill')
    const panelView = setup(); panelView.render(); await tick()
    const panelTree = panelView.render()
    assert.equal(find(panelTree, x => x.type === 'select'), undefined)
    assert.equal(find(panelTree, x => x.props.className === 'trash-distill'), undefined)
    panelView.unmount()
    for (const slot of ['trash-menu', 'trash-action']) {
      for (const choice of ['cancel', 'escape', 'outside', 'direct', 'success', 'llm-success', 'failure-direct', 'failure-retry']) {
        const id = `${language}-${slot}-${choice}`
        const action = mount(entries.get(slot), { sessionId: id, useMenuOpenState: () => [true, () => {}] })
        let unmounted = false
        const initialDistills = callsOf('distillSession').length
        // Icon buttons have only aria-label.
        find(action.render(), x => x.type === 'button').props.onClick()
        let tree = action.render()
        assert.ok(text(tree).includes(t('distillConfirm')))
        const dialog = find(tree, x => x.props.role === 'dialog')
        assert.ok(dialog)
        let focus = ''
        const first = { focus() { focus = 'first' } }, last = { focus() { focus = 'last' } }
        const modal = { querySelectorAll: () => [first, last], focus() { focus = 'dialog' } }
        dialog.props.ref.current = modal
        browser.document = { activeElement: last }
        let prevented = false
        dialog.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() { prevented = true } })
        assert.equal(prevented, true); assert.equal(focus, 'first')
        browser.document.activeElement = first
        dialog.props.onKeyDown({ key: 'Tab', shiftKey: true, preventDefault() {} })
        assert.equal(focus, 'last')
        browser.document.activeElement = modal
        dialog.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {} })
        assert.equal(focus, 'first')
        delete browser.document
        assert.equal(records.has(id), false); assert.equal(callsOf('distillSession').length, initialDistills)
        if (choice === 'cancel') button(tree, t('cancel')).props.onClick()
        else if (choice === 'escape') find(tree, x => x.props.role === 'dialog').props.onKeyDown({ key: 'Escape', stopPropagation() {} })
        else if (choice === 'outside') {
          const outside = find(tree, x => x.props.className === 'trash-move-backdrop')
          outside.props.onClick({ target: outside, currentTarget: outside })
        } else if (choice === 'direct') {
          button(tree, t('trashDirect')).props.onClick(); await tick()
          assert.equal(records.has(id), true); assert.equal(callsOf('distillSession').length, initialDistills)
        } else {
          panelFailures.distillSession = choice.startsWith('failure')
          const start = button(tree, t('distillAndTrash'))
          start.props.onClick(); start.props.onClick()
          assert.equal(find(action.render(), x => x.props.role === 'dialog'), undefined, 'chooser closes immediately')
          const progress = setup(); progress.render()
          await tick(); tree = progress.render()
          assert.equal(callsOf('distillSession').length, initialDistills + 1, 'duplicate clicks cannot start a second distillation')
          if (choice.startsWith('failure')) {
            assert.ok(text(tree).includes(t('distillFailed').replace('{reason}', 'Distill [turn]: injected failure')))
            assert.equal(records.has(id), true); assert.equal(archived.has(id), true)
            assert.equal(find(tree, x => x.type === 'input' && x.props.value === `/synthetic/${id}-distill.md`), undefined)
            assert.equal(callsOf('distillSession').length, initialDistills + 1)
            panelFailures.distillSession = false
          }
          progress.unmount()
          assert.equal(records.has(id), true)
          if (!choice.startsWith('failure')) {
            action.unmount(); unmounted = true
            const receipts = setup(); receipts.render(); await tick()
            const input = find(receipts.render(), x => x.type === 'input' && x.props.value === `/synthetic/${id}-distill.md`)
            assert.ok(input, 'the file receipt survives successful move and row unmount')
            assert.equal(input.props.readOnly, true)
            assert.ok(text(receipts.render()).includes(t(choice === 'llm-success' ? 'distillModeLlm' : 'distillModeSession')))
            if (choice === 'llm-success') {
              assert.ok(text(receipts.render()).includes('20')); assert.ok(text(receipts.render()).includes('12'))
              assert.ok(text(receipts.render()).includes(t('distillYes')))
              assert.ok(text(receipts.render()).includes(t('distillChunked').replace('{count}', '2')))
              assert.ok(text(receipts.render()).includes(t('distillChunkRange').replace('{start}', '4').replace('{end}', '10').replace('{chars}', '8000').replace('{truncated}', t('distillYes'))))
            } else assert.ok(text(receipts.render()).includes(t('distillStatsHost')))
            let selected = false; input.props.onFocus({ currentTarget: { select() { selected = true } } }); assert.equal(selected, true)
            receipts.unmount()
          }
        }
        if (['cancel', 'escape', 'outside'].includes(choice)) {
          assert.equal(find(action.render(), x => x.props.role === 'dialog'), undefined)
          assert.equal(records.has(id), false); assert.equal(callsOf('distillSession').length, initialDistills)
        }
        if (!unmounted) action.unmount()
        assert.equal(action.lateUpdates, 0)
      }
    }
  }
  setLanguage('en')
  // Hold distillation responses independently: no move before this run succeeds.
  const realDistill = hostRemote.distillSession
  const held = new Map()
  hostRemote.distillSession = id => new Promise(resolve => held.set(id, result => {
    if (result.ok) panelFiles.set(result.value.path, { ...result.value, sessionId: id, name: id + '-distill.md', generatedAt: '2026-12-03T00:00:00.000Z' })
    resolve(result)
  }))
  try {
    let menuClosed = false
    const one = mount(entries.get('trash-menu'), { sessionId: 'overlap-one', useMenuOpenState: () => [true, value => { menuClosed = !value }] })
    const two = mount(entries.get('trash-action'), { sessionId: 'overlap-two' })
    for (const action of [one, two]) {
      find(action.render(), x => x.type === 'button').props.onClick()
      button(action.render(), copy.en.distillAndTrash).props.onClick()
    }
    assert.equal(menuClosed, true, 'menu dismisses before generation completes')
    for (const action of [one, two]) assert.equal(find(action.render(), x => x.props.role === 'dialog'), undefined)
    const backgroundPanel = setup(); backgroundPanel.render(); await tick()
    assert.ok(text(backgroundPanel.render()).includes(copy.en.distillRunning))
    const duplicate = mount(entries.get('trash-action'), { sessionId: 'overlap-one' })
    find(duplicate.render(), x => x.type === 'button').props.onClick()
    assert.equal(find(duplicate.render(), x => x.props.role === 'dialog'), undefined)
    assertAlert(duplicate.render(), /Already distilling/); assert.equal(held.size, 2)
    button(backgroundPanel.render(), copy.en.refresh).props.onClick(); await tick()
    assert.ok(text(backgroundPanel.render()).includes(copy.en.distillRunning), 'list reload cannot erase task state')
    const unrelated = mount(entries.get('trash-action'), { sessionId: 'unrelated-direct' })
    find(unrelated.render(), x => x.type === 'button').props.onClick()
    button(unrelated.render(), copy.en.trashDirect).props.onClick(); await tick()
    assert.equal(records.has('unrelated-direct'), true)
    unrelated.unmount(); duplicate.unmount(); backgroundPanel.unmount()
    assert.equal(records.has('overlap-one'), false); assert.equal(records.has('overlap-two'), false)
    held.get('overlap-two')({ ok: true, value: { path: '/synthetic/two-core.md', summary: 'Two', mode: 'session' } }); await tick()
    assert.equal(records.has('overlap-one'), false); assert.equal(records.has('overlap-two'), true)
    held.get('overlap-one')({ ok: true, value: { path: '/synthetic/one-core.md', summary: 'One', mode: 'session' } }); await tick()
    assert.equal(records.has('overlap-one'), true)
    one.unmount(); two.unmount()
    const receipts = setup(); receipts.render(); await tick()
    for (const [id, path] of [['overlap-one', '/synthetic/one-core.md'], ['overlap-two', '/synthetic/two-core.md']]) {
      const input = find(receipts.render(), x => x.type === 'input' && x.props.value === path)
      assert.ok(input); assert.ok(input.props['aria-label'].includes(id), 'summary receipt keeps its own session identity')
    }
    receipts.unmount()
    const gone = mount(entries.get('trash-action'), { sessionId: 'unmounted-distill' })
    find(gone.render(), x => x.type === 'button').props.onClick()
    button(gone.render(), copy.en.distillAndTrash).props.onClick()
    gone.unmount()
    held.get('unmounted-distill')({ ok: true, value: { path: '/synthetic/unmounted-core.md', summary: 'Saved', mode: 'session' } }); await tick()
    assert.equal(records.has('unmounted-distill'), true); assert.equal(gone.lateUpdates, 0)
  } finally { hostRemote.distillSession = realDistill }
  // A saved artifact is still reviewable when the following archive/marker write fails.
  const beforeBothFailures = { distill: hostRemote.distillSession, move: hostRemote.trashSession }
  const bothFailureCalls = []
  hostRemote.distillSession = async id => { bothFailureCalls.push(id); return { ok: false, error: { message: 'Distill [llm/chunk/2]: max-tokens' } } }
  hostRemote.trashSession = async () => ({ ok: false, error: { message: 'archive denied after chunk failure' } })
  try {
    const id = 'both-distill-and-move-failed', action = mount(entries.get('trash-action'), { sessionId: id })
    find(action.render(), x => x.type === 'button').props.onClick(); button(action.render(), copy.en.distillAndTrash).props.onClick(); await tick()
    const view = setup(); view.render(); await tick()
    const group = find(view.render(), x => x.props.className === 'trash-panel-confirm' && text(x).includes(id))
    assertAlert(group, /Could not move.*archive denied after chunk failure/)
    assert.ok(text(group).includes('Distill [llm/chunk/2]: max-tokens'))
    assert.equal(text(group).includes('moved directly to trash'), false, 'failed move must never claim success')
    hostRemote.trashSession = beforeBothFailures.move
    button(group, copy.en.distillRetry).props.onClick(); await tick()
    assert.equal(records.has(id), true); assert.equal(bothFailureCalls.length, 1)
    assert.ok(text(view.render()).includes(copy.en.distillFailed.replace('{reason}', 'Distill [llm/chunk/2]: max-tokens')))
    action.unmount(); view.unmount()
  } finally { hostRemote.distillSession = beforeBothFailures.distill; hostRemote.trashSession = beforeBothFailures.move }
  const moveBeforeFileFailure = hostRemote.trashSession
  hostRemote.trashSession = async () => ({ ok: false, error: { message: 'archive after saved file denied' } })
  try {
    const id = 'saved-but-not-trashed'
    const chooser = mount(entries.get('trash-action'), { sessionId: id })
    find(chooser.render(), x => x.type === 'button').props.onClick()
    button(chooser.render(), copy.en.distillAndTrash).props.onClick(); await tick()
    const failedTaskPanel = setup(); failedTaskPanel.render(); await tick()
    const tree = failedTaskPanel.render()
    assertAlert(tree, /Could not move.*archive after saved file denied/)
    assert.equal(records.has(id), false)
    const savedInput = find(tree, x => x.type === 'input' && x.props.value === `/synthetic/${id}-distill.md`)
    assert.ok(savedInput, 'saved artifact path must survive later trash failure')
    assert.equal(savedInput.props.value, `/synthetic/${id}-distill.md`)
    chooser.unmount(); failedTaskPanel.unmount()
    const receipts = setup(); receipts.render(); await tick()
    assert.ok(find(receipts.render(), x => x.type === 'input' && x.props.value === `/synthetic/${id}-distill.md`))
    receipts.unmount()
  } finally { hostRemote.trashSession = moveBeforeFileFailure }
  const retrySaved = setup(); retrySaved.render(); await tick()
  const beforeRetry = callsOf('distillSession').length
  button(find(retrySaved.render(), x => x.props.className === 'trash-panel-confirm' && text(x).includes('saved-but-not-trashed')), copy.en.distillRetry).props.onClick()
  await tick(); assert.equal(records.has('saved-but-not-trashed'), true)
  assert.equal(callsOf('distillSession').length, beforeRetry, 'archive-only retry reuses the saved Markdown')
  retrySaved.unmount()
  const diskPanel = setup(); diskPanel.render(); await tick()
  const retainedPath = '/synthetic/saved-but-not-trashed-distill.md'
  assert.ok(find(diskPanel.render(), x => x.type === 'input' && x.props.value === retainedPath))
  button(diskPanel.render(), copy.en.refresh).props.onClick(); await tick()
  assert.ok(find(diskPanel.render(), x => x.type === 'input' && x.props.value === retainedPath), 'trash reload retains disk artifacts')
  panelFailures.listDistillFiles = true
  button(diskPanel.render(), copy.en.distillRefresh).props.onClick(); await tick()
  assertAlert(diskPanel.render(), /artifact scan denied/)
  assert.ok(find(diskPanel.render(), x => x.type === 'input' && x.props.value === retainedPath), 'scan failure retains prior files')
  panelFailures.listDistillFiles = false
  panelFiles.delete(retainedPath)
  button(diskPanel.render(), copy.en.distillRefresh).props.onClick(); await tick()
  assert.equal(find(diskPanel.render(), x => x.type === 'input' && x.props.value === retainedPath), undefined, 'refresh reflects disk removal')
  diskPanel.unmount()
  const realListFiles = hostRemote.listDistillFiles, scans = []
  hostRemote.listDistillFiles = () => new Promise(resolve => scans.push(resolve))
  try {
    const scanning = setup(); scanning.render()
    button(scanning.render(), copy.en.distillRefresh).props.onClick()
    const file = name => ({ path: `/synthetic/${name}-distill.md`, name: `${name}-distill.md`, generatedAt: '2026-12-03T00:00:00.000Z', sessionId: name, mode: 'session', transcript: null })
    scans[1]({ ok: true, value: { files: [file('newest')], warnings: [] } }); await tick()
    scans[0]({ ok: true, value: { files: [file('stale')], warnings: [] } }); await tick()
    assert.ok(find(scanning.render(), x => x.type === 'input' && x.props.value === file('newest').path))
    assert.equal(find(scanning.render(), x => x.type === 'input' && x.props.value === file('stale').path), undefined)
    scanning.unmount(); assert.equal(scanning.lateUpdates, 0)
  } finally { hostRemote.listDistillFiles = realListFiles }
  console.log('PASS: bilingual move confirmation, cancel/Escape/outside, direct, distill success, best-effort failure and move retry; no panel distill button or agent selector')

  records.clear()
  panelCalls.length = 0
  let view = setup()
  assert.match(text(view.render()), /(?:Loading trash…|Working…)/)
  await tick()
  let tree = view.render()
  assert.match(text(tree), /Trash is empty/)
  assert.equal(button(tree, 'Empty trash').props.disabled, true)
  assert.deepEqual(panelCalls, [['listTrash']])
  setLanguage('zh')
  assert.match(text(view.render()), /回收站是空的/)
  view.unmount()
  setLanguage('en')

  // Both entry points publish into every already mounted panel, without a
  // remount or list call. A delayed mount baseline must not erase the move.
  view = setup(); view.render(); await tick()
  const remote = panel.options.inject().trash
  const initialList = remote.listTrash
  let finishBaseline
  remote.listTrash = () => new Promise(resolve => { finishBaseline = resolve })
  const observer = setup(); observer.render()
  const move = entries.get('trash-menu').options.inject().moveToTrash
  let archiveCalls = clientArchiveCalls.length
  for (const [slot, id] of [['trash-menu', 'live-menu'], ['trash-action', 'live-hover']]) {
    const action = mount(entries.get(slot), { sessionId: id, useMenuOpenState: () => [true, () => {}] })
    find(action.render(), x => x.type === 'button').props.onClick()
    button(action.render(), 'Move directly').props.onClick()
    await tick()
    assert.ok(row(view.render(), id), 'an open panel must receive a successful move')
    assert.ok(row(observer.render(), id), 'all subscribers must update')
    assert.equal(clientArchived.has(id), true, 'the Client archive snapshot must be synchronized')
    assert.ok(clientArchiveCalls.length > archiveCalls, 'move must read a Workspace baseline')
    archiveCalls = clientArchiveCalls.length
    action.unmount()
  }
  finishBaseline({ ok: true, value: [] }); await tick()
  assert.ok(row(observer.render(), 'live-menu'), 'stale mount list must not undo a move')
  assert.ok(row(observer.render(), 'live-hover'))
  remote.listTrash = initialList

  // Reproduce response reordering through the real registered move closure
  // and Host service, rather than calling store.upsert/remove in the test.
  const originalHostMove = hostRemote.trashSession
  for (const slot of ['trash-menu', 'trash-action']) {
    for (const destructive of ['Move to system trash', 'Empty trash']) {
      let releaseResponse, signalCommit
      const committed = new Promise(resolve => { signalCommit = resolve })
      const response = new Promise(resolve => { releaseResponse = resolve })
      const id = `race-${slot}-${destructive}`
      await move(id)
      hostRemote.trashSession = async sessionId => {
        const result = await originalHostMove(sessionId)
        signalCommit()
        await response
        return result
      }
      const late = entries.get(slot).options.inject().moveToTrash(id)
      await committed
      if (destructive === 'Move to system trash') button(row(view.render(), id.slice(0, 12)), destructive).props.onClick()
      else button(view.render(), destructive).props.onClick()
      button(group(view.render()), destructive).props.onClick(); await tick()
      assert.equal(records.has(id), false)
      const reads = callsOf('listTrash').length
      releaseResponse(); await late; await tick()
      assert.ok(callsOf('listTrash').length > reads, 'old write response must reload authority')
      for (const target of [view, observer]) assert.equal(all(target.render(), node =>
        node.type === 'h2' && node.props.title === id).length, 0, 'old response cannot revive a row')
      hostRemote.trashSession = originalHostMove
    }
  }
  // Empty above intentionally removed the earlier rows; restore the live
  // fixtures used by the rest of the panel lifecycle regressions.
  await move('live-menu'); await move('live-hover')
  archiveCalls = clientArchiveCalls.length

  // Failed Host calls publish nothing and never issue a Workspace write.
  const originalTrash = remote.trashSession
  remote.trashSession = async () => ({ ok: false, error: { message: 'host denied' } })
  await assert.rejects(move('failed-host'), /host denied/)
  assert.equal(clientArchiveCalls.length, archiveCalls)
  assert.doesNotMatch(text(view.render()), /failed-host/)
  remote.trashSession = originalTrash

  // A failed read-only refresh cannot undo an already committed Host marker. Retry
  // is safe and the shared cache still contains only one row for the id.
  clientArchiveControl.fail = true
  await assert.rejects(move('echo-retry'), /Workspace refresh transport/)
  assert.equal(records.has('echo-retry'), true)
  assert.doesNotMatch(text(view.render()), /echo-retry/, 'a marker without a Client archive must stay hidden until refresh/follow')
  delete clientArchiveControl.fail
  await move('echo-retry')
  assert.equal(all(view.render(), x => x.type === 'li' && text(x).includes('echo-retry')).length, 1)

  // Native buttons and other plugins only change the archive authority; they
  // do not publish to trashStore. Both panels must hide the cached row anyway.
  for (const id of ['native-unarchive', 'other-plugin-unarchive']) {
    await move(id)
    assert.ok(row(view.render(), id.slice(0, 12)))
    assert.ok(row(observer.render(), id.slice(0, 12)))
    const staleRecord = structuredClone(records.get(id))
    const before = panelCalls.length
    archived.delete(id)
    clientArchived.delete(id)
    assert.equal(records.has(id), true, 'UI filtering must not write Host storage')
    assert.doesNotMatch(text(view.render()), new RegExp(id.slice(0, 12)))
    assert.doesNotMatch(text(observer.render()), new RegExp(id.slice(0, 12)))
    assert.equal(panelCalls.length, before, 'native unarchive needs no trash mutation or list response to hide')

    // Even an old response arriving after unarchive stays invisible.
    let finishStale
    remote.listTrash = () => new Promise(resolve => { finishStale = resolve })
    button(view.render(), 'Refresh').props.onClick()
    await tick()
    finishStale({ ok: true, value: [[id, staleRecord], ...records].filter(([key], i) => key !== id || i === 0) })
    await tick()
    assert.doesNotMatch(text(view.render()), new RegExp(id.slice(0, 12)))
    assert.doesNotMatch(text(observer.render()), new RegExp(id.slice(0, 12)))
    remote.listTrash = initialList
    button(view.render(), 'Refresh').props.onClick(); await tick()
    assert.equal(records.has(id), false, 'next real Host list must persist reconciliation')
  }
  console.log('PASS: unarchive panels filter native/plugin changes immediately, retain Host ownership, and reject stale response visibility')

  // Mutation success updates subscribers before its authoritative reload
  // resolves. Even a reload failure must not resurrect the removed row.
  let finishReload
  remote.listTrash = () => new Promise(resolve => { finishReload = resolve })
  button(row(view.render(), 'live-menu'), 'Restore').props.onClick()
  await tick()
  assert.doesNotMatch(text(view.render()), /live-menu/)
  assert.doesNotMatch(text(observer.render()), /live-menu/)
  finishReload({ ok: false, error: { message: 'reload denied' } }); await tick()
  assert.doesNotMatch(text(view.render()), /live-menu/)
  assertAlert(view.render(), /Could not load trash/)

  button(row(view.render(), 'live-hover'), 'Move to system trash').props.onClick()
  button(group(view.render()), 'Move to system trash').props.onClick()
  await tick()
  assert.doesNotMatch(text(view.render()), /live-hover/)
  assert.doesNotMatch(text(observer.render()), /live-hover/)
  finishReload({ ok: true, value: [...records] }); await tick()

  button(view.render(), 'Empty trash').props.onClick()
  button(group(view.render()), 'Empty trash').props.onClick()
  await tick()
  assert.equal(all(view.render(), x => x.type === 'li').length, 0)
  assert.equal(all(observer.render(), x => x.type === 'li').length, 0)
  finishReload({ ok: true, value: [] }); await tick()
  remote.listTrash = initialList
  observer.unmount()
  await move('after-unmount')
  assert.equal(observer.lateUpdates, 0, 'unsubscribed panel must never receive cache updates')
  button(view.render(), 'Refresh').props.onClick(); await tick()
  const synced = find(row(view.render(), 'after-unmoun'), x => x.type === 'time')
  assert.equal(synced.props.dateTime, new Date(records.get('after-unmount').trashedAt).toISOString(),
    'list baseline must reconcile the authoritative Host timestamp')
  view.unmount()
  records.clear()
  panelCalls.length = 0

  // Isolate the Client guard from Host filtering: even an entirely stale
  // baseline must produce the empty state and disable destructive actions.
  remote.listTrash = async () => ({ ok: true, value: [['active-only', { trashedAt: 1 }]] })
  view = setup(); view.render(); await tick(); tree = view.render()
  assert.match(text(tree), /Trash is empty/)
  assert.equal(all(tree, x => x.type === 'li').length, 0)
  assert.equal(button(tree, 'Empty trash').props.disabled, true)
  view.unmount()
  remote.listTrash = initialList

  // Copy uses the full opaque ID, never the tail, title, or a colon-split ID.
  records.clear()
  const ids = ['short-id', '01234567-89ab-cdef-0123-456789abcdef', 'im-link:provider:channel:thread:0123456789abcdef']
  ids.forEach((id, i) => seed(id, { titleSnapshot: `Copy row ${i}` }))
  view = setup(); view.render(); await tick(); tree = view.render()
  const copiedIds = []
  browser.navigator = { clipboard: { async writeText(id) { copiedIds.push(id) } } }
  const copyRow = (id, target = view) => find(target.render(), node => node.type === 'li'
    && find(node, child => child.type === 'code' && child.props.title === id))
  const copyButton = id => button(copyRow(id), copy.en.copyId)
  const status = id => find(copyRow(id), node => node.props.role === 'status')
  for (const id of ids) {
    const code = find(copyRow(id), node => node.type === 'code')
    assert.equal(text(code), id.length > 12 ? `…${id.slice(-12)}` : id)
    assert.equal(code.props.title, id)
    assert.equal(code.props['aria-label'], `${copy.en.sessionId}: ${id}`)
    assert.equal(copyButton(id).props.title, copy.en.copyId)
    assert.equal(copyButton(id).props['aria-label'], copy.en.copyId)
    copyButton(id).props.onClick(); await tick()
    assert.equal(text(status(id)), copy.en.copied)
  }
  assert.deepEqual(copiedIds, ids)
  assert.equal(timers.size, 3, 'each row owns its own feedback timer')
  assert.ok([...timerDelays.values()].every(delay => delay === 1500))
  setLanguage('zh')
  tree = copyRow(ids[2])
  assert.equal(button(tree, copy.zh.copyId).props['aria-label'], copy.zh.copyId)
  assert.equal(find(tree, node => node.type === 'code').props['aria-label'], `${copy.zh.sessionId}: ${ids[2]}`)
  assert.equal(text(status(ids[2])), copy.zh.copied, 'existing feedback follows language changes')
  setLanguage('en')
  for (const [id, callback] of [...timers]) {
    timers.delete(id); timerDelays.delete(id); callback()
  }
  ids.forEach(id => assert.equal(status(id), undefined, 'success feedback expires'))

  // No API, no writeText, rejected permission, synchronous failure, and cross-realm errors.
  for (const [navigator, reasonKey, detail] of [
    [undefined, 'clipboardUnavailable'],
    [{}, 'clipboardUnavailable'],
    [{ clipboard: {} }, 'clipboardUnavailable'],
    [{ clipboard: { async writeText() { throw new Error('Permission denied') } } }, null, 'Permission denied'],
    [{ clipboard: { writeText() { throw { message: 'Clipboard blocked' } } } }, null, 'Clipboard blocked'],
    [{ clipboard: { writeText() { throw new Error('') } } }, 'copyErrorUnknown'],
  ]) {
    browser.navigator = navigator
    copyButton(ids[2]).props.onClick(); await tick()
    for (const language of ['en', 'zh']) {
      setLanguage(language)
      tree = copyRow(ids[2])
      const expected = copy[language].copyFailed.replace('{reason}', reasonKey ? copy[language][reasonKey] : detail)
      assert.equal(text(find(tree, node => node.props.role === 'alert')), expected)
      assert.ok(text(tree).includes(copy[language].copyManually))
      const input = find(tree, node => node.type === 'input')
      assert.equal(input.props.value, ids[2])
      assert.equal(input.props.readOnly, true)
      assert.equal(input.props['aria-label'], copy[language].sessionId)
      let focused = false, selected = ''
      const element = { value: input.props.value, focus() { focused = true }, select() { selected = this.value } }
      input.props.ref(element)
      assert.equal(focused, true)
      assert.equal(selected, ids[2], 'fallback selects the complete ID')
      selected = ''; input.props.onFocus({ currentTarget: element })
      assert.equal(selected, ids[2], 'keyboard refocus selects the complete ID again')
      input.props.ref(null)
      assert.equal(find(tree, node => node.props.role === 'status'), undefined, 'manual selection is not copy success')
    }
    setLanguage('en')
    assert.equal(timers.size, 0, 'failed writes must not start success timers')
  }
  assert.equal(find(copyRow(ids[0]), node => node.type === 'input'), undefined, 'fallback stays local to its row')
  browser.navigator = { clipboard: { async writeText() {} } }
  copyButton(ids[2]).props.onClick(); await tick()
  assert.equal(find(copyRow(ids[2]), node => node.type === 'input'), undefined, 'retry success closes fallback')
  copyButton(ids[2]).props.onClick(); await tick()
  assert.equal(timers.size, 1, 'repeat copy replaces its previous timer')
  // Removing a row while its panel stays mounted must dispose its feedback timer.
  const copiedRowRestore = row(view.render(), 'Copy row 2')
  button(copiedRowRestore, copy.en.restore).props.onClick(); await tick(); view.render()
  assert.equal(timers.size, 0, 'row removal clears its feedback timer without panel unmount')
  assert.equal(find(view.render(), x => x.type === 'code' && x.props.title === ids[2]), undefined)
  seed(ids[2], { titleSnapshot: 'Copy row 2' })
  view.unmount()
  assert.equal(timers.size, 0, 'panel unmount clears row feedback timers')
  assert.equal(view.lateUpdates, 0)

  // Late completion after unmount creates neither feedback nor timers.
  for (const reject of [false, true]) {
    let finish
    browser.navigator = { clipboard: { writeText: () => new Promise((resolve, fail) => {
      finish = () => reject ? fail(new Error('Late denial')) : resolve()
    }) } }
    view = setup(); view.render(); await tick()
    copyButton(ids[2]).props.onClick()
    copyButton(ids[2]).props.onClick()
    view.unmount(); finish(); await tick()
    assert.equal(view.lateUpdates, 0)
    assert.equal(timers.size, 0)
  }
  delete browser.navigator
  records.clear()
  panelCalls.length = 0
  console.log('PASS: session ID full/tail display, opaque clipboard writes including im-link colons, selected read-only fallback, bilingual reasons/feedback, 1500ms expiry, retry and unmount cleanup')

  seed('snapshot', { titleSnapshot: 'Saved title', workspaceId: 'work-one', trashedAt: 1_700_000_000_100 })
  seed('catalog-title')
  seed('catalog-display')
  seed('missing-session-1234567890')
  summaries.snapshot = { title: 'New title', displayTitle: 'New title' }
  summaries['catalog-title'] = { title: 'Live title', displayTitle: 'Other display' }
  summaries['catalog-display'] = { title: ' ', displayTitle: 'Display title' }
  view = setup(); view.render(); await tick(); tree = view.render()
  assert.equal(all(tree, x => x.type === 'li').length, 4)
  assert.match(text(tree), /Saved title/)
  assert.doesNotMatch(text(tree), /New title/)
  assert.match(text(tree), /Live title/)
  assert.match(text(tree), /Display title/)
  assert.match(text(tree), /missing-sess/)
  assert.match(text(tree), /Workspace: Workspace One/)
  const time = find(row(tree, 'Saved title'), x => x.type === 'time')
  assert.equal(time.props.dateTime, new Date(1_700_000_000_100).toISOString())
  assert.equal(text(find(all(tree, x => x.type === 'li')[0], x => x.type === 'h2')), 'Saved title')
  assert.ok(selectorIds.includes('catalog-title'))
  summaries['catalog-title'].title = 'Renamed title'
  assert.match(text(view.render()), /Renamed title/)

  let listCalls = callsOf('listTrash').length
  button(row(tree, 'Saved title'), 'Restore').props.onClick()
  button(row(tree, 'Saved title'), 'Restore').props.onClick()
  assert.equal(button(view.render(), 'Refresh').props.disabled, true)
  await tick(); tree = view.render()
  assert.deepEqual(callsOf('restoreSession'), [['restoreSession', 'snapshot']])
  assert.equal(records.has('snapshot'), false)
  assert.equal(archived.has('snapshot'), false)
  assert.equal(callsOf('listTrash').length, ++listCalls)
  assert.doesNotMatch(text(tree), /Saved title/)

  button(row(tree, 'Renamed title'), 'Move to system trash').props.onClick()
  assert.equal(callsOf('removeFromTrash').length, 0, 'first click must only ask for confirmation')
  tree = view.render()
  group(tree).props.onKeyDown({ key: 'Escape' })
  assert.equal(find(view.render(), x => x.props.role === 'group'), undefined)
  button(row(view.render(), 'Renamed title'), 'Move to system trash').props.onClick()
  button(group(view.render()), 'Cancel').props.onClick()
  assert.equal(callsOf('removeFromTrash').length, 0)
  button(row(view.render(), 'Renamed title'), 'Move to system trash').props.onClick()
  tree = view.render()
  assert.match(text(group(tree)), /Moves local session logs.*system-level recovery/)
  button(group(tree), 'Move to system trash').props.onClick()
  button(group(tree), 'Move to system trash').props.onClick()
  await tick(); tree = view.render()
  assert.deepEqual(callsOf('removeFromTrash'), [['removeFromTrash', 'catalog-title']])
  assert.equal(records.has('catalog-title'), false)
  assert.equal(archived.has('catalog-title'), false, 'physical deletion clears native archive')
  assert.equal(callsOf('listTrash').length, ++listCalls)

  button(tree, 'Empty trash').props.onClick()
  assert.equal(callsOf('emptyTrash').length, 0)
  button(group(view.render()), 'Cancel').props.onClick()
  assert.equal(callsOf('emptyTrash').length, 0)
  button(view.render(), 'Empty trash').props.onClick()
  group(view.render()).props.onKeyDown({ key: 'Escape' })
  assert.equal(find(view.render(), x => x.props.role === 'group'), undefined)
  button(view.render(), 'Empty trash').props.onClick()
  tree = view.render()
  button(group(tree), 'Empty trash').props.onClick()
  button(group(tree), 'Empty trash').props.onClick()
  await tick(); tree = view.render()
  assert.deepEqual(callsOf('emptyTrash'), [['emptyTrash']])
  assert.equal(records.size, 0)
  assert.equal(archived.has('catalog-display'), false)
  assert.equal(callsOf('listTrash').length, ++listCalls)
  assert.match(text(tree), /Trash is empty/)
  view.unmount()

  // Each operation must surface both RemoteResult and transport failures,
  // retain its row/confirmation for retry, and reload partial Host commits after rejection.
  for (const [method, label, failurePattern] of [
    ['restoreSession', 'Restore', /Could not restore session/],
    ['removeFromTrash', 'Move to system trash', /Could not move session to system trash/],
    ['emptyTrash', 'Empty trash', /Could not move all sessions to system trash/],
  ]) {
    for (const failure of [true, 'throw']) {
      records.clear(); seed('retry', { titleSnapshot: 'Retry title' })
      view = setup(); view.render(); await tick(); tree = view.render()
      panelFailures[method] = failure
      listCalls = callsOf('listTrash').length
      button(tree, label).props.onClick()
      if (method !== 'restoreSession') button(group(view.render()), label).props.onClick()
      await tick(); tree = view.render()
      assertAlert(tree, failurePattern)
      assertAlert(tree, failure === 'throw' ? /transport/ : /denied/)
      assert.equal(records.has('retry'), true)
      assert.equal(callsOf('listTrash').length, listCalls + 1)
      setLanguage('zh')
      assertAlert(view.render(), /失败/)
      setLanguage('en')
      delete panelFailures[method]
      button(method === 'restoreSession' ? tree : group(tree), label).props.onClick()
      await tick()
      assert.equal(records.has('retry'), false)
      assert.equal(find(view.render(), x => x.props.role === 'alert'), undefined)
      view.unmount()
    }
  }

  // Queue acknowledgements are status messages, preserve rows and allow cancellation.
  for (const [method, label] of [['removeFromTrash', 'Move to system trash'], ['emptyTrash', 'Empty trash']]) {
    const original = hostRemote[method]
    const restore = hostRemote.restoreSession
    for (const transport of [false, true]) {
      records.clear(); seed('queued-session', { titleSnapshot: 'Queued session' })
      const message = `${DEFERRED_PREFIX}0 deleted, 0 failed, 1 queued`
      hostRemote[method] = async () => {
        records.get('queued-session').deferred = true
        if (transport) throw new Error(message)
        return { ok: false, error: { message } }
      }
      hostRemote.restoreSession = async () => {
        delete records.get('queued-session').deferred
        return { ok: true, value: undefined }
      }
      view = setup(); view.render(); await tick()
      button(view.render(), label).props.onClick()
      button(group(view.render()), label).props.onClick(); await tick()
      for (const language of ['en', 'zh']) {
        setLanguage(language)
        tree = view.render()
        assert.equal(find(tree, node => node.props.role === 'alert'), undefined)
        assert.ok(text(tree).includes(copy[language].deferred))
        assert.ok(text(tree).includes(copy[language].deferredNotice.replace('{reason}', message)))
        assert.equal(button(tree, copy[language].restore).props.disabled, undefined)
        assert.equal(find(tree, node => node.props.role === 'group'), undefined)
      }
      setLanguage('en')
      button(view.render(), 'Restore').props.onClick(); await tick()
      assert.ok(row(view.render(), 'Queued session'))
      assert.ok(!text(view.render()).includes(copy.en.deferred))
      assert.equal(archived.has('queued-session'), true)
      view.unmount()
    }
    hostRemote[method] = original
    hostRemote.restoreSession = restore
  }
  console.log('PASS: deferred exact wire status, bilingual row/notice, refresh on result/transport, Restore cancellation preserves trash')

  // Only the exact Host wire prefix enables advice, in both result and
  // transport failure paths. Human text and unrelated markers must not match.
  const lockError = new PurgeError('busy-session', 'lock',
    new Error('Session lock is busy; session may be open or writing'), TrashErrorCode.SessionLockBusy)
  for (const [method, label] of [['removeFromTrash', 'Move to system trash'], ['emptyTrash', 'Empty trash']]) {
    const original = hostRemote[method]
    const message = method === 'emptyTrash'
      ? `${SESSION_LOCK_BUSY_PREFIX}Move to system trash: 1 deleted, 1 failed: ${lockError.message}` : lockError.message
    for (const transport of [false, true]) {
      records.clear(); seed('busy-session', { titleSnapshot: 'Busy session' })
      hostRemote[method] = async () => {
        if (transport) throw new Error(message)
        // No custom code property survives the wire.
        return { ok: false, error: { message } }
      }
      view = setup(); view.render(); await tick()
      button(view.render(), label).props.onClick()
      button(group(view.render()), label).props.onClick(); await tick()
      for (const language of ['en', 'zh']) {
        setLanguage(language)
        const alert = text(find(view.render(), node => node.props.role === 'alert'))
        assert.ok(alert.includes(copy[language].sessionLockBusy), `${method}/${transport}/${language} must show localized actionable advice: ${alert}`)
        assert.ok(alert.includes(message), 'full underlying error, stage, id and batch counts stay visible')
      }
      setLanguage('en')
      assert.equal(records.has('busy-session'), true)
      assert.ok(group(view.render()), 'busy deletion stays retryable')
      view.unmount()
    }
    for (const message of [
      'Move to system trash [lock] (busy-session): Session lock is busy; session may be open or writing',
      '[D_TRASH_SESSION_LOCK_BUSY_OTHER] unrelated failure',
      `Other error mentioning ${SESSION_LOCK_BUSY_PREFIX}in its detail`,
      '[D_TRASH_DEFERRED_OTHER] unrelated failure',
      `Other error mentioning ${DEFERRED_PREFIX}in its detail`,
    ]) {
      hostRemote[method] = async () => ({ ok: false, error: { message } })
      view = setup(); view.render(); await tick()
      button(view.render(), label).props.onClick()
      button(group(view.render()), label).props.onClick(); await tick()
      const alert = text(find(view.render(), node => node.props.role === 'alert'))
      assert.ok(alert.includes(message))
      assert.ok(!alert.includes(copy.en.sessionLockBusy), 'do not infer busy state from fuzzy text')
      view.unmount()
    }
    hostRemote[method] = original
  }
  records.clear()
  console.log('PASS: lock-busy exact wire prefix, bilingual actionable Client advice, preserved details and retry, no fuzzy matches')

  panelFailures.listTrash = true
  view = setup(); view.render(); await tick(); tree = view.render()
  assertAlert(tree, /Could not load trash: denied listTrash/)
  assert.doesNotMatch(text(tree), /Trash is empty/, 'a load failure is not an empty list')
  delete panelFailures.listTrash
  button(tree, 'Refresh').props.onClick(); await tick()
  assert.match(text(view.render()), /Trash is empty/)
  view.unmount()

  seed('refresh-failure', { titleSnapshot: 'Stale title' })
  view = setup(); view.render(); await tick(); tree = view.render()
  panelFailures.listTrash = 'throw'
  button(tree, 'Restore').props.onClick(); await tick(); tree = view.render()
  assert.equal(records.has('refresh-failure'), false)
  assert.doesNotMatch(text(tree), /Stale title/, 'successful restore is immediate despite reload failure')
  assertAlert(tree, /Could not load trash: .*transport listTrash/)
  assert.doesNotMatch(text(tree), /Could not restore session/)
  delete panelFailures.listTrash
  button(tree, 'Refresh').props.onClick(); await tick()
  assert.match(text(view.render()), /Trash is empty/)
  view.unmount()

  // A record-cleanup failure may already have removed the native archive.
  // The diagnostic receipt must stay visible and cannot offer a bogus restore.
  const listBeforePending = remote.listTrash
  remote.listTrash = async () => ({ ok: true, value: [['pending-deletion', { trashedAt: 1, purgePending: true }]] })
  view = setup(); view.render(); await tick(); tree = view.render()
  assert.match(text(tree), /Move or cleanup is unfinished/)
  assert.equal(button(row(tree, 'pending-dele'), 'Restore').props.disabled, true)
  setLanguage('zh')
  assert.match(text(view.render()), /移动或清理尚未完成/)
  button(view.render(), '移入系统回收站').props.onClick()
  assert.match(text(group(view.render())), /系统废纸篓.*系统层面恢复/)
  setLanguage('en')
  assert.match(text(group(view.render())), /Move.*system trash.*recovered/)
  view.unmount()
  remote.listTrash = listBeforePending

  // Delayed mount responses and operation completion cannot revive an
  // unmounted panel or trigger a subsequent request.
  let resolveList
  const injected = panel.options.inject()
  const originalList = injected.trash.listTrash
  injected.trash.listTrash = () => new Promise(resolve => { resolveList = resolve })
  view = setup(); view.render(); view.unmount()
  resolveList({ ok: true, value: [['late', { trashedAt: 0 }]] }); await tick()
  injected.trash.listTrash = originalList
  assert.equal(view.lateUpdates, 0, 'unmounted response must not update state')
  seed('pending-restore', { titleSnapshot: 'Pending restore' })
  let resolveRestore
  const originalRestore = injected.trash.restoreSession
  injected.trash.restoreSession = () => new Promise(resolve => { resolveRestore = resolve })
  view = setup(); view.render(); await tick()
  button(view.render(), 'Restore').props.onClick()
  view.unmount()
  listCalls = callsOf('listTrash').length
  resolveRestore({ ok: true, value: undefined }); await tick()
  assert.equal(callsOf('listTrash').length, listCalls, 'unmounted mutation must not reload')
  assert.equal(view.lateUpdates, 0, 'unmounted mutation must not update state')
  injected.trash.restoreSession = originalRestore
  console.log('PASS: Phase 3 shared live panels, menu/hover move publication, Workspace read-only refresh/retry, stale baseline merge, immediate mutation removal, paired slots, titles, confirmations, bilingual failures and unmount')
}
