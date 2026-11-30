import { mainSketchName } from '../cli/sketch'
// IPC файлов и проектов. Все пути от renderer проверяются: запись, переименование, удаление
// и чтение разрешены только внутри открытой папки проекта (с учётом симлинков).
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { lstat, mkdir, readdir, readFile, stat, writeFile } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import { suggestSketchName, validateSketchName } from './naming'
import { isInside, isSketchFileName, isValidEntryName } from './paths'
import { MAX_EDITOR_BYTES as MAX_READ, checkedPath, decodeUtf8, editorTextForSave, identifyRoot, missing, moveNoReplace, readOptional, verifyRoot, withFileLock, writeAtomic } from './safe-file'
import type { RootIdentity } from './safe-file'
import { MAX_SKETCH_YAML_BYTES, readSketchYaml } from './read-sketchyaml'
import { SKETCH_YAML, buildSketchYaml, isFqbn, parseSketchYaml, updateSketchYaml } from './sketchyaml'
import { addRecent, getRecent, getSketchbook, removeRecent, setRecentBoard, setSketchbook } from './store'
import { EMPTY_SKETCH } from './templates'
import type { CliResult } from '../cli/types'
import type { ProjectInfo, TreeNode } from './types'
import { BLOCKS_FILE, BLOCKS_LEGACY_MAX_BYTES, BLOCKS_MAX_BYTES } from '../../shared/blocks-limits'
import { PROJECT_FILE } from '../pro/project/types'

async function editableBytes(path: string, limit = MAX_READ): Promise<Buffer | null> {
  const info = await stat(path).catch((e) => { if (!missing(e)) throw e; return null })
  if (!info) return null
  if (!info.isFile() || info.size > limit) throw new UserError('Для сохранения нужен обычный текстовый файл подходящего размера.')
  const bytes = await readOptional(path)
  if (bytes && (bytes.length > limit || bytes.subarray(0, 8000).includes(0))) throw new UserError('Этот файл нельзя сохранить в текстовом редакторе.')
  return bytes
}

const MAX_TREE_ENTRIES = 4000
const MAX_TREE_DEPTH = 8
const HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.avride-blocks-pending.json'])
const NAME_HELP = 'Недопустимое имя: нельзя использовать \\ / : * ? " < > | и зарезервированные имена Windows.'

let root: string | null = null
let rootRevision = 0
let rootIdentity: RootIdentity | null = null
let openRequest = 0
export const beginOpenProject = (): number => ++openRequest
/** Папки, которые пользователь выбрал сам (диалогом) в этой сессии — их можно открывать/использовать как родителя. */
const picked = new Set<string>()
const norm = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))

const ok = <T>(data: T): CliResult<T> => ({ ok: true, data })
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

export class UserError extends Error {}

/** Оборачивает обработчик: UserError → понятная ошибка, прочее → общее сообщение. */
export async function guard<T>(fn: () => Promise<T>): Promise<CliResult<T>> {
  try {
    return ok(await fn())
  } catch (e) {
    if (e instanceof UserError) return fail(e.message)
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return { ...fail('Файл или папка не найдены.'), notFound: true }
    if (code === 'EACCES' || code === 'EPERM') return fail('Нет доступа (файл занят или защищён от записи).')
    if (code === 'EEXIST') return fail('Файл или папка с таким именем уже существует.')
    return fail('Ошибка файловой операции: ' + String((e as Error)?.message ?? e))
  }
}

export function needRoot(): string {
  if (!root || !rootIdentity) throw new UserError('Сначала откройте папку проекта.')
  verifyRoot(root, rootIdentity)
  return root
}

export function openedProject(): { root: string; revision: number; identity: RootIdentity } {
  return { root: needRoot(), revision: rootRevision, identity: rootIdentity! }
}

/** Путь должен быть внутри проекта (лексически и по реальному пути). */
export async function inside(p: unknown, allowRoot = false): Promise<string> {
  const { root: r, identity } = openedProject()
  if (typeof p !== 'string' || !p || !isInside(r, p)) throw new UserError('Путь вне папки проекта — операция запрещена.')
  const abs = resolve(p)
  if (!allowRoot && norm(abs) === norm(r)) throw new UserError('Нельзя выполнить операцию над корневой папкой проекта.')
  await checkedPath(r, abs, identity)
  return abs
}

