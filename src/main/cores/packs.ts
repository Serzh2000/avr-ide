// Работа с пакетами ядер на диске (без electron): поиск, проверка файлов, копирование, установка через arduino-cli.
import { createHash, randomUUID } from 'crypto'
import { constants, createReadStream } from 'fs'
import { pipeline } from 'stream/promises'
import { Transform, Writable } from 'node:stream'
import { createGunzip } from 'zlib'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, statfs } from 'fs/promises'
import { basename, dirname, join, parse, resolve } from 'path'
import { compareVersions } from '../boardsources/core'
import { checkedPath, missing, moveNoReplace, readPrefix, withFileLock, writeLocked } from '../files/safe-file'
import { indexFileName, indexSatisfies, MAX_LIBRARY_INDEX_BYTES, OFFICIAL_INDEX_URL, parseManifest, planInstall, resolveInside } from './core'
import type { InstallPlan, PackManifest } from './core'
import { verifyIndexSignature } from '../../shared/arduino-index-signature.mjs'

export type Origin = 'bundled' | 'external'

export interface FoundPack {
  /** Непрозрачный ключ для renderer (путь наружу не отдаётся для выбора) */
  key: string
  origin: Origin
  dir: string
  manifest: PackManifest | null
  error?: string
  /** .zip-архив пакета: IDE читает только папки */
  archive?: string
}

export interface Root { dir: string; origin: Origin }

const PACK_DIR_RE = /^AVR-IDE-core-/i
const MAX_PACKAGE_INDEX_BYTES = 60 * 1024 * 1024
const MAX_SIGNATURE_BYTES = 64 * 1024
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const isDir = async (p: string): Promise<boolean> => (await lstat(p).catch(() => null))?.isDirectory() ?? false

async function readPack(dir: string, origin: Origin): Promise<FoundPack | null> {
  const mp = join(dir, 'manifest.json')
  const st = await lstat(mp).catch(() => null)
  if (!st?.isFile()) return null
  try {
    if (st.size > 1024 * 1024) throw new Error('Пакет ядра повреждён: manifest.json слишком большой')
    const manifest = parseManifest(await readFile(mp, 'utf8'))
    // Быстрая проверка наличия файлов (хеши — перед установкой)
    for (const f of manifest.files) {
      const s = await lstat(resolveInside(dir, f.path)).catch(() => null)
      if (!s?.isFile()) throw new Error(`Пакет неполный: нет файла ${f.path}`)
      if (s.size !== f.size) throw new Error(`Пакет повреждён: размер ${f.path} не совпадает (${s.size} вместо ${f.size})`)
    }
    return { key: '', origin, dir, manifest }
  } catch (e) {
    return { key: '', origin, dir, manifest: null, error: (e as Error).message }
  }
}

/** Ищет пакеты в корнях. Встроенные: все подпапки с manifest.json; внешние: папки AVR-IDE-core-* (и на уровень глубже), .zip. */
export async function scanRoots(roots: Root[]): Promise<FoundPack[]> {
  const out: FoundPack[] = []
  const seen = new Set<string>()
  const add = (p: FoundPack | null): void => {
    if (!p) return
    const k = resolve(p.dir).toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(p)
  }
  for (const r of roots) {
    if (!(await isDir(r.dir))) continue
    if (r.origin === 'external' && PACK_DIR_RE.test(basename(r.dir))) add(await readPack(r.dir, r.origin))
    // в «Загрузках» бывают тысячи файлов: сначала отбираем по имени, потом ограничиваем число
    const names = (await readdir(r.dir).catch(() => [] as string[])).filter((n) => r.origin === 'bundled' || PACK_DIR_RE.test(n))
    for (const n of names.slice(0, 100)) {
      const p = join(r.dir, n)
      if (/\.zip$/i.test(n) && r.origin === 'external') {
        const s = await lstat(p).catch(() => null)
        if (s?.isFile()) out.push({ key: '', origin: 'external', dir: p, manifest: null, archive: p })
        continue
      }
      if (!(await isDir(p))) continue
      const pack = await readPack(p, r.origin)
      if (pack) { add(pack); continue }
      // распаковка zip иногда даёт вложенную папку с тем же именем
      if (r.origin === 'external') for (const sub of (await readdir(p).catch(() => [] as string[])).slice(0, 20)) if (PACK_DIR_RE.test(sub)) add(await readPack(join(p, sub), r.origin))
    }
  }
  // Встроенные комплекты идут первыми. Внешние выбираются отдельно.
  const good = out.filter((p) => p.manifest)
  good.sort((a, b) => Number(a.origin === 'external') - Number(b.origin === 'external') || compareVersions(b.manifest!.version, a.manifest!.version))
  const result: FoundPack[] = []
  for (const p of good) {
    p.key = `${p.origin === 'bundled' ? 'b' : 'e'}:${p.manifest!.id}:${p.manifest!.version}:${createHash('sha1').update(resolve(p.dir).toLowerCase()).update(JSON.stringify(p.manifest)).digest('hex').slice(0, 10)}`
    result.push(p)
  }
  for (const p of out.filter((x) => !x.manifest)) {
    p.key = `x:${createHash('sha1').update(resolve(p.dir).toLowerCase()).digest('hex').slice(0, 10)}`
    result.push(p)
  }
  return result
}

