// Старые копии сетевых библиотек (AsyncTCP 1.x от me-no-dev/dvarrel, ESPAsyncTCP 1.x и т. п.) перехватывают
// #include у актуальных версий ESP32Async: arduino-cli отдаёт приоритет библиотеке, чья папка совпадает
// с именем заголовка («AsyncTCP» для AsyncTCP.h), а актуальная лежит в «Async_TCP».
// Итог — ESP Async WebServer 3.x собирается со старым транспортом и падает с
// «passing 'const AsyncServer' as 'this' argument discards qualifiers».
// Здесь находим такие пары; при сборке актуальная версия передаётся через --library (у неё высший приоритет).
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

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

const isFile = async (p: string): Promise<boolean> => !!(await stat(p).catch(() => null))?.isFile()

function props(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const m = /^\s*([\w.]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && !line.trimStart().startsWith('#')) out[m[1]] = m[2]
  }
  return out
}

/** Пары «актуальная + конкурирующие» среди пользовательских библиотек (папка libraries каталога Arduino). */
export async function findShadowedLibraries(userLibrariesDir: string): Promise<ShadowedLibrary[]> {
  const headers = Object.keys(PREFERRED_PROVIDERS)
  const providers = new Map<string, InstalledProvider[]>(headers.map((h) => [h, []]))
  let dirs: string[] = []
  try {
    dirs = (await readdir(userLibrariesDir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)
  } catch {
    return []
  }
  for (const folder of dirs.slice(0, 2000)) {
    const dir = join(userLibrariesDir, folder)
    let p: Record<string, string> = {}
    try { p = props(await readFile(join(dir, 'library.properties'), 'utf8')) } catch { /* старый формат без library.properties */ }
    for (const h of headers) {
      if (!(await isFile(join(dir, 'src', h))) && !(await isFile(join(dir, h)))) continue
      providers.get(h)!.push({ name: p['name'] || folder, version: p['version'] || '', dir })
    }
  }
  const out: ShadowedLibrary[] = []
  for (const h of headers) {
    const list = providers.get(h)!
    const want = PREFERRED_PROVIDERS[h].toLowerCase()
    const preferred = list.find((l) => l.name.toLowerCase() === want)
    const others = list.filter((l) => l !== preferred)
    if (preferred && others.length) out.push({ header: h, preferred, others })
  }
  return out
}

/** Аргументы arduino-cli compile, которые закрепляют актуальные версии при конфликте. */
export function pinArgs(shadowed: ShadowedLibrary[]): string[] {
  return shadowed.flatMap((s) => ['--library', s.preferred.dir])
}

/** Строка для журнала сборки: что перекрыто и какой версией. */
export function shadowNote(shadowed: ShadowedLibrary[]): string {
  return shadowed.map((s) => `${s.header}: используется ${s.preferred.name} ${s.preferred.version}; старые копии не используются: ${s.others.map((o) => `${o.name}${o.version ? ' ' + o.version : ''}`).join(', ')}`).join('\n')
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
export async function findArchShadowed(libraryDirs: string[], arch: string, headers: readonly string[] = ARCH_HEADERS): Promise<ShadowedLibrary[]> {
  const found = new Map<string, Array<InstalledProvider & { ok: boolean }>>(headers.map((h) => [h, []]))
  for (const root of libraryDirs) {
    let dirs: string[] = []
    try {
      dirs = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)
    } catch {
      continue
    }
    for (const folder of dirs.slice(0, 2000)) {
      const dir = join(root, folder)
      for (const h of headers) {
        if (!(await isFile(join(dir, 'src', h))) && !(await isFile(join(dir, h)))) continue
        let p: Record<string, string> = {}
        try { p = props(await readFile(join(dir, 'library.properties'), 'utf8')) } catch { /* без library.properties */ }
        found.get(h)!.push({ name: p['name'] || folder, version: p['version'] || '', dir, ok: archMatches(p['architectures'] ?? '*', arch) })
      }
    }
  }
  const out: ShadowedLibrary[] = []
  for (const h of headers) {
    const list = found.get(h)!
    const base = h.replace(/\.h$/i, '').toLowerCase()
    // подходящая: сначала с именем как у заголовка («Servo»), потом любая совместимая
    const good = list.filter((l) => l.ok)
    const preferred = good.find((l) => l.name.toLowerCase() === base) ?? good[0]
    const others = list.filter((l) => !l.ok)
    if (preferred && others.length) out.push({ header: h, preferred: { name: preferred.name, version: preferred.version, dir: preferred.dir }, others: others.map(({ name, version, dir }) => ({ name, version, dir })) })
  }
  return out
}