async function findMain(dir: string): Promise<string | null> {
  try {
    const names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.ino'))
    const n = mainSketchName(dir, names) ?? names.sort()[0]
    return n ? join(dir, n) : null
  } catch {
    return null
  }
}

export async function openRoot(dir: string, request: number): Promise<ProjectInfo> {
  const abs = resolve(dir)
  const identity = await identifyRoot(abs)
  const [cfg, manifest, mainFile] = await Promise.all([
    readConfig(identity.path),
    stat(join(identity.path, PROJECT_FILE)).catch(() => null),
    findMain(identity.path)
  ])
  if (request !== openRequest) throw new UserError('Уже открыт другой проект.')
  const current = await identifyRoot(abs)
  if (current.path !== identity.path || current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new UserError('Папка проекта изменилась. Откройте проект заново.')
  }
  if (request !== openRequest) throw new UserError('Уже открыт другой проект.')
  await addRecent(abs, cfg.fqbn).catch(() => undefined)
  if (request !== openRequest) throw new UserError('Уже открыт другой проект.')
  const after = await identifyRoot(abs)
  if (after.path !== identity.path || after.dev !== identity.dev || after.ino !== identity.ino) {
    throw new UserError('Папка проекта изменилась. Откройте проект заново.')
  }
  if (request !== openRequest) throw new UserError('Уже открыт другой проект.')
  root = abs
  rootIdentity = identity
  return { root: abs, revision: ++rootRevision, name: basename(abs), kind: manifest?.isFile() ? 'stm32' : 'arduino',
    mainFile: mainFile && join(abs, basename(mainFile)), ...cfg }
}

async function readConfig(dir: string): Promise<ReturnType<typeof parseSketchYaml> & { warning?: string }> {
  try { return parseSketchYaml(await readSketchYaml(dir) ?? '') } catch (e) {
    return { fqbn: null, port: null, warning: (e as Error).message }
  }
}

async function buildTree(dir: string, depth: number, budget: { n: number }, displayed = dir): Promise<TreeNode[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: TreeNode[] = []
  entries.sort((a, b) =>
    a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name, 'ru', { numeric: true }) : a.isDirectory() ? -1 : 1
  )
  for (const e of entries) {
    if (HIDDEN.has(e.name) || /^\.avride-[a-f0-9-]+(?:\.shared)?\.(?:lock(?:-[\w-]+)?|tmp)$/.test(e.name) || e.isSymbolicLink()) continue
    if (budget.n-- <= 0) break
    const path = join(displayed, e.name)
    if (e.isDirectory()) {
      out.push({ name: e.name, path, dir: true, children: depth < MAX_TREE_DEPTH ? await buildTree(join(dir, e.name), depth + 1, budget, path) : [] })
    } else if (e.isFile()) {
      out.push({ name: e.name, path, dir: false })
    }
  }
  return out
}

export function parentAllowed(parent: unknown): string {
  if (parent === undefined || parent === null || parent === '') return getSketchbook()
  if (typeof parent !== 'string') throw new UserError('Недопустимая папка.')
  if (norm(parent) === norm(getSketchbook()) || picked.has(norm(parent))) return resolve(parent)
  throw new UserError('Выберите папку через кнопку «Обзор…».')
}

const exists = async (p: string): Promise<boolean> => !!(await stat(p).catch(() => null))

async function uniqueName(parent: string): Promise<string> {
  const taken = new Set<string>()
  for (const n of await readdir(parent).catch(() => [] as string[])) taken.add(n.toLowerCase())
  return suggestSketchName((n) => taken.has(n.toLowerCase()))
}

const winOf = (e: Electron.IpcMainInvokeEvent): BrowserWindow | undefined => BrowserWindow.fromWebContents(e.sender) ?? undefined