// ---------- Проверка файлов ----------

export function hashFile(path: string, onBytes?: (n: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash('sha256')
    const s = createReadStream(path, { highWaterMark: 1 << 20 })
    s.on('data', (d) => {
      h.update(d)
      onBytes?.(d.length)
      if (signal?.aborted) s.destroy(new Error('cancelled'))
    })
    s.on('end', () => res(h.digest('hex')))
    s.on('error', rej)
  })
}

export interface Progress { label: string; pct: number | null }

export interface VerifyItem { rel: string; size: number; sha256: string }

/** Файлы пакета, которые нужны для этой установки (по плану). */
export function itemsOf(m: PackManifest, plan: InstallPlan): VerifyItem[] {
  return [
    ...plan.copyIndexes.flatMap((x) => [{ rel: x.file, size: x.size, sha256: x.sha256 }, ...(x.sig ? [{ rel: x.sig.file, size: x.sig.size, sha256: x.sig.sha256 }] : [])]),
    ...(plan.copyLibraryIndex && m.libraryIndex ? [{ rel: m.libraryIndex.file, size: m.libraryIndex.size, sha256: m.libraryIndex.sha256 }, { rel: m.libraryIndex.sig.file, size: m.libraryIndex.sig.size, sha256: m.libraryIndex.sig.sha256 }] : []),
    ...plan.copyFiles.map((f) => ({ rel: f.path, size: f.size, sha256: f.sha256 }))
  ]
}

/** Проверка файлов пакета: размеры и SHA-256. Бросает Error с понятным текстом. */
export async function verifyItems(dir: string, items: VerifyItem[], onProgress: (p: Progress) => void, signal?: AbortSignal): Promise<void> {
  const total = items.reduce((s, i) => s + i.size, 0)
  let done = 0
  let last = 0
  for (const it of items) {
    if (signal?.aborted) throw new Error('Отменено.')
    const p = resolveInside(dir, it.rel)
    const st = await lstat(p).catch(() => null)
    if (!st?.isFile()) throw new Error(`Нет файла ${it.rel}. Пакет неполный — скопируйте его заново.`)
    if (st.size !== it.size) throw new Error(`Файл ${it.rel} повреждён (размер ${st.size}, должен быть ${it.size}). Скопируйте пакет заново.`)
    const h = await hashFile(p, (n) => {
      done += n
      if (Date.now() - last > 250) { last = Date.now(); onProgress({ label: 'Проверка пакета', pct: total ? (done / total) * 100 : null }) }
    }, signal).catch((e) => { throw new Error(signal?.aborted ? 'Отменено.' : `Не удалось прочитать ${it.rel}: ${(e as Error).message}`) })
    if (h !== it.sha256) throw new Error(`Файл ${it.rel} не прошёл проверку контрольной суммы — пакет повреждён или подменён. Скопируйте его заново.`)
  }
  onProgress({ label: 'Проверка пакета', pct: 100 })
}

