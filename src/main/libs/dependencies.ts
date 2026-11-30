import { sketchBuildConfig } from '../files/sketchyaml'
import { isLibName } from '../cli/validate'

export interface DependencyLibrary {
  name: string
  version: string
  architectures: string[]
  providesIncludes?: string[]
  depends?: string[]
}
export interface DependencyRequest { name: string; version?: string }
export interface DependencyChoice { header: string; libraries: DependencyRequest[] }
export interface DependencyPlan {
  install: DependencyRequest[]
  choose: DependencyChoice[]
  unknown: string[]
  conflicts: string[]
  needsIndex: boolean
  profile?: string
}

// У распространённых библиотек это публичный основной заголовок, даже если автор
// не заполнил необязательное providesIncludes. Это не нечёткий поиск по имени.
const PRIMARY: Readonly<Record<string, string>> = {
  'WiFi.h': 'WiFi',
  'ArduinoJson.h': 'ArduinoJson',
  'DHT.h': 'DHT sensor library',
  'Adafruit_Sensor.h': 'Adafruit Unified Sensor',
  'Adafruit_GFX.h': 'Adafruit GFX Library',
  'Adafruit_SSD1306.h': 'Adafruit SSD1306',
  'Adafruit_NeoPixel.h': 'Adafruit NeoPixel',
  'FastLED.h': 'FastLED',
  'PubSubClient.h': 'PubSubClient',
  'SD.h': 'SD',
  'Servo.h': 'Servo',
  'ESP32Servo.h': 'ESP32Servo',
  'ESPUI.h': 'ESPUI',
  'ESPAsyncWebServer.h': 'ESP Async WebServer',
  'AsyncTCP.h': 'Async TCP',
  'ESPAsyncTCP.h': 'ESP Async TCP',
  'RPAsyncTCP.h': 'RPAsyncTCP',
  'WiFiEspAT.h': 'WiFiEspAT'
}

export function dependencyArgument({ name, version }: DependencyRequest): string {
  return version ? `${name}@${version}` : name
}

/** Профиль Arduino CLI использует отдельный кеш; не смешиваем его с глобальными библиотеками. */
export function defaultProfile(text: string): string | undefined {
  return sketchBuildConfig(text).profile
}

export const LIBRARY_MANIFEST = 'avr-ide-libraries.json'

export function declaredDependencies(text: string): DependencyRequest[] {
  const config = JSON.parse(text.replace(/^\uFEFF/, '')) as { libraries?: unknown } | null
  if (!Array.isArray(config?.libraries) || config.libraries.length > 20 || !config.libraries.every(isLibName)) {
    throw new Error(`В ${LIBRARY_MANIFEST} нужен массив libraries (до 20 имён или Имя@версия из реестра Arduino).`)
  }
  return config.libraries.map((entry: string) => {
    const [name, version] = entry.split('@')
    return { name, version }
  })
}

/** Для автоматической установки учитываем только безусловные директивы, не ветки #if. */
export function directHeaders(code: string): string[] {
  const found = new Set<string>()
  const lines = code.replace(/\\\r?\n/g, '').replace(
    /\/\*[^]*?(?:\*\/|$)|\/\/[^\r\n]*|R"([^\s()\\]{0,16})\([^]*?(?:\)\1"|$)|"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'/g,
    (m) => m.startsWith('"') || m.startsWith("'") ? m : m.replace(/[^\r\n]/g, ' ')
  )
    .split(/\r?\n/)
  const directives = lines.filter((line) => line.trim() && !line.trimStart().startsWith('//'))
  const guard = /^#\s*ifndef\s+(\w+)\s*(?:\/\/.*)?$/.exec(directives[0]?.trim() ?? '')?.[1]
  const guardDepth = guard && new RegExp(`^#\\s*define\\s+${guard}\\b`).test(directives[1]?.trim() ?? '') ? 1 : 0
  let depth = 0
  let first = true
  let outerGuard = false
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('//')) continue
    if (first) { outerGuard = guardDepth === 1; first = false }
    if (/^#\s*if(n?def)?\b/.test(line)) { depth++; continue }
    if (/^#\s*endif\b/.test(line)) {
      if (depth === 1) outerGuard = false
      depth = Math.max(0, depth - 1)
      continue
    }
    if (outerGuard && depth === 1 && /^#\s*el(?:se|if)\b/.test(line)) outerGuard = false
    if (depth !== (outerGuard ? 1 : 0)) continue
    const header = /^#\s*include\s*(?:<([A-Za-z0-9_.+-]{1,100}\.h(?:pp|h|xx)?)>|"([A-Za-z0-9_.+-]{1,100}\.h(?:pp|h|xx)?)")/.exec(line)
    if (header) found.add(header[1] ?? header[2])
  }
  return [...found].slice(0, 100)
}

