import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ProbeLock } from './probe-lock'

test('стирание, отладка, прошивка и SWO освобождают программатор только своим захватом', async () => {
  const lock = new ProbeLock()
  const first = lock.acquire('erase')!
  await Promise.resolve()
  for (const kind of ['flash', 'debug', 'swo'] as const) assert.equal(lock.acquire(kind), null)
  first.controller.abort()
  assert.equal(lock.acquire('flash'), null)
  first.release()
  const debug = lock.acquire('debug')!
  first.release()
  assert.equal(lock.current, debug)
  assert.equal(debug.controller.signal.aborted, false)
  assert.equal(lock.acquire('swo'), null)
  debug.release()
  assert.ok(lock.acquire('swo'))
})
