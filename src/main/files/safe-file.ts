import { hostname, networkInterfaces } from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { realpathSync, statSync } from 'node:fs'
import { constants } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep, parse } from 'node:path'
import { isInside } from './paths'

export const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Проверяем каждый компонент, включая оборванные ссылки. */
export interface RootIdentity { path: string; dev: bigint; ino: bigint }

export async function identifyRoot(root: string): Promise<RootIdentity> {
  const path = await realpath(root)
  const s = await stat(path, { bigint: true })
  if (!s.isDirectory()) throw new Error('Папка проекта не найдена.')
  return { path, dev: s.dev, ino: s.ino }
}

export function verifyRoot(root: string, identity: RootIdentity): void {
  try {
    const actual = realpathSync.native(root)
    const s = statSync(actual, { bigint: true })
    if (actual === identity.path && s.isDirectory() && s.dev === identity.dev && s.ino === identity.ino) return
  } catch { /* Папка стала недоступна. */ }
  throw new Error('Папка проекта изменилась. Откройте проект заново.')
}

export async function checkedPath(root: string, path: string, identity?: RootIdentity): Promise<string> {
  if (!isInside(root, path)) throw new Error('Путь вне папки проекта.')
  if (identity) verifyRoot(root, identity)
  const base = identity?.path ?? await realpath(root)
  const rel = relative(resolve(root), resolve(path))
  let current = base
  if (!rel) return base
  const parts = rel.split(sep)
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i])
    const item = await lstat(current).catch((e) => { if (!missing(e)) throw e; return null })
    if (!item) return join(current, ...parts.slice(i + 1))
    if (item.isSymbolicLink()) {
      current = await realpath(current).catch(() => { throw new Error('Не удалось открыть путь по символической ссылке.') })
      if (!isInside(base, current)) throw new Error('Ссылка ведёт за пределы папки проекта.')
    }
  }
  return current
}

export function decodeUtf8(buf: Buffer): string {
  if (!isUtf8(buf)) throw new Error('Файл сохранён в другой кодировке. Откройте его во внешнем редакторе и сохраните в UTF-8.')
  return buf.toString('utf8')
}


export const MAX_EDITOR_BYTES = 4 * 1024 * 1024

export function editorTextForSave(content: string, hasBom: boolean, limit = MAX_EDITOR_BYTES): string {
  const next = hasBom ? '\uFEFF' + content : content
  if (Buffer.byteLength(next) > limit) throw new Error(`Файл слишком большой для редактора (более ${limit / 1024 / 1024} МБ).`)
  return next
}

export async function readOptional(path: string): Promise<Buffer | null> {
  return readFile(path).catch((e) => { if (!missing(e)) throw e; return null })
}

export function lockMachineTag(): string {
  const macs = [...new Set(Object.values(networkInterfaces()).flatMap((list) => list ?? [])
    .filter((item) => !item.internal && item.mac !== '00:00:00:00:00:00').map((item) => item.mac))].sort()
  return createHash('sha256').update(JSON.stringify([hostname().toLowerCase(), macs])).digest('hex').slice(0, 24)
}

const machineTag = lockMachineTag()
const powerShell = (): string => join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const execFileAsync = promisify(execFile)
const driveTypes = new Map<string, Promise<boolean>>()

function isWindowsShare(path: string): Promise<boolean> {
  const root = parse(path).root
  if (!/^[a-z]:\\$/i.test(root)) return Promise.resolve(true)
  const key = root.toUpperCase()
  const cached = driveTypes.get(key)
  if (cached) return cached
  const result = execFileAsync(powerShell(), ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::WriteLine([IO.DriveInfo]::new($env:AVRIDE_DRIVE_ROOT).DriveType.ToString())'], {
    windowsHide: true, env: { ...process.env, AVRIDE_DRIVE_ROOT: root }, timeout: 30_000
  }).then(({ stdout }) => !/^(Fixed|Removable|Ram)$/i.test(stdout.trim()), () => true)
  driveTypes.set(key, result)
  return result
}

