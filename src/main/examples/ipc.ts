// IPC примеров. Renderer присылает только идентификаторы из ответа main: путь к папке примера известен лишь здесь.
// Оригиналы не меняются: пример копируется в папку скетчей под новым именем.
import { constants, type BigIntStats } from 'node:fs'
import { ipcMain, type WebContents } from 'electron'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rmdir, unlink } from 'fs/promises'
import { join } from 'path'
import { beginOpenProject, guard, openRoot, parentAllowed, UserError } from '../files/ipc'
import { checkedPath, identifyRoot, moveNoReplace, verifyRoot, type RootIdentity } from '../files/safe-file'
import { validateSketchName } from '../files/naming'
import { freeName, pickMainIno, projectNameFromExample, targetFileName, uniqueTargetNames } from './core'
import { exampleDir, exampleIdForPath, previewExample, releasePreview, retainPreview, scanExamples } from './scan'

const MAX_FILES = 150
const MAX_BYTES = 8 * 1024 * 1024
const MAX_DEPTH = 4

async function needDir(id: unknown, sender: WebContents): Promise<string> {
  const d = await exampleDir(id, sender.id)
  if (!d) throw new UserError('Список примеров устарел — обновите его (кнопка обновления).')
  return d
}

interface CopiedEntry { path: string; stat: BigIntStats }

async function cleanCopy(staged: string, owned: CopiedEntry[], identity: RootIdentity): Promise<void> {
  // Если кто-то изменил временную копию, оставляем его файлы на диске.
  for (const { path, stat } of owned.reverse()) {
    try {
      if (await checkedPath(staged, path, identity) !== path) continue
      const actual = await lstat(path, { bigint: true })
      if (actual.ino !== stat.ino || actual.dev !== stat.dev) continue
      if (actual.isDirectory()) await rmdir(path)
      else if (actual.isFile() && actual.mtimeMs === stat.mtimeMs && actual.size === stat.size) await unlink(path)
    } catch { /* Временный файл уже изменился или исчез. */ }
  }
  verifyRoot(staged, identity)
  await rmdir(staged).catch(() => undefined)
}

async function copyTree(src: string, dst: string, sourceRoot: string, depth: number, budget: { files: number; bytes: number }, rename: (name: string) => string, owned: CopiedEntry[]): Promise<void> {
  for (const e of await readdir(src, { withFileTypes: true })) {
    if (e.isSymbolicLink() || e.name.startsWith('.')) continue
    const from = join(src, e.name)
    if (await checkedPath(sourceRoot, from) !== from) throw new UserError('Путь к примеру изменился. Обновите список.')
    if (e.isDirectory()) {
      if (depth >= MAX_DEPTH) throw new UserError(`Пример слишком глубоко вложен: ${from.slice(sourceRoot.length + 1)}.`)
      const child = join(dst, e.name)
      await mkdir(child)
      owned.push({ path: child, stat: await lstat(child, { bigint: true }) })
      await copyTree(from, child, sourceRoot, depth + 1, budget, (n) => n, owned)
    } else if (e.isFile()) {
      const s = await lstat(from)
      if (!s.isFile()) throw new UserError('Файл примера изменился. Обновите список.')
      if (++budget.files > MAX_FILES || (budget.bytes += s.size) > MAX_BYTES) throw new UserError('Пример слишком большой для копирования.')
      const path = join(dst, rename(e.name))
      await copyFile(from, path, constants.COPYFILE_EXCL)
      owned.push({ path, stat: await lstat(path, { bigint: true }) })
    }
  }
}

export function registerExamplesIpc(): void {
  const watching = new WeakSet<WebContents>()
  ipcMain.handle('examples:list', (_e, force: unknown) => guard(() => scanExamples(force === true)))

  /** id примера по пути к .ino библиотеки (справочник «Библиотеки проекта»). */
  ipcMain.handle('examples:id-for-path', (_e, p: unknown) => guard(() => exampleIdForPath(p)))

  ipcMain.handle('examples:preview', ({ sender }, id: string) => guard(async () => {
    const dir = await needDir(id, sender)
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
      await needDir(id, sender)
      const base = parentAllowed(undefined)
      const names = new Set((await readdir(base).catch(() => [] as string[])).map((n) => n.toLowerCase()))
      return freeName(projectNameFromExample(typeof label === 'string' ? label : 'Example'), (n) => names.has(n.toLowerCase()))
    })
  )

  /** Копирует пример в Documents\Arduino\<имя> (главный .ino получает то же имя) и открывает его как проект. */
  ipcMain.handle('examples:copy', ({ sender }, id: unknown, name: unknown) =>
    guard(async () => {
      const request = beginOpenProject()
      const src = await needDir(id, sender)
      if (typeof name !== 'string') throw new UserError('Введите имя проекта.')
      const bad = validateSketchName(name)
      if (bad) throw new UserError(bad)
      const base = parentAllowed(undefined)
      const dst = join(base, name)
      await mkdir(base, { recursive: true })
      const inos = (await readdir(src)).filter((n) => n.toLowerCase().endsWith('.ino'))
      const main = pickMainIno(src.split(/[\\/]/).pop() ?? '', inos)
      const identity = await identifyRoot(base)
      const staged = await mkdtemp(join(identity.path, '.avride-example-'))
      const stageIdentity = await identifyRoot(staged)
      const owned: CopiedEntry[] = []
      try {
        if (src !== await needDir(id, sender)) throw new UserError('Путь к примеру изменился. Обновите список.')
        await copyTree(src, staged, src, 0, { files: 0, bytes: 0 }, (f) => targetFileName(f, main, name), owned)
        verifyRoot(base, identity)
        verifyRoot(staged, stageIdentity)
        await moveNoReplace(staged, join(identity.path, name))
      } catch (e) {
        try {
          verifyRoot(staged, stageIdentity)
          await cleanCopy(staged, owned, stageIdentity)
        } catch { /* Временная папка уже недоступна. */ }
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new UserError(`Папка «${name}» уже существует в «${base}». Выберите другое имя.`)
        throw e
      }
      return openRoot(dst, request)
    })
  )
}
