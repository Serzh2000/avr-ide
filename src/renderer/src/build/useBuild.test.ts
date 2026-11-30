import { collectBoardRows, matchRow } from './boardRows'
import test from 'node:test'
import assert from 'node:assert/strict'
import type { DoneEvent, LogEvent } from '../../../main/cli/types'
import { initBuild, useBuild } from './useBuild'

test('список ядер становится доступен, пока CLI ещё перечисляет платы', async () => {
  const before = useBuild.getState()
  let doneBoards!: () => void
  const pendingBoards = new Promise<{ ok: true; data: [] }>((resolve) => {
    doneBoards = () => resolve({ ok: true, data: [] })
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: { cli: {
    cores: async () => ({ ok: true, data: [{ id: 'esp32:esp32', installed: '2.0.17' }] }),
    allBoards: () => pendingBoards,
    installedLibs: async () => ({ ok: true, data: [] }),
    espUrls: async () => ({ ok: true, data: { esp32: true, esp8266: false } })
  } } } })
  try {
    useBuild.setState({ cores: null })
    const pending = useBuild.getState().refreshInstalled()
    await Promise.resolve()
    assert.equal(useBuild.getState().cores?.[0].id, 'esp32:esp32')
    doneBoards()
    await pending
  } finally {
    doneBoards()
    useBuild.setState(before)
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('занятая сборка сохраняет вывод и отмену, события относятся к её opId', async () => {
  let emitLog!: (event: LogEvent) => void
  let emitDone!: (event: DoneEvent) => void
  let cancels = 0
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {
    cli: {
      onLog: (fn: typeof emitLog) => { emitLog = fn },
      onDone: (fn: typeof emitDone) => { emitDone = fn },
      cancel: () => { cancels++ }
    },
    cores: { onProgress: () => undefined },
    pro: { buildCancel: () => undefined }
  } } })
  try {
    initBuild()
    const build = useBuild.getState()
    const preparing = build.run(async (signal) => {
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      assert.equal(signal.aborted, true)
      return null
    }, 'upload')
    assert.equal(useBuild.getState().busy, true)
    build.cancel()
    assert.equal(await preparing, null)
    assert.equal(useBuild.getState().busy, false)
    assert.equal(cancels, 1)
    const first = build.run(async () => {
      emitLog({ opId: 17, stream: 'stdout', text: 'В работе\n' })
      return { ok: true, data: { opId: 17 } }
    }, 'compile')
    let secondStarted = false
    assert.equal(await build.run(async () => { secondStarted = true; return { ok: true, data: { opId: 18 } } }, 'index-update'), null)
    assert.equal(secondStarted, false)
    emitDone({ opId: 18, kind: 'index-update', code: 1, cancelled: false })
    assert.equal(useBuild.getState().busy, true)
    build.cancel()
    assert.equal(cancels, 2)
    emitDone({ opId: 17, kind: 'compile', code: 0, cancelled: false })
    assert.equal((await first)?.opId, 17)
    assert.match(useBuild.getState().log, /В работе/)
    assert.equal(useBuild.getState().busy, false)

    const buildWithWarnings = build.run(async () => {
      emitLog({ opId: 19, stream: 'stderr', text: 'Blink.ino:2:3: war' })
      emitLog({ opId: 19, stream: 'stdout', text: 'Sketch uses 5 bytes (1%) of program storage space. Maximum is 500 bytes.\n' })
      emitLog({ opId: 19, stream: 'stderr', text: 'ning: первая строка\n' + Array.from({ length: 900 }, (_, i) => 'Blink.ino:' + (i + 3) + ':1: warning: предупреждение\n').join('') })
      emitDone({ opId: 19, kind: 'compile', code: 0, cancelled: false })
      return { ok: true, data: { opId: 19 } }
    }, 'compile')
    await buildWithWarnings
    assert.equal(useBuild.getState().problems.length, 500)
    assert.equal(useBuild.getState().problems[0].message, 'первая строка')
    assert.equal(useBuild.getState().result?.size?.flash?.used, 5)

    const rejected = build.run(async () => {
      assert.equal(useBuild.getState().result, null)
      assert.deepEqual(useBuild.getState().problems, [])
      return { ok: false, error: 'Не найдена библиотека.' }
    }, 'compile')
    assert.equal(await rejected, null)
    assert.equal(useBuild.getState().result?.ok, false)
    assert.equal(useBuild.getState().result?.error, 'Не найдена библиотека.')

  } finally {
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('мастер сохраняет встроенную плату между ответами CLI и узнаёт FQBN с параметрами', () => {
  const cores = [{ id: 'esp32:esp32' }, { id: 'arduino:avr' }]
  const rows = collectBoardRows([], cores, true)
  assert.equal(matchRow(rows, 'esp32:esp32:esp32')?.installed, true)
  assert.equal(matchRow(rows, 'arduino:avr:nano:cpu=atmega328old')?.fqbn, 'arduino:avr:nano')
  const cli = collectBoardRows([{ fqbn: 'esp32:esp32:esp32', name: 'ESP32 Dev Module' }], cores, true)
  assert.deepEqual(cli.filter((row) => row.fqbn === 'esp32:esp32:esp32'), [
    { fqbn: 'esp32:esp32:esp32', name: 'ESP32 Dev Module', installed: true }
  ])
})