async function acquireWindowsLock(path: string): Promise<() => Promise<void>> {
  // Создание выполняет файловый сервер. При выходе процесса Windows закрывает дескриптор и удаляет замок.
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$lock = [IO.FileStream]::new($env:AVRIDE_SHARE_LOCK, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None, 4096, [IO.FileOptions]::DeleteOnClose)',
    'try { [Console]::WriteLine("locked"); [void][Console]::ReadLine() } finally { $lock.Dispose() }'
  ].join('; ')
  const child = spawn(powerShell(), ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, env: { ...process.env, AVRIDE_SHARE_LOCK: path }
  })
  child.stderr.resume()
  child.stdin.on('error', () => undefined)
  const done = new Promise<void>((resolve) => { child.once('close', () => resolve()) })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      let stdout = ''
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); if (stdout.includes('locked')) resolve() })
      child.once('error', reject)
      child.once('close', () => reject(busy()))
      timer = setTimeout(() => { child.kill(); reject(busy()) }, 30_000)
    })
  } finally { clearTimeout(timer) }
  return async () => { child.stdin.end(); await done }
}
const activeLocks = new Set<string>()
const busy = (): Error => Object.assign(new Error('Файл уже сохраняется. Повторите попытку.'), { code: 'AVRIDE_BUSY' })

export async function withFileLock<T>(path: string, run: (canonical: string) => Promise<T>): Promise<T> {
  const parent = await realpath(dirname(path))
  const name = basename(path)
  const key = process.platform === 'win32' || process.platform === 'darwin' ? name.toLowerCase() : name
  const prefix = '.avride-' + createHash('sha256').update(key).digest('hex').slice(0, 24) + '.lock-'
  const lockKey = join(parent, prefix)
  if (activeLocks.has(lockKey)) throw busy()
  activeLocks.add(lockKey)
  const stamp = Date.now()
  const markerName = prefix + machineTag + '-' + process.pid + '-' + stamp + '-' + randomUUID()
  const marker = join(parent, markerName)
  let release: (() => Promise<void>) | undefined
  let localMarker = false
  try {
    if (process.platform === 'win32' && await isWindowsShare(parent)) {
      release = await acquireWindowsLock(join(parent, prefix.replace('.lock-', '.shared.lock')))
      return await run(join(parent, name))
    }
    // У каждого владельца своё имя. Очистка старого замка не снимает новый.
    localMarker = true
    await writeFile(marker, JSON.stringify({ pid: process.pid, time: stamp }), { flag: 'wx', mode: 0o600 })
    for (const entry of await readdir(parent)) {
      if (!entry.startsWith(prefix) || entry === markerName) continue
      const match = /^(?:([a-f0-9]{24})-)?(\d+)-(\d+)-[a-f0-9-]{36}$/.exec(entry.slice(prefix.length))
      if (!match) continue
      const owner = Number(match[2])
      // Запись могла исчезнуть после перечисления.
      const other = join(parent, entry)
      if (!await lstat(other).catch((e) => { if (!missing(e)) throw e; return null })) continue
      // PID относится только к машине, которая создала маркер. Старые маркеры без машины сохраняем.
      if (match[1] !== machineTag || !Number.isSafeInteger(owner) || owner < 1 || owner > 0x7fffffff) throw busy()
      try { process.kill(owner, 0) } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') {
          await unlink(other).catch((err) => { if (!missing(err)) throw err })
          continue
        }
      }
      throw busy()
    }
    return await run(join(parent, name))
  } finally {
    if (localMarker) await unlink(marker).catch(() => undefined)
    try { await release?.() } finally { activeLocks.delete(lockKey) }
  }
}

