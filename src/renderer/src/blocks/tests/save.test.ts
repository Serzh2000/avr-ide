import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBlocksSaveQueue, saveBlocksSketch } from '../save'

test('схема остаётся несохранённой до успешной записи обоих файлов', async () => {
  let json = ''
  let sketch = ''
  let failCodeWrite = true
  const queue = createBlocksSaveQueue(async (r) => {
    json = r.json
    if (failCodeWrite) return false
    sketch = r.sketch?.code ?? ''
    return true
  })
  queue.stage({ json: 'схема', sketch: { code: 'код', editRevision: 1 } })
  assert.equal(await queue.flush(), false)
  assert.equal(json, 'схема')
  assert.equal(sketch, '')
  assert.equal(queue.hasDirty(), true)
  failCodeWrite = false
  assert.equal(await queue.flush(), true)
  assert.equal(sketch, 'код')
  assert.equal(queue.hasDirty(), false)
})

test('новая схема ждёт, пока закончится запись предыдущей', async () => {
  const order: string[] = []
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  const queue = createBlocksSaveQueue(async (r) => {
    order.push(r.json)
    if (r.json === 'первая') await wait
    order.push(r.sketch!.code)
    return true
  })
  queue.stage({ json: 'первая', sketch: { code: 'код 1', editRevision: 1 } })
  const flushing = queue.flush()
  await Promise.resolve()
  queue.stage({ json: 'вторая', sketch: { code: 'код 2', editRevision: 1 } })
  assert.equal(queue.flush(), flushing)
  release()
  assert.equal(await flushing, true)
  assert.deepEqual(order, ['первая', 'код 1', 'вторая', 'код 2'])
})

test('повторное сохранение при закрытии сохраняет схему и оставляет более новую ручную правку скетча', async () => {
  let release!: () => void
  const writingJson = new Promise<void>((resolve) => { release = resolve })
  const original = 'код из блоков'
  const manual = '// руками2\n' + original
  let doc = { content: original, saved: original, mtime: 0, editRevision: 1 }
  let disk = original
  let attempts = 0
  const queue = createBlocksSaveQueue(async ({ sketch }) => {
    if (++attempts === 1) {
      await writingJson
      return false
    }
    const saved = await saveBlocksSketch(sketch!, doc, async (code) => { disk = code; return true })
    return saved !== false
  })
  queue.stage({ json: 'схема', sketch: { code: original, editRevision: doc.editRevision } })
  const flushing = queue.flush()
  await Promise.resolve()
  doc = { ...doc, content: manual, saved: manual, editRevision: 2 }
  disk = manual
  release()
  assert.equal(await flushing, false)
  assert.equal(await queue.flush(), true)
  assert.equal(queue.hasDirty(), false)
  assert.equal(disk, manual)
})

test('сохранение скетча передаёт previous и пропускает уже записанный код', async () => {
  const sketch = { code: 'новый код', editRevision: 1 }
  const doc = { content: 'текст в редакторе', saved: 'текст на диске', mtime: 0, editRevision: 1 }
  const writes: string[][] = []
  const write = async (code: string, previous: string): Promise<boolean> => { writes.push([code, previous]); return true }
  assert.equal(await saveBlocksSketch(sketch, doc, write), true)
  assert.equal(await saveBlocksSketch(sketch, { ...doc, content: sketch.code, saved: sketch.code }, write), true)
  assert.deepEqual(writes, [[sketch.code, doc.saved]])
})