// ---------- Место на диске ----------

export async function freeBytes(path: string): Promise<number> {
  let p = resolve(path)
  for (let i = 0; i < 12; i++) {
    try {
      const s = await statfs(p)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      const up = dirname(p)
      if (up === p) break
      p = up
    }
  }
  return Number.MAX_SAFE_INTEGER
}

export const sameVolume = (a: string, b: string): boolean => parse(resolve(a)).root.toLowerCase() === parse(resolve(b)).root.toLowerCase()

// ---------- Установка ----------

export interface CliEnv {
  data: string
  downloads: string
  urls: string[]
  /** Установленная версия ядра (если есть) */
  installed?: string
}

export interface InstallDeps {
  env: CliEnv
  log: (stream: 'stdout' | 'stderr' | 'info', text: string) => void
  progress: (p: Progress) => void
  signal: AbortSignal
  runCli: (args: string[]) => Promise<number | null>
  rollbackUrl: (url: string) => Promise<void>
}

export async function validLibraryIndex(data: string): Promise<boolean> {
  try {
    const path = await dataIndexPath(data, 'library_index.json')
    const signature = await dataIndexPath(data, 'library_index.json.sig')
    const [file, sig] = await Promise.all([lstat(path), lstat(signature)])
    if (!file.isFile() || file.size > MAX_LIBRARY_INDEX_BYTES || !sig.isFile() || sig.size > 64 * 1024) return false
    const [bytes, signed] = await Promise.all([readFile(path), readFile(signature)])
    verifyIndexSignature(bytes, signed)
    return Array.isArray(JSON.parse(bytes.toString('utf8')).libraries)
  } catch { return false }
}

/** Читает индексы из каталога данных (нет файла/не JSON → null). */
async function dataIndexPath(data: string, name: string): Promise<string> {
  const target = join(data, name)
  const dir = await checkedPath(data, data)
  const path = await checkedPath(data, target)
  if (path !== join(dir, name) || dirname(path) !== dir) throw new Error('Файл индекса перенаправлен ссылкой.')
  return path
}

async function readDataIndexes(data: string, m: PackManifest): Promise<Map<string, unknown | null>> {
  const map = new Map<string, unknown | null>()
  for (const ix of m.indexes) {
    const n = indexFileName(ix.url)
    try {
      const bytes = await dataBytes(data, n, MAX_PACKAGE_INDEX_BYTES)
      if (!bytes) { map.set(n, null); continue }
      if (ix.url === OFFICIAL_INDEX_URL) {
        const sig = await dataBytes(data, n + '.sig', MAX_SIGNATURE_BYTES)
        if (!sig) throw new Error('Нет подписи индекса.')
        verifyIndexSignature(bytes, sig)
      }
      map.set(n, JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')))
    } catch { map.set(n, null) }
  }
  return map
}

async function dataBytes(data: string, name: string, limit: number): Promise<Buffer | null> {
  if (!await lstat(data).catch((e) => { if (!missing(e)) throw e; return null })) return null
  const path = await dataIndexPath(data, name)
  const file = await lstat(path).catch((e) => { if (!missing(e)) throw e; return null })
  if (!file) return null
  if (!file.isFile() || file.size > limit) throw new Error(`Не удалось проверить файл ${name} в каталоге Arduino.`)
  const bytes = await readPrefix(path, file.size + 1)
  if (!bytes || bytes.length !== file.size) throw new Error(`Файл ${name} изменился.`)
  return bytes
}

async function packBytes(dir: string, entry: { file: string; size: number; sha256: string }, limit: number): Promise<Buffer> {
  if (entry.size > limit) throw new Error(`Файл ${entry.file} слишком большой.`)
  const path = await checkedPath(dir, resolveInside(dir, entry.file))
  const bytes = await readPrefix(path, entry.size + 1)
  if (!bytes || bytes.length !== entry.size || digest(bytes) !== entry.sha256) throw new Error(`Файл ${entry.file} изменился.`)
  return bytes
}

export async function unpackLibraryIndex(src: string, sha256: string, signal: AbortSignal, limit = MAX_LIBRARY_INDEX_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  const hash = createHash('sha256')
  const source = new Transform({ transform(chunk: Buffer, _encoding, cb) { hash.update(chunk); cb(null, chunk) } })
  const sink = new Writable({ write(chunk: Buffer, _encoding, cb) {
    size += chunk.length
    if (size > limit) { cb(new Error('Распакованный индекс библиотек слишком большой.')); return }
    chunks.push(chunk)
    cb()
  } })
  await pipeline(createReadStream(src), source, createGunzip(), sink, { signal })
  if (hash.digest('hex') !== sha256) throw new Error('Индекс библиотек изменился.')
  return Buffer.concat(chunks, size)
}

async function stagedFiles(downloads: string, m: PackManifest, signal?: AbortSignal): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  for (const f of m.files) {
    signal?.throwIfAborted()
    const n = f.path.slice('packages/'.length)
    const path = join(downloads, 'packages', n)
    const s = await lstat(path).catch(() => null)
    if (s?.isFile() && s.size === f.size) {
      const hash = await hashFile(path, undefined, signal).catch(() => null)
      if (hash === f.sha256) map.set(n, hash)
    }
  }
  signal?.throwIfAborted()
  return map
}

