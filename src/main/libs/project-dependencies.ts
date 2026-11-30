import { lstat, readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultProfile, resolveTransitivePlan, dependencyArgument, declaredDependencies, directHeaders, LIBRARY_MANIFEST, resolveDependencyPlan } from './dependencies'
import type { DependencyLibrary, DependencyPlan, DependencyRequest } from './dependencies'
import { arduinoLibraryRoots, libraryAvailability } from './resolve'
import { readSketchYaml } from '../files/read-sketchyaml'
import { parseFqbn } from '../cli/fqbn'
import { isLibName } from '../cli/validate'
import { bundledLibraries } from './bundled'
import { PREFERRED_PROVIDERS } from './shadowing'

const CPP = /\.(?:ino|h|hpp|hh|hxx|c|cc|cpp|cxx)$/i
const HEADER = /\.h(?:pp|h|xx)?$/i
const MAX_FILE = 512_000
const MAX_PROJECT_BYTES = 3_000_000
const MAX_FILES = 128
const MAX_ENTRIES = 4000
// Заголовки, которые план добавляет сам (сервер для ESPUI и TCP-транспорт): их наличие тоже нужно проверить
const EXTRA_TRANSPORTS = ['ESPAsyncWebServer.h', 'AsyncTCP.h', 'ESPAsyncTCP.h', 'RPAsyncTCP.h']

let indexCache: { path: string; mtime: number; size: number; entries: DependencyLibrary[] } | undefined

async function libraryIndex(data: string): Promise<DependencyLibrary[] | null> {
  const path = join(data, 'library_index.json')
  const s = await stat(path).catch(() => null)
  if (!s?.isFile() || s.size > 128 * 1024 * 1024) return null
  if (indexCache?.path === path && indexCache.mtime === s.mtimeMs && indexCache.size === s.size) return indexCache.entries
  let source: unknown
  try { source = JSON.parse(await readFile(path, 'utf8')) } catch { return null }
  const list = (source as { libraries?: unknown })?.libraries
  if (!Array.isArray(list)) return null
  const entries: DependencyLibrary[] = list.flatMap((lib) => {
    if (!lib || !isLibName(lib.name) || lib.name.includes('@') || typeof lib.version !== 'string'
      || !isLibName(dependencyArgument({ name: lib.name, version: lib.version })) || !Array.isArray(lib.architectures)) return []
    return [{
      name: lib.name, version: lib.version,
      architectures: lib.architectures.filter((a: unknown): a is string => typeof a === 'string'),
      providesIncludes: Array.isArray(lib.providesIncludes) ? lib.providesIncludes.filter((h: unknown): h is string => typeof h === 'string') : undefined,
      depends: Array.isArray(lib.dependencies) ? lib.dependencies.flatMap((dep: { name?: unknown; version?: unknown } | null) =>
        dep && typeof dep.name === 'string' ? [dep.name + (typeof dep.version === 'string' && dep.version ? ` (${dep.version})` : '')] : []) : undefined
    }]
  })
  indexCache = { path, mtime: s.mtimeMs, size: s.size, entries }
  return entries
}

async function scanProject(root: string): Promise<{ headers: string[]; local: Set<string> }> {
  const headers = new Set<string>()
  const local = new Set<string>()
  let files = 0
  let visited = 0
  let remaining = MAX_PROJECT_BYTES
  async function scan(dir: string, depth: number): Promise<void> {
    if (depth > 8 || files >= MAX_FILES) return
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (files >= MAX_FILES || ++visited > MAX_ENTRIES) break
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory() && ((depth === 0 && entry.name === 'src') || depth > 0)) { await scan(path, depth + 1); continue }
      if (!entry.isFile() || !CPP.test(entry.name)) continue
      if (HEADER.test(entry.name)) local.add(entry.name.toLowerCase())
      const info = await stat(path).catch(() => null)
      if (!info?.isFile() || info.size > MAX_FILE || info.size > remaining) continue
      files++
      remaining -= info.size
      for (const header of directHeaders(await readFile(path, 'utf8'))) headers.add(header)
    }
  }
  await scan(root, 0)
  return { headers: [...headers].filter((header) => !local.has(header.toLowerCase())).slice(0, 100), local }
}

