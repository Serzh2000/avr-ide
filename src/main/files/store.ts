// Настройки приложения и список недавних проектов (JSON в userData).
import { app } from 'electron'
import { readFileSync } from 'fs'
import { basename, join } from 'path'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { withFileLock } from './safe-file'
import { isFqbn } from './sketchyaml'
import type { RecentItem } from './types'

interface Persisted {
  cliPath: string | null
  sketchbookDir: string | null
  recent: RecentItem[]
}

const file = (): string => join(app.getPath('userData'), 'settings.json')

function load(strict = false): Persisted {
  const data: Persisted = { cliPath: null, sketchbookDir: null, recent: [] }
  try {
    const j = JSON.parse(readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')) as Partial<Persisted>
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('Не удалось прочитать настройки IDE.')
    if (typeof j.cliPath === 'string') data.cliPath = j.cliPath
    if (typeof j.sketchbookDir === 'string') data.sketchbookDir = j.sketchbookDir
    if (Array.isArray(j.recent)) {
      data.recent = j.recent
        .filter((r) => r && typeof r.path === 'string' && typeof r.lastOpened === 'number')
        .map((r) => ({ path: r.path, name: basename(r.path), lastOpened: r.lastOpened, ...(typeof r.fqbn === 'string' && isFqbn(r.fqbn) ? { fqbn: r.fqbn } : {}) }))
        .slice(0, 20)
    }
  } catch (e) {
    if (strict && (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  return data
}

let pending: Promise<void> = Promise.resolve()

function update(apply: (data: Persisted) => void): Promise<void> {
  const save = async (): Promise<void> => {
    await mkdir(app.getPath('userData'), { recursive: true })
    for (let attempt = 0; ; attempt++) {
      try {
        await withFileLock(file(), async (target) => {
          const data = load(true)
          apply(data)
          const temp = join(app.getPath('userData'), '.avride-settings-' + randomUUID() + '.tmp')
          try {
            await writeFile(temp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600, flush: true })
            await rename(temp, target)
          } finally { await unlink(temp).catch(() => undefined) }
        })
        return
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'AVRIDE_BUSY' || attempt >= 20) throw e
        await setTimeout(25 + Math.random() * 50)
      }
    }
  }
  const next = pending.then(save)
  pending = next.catch(() => undefined)
  return next
}

export const getCliPath = (): string | null => load().cliPath
export const setCliPath = (p: string | null): Promise<void> => update((d) => { d.cliPath = p })

export const defaultSketchbook = (): string => join(app.getPath('documents'), 'Arduino')
export const getSketchbook = (): string => load().sketchbookDir ?? defaultSketchbook()
export const setSketchbook = (p: string): Promise<void> => update((d) => { d.sketchbookDir = p })

export function getRecent(): RecentItem[] {
  return load().recent
}

export const addRecent = (path: string, fqbn?: string | null): Promise<void> => update((d) => {
  const prev = d.recent.find((r) => r.path === path)
  const board = fqbn ?? prev?.fqbn
  d.recent = [{ path, name: basename(path), lastOpened: Date.now(), ...(board ? { fqbn: board } : {}) }, ...d.recent.filter((r) => r.path !== path)].slice(0, 20)
})

export const setRecentBoard = (path: string, fqbn: string): Promise<void> => update((d) => {
  const recent = d.recent.find((r) => r.path === path)
  if (recent) recent.fqbn = fqbn
})

export const removeRecent = (path: string): Promise<void> => update((d) => {
  d.recent = d.recent.filter((r) => r.path !== path)
})