/** План установки по состоянию диска. */
export async function makePlan(m: PackManifest, env: CliEnv, signal?: AbortSignal): Promise<InstallPlan> {
  const [dataIndexes, staged, freeData, freeStaging, hasLib] = await Promise.all([
    readDataIndexes(env.data, m), stagedFiles(env.downloads, m, signal), freeBytes(env.data), freeBytes(env.downloads),
    validLibraryIndex(env.data)
  ])
  const installedTools = new Set<string>()
  for (const f of m.files) {
    if (f.kind !== 'tool') continue
    if ((await lstat(join(env.data, 'packages', f.packager, 'tools', f.name, f.version)).catch(() => null))?.isDirectory()) installedTools.add(`${f.packager}/${f.name}/${f.version}`)
  }
  return planInstall({ manifest: m, installed: env.installed, dataIndexes, staged, installedTools, hasLibraryIndex: hasLib, configuredUrls: env.urls, freeData, freeStaging, sameVolume: sameVolume(env.data, env.downloads) })
}

async function copyAtomic(src: string, dst: string, sha256: string, signal: AbortSignal): Promise<void> {
  await mkdir(dirname(dst), { recursive: true })
  const tmp = dst + '.' + randomUUID() + '.avride-tmp'
  try {
    await copyFile(src, tmp, constants.COPYFILE_EXCL)
    if (await hashFile(tmp, undefined, signal) !== sha256) throw new Error(`Файл ${basename(dst)} изменился.`)
    signal.throwIfAborted()
    await moveNoReplace(tmp, dst)
  } finally { await rm(tmp, { force: true }) }
}

/**
 * Установка ядра из пакета: проверка файлов → индексы в каталог данных → архивы в staging → `core install` без сети →
 * удаление скопированных архивов. Возвращает код завершения (0 — успех).
 */
