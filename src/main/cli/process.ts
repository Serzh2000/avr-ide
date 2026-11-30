import type { Writable } from 'node:stream'
import { spawn, type ChildProcess } from 'node:child_process'

/** Дерево процессов на Windows завершаем через taskkill, на Unix — через группу дочернего процесса. */
export function killTree(child: ChildProcess, group = false): void {
  if (!child.pid || ((!group || process.platform === 'win32') && (child.exitCode !== null || child.signalCode !== null))) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    killer.once('error', () => child.kill())
    killer.once('close', (code) => { if (code !== 0) child.kill() })
  } else if (group) {
    try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
  } else child.kill('SIGTERM')
}

export interface Captured { code: number | null; stdout: string; stderr: string }

/** Запуск с накоплением вывода (для команд с --format json). */
export function capture(bin: string, args: string[], env?: Record<string, string>, timeoutMs = 0, signal?: AbortSignal): Promise<Captured> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ code: null, stdout: '', stderr: '' })
    const group = process.platform !== 'win32'
    const c = spawn(bin, args, { windowsHide: true, shell: false, detached: group, env: env ? { ...process.env, ...env } : process.env })
    let stdout = ''
    let stderr = ''
    c.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d))
    c.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d))
    const finish = (result: Captured): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve(result)
    }
    const abort = (): void => {
      killTree(c, group)
      finish({ code: null, stdout, stderr })
    }
    const timer = timeoutMs > 0 ? setTimeout(() => {
      killTree(c, group)
      finish({ code: -1, stdout, stderr: 'arduino-cli не ответил вовремя. Повторите попытку.' })
    }, timeoutMs) : undefined
    signal?.addEventListener('abort', abort, { once: true })
    c.on('error', (e) => finish({ code: -1, stdout, stderr: stderr + String(e) }))
    c.on('close', (code) => finish({ code, stdout, stderr }))
  })
}


/** false от write означает, что очередь заполнена. Результат даёт callback самой записи. */
export async function writeStream(input: Writable, text: string, isCurrent: () => boolean): Promise<boolean> {
  if (!input.writable || input.destroyed || !isCurrent()) return false
  if (input.writableNeedDrain) {
    const ready = await new Promise<boolean>((resolve) => {
      const finish = (ok: boolean): void => {
        input.off('drain', drain).off('error', failed).off('close', failed)
        resolve(ok)
      }
      const drain = (): void => finish(true)
      const failed = (): void => finish(false)
      input.once('drain', drain).once('error', failed).once('close', failed)
    })
    if (!ready || !input.writable || !isCurrent()) return false
  }
  return new Promise<boolean>((resolve) => { input.write(text, (err) => resolve(!err)) })
}