export function registerFilesIpc(): void {
  // ---- Проект ----
  ipcMain.handle('project:pick-open', async (e) => {
    const request = beginOpenProject()
    const r = await dialog.showOpenDialog(winOf(e)!, { title: 'Открыть папку проекта', properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return ok<ProjectInfo | null>(null)
    return guard(async () => {
      picked.add(norm(r.filePaths[0]))
      return openRoot(r.filePaths[0], request)
    })
  })

  /** Открыть файл: проектом становится его папка; возвращает проект и путь файла. */
  ipcMain.handle('project:pick-file', async (e) => {
    const request = beginOpenProject()
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: 'Открыть файл скетча',
      properties: ['openFile'],
      filters: [
        { name: 'Файлы Arduino / C++', extensions: ['ino', 'h', 'hpp', 'c', 'cpp', 'txt', 'json'] },
        { name: 'Все файлы', extensions: ['*'] }
      ]
    })
    if (r.canceled || !r.filePaths[0]) return ok<{ project: ProjectInfo; file: string } | null>(null)
    return guard(async () => {
      const file = r.filePaths[0]
      picked.add(norm(dirname(file)))
      return { project: await openRoot(dirname(file), request), file }
    })
  })

  ipcMain.handle('project:open', (_e, path: unknown) =>
    guard(async () => {
      if (typeof path !== 'string') throw new UserError('Недопустимый путь.')
      const known = getRecent().some((x) => norm(x.path) === norm(path)) || picked.has(norm(path))
      if (!known) throw new UserError('Эта папка не в списке недавних. Откройте её через «Открыть папку».')
      return openRoot(path, beginOpenProject())
    })
  )

  ipcMain.handle('project:close', () => {
    beginOpenProject()
    root = null
    rootIdentity = null
    return ok(++rootRevision)
  })

  ipcMain.handle('project:tree', (_e, revision: unknown) => guard(async () => {
    const project = openedProject()
    if (project.revision !== revision) throw new UserError('Проект сменился.')
    const tree = await buildTree(project.identity.path, 0, { n: MAX_TREE_ENTRIES }, project.root)
    if (openedProject().revision !== project.revision) throw new UserError('Проект сменился.')
    return tree
  }))

  ipcMain.handle('project:recent', () => ok(getRecent()))
  ipcMain.handle('project:recent-remove', (_e, p: unknown) => guard(async () => {
    if (typeof p === 'string') await removeRecent(p)
    return true
  }))
  ipcMain.handle('project:sketchbook', () => ok(getSketchbook()))

  /** Сменить папку скетчей (выбирается диалогом). Возвращает новый путь или null. */
  ipcMain.handle('project:pick-sketchbook', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: 'Папка для новых скетчей',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: getSketchbook()
    })
    if (r.canceled || !r.filePaths[0]) return ok<string | null>(null)
    picked.add(norm(r.filePaths[0]))
    return guard(async () => {
      await setSketchbook(r.filePaths[0])
      return r.filePaths[0]
    })
  })

  /** Выбрать произвольную папку как место для нового скетча. */
  ipcMain.handle('project:pick-folder', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e)!, {
      title: 'Где создать скетч',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: getSketchbook()
    })
    if (r.canceled || !r.filePaths[0]) return ok<string | null>(null)
    picked.add(norm(r.filePaths[0]))
    return ok<string | null>(r.filePaths[0])
  })

  ipcMain.handle('project:suggest-name', (_e, parent?: unknown) => guard(async () => uniqueName(parentAllowed(parent))))

  /** Проверка имени нового проекта: понятная ошибка или null, если имя свободно. */
  ipcMain.handle('project:check-name', (_e, name: unknown, parent?: unknown) =>
    guard(async () => {
      if (typeof name !== 'string') return 'Введите имя проекта.'
      const bad = validateSketchName(name)
      if (bad) return bad
      const base = parentAllowed(parent)
      return (await exists(join(base, name))) ? `Папка «${name}» уже существует в «${base}». Выберите другое имя.` : null
    })
  )

  /** Мастер: папка Имя/Имя.ino с пустым скетчем и sketch.yaml с default_fqbn; проект открывается. */
  ipcMain.handle('project:create', (_e, name: unknown, parent: unknown, fqbn: unknown) =>
    guard(async () => {
      if (typeof name !== 'string') throw new UserError('Введите имя проекта.')
      const bad = validateSketchName(name)
      if (bad) throw new UserError(bad)
      if (fqbn != null && fqbn !== '' && !isFqbn(fqbn)) throw new UserError('Недопустимый идентификатор платы.')
      const request = beginOpenProject()
      const base = parentAllowed(parent)
      const dir = join(base, name)
      await mkdir(base, { recursive: true })
      if (await exists(dir)) throw new UserError(`Папка «${name}» уже существует в «${base}». Выберите другое имя.`)
      await mkdir(dir)
      await writeFile(join(dir, name + '.ino'), EMPTY_SKETCH, 'utf8')
      if (fqbn) await writeFile(join(dir, SKETCH_YAML), buildSketchYaml(fqbn as string), 'utf8')
      return openRoot(dir, request)
    })
  )

  const boardWrites = new Map<number, Promise<unknown>>()
  ipcMain.handle('project:set-board', (_e, fqbn: unknown, expectedRevision: unknown) =>
    guard(async () => {
      if (!isFqbn(fqbn)) throw new UserError('Недопустимый идентификатор платы.')
      const { root: r, revision, identity } = openedProject()
      const ensureProject = (): void => {
        if (openedProject().revision !== revision || revision !== expectedRevision) throw new UserError('Проект сменился. Повторите действие.')
      }
      ensureProject()
      const task = Promise.resolve(boardWrites.get(revision)).catch(() => undefined).then(async () => {
        ensureProject()
        const name = join(r, SKETCH_YAML)
        try {
          const file = await checkedPath(r, name, identity)
          const old = await readSketchYaml(r)
          const next = updateSketchYaml(old ?? '', { fqbn })
          if (Buffer.byteLength(next) > MAX_SKETCH_YAML_BYTES) throw new UserError('Файл sketch.yaml слишком большой.')
          if (next !== old) await writeAtomic(file, next, async () => {
            ensureProject()
            if (file !== await checkedPath(r, name, identity) || await readSketchYaml(r) !== old) {
              throw new UserError('Проект или sketch.yaml изменился. Повторите действие.')
            }
          }, old === null)
          await setRecentBoard(r, fqbn).catch(() => undefined)
          return { fqbn }
        } catch (e) {
          ensureProject()
          const actual = await readConfig(r)
          return { fqbn: actual.fqbn, error: (e as Error).message }
        }
      })
      boardWrites.set(revision, task)
      try { return await task } finally {
        if (boardWrites.get(revision) === task) boardWrites.delete(revision)
      }
    })
  )

  // ---- Файлы внутри проекта ----
  ipcMain.handle('fs:read', (_e, path: unknown) =>
    guard(async () => {
      const opened = openedProject()
      const p = await checkedPath(opened.root, await inside(path), opened.identity)
      const s = await stat(p)
      if (!s.isFile()) throw new UserError('Это не файл.')
      const limit = basename(path as string).toLowerCase() === BLOCKS_FILE ? BLOCKS_LEGACY_MAX_BYTES : MAX_READ
      if (s.size > limit) throw new UserError('Файл слишком большой для редактора.')
      const buf = await readFile(p)
      if (buf.length > limit) throw new UserError('Файл слишком большой для редактора.')
      if (buf.subarray(0, 8000).includes(0)) throw new UserError('Бинарный файл нельзя открыть в редакторе.')
      return { content: decodeUtf8(buf).replace(/^﻿/, ''), mtime: s.mtimeMs }
    })
  )

  ipcMain.handle('fs:write', (_e, path: unknown, content: unknown, previous: unknown, expectedRevision: unknown) =>
    guard(async () => {
      const opened = openedProject()
      if (expectedRevision !== undefined && expectedRevision !== opened.revision) throw new UserError('Проект изменился.')
      const p = await checkedPath(opened.root, await inside(path), opened.identity)
      if (typeof content !== 'string') throw new UserError('Недопустимое содержимое.')
      const blocks = basename(path as string).toLowerCase() === BLOCKS_FILE
      const limit = blocks ? BLOCKS_LEGACY_MAX_BYTES : MAX_READ
      const before = await editableBytes(p, limit)
      const old = before ? decodeUtf8(before) : null
      const bom = old?.startsWith('\uFEFF')
      if ((old?.replace(/^\uFEFF/, '') ?? null) !== previous) {
        throw new UserError('Файл изменился на диске. Правки остались в редакторе.')
      }
      const next = editorTextForSave(content, !!bom, blocks ? BLOCKS_MAX_BYTES : MAX_READ)
      await writeAtomic(p, next, async () => {
        if (opened.revision !== openedProject().revision || p !== await checkedPath(opened.root, path as string, opened.identity)) {
          throw new UserError('Путь файла изменился. Попробуйте сохранить ещё раз.')
        }
        const current = await editableBytes(p, limit)
        if (before ? !current?.equals(before) : current !== null) throw new UserError('Файл изменился на диске. Правки остались в редакторе.')
      }, before === null)
      return { mtime: (await stat(p)).mtimeMs }
    })
  )

  ipcMain.handle('fs:mtimes', (_e, paths: unknown) =>
    guard(async () => {
      const out: Record<string, number | null> = {}
      if (!Array.isArray(paths)) return out
      for (const p of paths.slice(0, 200)) {
        try {
          out[p as string] = (await stat(await inside(p))).mtimeMs
        } catch {
          out[String(p)] = null
        }
      }
      return out
    })
  )

  ipcMain.handle('fs:create', (_e, path: unknown, kind: unknown) =>
    guard(async () => {
      const p = await inside(path)
      if (!isValidEntryName(basename(p))) throw new UserError(NAME_HELP)
      if (await lstat(p).catch(() => null)) throw new UserError('Файл или папка с таким именем уже существует.')
      if (kind === 'dir') await mkdir(p)
      else if (kind === 'file') await writeFile(p, '', { flag: 'wx' })
      else throw new UserError('Недопустимый тип.')
      return p
    })
  )

  ipcMain.handle('fs:rename', (_e, path: unknown, newName: unknown) =>
    guard(async () => {
      const p = await inside(path)
      if (!isValidEntryName(newName)) throw new UserError(NAME_HELP)
      const target = join(dirname(p), newName)
      await inside(target)
      if (target !== p) await withFileLock(p, async (source) => {
        await inside(p)
        await inside(target)
        await moveNoReplace(source, join(dirname(source), newName), true)
      })
      return target
    })
  )

  /** Удаление — только в корзину. */
  ipcMain.handle('fs:delete', (_e, path: unknown) =>
    guard(async () => {
      await shell.trashItem(await inside(path))
      return true
    })
  )

  ipcMain.handle('fs:reveal', (_e, path: unknown) =>
    guard(async () => {
      shell.showItemInFolder(await inside(path, true))
      return true
    })
  )

  /** Для конструкторов: записать файл (только имя, без пути, расширение из белого списка) в папку проекта. */
  ipcMain.handle('fs:write-sketch-file', (_e, expectedRoot: unknown, name: unknown, content: unknown, previous: unknown) =>
    guard(async () => {
      const { root: r, revision, identity } = openedProject()
      if (typeof expectedRoot !== 'string' || norm(expectedRoot) !== norm(r)) throw new UserError('Проект сменился. Файл не записан.')
      if (!isSketchFileName(name)) {
        throw new UserError('Недопустимое имя файла (разрешены .h .hpp .c .cpp .ino .json .html .css .js .txt .md, без пути).')
      }
      if (typeof content !== 'string' || content.length > 8 * 1024 * 1024) throw new UserError('Недопустимое содержимое файла.')
      const p = await inside(join(r, name))
      const target = await checkedPath(r, p, identity)
      const blocks = name.toLowerCase() === BLOCKS_FILE
      const max = blocks ? BLOCKS_LEGACY_MAX_BYTES : 8 * 1024 * 1024
      const before = await editableBytes(target, max)
      const old = before ? decodeUtf8(before) : null
      const changed = (): UserError => new UserError(`${name} изменился на диске. Сохранение остановлено.`)
      if (previous !== undefined && previous !== (old?.replace(/^\uFEFF/, '') ?? null)) throw changed()
      const next = blocks ? editorTextForSave(content, !!old?.startsWith('\uFEFF'), BLOCKS_MAX_BYTES) : old?.startsWith('\uFEFF') ? '\uFEFF' + content : content
      await writeAtomic(target, next, async () => {
        if (rootRevision !== revision || target !== await checkedPath(r, p, identity)) throw new UserError('Проект или путь файла сменился.')
        const current = await editableBytes(target, max)
        if (before ? !current?.equals(before) : current !== null) throw changed()
      }, previous === null)
      return p
    })
  )
}
