import { EMPTY_SKETCH } from '../../../../main/files/templates'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isTrivialSketch, blocksSketchDiffers, createBlocksSaveQueue, interruptedBlocksSave, parseSavedBlocks, saveBlocksSketch, writeBlocksRevision } from '../save'
import { BLOCKS_MAX_BYTES } from '../../../../shared/blocks-limits'
import { syncWrittenDoc } from '../../shell/host'

test('пустые setup и loop открываются сразу, пользовательские правки требуют подтверждения', () => {
  assert.equal(isTrivialSketch('void setup() {\n}\n\nvoid loop() {\n}\n'), true)
  assert.equal(isTrivialSketch('void setup() {\r\n}\r\nvoid loop() {}'), true)
  assert.equal(isTrivialSketch('void setup() {}\nvoid loop() { /* мой код */ }'), false)
})

test('размер готовой схемы в UTF-8 проверяется до записи скетча и журнала', async () => {
  const json = JSON.stringify({ version: 1, workspace: { text: '界'.repeat(Math.floor(BLOCKS_MAX_BYTES / 3)) } })
  const unexpected = async (): Promise<boolean> => { assert.fail('ни один файл не должен записываться') }
  await assert.rejects(writeBlocksRevision({ json, sketch: { code: 'код', editRevision: 1 } }, unexpected, unexpected,
    { previous: null, write: unexpected }), /больше 8 МБ/)
})

test('запись схемы оставляет правку JSON, сделанную во время записи скетча', () => {
  const original = { content: 'схема', saved: 'схема', editRevision: 1, mtime: 0 }
  const edited = { ...original, content: 'правка в редакторе', editRevision: 2 }
  const updated = syncWrittenDoc(edited, original, 'схема из блоков')
  assert.equal(updated.content, edited.content)
  assert.equal(updated.saved, 'схема из блоков')
  assert.equal(updated.editRevision, 2)
  assert.equal(syncWrittenDoc(original, original, 'схема из блоков').content, 'схема из блоков')
})

test('схема остаётся несохранённой до успешной записи обоих файлов', async () => {
  let json = ''
  let sketch = ''
  let failCodeWrite = true
  const queue = createBlocksSaveQueue((revision) => writeBlocksRevision(revision, async (r) => {
    if (failCodeWrite) return false
    sketch = r.code
    return true
  }, async (text) => { json = text; return true }))
  queue.stage({ json: '{"version":1,"workspace":{}}', sketch: { code: 'код', editRevision: 1 } })
  assert.equal(await queue.flush(), false)
  assert.equal(json, '')
  assert.equal(sketch, '')
  assert.equal(queue.hasDirty(), true)
  failCodeWrite = false
  assert.equal(await queue.flush(), true)
  assert.equal(sketch, 'код')
  assert.ok(parseSavedBlocks(json)?.sketchHash)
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

test('быстрый переход на код пишет свежий .ino до выключения блоков', async () => {
  const order: string[] = []
  const json = JSON.stringify({ version: 1, workspace: {}, off: true })
  assert.equal(await writeBlocksRevision({ json, sketch: { code: 'новый код', editRevision: 1 } },
    async ({ code }) => { order.push(code); return true },
    async (saved) => { assert.equal(parseSavedBlocks(saved)?.off, true); order.push('блоки выключены'); return true }), true)
  assert.deepEqual(order, ['новый код', 'блоки выключены'])
  assert.equal(await writeBlocksRevision({ json, sketch: null }, async () => assert.fail('ручной код должен сохраниться'), async () => true), true)
})

test('после прерывания между двумя записями распознаётся новая версия кода', async () => {
  const previous = JSON.stringify({ version: 1, workspace: { blocks: {} } })
  const code = 'новая программа'
  const revision = { json: JSON.stringify({ version: 1, workspace: { blocks: { languageVersion: 0 } } }), sketch: { code, editRevision: 1 } }
  let pending: string | null = null
  const prepare = { previous, write: async (text: string) => { pending = text; return true } }
  await writeBlocksRevision(revision, async () => true, async () => false, prepare)
  assert.equal(await interruptedBlocksSave(pending, previous, code), true)
  assert.equal(await interruptedBlocksSave(pending, previous, 'прежняя программа'), false)
  let updated = ''
  await writeBlocksRevision(revision, async () => true, async (text) => { updated = text; return true }, prepare)
  assert.equal(await interruptedBlocksSave(pending, updated, code), false)
  assert.equal(await blocksSketchDiffers(parseSavedBlocks(updated), code), false)
  assert.equal(await blocksSketchDiffers(parseSavedBlocks(updated), 'иная программа'), true)
})

test('загрузка схемы с диска снимает конфликтный черновик с очереди', async () => {
  let attempts = 0
  const queue = createBlocksSaveQueue(async () => { attempts++; return false })
  queue.stage({ json: 'своя схема', sketch: null })
  assert.equal(await queue.flush(), false)
  queue.discard()
  assert.equal(await queue.flush(), true)
  assert.equal(queue.hasDirty(), false)
  assert.equal(attempts, 1)
})

test('повреждённая и более новая схема не принимаются за рабочую', () => {
  assert.equal(parseSavedBlocks('{'), null)
  assert.equal(parseSavedBlocks('{"version":2,"workspace":{}}'), null)
  assert.equal(parseSavedBlocks('{"version":1,"workspace":[]}'), null)
  assert.ok(parseSavedBlocks('{"version":1,"workspace":{}}'))
})

test('блоки автоматически заменяют только пустой файл и штатную заготовку', () => {
  assert.equal(isTrivialSketch(' \r\n'), true)
  assert.equal(isTrivialSketch(EMPTY_SKETCH.replace(/\n/g, '\r\n')), true)
  assert.equal(isTrivialSketch('void setup() { /* GPIO: D2 */ }\nvoid loop() {}'), false)
  assert.equal(isTrivialSketch('// распиновка'), false)
})

test('глубокие цепочки хранятся компактно вместе с отпечатком', async () => {
  let chain: object = { type: 'io_led_builtin' }
  for (let i = 0; i < 350; i++) chain = { type: 'io_led_builtin', next: { block: chain } }
  const json = JSON.stringify({ version: 1, workspace: { blocks: Array.from({ length: 8 }, () => chain) } })
  const success = await writeBlocksRevision({ json, sketch: { code: 'код', editRevision: 1 } }, async () => true, async (text) => {
    assert.ok(text.length < json.length + 100)
    assert.ok(parseSavedBlocks(text)?.sketchHash)
    return true
  })
  assert.equal(success, true)
})
