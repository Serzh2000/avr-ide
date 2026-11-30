import test from 'node:test'
import assert from 'node:assert/strict'
import { capture } from './process'

test('отмена и тайм-аут прерывают предварительный запрос CLI', async () => {
  const args = ['-e', 'setInterval(() => {}, 1000)']
  const controller = new AbortController()
  const pending = capture(process.execPath, args, undefined, 5_000, controller.signal)
  controller.abort()
  assert.equal((await pending).code, null)
  assert.equal((await capture(process.execPath, args, undefined, 50)).code, -1)
})

test('каталоги CLI: вложенный config и отдельный запрос для отсутствующего пути', async () => {
  const { readDirectories } = await import('./config-dirs')
  const { resolve } = await import('node:path')
  const data = resolve('arduino-data')
  const user = resolve('arduino-user')
  const calls: string[][] = []
  const dirs = await readDirectories('test-cli', async (_bin, args) => {
    calls.push(args)
    return { code: 0, stderr: '', stdout: args[1] === 'dump'
      ? JSON.stringify({ config: { directories: { user } } })
      : data + '\n' }
  }, {})
  assert.deepEqual(dirs, { user, data })
  assert.deepEqual(calls, [['config', 'dump', '--format', 'json'], ['config', 'get', 'directories.data']])
})

test('заполненный поток принимает текущую строку и держит следующую до drain', async () => {
  const { Writable } = await import('node:stream')
  const { writeStream } = await import('./process')
  const written: string[] = []
  let releaseFirst!: () => void
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _encoding, done) {
      written.push(chunk.toString())
      if (written.length === 1) releaseFirst = done
      else done()
    }
  })
  const first = writeStream(stream, 'первая', () => true)
  assert.equal(stream.writableNeedDrain, true)
  const second = writeStream(stream, 'вторая', () => true)
  assert.deepEqual(written, ['первая'])
  releaseFirst()
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.deepEqual(written, ['первая', 'вторая'])
  stream.destroy()
})