const BUILT_INS = /^(?:Arduino|HardwareSerial|SoftwareSerial|Wire|SPI|EEPROM|WiFiClientSecure|Client|Server|Stream|Print|String|FS|ESP8266WiFi|HTTPClient|WebServer|USB|LittleFS|SPIFFS|pgmspace|Preferences|Update|ESPmDNS|ArduinoOTA|DNSServer|Ticker|Esp|IPAddress|Udp|Wire1|ui_generated|web_generated)\.h$/i
// Стандартные C/C++ заголовки и заголовки SDK платы: их не нужно искать в реестре библиотек.
const SYSTEM = /^(?:assert|ctype|errno|float|inttypes|limits|math|setjmp|signal|stdarg|stdbool|stddef|stdint|stdio|stdlib|string|strings|time|wchar|stdlib_noniso|cmath|cstdint|cstdlib|cstring|cstdio|esp_[\w]*|esp32-hal[\w-]*|soc|driver|freertos|nvs[\w]*|lwip|rom|hal[\w]*|pico[\w]*|hardware_[\w]*)\.h(?:pp)?$/i
const nameKey = (name: string): string => name.toLowerCase()
const compatible = (lib: DependencyLibrary, arch: string): boolean =>
  lib.architectures.some((a) => a === '*' || a.toLowerCase() === arch.toLowerCase())
const versions = new Intl.Collator('en', { numeric: true })
const prerelease = (version: string): boolean => (version.split('+')[0] ?? '').includes('-')

export function compareSemVer(a: string, b: string): number {
  const parse = (version: string) => /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(version)
  const left = parse(a), right = parse(b)
  if (!left || !right) return versions.compare(a, b)
  for (let i = 1; i <= 3; i++) {
    const diff = Number(left[i] ?? 0) - Number(right[i] ?? 0)
    if (diff) return diff
  }
  if (!left[4] || !right[4]) return Number(!left[4]) - Number(!right[4])
  const x = left[4].split('.'), y = right[4].split('.')
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    const xn = /^\d+$/.test(x[i]), yn = /^\d+$/.test(y[i])
    return xn && yn ? Number(x[i]) - Number(y[i]) : xn !== yn ? Number(yn) - Number(xn) : x[i] < y[i] ? -1 : 1
  }
  return x.length - y.length
}

export const compareLibraryVersions = (a: string, b: string): number =>
  Number(!!a) - Number(!!b) || Number(prerelease(b)) - Number(prerelease(a)) || compareSemVer(a, b)