export async function installFromPack(pack: FoundPack, deps: InstallDeps): Promise<number> {
  const m = pack.manifest!
  const { env, log, progress, signal } = deps
  const stop = (): boolean => signal.aborted
  log('info', `Пакет ядра: ${m.title} ${m.version} (${pack.origin === 'bundled' ? 'встроенный в IDE' : pack.dir})\n`)

  const plan = await makePlan(m, env, signal)
  log('info', plan.reason + '\n')
  if (plan.action === 'skip') return 0
  if (plan.action === 'blocked') { log('stderr', plan.reason + '\n'); return 1 }

  // 1. Проверка пакета целиком до любых изменений на диске пользователя
  log('info', 'Проверяю целостность файлов пакета (размеры и SHA-256)…\n')
  try { await verifyItems(pack.dir, itemsOf(m, plan), progress, signal) } catch (e) { log('stderr', (e as Error).message + '\n'); return stop() ? 130 : 1 }
  log('stdout', 'Файлы пакета целы.\n')
  if (stop()) return 130

  // 2. Индексы: копируем только если у пользователя нет подходящего (его собственные не затираем без нужды)
  const copiedStaging: Array<{ dst: string; backup: string | null; published: Awaited<ReturnType<typeof lstat>> | null }> = []
  const indexes: Array<{ dst: string; backup: string | null; published: Awaited<ReturnType<typeof lstat>> | null }> = []
  let urlAttempted: string | null = null
  let installed = false
  const argumentsForIndex: { name: string; next: Buffer; previous: Buffer | null; limit: number }[] = []
  const planIndex = async (name: string, next: Buffer, signature: Buffer | null, official: boolean, limit: number, url?: string): Promise<void> => {
    const previous = await dataBytes(env.data, name, limit)
    const previousSig = await dataBytes(env.data, name + '.sig', MAX_SIGNATURE_BYTES)
    const receiptName = name + '.avride-index-source'
    const receipt = url && !official ? await dataBytes(env.data, receiptName, 4096) : null
    const receiptFor = (bytes: Buffer, sig: Buffer | null): string => JSON.stringify([url, digest(bytes), sig ? digest(sig) : null])
    if (previous || previousSig) {
      try {
        if (official && previous && previousSig) verifyIndexSignature(previous, previousSig)
        else if (official || !previous || !receipt || receipt.toString('utf8') !== receiptFor(previous, previousSig) || (previousSig && !signature)) throw new Error()
      } catch { throw new Error(`В каталоге Arduino уже есть ${name} или его подпись. Не удалось подтвердить источник файла.`) }
    }
    argumentsForIndex.push({ name, next, previous, limit })
    if (signature) argumentsForIndex.push({ name: name + '.sig', next: signature, previous: previousSig, limit: MAX_SIGNATURE_BYTES })
    if (url && !official) argumentsForIndex.push({ name: receiptName, next: Buffer.from(receiptFor(next, signature)), previous: receipt, limit: 4096 })
  }
  try {
    for (const ix of m.indexes) {
      const n = indexFileName(ix.url)
      const official = ix.url === OFFICIAL_INDEX_URL
      const copy = plan.copyIndexes.includes(ix)
      if (!official && !copy) continue
      const next = await packBytes(pack.dir, ix, MAX_PACKAGE_INDEX_BYTES)
      const sig = ix.sig ? await packBytes(pack.dir, ix.sig, MAX_SIGNATURE_BYTES) : null
      if (official) {
        if (!sig) throw new Error('В комплекте нет подписи официального индекса плат Arduino.')
        verifyIndexSignature(next, sig)
      }
      if (!indexSatisfies(JSON.parse(next.toString('utf8').replace(/^\uFEFF/, '')), m, ix.url)) throw new Error(`Индекс ${n} не описывает архивы комплекта.`)
      if (copy) await planIndex(n, next, sig, official, MAX_PACKAGE_INDEX_BYTES, ix.url)
    }
    if (m.libraryIndex) {
      const path = await checkedPath(pack.dir, resolveInside(pack.dir, m.libraryIndex.file))
      const next = await unpackLibraryIndex(path, m.libraryIndex.sha256, signal)
      const sig = await packBytes(pack.dir, m.libraryIndex.sig, MAX_SIGNATURE_BYTES)
      verifyIndexSignature(next, sig)
      if (plan.copyLibraryIndex) await planIndex('library_index.json', next, sig, true, MAX_LIBRARY_INDEX_BYTES)
    }
    signal.throwIfAborted()
    if (argumentsForIndex.length) await mkdir(env.data, { recursive: true })
    for (const { name, next, previous, limit } of argumentsForIndex) {
      const dst = await dataIndexPath(env.data, name)
      await withFileLock(dst, async (path) => {
        const check = async (): Promise<void> => {
          signal.throwIfAborted()
          const actual = await dataBytes(env.data, name, limit)
          if (previous ? !actual?.equals(previous) : actual !== null) throw new Error(`Индекс ${name} изменился. Повторите установку.`)
        }
        await check()
        const backup = previous ? dst + '.' + randomUUID() + '.avride-backup' : null
        try {
          if (backup) await copyFile(path, backup, constants.COPYFILE_EXCL)
          await writeLocked(path, next, check, previous === null)
          indexes.push({ dst, backup, published: await lstat(dst) })
        } catch (error) {
          if (backup) await rm(backup, { force: true })
          throw error
        }
      })
    }

    // 3. Архивы в staging (копии, пакет остаётся нетронутым)
    const total = plan.copyFiles.reduce((s, f) => s + f.size, 0)
    let done = 0
    let i = 0
    for (const f of plan.copyFiles) {
      if (stop()) return 130
      i++
      const dst = join(env.downloads, 'packages', f.path.slice('packages/'.length))
      progress({ label: `Копирование архивов ${i} из ${plan.copyFiles.length}`, pct: total ? (done / total) * 100 : null })
      await mkdir(dirname(dst), { recursive: true })
      const current = await lstat(dst).catch((e) => { if (!missing(e)) throw e; return null })
      if (current && !current.isFile()) throw new Error('Архив в кэше должен быть обычным файлом.')
      const backup = current ? dst + '.' + randomUUID() + '.avride-backup' : null
      if (backup) await moveNoReplace(dst, backup)
      const record = { dst, backup, published: null as Awaited<ReturnType<typeof lstat>> | null }
      copiedStaging.push(record)
      await copyAtomic(resolveInside(pack.dir, f.path), dst, f.sha256, signal)
      record.published = await lstat(dst)
      done += f.size
    }
    log('info', `Скопировано архивов: ${plan.copyFiles.length}. Запускаю установку (интернет не нужен).\n`)
    progress({ label: 'Установка ядра', pct: null })

    if (stop()) return 130
    if (plan.addUrl) {
      urlAttempted = plan.addUrl
      const code = await deps.runCli(['config', 'add', 'board_manager.additional_urls', plan.addUrl])
      if (code !== 0) return code ?? 1
    }
    if (stop()) return 130
    // 4. Обычная установка ядра: arduino-cli найдёт архивы в staging и проверит их контрольные суммы сам
    const code = await deps.runCli(plan.command)
    installed = code === 0
    return installed ? 0 : stop() ? 130 : code ?? 1
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    const msg = err.code === 'ENOSPC' ? 'Закончилось место на диске. Освободите место и повторите.'
      : err.code === 'EACCES' || err.code === 'EPERM' ? `Нет прав на запись: ${err.path ?? ''}. Закройте программы, которые используют эту папку, и повторите.`
        : err.message
    log('stderr', msg + '\n')
    return stop() ? 130 : 1
  } finally {
    if (!installed && urlAttempted) {
      await deps.rollbackUrl(urlAttempted).catch(() => log('stderr', 'Не удалось убрать добавленный адрес пакетов.\n'))
    }
    for (const { dst, backup, published } of indexes.reverse()) {
      try {
        if (installed) { if (backup) await rm(backup, { force: true }) }
        else {
          const current = await lstat(dst).catch(() => null)
          const changed = published
            ? !current || current.ino !== published.ino || current.mtimeMs !== published.mtimeMs || current.size !== published.size
            : current !== null
          if (changed) {
            throw new Error('Индекс изменён другой программой.')
          }
          if (backup) await rename(backup, dst)
          else await rm(dst, { force: true })
        }
      } catch { log('stderr', `Не удалось восстановить индекс ${basename(dst)}. ${backup ? 'Копия: ' + backup : ''}\n`) }
    }
    // 5. Копии в staging больше не нужны (занимали бы двойной объём); пакет остаётся на месте
    for (const { dst, backup, published } of copiedStaging.reverse()) {
      try {
        const actual = await lstat(dst).catch((e) => { if (!missing(e)) throw e; return null })
        if (actual && published && actual.dev === published.dev && actual.ino === published.ino &&
            actual.mtimeMs === published.mtimeMs && actual.size === published.size) await rm(dst)
        if (backup) await moveNoReplace(backup, dst)
      } catch {
        if (backup) log('stderr', `Не удалось вернуть архив ${basename(dst)}. Копия: ${backup}\n`)
      }
    }
    if (copiedStaging.length) log('info', `Временные копии архивов удалены (${copiedStaging.length}).\n`)
  }
}
