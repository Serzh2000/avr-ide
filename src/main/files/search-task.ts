import { Worker } from 'node:worker_threads'
import type { SearchJob } from './search-worker'
import type { findInText, replaceInText } from './searchcore'

type SearchResult = ReturnType<typeof findInText> | ReturnType<typeof replaceInText>

export function startSearchTask(workerPath: string | URL, deadline: number) {
  const worker = new Worker(workerPath)
  const pending = new Map<number, (result: SearchResult | null) => void>()
  let closed = false
  let seq = 0
  const close = (): void => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    for (const resolve of pending.values()) resolve(null)
    pending.clear()
    void worker.terminate()
  }
  const timer = setTimeout(close, Math.max(0, deadline - Date.now()))
  worker.on('error', close)
  worker.on('exit', close)
  worker.on('message', ({ id, result }: { id: number; result: SearchResult }) => {
    pending.get(id)?.(result)
    pending.delete(id)
  })
  return {
    run<T extends SearchJob>(input: T): Promise<(T extends { limit: number } ? ReturnType<typeof findInText> : ReturnType<typeof replaceInText>) | null> {
      return new Promise((resolve) => {
        if (closed) { resolve(null); return }
        const id = ++seq
        pending.set(id, resolve as (result: SearchResult | null) => void)
        worker.postMessage({ id, input })
      })
    },
    close
  }
}