export function resolveDependencyPlan(input: {
  headers: string[]; availableHeaders: ReadonlySet<string>; installed: ReadonlyMap<string, string>
  declared: DependencyRequest[]; index: DependencyLibrary[] | null; arch: string
  /** Индекс неполный (только встроенные библиотеки): то, чего в нём нет, ещё может быть в реестре. */
  partial?: boolean
}): DependencyPlan {
  const { headers, availableHeaders, installed, declared, index, arch, partial } = input
  const plan: DependencyPlan = { install: [], choose: [], unknown: [], conflicts: [], needsIndex: false }
  const selected = new Map<string, DependencyRequest>()
  const seenDeclared = new Map<string, DependencyRequest>()
  const mismatches = new Set<string>()
  for (const dep of declared) {
    const key = nameKey(dep.name)
    const prior = seenDeclared.get(key)
    if (prior && prior.version !== dep.version) mismatches.add(key)
    seenDeclared.set(key, dep)
  }
  const active = (index ?? []).filter((l) => compatible(l, arch))
  for (const [key, dep] of seenDeclared) {
    if (mismatches.has(key)) { plan.conflicts.push(`${dep.name}: в манифесте указаны разные версии.`); continue }
    const have = installed.get(key)
    if (have !== undefined) {
      if (dep.version && have !== dep.version) plan.conflicts.push(`${dep.name}: установлена ${have || 'неизвестная версия'}, проекту нужна ${dep.version}.`)
      continue
    }
    if (!index) { plan.needsIndex = true; continue }
    const match = active.filter((l) => nameKey(l.name) === key && (!dep.version || l.version === dep.version))
      .sort((a, b) => compareLibraryVersions(b.version, a.version))[0]
    if (match) selected.set(key, { name: match.name, version: match.version })
    else if (partial) plan.needsIndex = true
    else plan.conflicts.push(`${dependencyArgument(dep)}: нет совместимой версии в реестре Arduino.`)
  }
  const includes = new Set(headers)
  // TCP-transport выбирается по архитектуре и не везде описан в depends библиотеки.
  // ESPUI строится поверх ESP Async WebServer, хотя в метаданных библиотеки это не объявлено.
  if (includes.has('ESPUI.h')) includes.add('ESPAsyncWebServer.h')
  if (includes.has('ESPUI.h') || includes.has('ESPAsyncWebServer.h')) {
    if (arch === 'esp32') includes.add('AsyncTCP.h')
    else if (arch === 'esp8266') includes.add('ESPAsyncTCP.h')
    else if (arch === 'rp2040' || arch === 'rp2350') includes.add('RPAsyncTCP.h')
  }
  for (const header of includes) {
    if (availableHeaders.has(header) || BUILT_INS.test(header) || (/^(esp32|rp2040|rp2350)$/i.test(arch) && /^WiFi(?:Client|Server|Udp)?\.h$/i.test(header)) ||
        (arch === 'esp8266' && /^WiFi(?:Client|Server|Udp)\.h$/i.test(header)) || SYSTEM.test(header)) continue
    if (!index) { plan.needsIndex = true; continue }
    const primary = Object.hasOwn(PRIMARY, header) ? PRIMARY[header] : undefined
    const candidates = new Map<string, DependencyLibrary>()
    for (const l of active) {
      if (l.name !== primary && !l.providesIncludes?.includes(header)) continue
      const key = nameKey(l.name)
      const prev = candidates.get(key)
      if (isLibName(l.name) && !l.name.includes('@') && (!prev || compareLibraryVersions(l.version, prev.version) > 0)) candidates.set(key, l)
    }
    let matches = [...candidates.entries()]
    // Основная библиотека заголовка (если совместима) — без вопроса, даже если его объявляют и другие
    if (primary && candidates.has(nameKey(primary))) matches = matches.filter(([key]) => key === nameKey(primary))
    if (matches.some(([key]) => selected.has(key) || seenDeclared.has(key))) continue
    if (matches.length > 1) plan.choose.push({ header, libraries: matches.map(([, lib]) => ({ name: lib.name, version: lib.version })).sort((a, b) => a.name.localeCompare(b.name)) })
    else if (matches.length === 1) {
      const [key, lib] = matches[0]
      if (!installed.has(key)) selected.set(key, { name: lib.name, version: lib.version })
      else plan.conflicts.push(`${header}: установлена ${lib.name}, но её заголовок не найден для выбранной платы.`)
    } else if (partial) plan.needsIndex = true
    else plan.unknown.push(header)
  }
  plan.install = [...selected.values()].slice(0, 20)
  if (selected.size > plan.install.length) plan.conflicts.push('За один проход устанавливается не больше 20 библиотек.')
  return plan
}

