import { readPrefix } from '../files/safe-file'
// Сканирование диска: примеры ядер, встроенных и установленных библиотек. Результат кэшируется, объём ограничен.
import { lstat, readdir, realpath } from 'fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'os'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import { isInside } from '../files/paths'
import { identifyRoot, verifyRoot } from '../files/safe-file'
import type { RootIdentity } from '../files/safe-file'
import { findCli } from '../cli/binary'
import { arduinoDirectories } from '../cli/config-dirs'
import { compareVersions } from '../boardsources/core'
import { parseProperties } from '../libsource/props'
import { exampleLabel, parseArchitectures, pickMainIno } from './core'

export interface ExampleItem { id: string; name: string }
export interface ExampleLib {
  id: string
  name: string
  /** core — библиотека ядра платы, builtin — встроенная в arduino-cli, user — установленная пользователем */
  origin: 'core' | 'builtin' | 'user'
  /** Для библиотек ядра: vendor:arch */
  core?: string
  architectures: string[]
  version?: string
  examples: ExampleItem[]
}
export interface ExamplesList { libs: ExampleLib[]; scannedAt: number; truncated: boolean }
export interface ExamplePreview { name: string; files: { name: string; content: string; cut: boolean }[] }

const MAX_LIBS = 600
const MAX_EXAMPLES = 6000
const MAX_PER_LIB = 300
const MAX_DEPTH = 3
const CACHE_MS = 30_000
const PREVIEW_CUT = 120_000

/** id → папка примера. Хранится только в main: renderer получает лишь идентификаторы. */
type RegisteredExample = { dir: string; identity: RootIdentity }
let registry = new Map<string, RegisteredExample>()
const previews = new Map<number, { id: string; example: RegisteredExample }>()
let cache: ExamplesList | null = null
let scanning: Promise<ExamplesList> | null = null

export async function exampleDir(id: unknown, owner?: number): Promise<string | null> {
  if (typeof id !== 'string') return null
  const preview = owner === undefined ? undefined : previews.get(owner)
  const example = preview?.id === id ? preview.example : registry.get(id)
  if (!example) return null
  try {
    verifyRoot(example.dir, example.identity)
    const entries = await readdir(example.identity.path, { withFileTypes: true })
    return entries.some((e) => e.isFile() && /\.ino$/i.test(e.name)) ? example.identity.path : null
  } catch { return null }
}

export function retainPreview(owner: number, id: string, dir: string): void {
  const example = registry.get(id) ?? previews.get(owner)?.example
  if (example?.identity.path === dir) previews.set(owner, { id, example })
}

export function releasePreview(owner: number, id?: string): void {
  if (id === undefined || previews.get(owner)?.id === id) previews.delete(owner)
}

const pathId = (p: string): string => {
  const path = resolve(p)
  return createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
}

async function isDir(p: string): Promise<boolean> {
  const s = await lstat(p).catch(() => null)
  return !!s?.isDirectory()
}

async function subdirs(p: string): Promise<string[]> {
  try {
    return (await readdir(p, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  } catch {
    return []
  }
}

/** Папки с .ino внутри examples (до трёх уровней вложенности). */
async function findExamples(dir: string, rel: string, depth: number, out: { rel: string; abs: string }[]): Promise<void> {
  if (out.length >= MAX_PER_LIB) return
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
  if (rel && entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith('.ino'))) { out.push({ rel, abs: dir }); return }
  if (depth >= MAX_DEPTH) return
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.')) continue
    await findExamples(join(dir, e.name), rel ? rel + '/' + e.name : e.name, depth + 1, out)
  }
}

async function cliDirs(): Promise<{ data: string; user: string }> {
  let data =
    process.platform === 'win32' ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'Arduino15')
      : process.platform === 'darwin' ? join(homedir(), 'Library', 'Arduino15')
        : join(homedir(), '.arduino15')
  let user = join(homedir(), 'Documents', 'Arduino')
  const f = findCli()
  if (f) {
    try {
      const dirs = await arduinoDirectories(f.path)
      data = dirs.data ?? data
      user = dirs.user ?? user
    } catch { /* остаются каталоги по умолчанию */ }
  }
  return { data, user }
}

export async function scanExamples(force = false): Promise<ExamplesList> {
  if (scanning) return scanning
  if (!force && cache && Date.now() - cache.scannedAt < CACHE_MS) return cache
  scanning = scan()
  try { return await scanning } finally { scanning = null }
}