async function windowsFileOperation(from: string, to: string, operation: 'move' | 'directory' | 'replace', previous?: Buffer): Promise<void> {
  const exe = powerShell()
  const backup = join(dirname(to), '.avride-conflict-' + randomUUID() + '.bak')
  const command = {
    move: '[IO.File]::Move($env:AVRIDE_FILE_FROM, $env:AVRIDE_FILE_TO)',
    directory: '[IO.Directory]::Move($env:AVRIDE_FILE_FROM, $env:AVRIDE_FILE_TO)',
    replace: [
      '$p = $env:AVRIDE_FILE_TO',
      'if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { exit 3 }',
      '$stream = [IO.File]::OpenRead($p)',
      'try { $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace("-", "") } finally { $stream.Dispose() }',
      'if ($hash -ne $env:AVRIDE_FILE_HASH) { exit 3 }',
      // File.Replace использует ReplaceFileW и сохраняет DACL исходного файла.
      '[IO.File]::Replace($env:AVRIDE_FILE_FROM, $p, $env:AVRIDE_FILE_BACKUP, $false)'
    ].join('; ')
  }[operation]
  try {
    await execFileAsync(exe, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; " + command], {
      windowsHide: true,
      env: { ...process.env, AVRIDE_FILE_FROM: from, AVRIDE_FILE_TO: to,
        AVRIDE_FILE_BACKUP: backup, AVRIDE_FILE_HASH: previous ? createHash('sha256').update(previous).digest('hex') : '' }
    })
  } catch (e) {
    if (operation === 'replace') {
      if (await lstat(backup).then((item) => item.isFile(), () => false)) {
        throw new Error('Не удалось завершить запись. Версия с диска сохранена в «' + basename(backup) + '».', { cause: e })
      }
      if ((e as { code?: unknown }).code === 3) throw new Error('Файл изменился на диске. Правки остались в редакторе.')
      throw new Error('Не удалось безопасно заменить файл. Проверьте права и закройте программы, которые его используют.', { cause: e })
    }
    if (await lstat(to).catch(() => null)) {
      throw Object.assign(new Error('Файл или папка с таким именем уже существует.'), { code: 'EEXIST' })
    }
    throw new Error('Не удалось переместить файл или папку.', { cause: e })
  }
  if (operation === 'replace') {
    const displaced = await readFile(backup).catch(() => null)
    if (!displaced || !previous?.equals(displaced)) {
      throw new Error('Файл изменился во время записи. Версия с диска сохранена в «' + basename(backup) + '».')
    }
    await unlink(backup).catch(() => undefined)
  }
}

export async function writeLocked(path: string, content: string | Buffer, check?: () => Promise<void>, exclusive = false): Promise<void> {
  await check?.()
  const original = await lstat(path).catch((e) => { if (!missing(e)) throw e; return null })
  if (original && exclusive) throw Object.assign(new Error('Файл уже существует.'), { code: 'EEXIST' })
  if (original && !original.isFile()) throw new Error('Для сохранения нужен обычный файл.')
  const windows = process.platform === 'win32'
  if (original && windows && original.nlink !== 1) throw new Error('У файла несколько жёстких ссылок. Сохраните его под другим именем.')
  const before = original && windows ? await readFile(path) : undefined
  const temp = join(dirname(path), '.avride-' + randomUUID() + '.tmp')
  const file = await open(temp, 'wx', original ? 0o600 : 0o666)
  try {
    try {
      await file.writeFile(content)
      if (original && process.platform === 'linux') {
        // GNU cp сохраняет POSIX ACL вместе с режимом. При ошибке исходный файл остаётся на месте.
        try { await execFileAsync('cp', ['--attributes-only', '--preserve=mode,ownership', '--', path, temp]) }
        catch (e) { throw new Error('Не удалось сохранить права доступа к файлу.', { cause: e }) }
      }
      if (original && !windows) await file.chmod(original.mode & 0o777)
      await file.sync()
    } finally { await file.close() }
    await check?.()
    if (windows) {
      if (original) {
        const current = await lstat(path)
        if (!current.isFile() || current.nlink !== 1 || current.ino !== original.ino || current.dev !== original.dev) {
          throw new Error('Файл или ссылка на него изменились. Правки остались в редакторе.')
        }
      }
      if (original) await windowsFileOperation(temp, path, 'replace', before)
      else await link(temp, path).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'EEXIST') throw err
        return windowsFileOperation(temp, path, 'move')
      })
    } else if (!original) {
      try { await link(temp, path) } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw e
        // На FAT создаём копию только при отсутствии цели.
        await copyFile(temp, path, constants.COPYFILE_EXCL)
      }
    } else await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}

