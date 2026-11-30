// Старые копии сетевых библиотек (AsyncTCP 1.x от me-no-dev/dvarrel, ESPAsyncTCP 1.x и т. п.) перехватывают
// #include у актуальных версий ESP32Async: arduino-cli отдаёт приоритет библиотеке, чья папка совпадает
// с именем заголовка («AsyncTCP» для AsyncTCP.h), а актуальная лежит в «Async_TCP».
// Итог — ESP Async WebServer 3.x собирается со старым транспортом и падает с
// «passing 'const AsyncServer' as 'this' argument discards qualifiers».
// Здесь находим такие пары; при сборке актуальная версия передаётся через --library (у неё высший приоритет).
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { compareLibraryVersions, type DependencyRequest } from './dependencies'
import { parseProperties } from '../libsource/props'

/** Заголовок → библиотека, которую IDE ставит сама (пакет встроенных библиотек). */
export const PREFERRED_PROVIDERS: Readonly<Record<string, string>> = {
  'AsyncTCP.h': 'Async TCP',
  'ESPAsyncTCP.h': 'ESP Async TCP',
  'ESPAsyncWebServer.h': 'ESP Async WebServer',
  'RPAsyncTCP.h': 'RPAsyncTCP'
}

export interface InstalledProvider { name: string; version: string; dir: string }
export interface ShadowedLibrary {
  header: string
  /** Актуальная библиотека, которую нужно использовать. */
  preferred: InstalledProvider
  /** Другие установленные библиотеки с тем же заголовком (обычно старые несовместимые версии). */
  others: InstalledProvider[]
}
export interface ShadowedLibrariesInfo { conflicts: ShadowedLibrary[]; duplicateNames: string[] }

const isFile = async (p: string): Promise<boolean> => !!(await stat(p).catch(() => null))?.isFile()

async function libraryFolders(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  const folders: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (entry.isDirectory() || (entry.isSymbolicLink() && (await stat(join(root, entry.name)).catch(() => null))?.isDirectory())) folders.push(entry.name)
  }
  return folders
}

async function libraryProps(dir: string): Promise<Record<string, string>> {
  return parseProperties(await readFile(join(dir, 'library.properties'), 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return ''
    throw e
  }))
}

/** Arduino CLI удаляет по имени. Для нескольких папок с таким именем выбор небезопасен. */
export async function duplicateLibraryNames(root: string): Promise<string[]> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const folder of await libraryFolders(root)) {
    const p = await libraryProps(join(root, folder))
    const name = (p['name'] || folder).toLowerCase()
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return [...duplicates]
}

/** Проверяем папку из карточки до операции CLI, которая принимает только имя. */
export async function matchesLibraryCopy(root: string, name: string, selected: string): Promise<boolean> {
  const matches: string[] = []
  for (const folder of await libraryFolders(root)) {
    const dir = join(root, folder)
    const props = await libraryProps(dir)
    if ((props['name'] || folder).toLowerCase() === name.toLowerCase()) matches.push(dir)
  }
  if (matches.length !== 1 || !(await lstat(matches[0])).isDirectory()) return false
  const canon = await realpath(matches[0])
  const expected = await realpath(resolve(selected)).catch(() => null)
  return expected === canon
}

interface Selection { arch?: string; declared?: DependencyRequest[] }
type Candidate = InstalledProvider & { architectures: string }

function chooseProvider(list: Candidate[], preferredName: string, { arch, declared = [] }: Selection): Candidate | undefined {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
  const requests = declared.filter((d) => same(d.name, preferredName) || list.some((l) => same(d.name, l.name)))
  if (new Set(requests.map((d) => `${d.name.toLowerCase()}@${d.version ?? ''}`)).size > 1) return undefined
  const request = requests[0]
  return list
    .filter((l) => same(l.name, request?.name ?? preferredName) && (!request?.version || request.version === l.version)
      && (!arch || archMatches(l.architectures, arch)))
    .sort((a, b) => compareLibraryVersions(b.version, a.version) || a.dir.localeCompare(b.dir, 'en'))[0]
}