async function scan(): Promise<ExamplesList> {
  const reg = new Map<string, RegisteredExample>()
  let n = 0
  let truncated = false
  const libs: ExampleLib[] = []
  const dirs = await cliDirs()

  const addLib = async (libDir: string, origin: ExampleLib['origin'], core?: string): Promise<void> => {
    if (libs.length >= MAX_LIBS || n >= MAX_EXAMPLES) { truncated = true; return }
    const exDir = join(libDir, 'examples')
    if (!(await isDir(exDir))) return
    const parent = await realpath(dirname(libDir)).catch(() => null)
    const canonicalLib = await realpath(libDir).catch(() => null)
    if (!parent || canonicalLib !== join(parent, basename(libDir)) ||
        await realpath(exDir).catch(() => null) !== join(canonicalLib, 'examples')) return
    const found: { rel: string; abs: string }[] = []
    await findExamples(exDir, '', 0, found)
    if (!found.length) return
    let props: Record<string, string> = {}
    try {
      const limit = 64 * 1024
      const data = await readPrefix(join(libDir, 'library.properties'), limit + 1)
      if (data && data.length <= limit) props = parseProperties(data.toString('utf8'))
    } catch { /* у библиотек ядра файла может не быть */ }
    const archs = core ? [core.split(':')[1]] : parseArchitectures(props['architectures'])
    const examples: ExampleItem[] = []
    for (const f of found) {
      if (n >= MAX_EXAMPLES) { truncated = true; break }
      const id = pathId(f.abs)
      const identity = await identifyRoot(f.abs).catch(() => null)
      if (!identity || identity.path !== join(canonicalLib, 'examples', f.rel)) continue
      n++
      reg.set(id, { dir: f.abs, identity })
      examples.push({ id, name: exampleLabel(f.rel) })
    }
    if (!examples.length) return
    libs.push({
      id: `${origin}:${core ?? ''}:${basename(libDir)}`,
      name: props['name'] || basename(libDir).replace(/_/g, ' '),
      origin, core, architectures: archs, version: props['version'], examples
    })
  }

  const userLibs = join(dirs.user, 'libraries')
  for (const d of await subdirs(userLibs)) await addLib(join(userLibs, d), 'user')
  const builtin = join(dirs.data, 'libraries')
  for (const d of await subdirs(builtin)) await addLib(join(builtin, d), 'builtin')
  // библиотеки установленных ядер: берётся последняя версия
  const pk = join(dirs.data, 'packages')
  for (const vendor of await subdirs(pk)) {
    const hw = join(pk, vendor, 'hardware')
    for (const arch of await subdirs(hw)) {
      const vers = (await subdirs(join(hw, arch))).sort(compareVersions)
      const last = vers[vers.length - 1]
      if (!last) continue
      const lib = join(hw, arch, last, 'libraries')
      for (const d of await subdirs(lib)) await addLib(join(lib, d), 'core', `${vendor}:${arch}`)
    }
  }
  libs.sort((a, b) => a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' }))
  registry = reg
  cache = { libs, scannedAt: Date.now(), truncated }
  return cache
}

/** Файлы примера для предпросмотра: главный .ino первым; только текст, с лимитами. */
export async function previewExample(dir: string): Promise<ExamplePreview> {
  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && /\.(ino|h|hpp|c|cpp|txt|md|json|html|css|js)$/i.test(e.name))
    .map((e) => e.name)
  const main = pickMainIno(basename(dir), entries.filter((n) => /\.ino$/i.test(n)))
  const order = [...(main ? [main] : []), ...entries.filter((n) => n !== main).sort()].slice(0, 12)
  const files: ExamplePreview['files'] = []
  for (const name of order) {
    const path = join(dir, name)
    const buf = await readPrefix(path, PREVIEW_CUT + 1)
    if (!buf) continue
    if (buf.subarray(0, 4000).includes(0)) continue
    files.push({ name, content: buf.subarray(0, PREVIEW_CUT).toString('utf8').replace(/^﻿/, ''), cut: buf.length > PREVIEW_CUT })
  }
  return { name: basename(dir), files }
}

/** id примера по пути к его .ino (из справочника библиотек проекта). Только для папок библиотек Arduino. */
export async function exampleIdForPath(p: unknown): Promise<string | null> {
  if (typeof p !== 'string' || !p.toLowerCase().endsWith('.ino')) return null
  const dir = dirname(resolve(p))
  await scanExamples()
  const id = pathId(dir)
  if (!(await lstat(resolve(p)).catch(() => null))?.isFile()) return null
  if (await exampleDir(id)) return id
  const dirs = await cliDirs()
  const roots = [join(dirs.user, 'libraries'), join(homedir(), 'Documents', 'Arduino', 'libraries'), join(dirs.data, 'libraries')]
  const data = resolve(dirs.data)
  if (isInside(data, dir)) {
    const parts = relative(data, dir).split(sep)
    if (parts[0] === 'packages' && parts[2] === 'hardware' && parts[5] === 'libraries') roots.push(join(data, ...parts.slice(0, 6)))
  }
  for (const root of roots) {
    if (!isInside(root, dir)) continue
    const parts = relative(root, dir).split(sep)
    if (parts.length < 3 || parts[1] !== 'examples' || parts.some((part) => part.startsWith('.'))) continue
    const base = await realpath(root).catch(() => null)
    const identity = await identifyRoot(dir).catch(() => null)
    if (!base || !identity || identity.path !== join(base, ...parts)) continue
    const ino = await realpath(p).catch(() => null)
    if (ino !== join(identity.path, basename(p))) continue
    registry.set(id, { dir, identity })
    return id
  }
  return null
}