async function readProjectFile(root: string, name: string, signal?: AbortSignal): Promise<string | null> {
  const path = join(root, name)
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e })
  if (!info) return null
  if (!info.isFile() || info.size > 128_000) throw new Error(`Не удалось безопасно прочитать ${name}.`)
  return readFile(path, { encoding: 'utf8', signal })
}

export async function readLibraryRequests(root: string, signal?: AbortSignal) {
  const manifest = await readProjectFile(root, LIBRARY_MANIFEST, signal)
  return manifest === null ? [] : declaredDependencies(manifest)
}

export async function planProjectDependencies(root: string, fqbn: string, user: string, data: string, choice?: DependencyRequest): Promise<DependencyPlan> {
  const yaml = await readSketchYaml(root)
  const profile = yaml ? defaultProfile(yaml) : undefined
  if (profile) return { profile, install: [], choose: [], unknown: [], conflicts: [], needsIndex: false }
  const declared = await readLibraryRequests(root)
  if (choice) declared.push(choice)
  const { headers, local } = await scanProject(root)
  const arch = parseFqbn(fqbn)?.arch ?? ''
  if (!headers.length && !declared.length) {
    return { install: [], choose: [], unknown: [], conflicts: [], needsIndex: false }
  }
  const { availableHeaders, installed, providers, declaredLibraries, installedDependencies } = libraryAvailability(arduinoLibraryRoots(user, data), fqbn, [...headers, ...EXTRA_TRANSPORTS], declared)
  for (const h of EXTRA_TRANSPORTS) if (local.has(h.toLowerCase())) availableHeaders.add(h)
  // Заголовок от старой копии (AsyncTCP 1.x и т. п.) не считается найденным: ставим актуальную версию из пакета,
  // при сборке она закрепляется через --library (см. shadowing.ts)
  for (const [h, name] of Object.entries(PREFERRED_PROVIDERS)) {
    if (availableHeaders.has(h) && !local.has(h.toLowerCase()) && !installed.has(name.toLowerCase())) availableHeaders.delete(h)
  }
  const inputs = { headers, availableHeaders, installed, declared, arch }
  const preliminary = resolveDependencyPlan({ ...inputs, index: null })
  const pinnedNames = new Set(declaredLibraries.map((entry) => entry.name.toLowerCase()))
  const roots = headers.flatMap((header) => {
    if (local.has(header.toLowerCase())) return []
    const matches = [...(providers.get(header) ?? [])]
    const explicit = matches.filter((name) => pinnedNames.has(name))
    const preferred = PREFERRED_PROVIDERS[header]?.toLowerCase()
    return explicit.length ? explicit : preferred && matches.includes(preferred) ? [preferred] : matches
  })
  const hasDependencies = [...roots, ...declared.map((dep) => dep.name.toLowerCase())].some((name) => installedDependencies.get(name)?.length || /^(espui|esp async webserver)$/.test(name))
  const registry = preliminary.needsIndex || hasDependencies ? await libraryIndex(data) : null
  const bundled = (await bundledLibraries())?.libraries ?? []
  // Встроенная версия предпочтительнее: она ставится без сети. Реестр нужен, если манифест просит другую версию.
  const pinned = (name: string): boolean => declared.some((d) => d.version && d.name.toLowerCase() === name.toLowerCase() &&
    !bundled.some((b) => b.name.toLowerCase() === name.toLowerCase() && b.version === d.version))
  const own = new Set(bundled.filter((b) => !pinned(b.name)).map((b) => b.name.toLowerCase()))
  const merged = [...(registry ?? []).filter((l) => !own.has(l.name.toLowerCase())),
    ...bundled.map(({ name, version, architectures, providesIncludes }) => ({ name, version, architectures, providesIncludes }))]
  const plan = preliminary.needsIndex ? resolveDependencyPlan({ ...inputs, index: merged, partial: !registry }) : preliminary
  const metadata = new Map((registry ?? []).map((lib) => [lib.name.toLowerCase() + '@' + lib.version, lib]))
  for (const lib of bundled) {
    const key = lib.name.toLowerCase() + '@' + lib.version
    metadata.set(key, { ...lib, depends: [...new Set([...(metadata.get(key)?.depends ?? []), ...lib.depends])] })
  }
  resolveTransitivePlan(plan, installed, installedDependencies, roots, declared, [...metadata.values()], bundled, arch, !!registry)
  return plan
}