/** Собираем ограничения всего графа перед выбором каждой версии. */
export function resolveTransitivePlan(
  plan: DependencyPlan, installed: ReadonlyMap<string, string>, installedDependencies: ReadonlyMap<string, string[]>,
  roots: string[], declared: DependencyRequest[], candidates: DependencyLibrary[], bundled: DependencyLibrary[], arch: string, complete: boolean
): void {
  const direct = plan.install
  const pins = new Map(declared.filter((dep) => dep.version).map((dep) => [nameKey(dep.name), dep.version!]))
  const initial = new Map(direct.map((dep) => [nameKey(dep.name), dep.version]))
  const catalog = new Map<string, DependencyLibrary[]>()
  const local = new Set(bundled.map((lib) => nameKey(lib.name) + '@' + lib.version))
  for (const lib of candidates) {
    if (!compatible(lib, arch)) continue
    const key = nameKey(lib.name)
    const entries = catalog.get(key) ?? []
    entries.push(lib)
    catalog.set(key, entries)
  }
  const rootsByKey = new Map([...roots, ...declared.map((dep) => dep.name), ...direct.map((dep) => dep.name)].map((name) => [nameKey(name), name]))
  // Сначала сохраняем прежний порядок выбора. При конфликте пробуем другие версии родителей.
  const attempts: Array<Map<string, string>> = [new Map()]
  const tried = new Set<string>()
  const solve = (preferred: Map<string, string>) => {
    let selected = new Map([...initial, ...preferred])
    for (let pass = 0; pass < 24; pass++) {
      const names = new Map(rootsByKey)
      const constraints = new Map<string, Set<string>>()
      const parents = new Map<string, Set<string>>()
      const queue = [...names.keys()]
      for (let i = 0; i < queue.length && i < 200; i++) {
        const key = queue[i]
        const version = installed.get(key) ?? selected.get(key)
        const lib = catalog.get(key)?.find((entry) => entry.version === version)
        const specs = installed.get(key) !== undefined ? installedDependencies.get(key) ?? lib?.depends : lib?.depends
        const extra: string[] = []
        if (key === 'espui') extra.push('ESP Async WebServer')
        if (key === 'esp async webserver') {
          if (arch === 'esp32') extra.push('Async TCP')
          if (arch === 'esp8266') extra.push('ESP Async TCP')
          if (arch === 'rp2040' || arch === 'rp2350') extra.push('RPAsyncTCP')
        }
        for (const spec of [...(specs ?? []), ...extra]) {
          const match = /^([^()]+?)(?:\s*\((.+)\))?$/.exec(spec)
          const name = match?.[1].trim() ?? ''
          if (!isLibName(name) || name.includes('@')) continue
          const dep = nameKey(name)
          if (!names.has(dep)) { names.set(dep, name); queue.push(dep) }
          const incoming = parents.get(dep) ?? new Set<string>()
          incoming.add(key)
          parents.set(dep, incoming)
          if (!match?.[2]) continue
          const list = constraints.get(dep) ?? new Set<string>()
          list.add(match[2])
          constraints.set(dep, list)
        }
      }
      if (queue.length > 200) break

      const conflicts: string[] = []
      const blocked = new Set<string>()
      const next = new Map<string, string | undefined>()
      const install: DependencyRequest[] = []
      let needsIndex = false
      for (const [key, name] of names) {
        const limits = [...(constraints.get(key) ?? [])]
        const pin = pins.get(key)
        const fits = (version: string): boolean => (!pin || version === pin) && limits.every((limit) => matchesDependencyVersion(version, limit))
        const have = installed.get(key)
        if (have !== undefined && fits(have)) continue
        const available = (catalog.get(key) ?? []).filter((entry) => fits(entry.version))
        const best = have === undefined ? available.find((entry) => entry.version === (preferred.get(key) ?? initial.get(key))) ?? available.sort((a, b) =>
          Number(local.has(key + '@' + b.version)) - Number(local.has(key + '@' + a.version)) || compareLibraryVersions(b.version, a.version)
        )[0] : undefined
        if (best) {
          next.set(key, best.version)
          install.push({ name: best.name, version: best.version })
        } else {
          blocked.add(key)
          if (have === undefined && !complete) needsIndex = true
          else conflicts.push(`${name}: ${[pin && 'версия ' + pin, ...limits].filter(Boolean).join(' и ') || 'нужна совместимая версия'}. ${have !== undefined ? 'Уже установлена ' + (have || 'неизвестная версия') + '.' : 'Подходящей версии нет.'}`)
        }
      }
      if (next.size === selected.size && [...next].every(([key, version]) => selected.get(key) === version)) {
        return { needsIndex, install, conflicts, constraints, blocked, parents, selected }
      }
      selected = next
    }
    return null
  }

  type Solution = NonNullable<ReturnType<typeof solve>>
  let solution: Solution | null = null
  for (let index = 0; index < attempts.length && index < 48; index++) {
    const preferred = attempts[index]
    const result = solve(preferred)
    if (!result) continue
    solution ??= result
    if (!result.blocked.size) { solution = result; break }
    const ancestors = new Set(result.blocked)
    for (const child of ancestors) for (const parent of result.parents.get(child) ?? []) ancestors.add(parent)
    for (const key of ancestors) {
      const current = result.selected.get(key)
      if (!current || pins.has(key) || installed.has(key)) continue
      const alternatives = [...(catalog.get(key) ?? [])].sort((a, b) => compareLibraryVersions(b.version, a.version))
      for (const { version } of alternatives) {
        if (version === current || !(result.constraints.get(key) ? [...result.constraints.get(key)!].every((limit) => matchesDependencyVersion(version, limit)) : true)) continue
        const attempt = new Map(preferred).set(key, version)
        const signature = JSON.stringify([...attempt].sort())
        if (tried.has(signature) || attempts.length >= 48) continue
        tried.add(signature)
        attempts.push(attempt)
      }
    }
  }
  if (solution) {
    const { needsIndex, install, blocked, constraints, conflicts } = solution
    plan.needsIndex ||= needsIndex
    plan.install = install.slice(0, 20)
    plan.choose = plan.choose.flatMap((row) => {
      const libraries = row.libraries.filter((lib) => {
        const key = nameKey(lib.name)
        const limits = constraints.get(key)
        return !blocked.has(key) && (!lib.version || !limits || [...limits].every((limit) => matchesDependencyVersion(lib.version!, limit)))
      })
      return libraries.length ? [{ ...row, libraries }] : []
    })
    plan.conflicts.push(...conflicts.filter((message) => !plan.conflicts.includes(message)))
    if (install.length > 20) plan.conflicts.push('За один проход устанавливается не больше 20 библиотек.')
    return
  }
  plan.install = []
  plan.choose = []
  plan.conflicts.push('Не удалось подобрать совместимые версии зависимостей.')
}

