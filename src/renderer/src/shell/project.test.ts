import { useDialogs } from './dialogs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useProject } from './project'
import { sampleJson, sketchFromJson } from '../blocks/core/index'
import { blocksSketchDiffers, parseSavedBlocks, writeBlocksRevision } from '../blocks/save'
import { syncClosedBlocksBeforeBuild } from '../blocks/syncBoard'

test('отмена мастера оставляет прежний проект с правками', async () => {
  const before = useProject.getState()
  const path = '/Project/Project.ino'
  const docs = { [path]: { content: 'правка', saved: 'старый скетч', mtime: 0 } }
  try {
    useProject.setState({ root: '/Project', mainFile: path, docs, confirmDiscard: async () => false })
    assert.deepEqual(await useProject.getState().createProject('Next', undefined, 'arduino:avr:uno'), { kind: 'cancelled' })
    assert.equal(useProject.getState().root, '/Project')
    assert.equal(useProject.getState().docs, docs)
  } finally { useProject.setState(before) }
})

for (const hashed of [true, false]) test('сборка обновляет закрытую схему ' + (hashed ? 'с отпечатком' : 'старого формата'), async () => {
  const before = useProject.getState()
  const root = '/Lamp'
  const mainFile = root + '/Lamp.ino'
  const workspace = sampleJson('servo', 'uno')
  const code = sketchFromJson(workspace, 'uno').code
  const disk = new Map<string, string>([['Lamp.ino', code]])
  const json = JSON.stringify({ version: 1, workspace })
  disk.set('blocks.json', json)
  if (hashed) await writeBlocksRevision({ json, sketch: { code, editRevision: 1 } }, async () => true,
    async (data) => { disk.set('blocks.json', data); return true })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: { fs: {
    read: async () => ({ ok: true, data: { content: disk.get('blocks.json') } }),
    writeSketchFile: async (_root: string, name: string, content: string, previous: string) => {
      assert.equal(disk.get(name), previous)
      disk.set(name, content)
      return { ok: true, data: root + '/' + name }
    }
  } } } })
  try {
    useProject.setState({ root, mainFile, tabs: [], docs: { [mainFile]: { content: code, saved: code, mtime: 0, editRevision: 1 } },
      refreshTree: async () => undefined })
    assert.match(code, /#include <Servo\.h>/)
    assert.equal(await syncClosedBlocksBeforeBuild('esp32:esp32:esp32'), true)
    assert.match(disk.get('Lamp.ino')!, /#include <ESP32Servo\.h>/)
    const saved = parseSavedBlocks(disk.get('blocks.json')!)
    assert.equal(await blocksSketchDiffers(saved, disk.get('Lamp.ino')!), false)
    const external = disk.get('Lamp.ino')! + '\n// Правка вручную'
    useProject.setState({ docs: { [mainFile]: { content: external, saved: external, mtime: 1, editRevision: 2 } } })
    disk.set('Lamp.ino', external)
    const stop = useDialogs.subscribe(({ current }) => {
      if (current?.type === 'confirm') { useDialogs.getState().close(); current.resolve('manual') }
    })
    try { assert.equal(await syncClosedBlocksBeforeBuild('arduino:avr:uno'), true) } finally { stop() }
    assert.equal(disk.get('Lamp.ino'), external)
  } finally {
    useProject.setState(before)
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('холст закрыт для правок до завершения выбора папки', async () => {
  const before = useProject.getState()
  let finish!: () => void
  const opening = new Promise<{ ok: true; data: null }>((resolve) => { finish = () => resolve({ ok: true, data: null }) })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: { project: { pickOpen: () => opening } } } })
  try {
    useProject.setState({ confirmDiscard: async () => {
      assert.equal(useProject.getState().switchingProject, true)
      return true
    } })
    const pending = useProject.getState().pickOpen()
    assert.equal(useProject.getState().switchingProject, true)
    finish()
    await pending
    assert.equal(useProject.getState().switchingProject, false)
  } finally {
    useProject.setState(before)
    Reflect.deleteProperty(globalThis, 'window')
  }
})
