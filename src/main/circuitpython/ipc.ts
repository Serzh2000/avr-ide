import { decodeUtf8, moveNoReplace, readPrefix, writeAtomic } from '../files/safe-file'
import { isOpenBoardProgram, listBoardVolumes, requireSameVolume } from './volumes'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent, MessageBoxOptions, OpenDialogOptions, SaveDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, parse } from 'node:path'
import { PICO_BOARDS } from '../../shared/circuitpython/boards'
import type { CliResult } from '../cli/types'

const MAX_SOURCE_SIZE = 1024 * 1024
const pythonFilter = { name: 'Python', extensions: ['py'] }

interface Program { path: string; text: string }
type OpenProgram = Program & { volume?: string }

async function volumeIdentity(path: string): Promise<string | undefined> {
  if (process.platform !== 'win32') return undefined
  const root = parse(await realpath(dirname(path))).root.toUpperCase()
  const board = await identifyBoard(root).catch(() => null)
  const volumes = await listBoardVolumes().catch((error) => {
    if (board) throw error
    return []
  })
  const volume = volumes.find((item) => item.root === root)
  if (!volume && board) {
    throw new Error('Не удалось узнать, какая плата подключена. Подключите её заново.')
  }
  return volume?.identity
}

function parent(event: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

function openDialog(event: IpcMainInvokeEvent, options: OpenDialogOptions) {
  const win = parent(event)
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
}

function saveDialog(event: IpcMainInvokeEvent, options: SaveDialogOptions) {
  const win = parent(event)
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
}

function messageBox(event: IpcMainInvokeEvent, options: MessageBoxOptions) {
  const win = parent(event)
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
}

async function action<T>(fn: () => Promise<T>): Promise<CliResult<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      return { ok: false, error: 'Не удалось записать файл. Проверьте доступ на запись и подключение платы.' }
    }
    if (code === 'EEXIST') return { ok: false, error: 'Файл появился во время записи. Выберите другое имя.' }
    if (code === 'ENOSPC') return { ok: false, error: 'На диске недостаточно места.' }
    if (code === 'ENOENT') return { ok: false, error: 'Файл или диск больше недоступен.' }
    return { ok: false, error: error instanceof Error && !code ? error.message : 'Не удалось выполнить операцию с файлом.' }
  }
}

function validateSource(text: unknown): string {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_SOURCE_SIZE || text.includes('\0')) {
    throw new Error('Поддерживаются текстовые файлы Python в UTF-8 размером до 1 МБ.')
  }
  return text
}

async function readText(path: string, limit: number): Promise<string> {
  const info = await lstat(path)
  if (!info.isFile() || info.size > limit) throw new Error('Нужен обычный текстовый файл подходящего размера.')
  const bytes = await readFile(path)
  if (bytes.length > limit) throw new Error('Файл слишком большой.')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Файл нужно сохранить в кодировке UTF-8.')
  }
}