/** Пары «актуальная + конкурирующие» среди пользовательских библиотек (папка libraries каталога Arduino). */
export async function findShadowedLibraries(userLibrariesDir: string, selection: Selection = {}): Promise<ShadowedLibrary[]> {
  const headers = Object.keys(PREFERRED_PROVIDERS)
  const providers = new Map<string, Candidate[]>(headers.map((h) => [h, []]))
  for (const folder of (await libraryFolders(userLibrariesDir)).slice(0, 2000)) {
    const dir = join(userLibrariesDir, folder)
    const p = await libraryProps(dir)
    for (const h of headers) {
      if (!(await isFile(join(dir, 'src', h))) && !(await isFile(join(dir, h)))) continue
      providers.get(h)!.push({ name: p['name'] || folder, version: p['version'] || '', dir, architectures: p['architectures'] ?? '*' })
    }
  }
  const out: ShadowedLibrary[] = []
  for (const h of headers) {
    const list = providers.get(h)!
    const preferred = chooseProvider(list, PREFERRED_PROVIDERS[h], selection)
    const others = list.filter((l) => l !== preferred)
    if (preferred && others.length) {
      const dto = ({ name, version, dir }: Candidate): InstalledProvider => ({ name, version, dir })
      out.push({ header: h, preferred: dto(preferred), others: others.map(dto) })
    }
  }
  return out
}

/** Аргументы arduino-cli compile, которые закрепляют актуальные версии при конфликте. */
export function pinArgs(shadowed: ShadowedLibrary[]): string[] {
  return shadowed.flatMap((s) => ['--library', s.preferred.dir])
}

/** Строка для журнала сборки: что перекрыто и какой версией. */
export function shadowNote(shadowed: ShadowedLibrary[]): string {
  return shadowed.map((s) => `${s.header}: выбрана ${s.preferred.name} ${s.preferred.version}. Другие копии: ${s.others.map((o) => `${o.name}${o.version ? ' ' + o.version : ''}`).join(', ')}`).join('\n')
}

/** Заголовки, которые дают несколько библиотек под разные архитектуры (Servo.h: Servo для AVR, ServoESP32 для ESP32). */
export const ARCH_HEADERS: readonly string[] = ['Servo.h']

/** Подходит ли библиотека для архитектуры платы (поле architectures в library.properties). */
export function archMatches(architectures: string, arch: string): boolean {
  const list = architectures.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  return !list.length || list.includes('*') || list.includes(arch.toLowerCase())
}

/**
 * Библиотека под другую архитектуру перехватывает заголовок у подходящей (на Uno ServoESP32 вместо Servo).
 * Ищем в папках библиотек (пользовательской и встроенной Arduino15/libraries) и закрепляем подходящую.
 */
export async function findArchShadowed(libraryDirs: string[], arch: string, headers: readonly string[] = ARCH_HEADERS, declared: DependencyRequest[] = []): Promise<ShadowedLibrary[]> {
  const found = new Map<string, Candidate[]>(headers.map((h) => [h, []]))
  for (const root of libraryDirs) {
    let dirs: string[] = []
    try {
      dirs = await libraryFolders(root)
    } catch {
      continue
    }
    for (const folder of dirs.slice(0, 2000)) {
      const dir = join(root, folder)
      for (const h of headers) {
        if (!(await isFile(join(dir, 'src', h))) && !(await isFile(join(dir, h)))) continue
        const p = await libraryProps(dir)
        found.get(h)!.push({ name: p['name'] || folder, version: p['version'] || '', dir, architectures: p['architectures'] ?? '*' })
      }
    }
  }
  const out: ShadowedLibrary[] = []
  for (const h of headers) {
    const list = found.get(h)!
    const base = h.replace(/\.h$/i, '')
    // подходящая: сначала с именем как у заголовка («Servo»), потом любая совместимая
    const good = list.filter((l) => archMatches(l.architectures, arch))
    const requested = declared.some((d) => d.name.toLowerCase() === base.toLowerCase()
      || list.some((l) => l.name.toLowerCase() === d.name.toLowerCase()))
    const preferred = chooseProvider(list, base, { arch, declared })
      ?? (requested ? undefined : good.sort((a, b) => compareLibraryVersions(b.version, a.version) || a.dir.localeCompare(b.dir, 'en'))[0])
    const others = list.filter((l) => l !== preferred && (
      !archMatches(l.architectures, arch) || l.name.toLowerCase() === preferred?.name.toLowerCase()
    ))
    if (preferred && others.length) out.push({ header: h, preferred: { name: preferred.name, version: preferred.version, dir: preferred.dir }, others: others.map(({ name, version, dir }) => ({ name, version, dir })) })
  }
  return out
}
