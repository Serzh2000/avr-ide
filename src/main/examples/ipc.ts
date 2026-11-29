// IPC примеров. Renderer присылает только идентификаторы из ответа main: путь к папке примера известен лишь здесь.
// Оригиналы не меняются: пример копируется в папку скетчей под новым именем.
import { ipcMain, type WebContents } from 'electron'
import { copyFile, mkdir, readdir, rm, stat } from 'fs/promises'
import { join } from 'path'
import { guard, openRoot, parentAllowed, UserError } from '../files/ipc'
import { validateSketchName } from '../files/naming'
import { freeName, pickMainIno, projectNameFromExample, targetFileName } from './core'
import { exampleDir, exampleIdForPath, previewExample, releasePreview, retainPreview, scanExamples } from './scan'

const MAX_FILES = 150
const MAX_BYTES = 8 * 1024 * 1024
const MAX_DEPTH = 4

function needDir(id: unknown, sender: WebContents): string {
  const d = exampleDir(id, sender.id)
  if (!d) throw new UserError('Список примеров устарел — обновите его (кнопка обновления).')
  return d
}

async function copyTree(src: string, dst: string, depth: number, budget: { files: number; bytes: number }, rename: (name: string) => string): Promise<void> {
  for (const e of await readdir(src, { withFileTypes: true })) {
    if (e.isSymbolicLink() || e.name.startsWith('.')) continue
    const from = join(src, e.name)
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH) {
        const child = join(dst, e.name)
        await mkdir(child)
        await copyTree(from, child, depth + 1, budget, (n) => n)
      }
    } else if (e.isFile()) {
      const s = await stat(from)
      if (++budget.files > MAX_FILES || (budget.bytes += s.size) > MAX_BYTES) throw new UserError('Пример слишком большой для копирования.')
      await copyFile(from, join(dst, rename(e.name)))
    }
  }
}

export function registerExamplesIpc(): void {
  const watching = new WeakSet<WebContents>()
  ipcMain.handle('examples:list', (_e, force: unknown) => guard(() => scanExamples(force === true)))

  /** id примера по пути к .ino библиотеки (справочник «Библиотеки проекта»). */
  ipcMain.handle('examples:id-for-path', (_e, p: unknown) => guard(() => exampleIdForPath(p)))

  ipcMain.handle('examples:preview', ({ sender }, id: string) => guard(() => {
    const dir = needDir(id, sender)
    const owner = sender.id
    retainPreview(owner, id, dir)
    if (!watching.has(sender)) {
      watching.add(sender)
      sender.once('destroyed', () => releasePreview(owner))
    }
    return previewExample(dir)
  }))
  ipcMain.handle('examples:release-preview', ({ sender }, id: unknown) => {
    if (typeof id === 'string') releasePreview(sender.id, id)
  })

  /** Свободное имя проекта для примера (в папке скетчей). */
  ipcMain.handle('examples:suggest-name', ({ sender }, id: unknown, label: unknown) =>
    guard(async () => {
      needDir(id, sender)
      const base = parentAllowed(undefined)
      const names = new Set((await readdir(base).catch(() => [] as string[])).map((n) => n.toLowerCase()))
      return freeName(projectNameFromExample(typeof label === 'string' ? label : 'Example'), (n) => names.has(n.toLowerCase()))
    })
  )

  /** Копирует пример в Documents\Arduino\<имя> (главный .ino получает то же имя) и открывает его как проект. */
  ipcMain.handle('examples:copy', ({ sender }, id: unknown, name: unknown) =>
    guard(async () => {
      const src = needDir(id, sender)
      if (typeof name !== 'string') throw new UserError('Введите имя проекта.')
      const bad = validateSketchName(name)
      if (bad) throw new UserError(bad)
      const base = parentAllowed(undefined)
      const dst = join(base, name)
      await mkdir(base, { recursive: true })
      const inos = (await readdir(src)).filter((n) => n.toLowerCase().endsWith('.ino'))
      const main = pickMainIno(src.split(/[\\/]/).pop() ?? '', inos)
      try { await mkdir(dst) } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new UserError(`Папка «${name}» уже существует в «${base}». Выберите другое имя.`)
        throw e
      }
      try {
        await copyTree(src, dst, 0, { files: 0, bytes: 0 }, (f) => targetFileName(f, main, name))
      } catch (e) {
        await rm(dst, { recursive: true, force: true }).catch(() => undefined)
        throw e
      }
      return openRoot(dst)
    })
  )
}