export async function writeAtomic(path: string, content: string | Buffer, check?: () => Promise<void>, exclusive = false): Promise<void> {
  await withFileLock(path, (canonical) => writeLocked(canonical, content, check, exclusive))
}

/** Публикуем имя без замены чужого файла. */
export async function moveNoReplace(from: string, to: string, changeCase = false): Promise<void> {
  const source = await lstat(from, { bigint: true })
  const exists = (): Error => Object.assign(new Error('Файл или папка с таким именем уже существует.'), { code: 'EEXIST' })
  if (changeCase && from.toLowerCase() === to.toLowerCase()) {
    const target = await lstat(to, { bigint: true }).catch((e) => { if (!missing(e)) throw e; return null })
    if (target) {
      const entries = await readdir(dirname(to))
      if (target.dev !== source.dev || target.ino !== source.ino || entries.includes(basename(to))) throw exists()
    }
    if (process.platform === 'win32' && source.isFile()) {
      // Прямой File.Move может считать имена с разным регистром одним и тем же путём.
      const intermediate = join(dirname(from), '.avride-rename-' + randomUUID())
      await windowsFileOperation(from, intermediate, 'move')
      try {
        await windowsFileOperation(intermediate, to, 'move')
      } catch (error) {
        try { await windowsFileOperation(intermediate, from, 'move') } catch (rollback) {
          throw new Error('Не удалось вернуть исходное имя. Файл сохранён как «' + basename(intermediate) + '».', { cause: rollback })
        }
        throw error
      }
      return
    }
    if (target) {
      await rename(from, to)
      return
    }
  }
  if (process.platform === 'win32' && (source.isFile() || source.isDirectory())) {
    await windowsFileOperation(from, to, source.isDirectory() ? 'directory' : 'move')
    return
  }
  if (source.isDirectory()) {
    // На Unix резервируем имя. rename остановится, если в каталог уже положили файлы.
    await mkdir(to)
    const reservation = await lstat(to, { bigint: true })
    try {
      await rename(from, to)
    } catch (e) {
      const current = await lstat(to, { bigint: true }).catch(() => null)
      if (current?.dev === reservation.dev && current.ino === reservation.ino) await rmdir(to).catch(() => undefined)
      throw e
    }
    return
  }
  await link(from, to)
  // Перед удалением исходника проверяем, что обе записи указывают на тот же файл.
  const linked = await lstat(to, { bigint: true })
  const current = await lstat(from, { bigint: true })
  if (linked.dev !== source.dev || linked.ino !== source.ino || current.dev !== source.dev || current.ino !== source.ino) {
    throw new Error('Файл изменился во время переименования.')
  }
  await unlink(from)
}

/** Читаем только начало обычного файла, проверяя, что открыли именно его. */
export async function readPrefix(path: string, limit: number): Promise<Buffer | null> {
  const before = await lstat(path, { bigint: true }).catch((e) => { if (!missing(e)) throw e; return null })
  if (!before?.isFile()) return null
  const fd = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await fd.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return null
    const buffer = Buffer.alloc(limit)
    let size = 0
    while (size < limit) {
      const { bytesRead } = await fd.read(buffer, size, limit - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    return buffer.subarray(0, size)
  } finally { await fd.close() }
}