async function writeProgram(path: string, text: string, check?: () => Promise<void>, exclusive = false): Promise<void> {
  // Файл создаётся рядом с целью, чтобы при сбое записи предыдущий код остался на диске.
  const tmp = join(dirname(path), '.avride-' + randomUUID() + '.tmp')
  try {
    await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx', flush: true })
    await check?.()
    if (exclusive) await moveNoReplace(tmp, path)
    else await rename(tmp, path)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

async function identifyBoard(root: string) {
  let boot: string
  try {
    boot = await readText(join(root, 'boot_out.txt'), 16 * 1024)
  } catch {
    throw new Error('Выберите корень диска CIRCUITPY с файлом boot_out.txt. Если виден только загрузочный диск, сначала установите CircuitPython.')
  }
  const id = /^Board ID:\s*([^\s]+)\s*$/im.exec(boot)?.[1]
  const board = PICO_BOARDS.find((item) => item.id === id)
  if (!/\bCircuitPython\b/i.test(boot) || !board) {
    throw new Error('Выбранный диск не распознан как Raspberry Pi Pico, Pico W, Pico 2 или Pico 2 W с CircuitPython.')
  }
  return { board, boot }
}

/** Пути для чтения и записи получают только из системных диалогов. */
export function registerCircuitPythonIpc(): void {
  let current: OpenProgram | null = null
  let pending = false
  const run = <T>(fn: () => Promise<T>): Promise<CliResult<T>> => action(async () => {
    if (pending) throw new Error('Дождитесь окончания предыдущей операции.')
    pending = true
    try {
      return await fn()
    } finally {
      pending = false
    }
  })

  ipcMain.handle('circuitpython:open', (event) => run(async (): Promise<Program | null> => {
    const result = await openDialog(event, { title: 'Открыть программу CircuitPython', properties: ['openFile'], filters: [pythonFilter] })
    const path = result.filePaths[0]
    if (result.canceled || !path) return null
    if (extname(path).toLowerCase() !== '.py') throw new Error('Выберите файл Python (.py).')
    const volume = await volumeIdentity(path)
    const text = validateSource(await readText(path, MAX_SOURCE_SIZE))
    if (volume) requireSameVolume(volume, await volumeIdentity(path))
    current = { path, text, volume }
    return { path, text }
  }))

  ipcMain.handle('circuitpython:save', (event, value: unknown, saveAs: unknown) => run(async (): Promise<Program | null> => {
    const text = validateSource(value)
    let path = current?.path
    if (saveAs === true || !path) {
      const result = await saveDialog(event, {
        title: 'Сохранить программу CircuitPython',
        defaultPath: path ?? 'code.py', filters: [pythonFilter], properties: ['showOverwriteConfirmation']
      })
      if (result.canceled || !result.filePath) return null
      path = result.filePath
      if (extname(path).toLowerCase() !== '.py') throw new Error('Укажите имя с расширением .py.')
    }
    const target = path
    const canonical = (p: string): string => process.platform === 'win32' ? p.toLowerCase() : p
    const previous = current && canonical(current.path) === canonical(target) ? current : null
    const readDestination = async (): Promise<Buffer | null> => {
      const data = await readPrefix(target, MAX_SOURCE_SIZE + 1)
      if (!data) {
        const item = await lstat(target).catch((e) => { if (e.code === 'ENOENT') return null; throw e })
        if (item) throw new Error('Для сохранения нужен обычный файл.')
      } else if (data.length > MAX_SOURCE_SIZE) throw new Error('Файл слишком большой.')
      return data
    }
    const before = await readDestination()
    const volume = previous ? previous.volume : await volumeIdentity(target)
    const check = async (): Promise<void> => {
      requireSameVolume(volume, await volumeIdentity(target))
      const actual = await readDestination()
      if ((before ? !actual || !before.equals(actual) : actual !== null) ||
          (previous && (!actual || new TextDecoder('utf-8', { fatal: true }).decode(actual) !== previous.text))) {
        throw new Error('Файл изменился вне AVR IDE. Сохраните редакцию под другим именем или откройте файл заново.')
      }
    }
    await check()
    if (volume) await writeProgram(target, text, check, before === null)
    else await writeAtomic(target, text, check, before === null)
    current = { path: target, text, volume }
    return { path: target, text }
  }))

  ipcMain.handle('circuitpython:deploy', (event, value: unknown) => run(async () => {
    const text = validateSource(value)
    const candidates = await Promise.all((await listBoardVolumes()).map(async (volume) => {
      try { return { ...volume, ...await identifyBoard(volume.root) } } catch { return null }
    }))
    const boards = candidates.filter((item) => item !== null)
    if (!boards.length) throw new Error('Диск платы CIRCUITPY не найден. Подключите Pico с установленным CircuitPython.')
    const choice = await messageBox(event, {
      type: 'question', title: 'Записать на плату',
      message: 'Выберите подключённую плату.',
      buttons: [...boards.map((item) => `${item.board.name} (${item.root})`), 'Отмена'],
      defaultId: boards.length, cancelId: boards.length, noLink: true
    })
    const selected = boards[choice.response]
    if (!selected) return null
    const { root, board, boot, identity } = selected
    const file = join(root, 'code.py')
    const readCode = async (): Promise<Buffer | null> => {
      const item = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!item) return null
      if (!item.isFile() || item.size > MAX_SOURCE_SIZE) throw new Error('В корне диска должен быть обычный файл code.py размером до 1 МБ.')
      const bytes = await readFile(file)
      decodeUtf8(bytes)
      return bytes
    }
    const checkBoard = async (): Promise<void> => {
      const actual = (await listBoardVolumes()).find((volume) => volume.root === root)
      if (actual?.identity !== identity || (await identifyBoard(root)).boot !== boot) {
        throw new Error('Плата на выбранном диске изменилась. Выберите её заново.')
      }
    }
    await checkBoard()
    const before = await readCode()
    if (before) {
      const answer = await messageBox(event, {
        type: 'question', title: 'Заменить программу на плате?',
        message: `Заменить code.py на ${board.name}?`, detail: root,
        buttons: ['Отмена', 'Заменить'], defaultId: 0, cancelId: 0, noLink: true
      })
      if (answer.response !== 1) return null
    }
    await checkBoard()
    await writeProgram(file, text, async () => {
      await checkBoard()
      const actual = await readCode()
      if (before ? !actual?.equals(before) : actual !== null) throw new Error('Программа на плате изменилась. Повторите запись.')
    })
    const savedOpen = isOpenBoardProgram(current, file, identity)
    if (savedOpen && current) current = { ...current, text }
    return { board: board.name, path: file, savedOpen }
  }))

  ipcMain.handle('circuitpython:firmware', (_event, id: unknown) => action(async () => {
    const board = PICO_BOARDS.find((item) => item.id === id)
    if (!board) throw new Error('Выберите модель Raspberry Pi Pico.')
    await shell.openExternal(`https://circuitpython.org/board/${board.id}/`)
    return true
  }))

  ipcMain.handle('circuitpython:discard', (event) => action(async () => {
    const result = await messageBox(event, {
      type: 'warning', title: 'Несохранённая программа CircuitPython',
      message: 'В программе есть несохранённые изменения.',
      buttons: ['Продолжить редактирование', 'Отбросить изменения'], defaultId: 0, cancelId: 0, noLink: true
    })
    return result.response === 1
  }))
}