/** Ограничения версий из depends в library.properties. */
export function matchesDependencyVersion(version: string, constraint: string): boolean {
  if (!version) return false
  const terms = constraint.match(/&&|\|\||[()]|[<>!=]=?|[a-z\d][a-z\d.+-]*/gi) ?? []
  if (terms.join('') !== constraint.replace(/\s+/g, '') || terms.length > 100) return false
  let i = 0
  const atom = (): boolean => {
    if (terms[i] === '(') {
      i++
      const value = any()
      if (terms[i++] !== ')') throw new Error()
      return value
    }
    const op = /^(?:<=|>=|!=|=|<|>)$/.test(terms[i] ?? '') ? terms[i++] : '='
    const target = terms[i++]
    if (!target || !/^\d/.test(target)) throw new Error()
    const cmp = compareSemVer(version, target)
    return op === '<' ? cmp < 0 : op === '<=' ? cmp <= 0 : op === '>' ? cmp > 0
      : op === '>=' ? cmp >= 0 : op === '!=' ? cmp !== 0 : cmp === 0
  }
  const all = (): boolean => {
    let value = atom()
    while (terms[i] === '&&') { i++; value = atom() && value }
    return value
  }
  const any = (): boolean => {
    let value = all()
    while (terms[i] === '||') { i++; value = all() || value }
    return value
  }
  try { return any() && i === terms.length } catch { return false }
}
