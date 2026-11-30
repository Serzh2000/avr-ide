import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { once } from 'node:events'
import { cp, lstat, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'fs/promises'
import { basename, join, relative } from 'path'
import { createHash } from 'node:crypto'
import { addressKey, createPortDiscovery } from './ports'
import { capture, killTree, writeStream } from './process'
import { arduinoDirectories } from './config-dirs'
import { findCli, INSTALL_HELP, statusFromPath } from './binary'
import { setCliPath } from '../files/store'
import { openedProject } from '../files/ipc'
import { SKETCH_YAML, sketchBuildConfig, snapshotYaml } from '../files/sketchyaml'
import { readSketchYaml } from '../files/read-sketchyaml'
import { parseBoardDetails } from './details'
import { resolveMainSketch, isArduinoSnapshotEntry } from './sketch'
import { ARCH_HEADERS, findArchShadowed, findShadowedLibraries, matchesLibraryCopy, pinArgs, shadowNote } from '../libs/shadowing'
import type { ShadowedLibrary } from '../libs/shadowing'
import { arduinoLibraryRoots, libraryAvailability, missingPinnedLibraries } from '../libs/resolve'
import { readLibraryRequests } from '../libs/project-dependencies'
import { platformOfFqbn, portPolicy, stm32ProfilePortPolicy } from './fqbn'
import type { PortPolicy } from './fqbn'
import { isBaud, isCoreId, isFqbn, isLibName, isPort, isSerialAlias, isQuery } from './validate'
import type { BoardDetails, BoardEntry, CliResult, CliStatus, CoreInfo, EspUrlsStatus, LibInfo, OpKind, PortInfo } from './types'

const ESP_URLS = [
  'https://arduino.esp8266.com/stable/package_esp8266com_index.json',
  'https://espressif.github.io/arduino-esp32/package_esp32_index.json'
]

const fail = (error: string, notFound = false): { ok: false; error: string; notFound?: boolean } => ({ ok: false, error, notFound })

// ---------- Запуск процессов ----------

export { capture } from './process'

async function json<T>(args: string[]): Promise<CliResult<T>> {
  const f = findCli()
  if (!f) return fail(INSTALL_HELP, true)
  // Запросы списков и поиск не должны зависать при инициализации CLI без доступа к индексам.
  const r = await capture(f.path, [...args, '--format', 'json'], undefined, 20_000)
  if (r.code !== 0) return fail((r.stderr || r.stdout).trim() || `arduino-cli завершился с кодом ${r.code}`)
  try {
    return { ok: true, data: JSON.parse(r.stdout) as T }
  } catch {
    return fail('Не удалось разобрать JSON-ответ arduino-cli:\n' + r.stdout.slice(0, 500))
  }
}

// ---------- Текущая операция (одна за раз) ----------

let opSeq = 0
interface PreparedUpload {
  owner: number
  path: unknown
  fqbn: string
  revision: number
  policy: PortPolicy
  yaml: string
}
interface Operation {
  id: number
  kind: OpKind
  child: ChildProcess | null
  abort: AbortController
  cancelled: boolean
  uploadPort?: string
  prepared?: PreparedUpload
  releasePreparation?: () => void
}
let current: Operation | null = null
let monitorClosing = false
let monitor: ChildProcess | null = null
let monitorPort: string | null = null
const busyError = (): ReturnType<typeof fail> => fail('Уже выполняется другая операция. Дождитесь окончания или нажмите «Отмена».')
const newOperation = (kind: OpKind): Operation => ({ id: ++opSeq, kind, child: null, abort: new AbortController(), cancelled: false })

function send(wc: WebContents, channel: string, payload: unknown): void {
  if (!wc.isDestroyed()) wc.send(channel, payload)
}

interface BuildSnapshot { dir: string; dispose: () => Promise<void> }

const yamlHash = (yaml: string): string => createHash('sha256').update(yaml).digest('hex')

async function snapshotSketch(source: string, yaml: string, signal: AbortSignal): Promise<BuildSnapshot> {
  // CLI читает sketch.yaml из папки скетча. Копия в каталоге данных IDE фиксирует проверенный профиль и порт.
  const temp = await mkdtemp(join(app.getPath('userData'), 'avride-cli-'))
  const dir = join(temp, basename(source))
  const dispose = (): Promise<void> => rm(temp, { recursive: true, force: true })
  try {
    await cp(source, dir, {
      recursive: true, errorOnExist: true, force: false,
      filter: async (path) => {
        signal.throwIfAborted()
        const item = relative(source, path)
        if (!item) return true
        if (!isArduinoSnapshotEntry(item, true) && !isArduinoSnapshotEntry(item, false)) return false
        const info = await lstat(path)
        return info.isDirectory() ? isArduinoSnapshotEntry(item, true) : info.isFile() && isArduinoSnapshotEntry(item, false)
      }
    })
    if (yaml) await writeFile(join(dir, SKETCH_YAML), snapshotYaml(yaml, source), { flag: 'wx', mode: 0o600 })
    signal.throwIfAborted()
    return { dir, dispose }
  } catch (e) {
    await dispose().catch(() => undefined)
    throw e
  }
}

/** Бронируем операцию до чтения файлов проекта. Отмена не запускает CLI. */
async function withPreparedBuild(wc: WebContents, path: unknown, fqbn: string, port?: string | null, confirmedYaml?: unknown, preparationId?: unknown): Promise<CliResult<{ opId: number }>> {
  const reserved = current
  const prepared = reserved?.prepared
  if (preparationId !== undefined && (!prepared || reserved?.id !== preparationId ||
    prepared.owner !== wc.id || prepared.path !== path || prepared.fqbn !== fqbn)) return fail('Подготовка загрузки закончилась. Запустите её заново.')
  if (reserved && preparationId === undefined) return busyError()
  const kind = port === undefined ? 'compile' : 'upload'
  const op = reserved ?? newOperation(kind)
  op.releasePreparation?.()
  op.prepared = undefined
  op.uploadPort = port ? addressKey(port) : undefined
  const { signal } = op.abort
  current = op
  let snapshot: BuildSnapshot | undefined
  try {
    signal.throwIfAborted()
    const { root, revision } = openedProject()
    const sketch = await resolveMainSketch(root, path)
    signal.throwIfAborted()
    const yaml = await readSketchYaml(sketch.dir, signal) ?? ''
    signal.throwIfAborted()
    const config = sketchBuildConfig(yaml)
    const profile = config.profile
    if (profile && config.fqbn !== fqbn) return fail('Плата в профиле sketch.yaml изменилась. Проверьте настройки проекта.')
    if (port === null && config.hasPort) {
      return fail('В sketch.yaml задан порт. Для загрузки без COM-порта удалите default_port или порт активного профиля и сохраните файл.')
    }
    const stmProfile = kind === 'upload' && platformOfFqbn(fqbn) === 'stm32' && profile && portPolicy(fqbn) === 'optional'
    const bootsel = port === null && platformOfFqbn(fqbn) === 'rp2040'
    if (stmProfile && (!prepared || prepared.revision !== revision || prepared.yaml !== yaml ||
        (prepared.policy === 'none') !== (port === null))) {
      return fail('Способ загрузки изменился. Проверьте sketch.yaml и запустите загрузку заново.')
    }
    if (bootsel && confirmedYaml !== yamlHash(yaml)) {
      return fail('Настройки загрузки в sketch.yaml изменились. Запустите загрузку заново.')
    }
    const alias = port && isSerialAlias(port) ? port : null
    if (alias) {
      port = await resolveSerialAlias(alias)
      if (!port) return fail('Последовательный порт отключён. Подключите плату и повторите загрузку.')
      op.uploadPort = addressKey(port)
    }
    const pin = await pinnedLibraries(fqbn, sketch.dir, profile, signal)
    if (prepared && (prepared.revision !== revision || prepared.yaml !== yaml)) return fail('Настройки sketch.yaml изменились.')
    if (profile || port === null) snapshot = await snapshotSketch(sketch.dir, yaml, signal)
    if (op.uploadPort && monitorPort === op.uploadPort) {
      const closing = monitor && once(monitor, 'close', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
      stopMonitor()
      try { await closing } catch {
        signal.throwIfAborted()
        return fail('Не удалось освободить порт монитора. Остановите монитор и повторите загрузку.')
      }
    }
    const checked = await resolveMainSketch(root, path)
    const currentYaml = await readSketchYaml(checked.dir, signal) ?? ''
    signal.throwIfAborted()
    if (openedProject().revision !== revision || checked.dir !== sketch.dir || checked.file !== sketch.file || currentYaml !== yaml) {
      return fail('Открытый скетч или sketch.yaml изменился. Запустите сборку или загрузку заново.')
    }
    if (alias) {
      if (await resolveSerialAlias(alias) !== port) return fail('Последовательный порт изменился. Повторите загрузку.')
      if (openedProject().revision !== revision) return fail('Открытый скетч изменился. Повторите загрузку.')
    }
    signal.throwIfAborted()
    const args = ['compile', ...(kind === 'upload' ? ['--upload'] : []), '-v', '--fqbn', fqbn, ...(profile ? ['--profile', profile] : []),
      ...pin.args, ...(port ? ['--port', port] : []), '--no-color', snapshot?.dir ?? checked.dir]
    return startOp(wc, kind, args, pin.note, op, snapshot, checked.dir)
  } catch (e) {
    if (signal.aborted) {
      send(wc, 'cli:done', { opId: op.id, kind, code: null, cancelled: true })
      return { ok: true, data: { opId: op.id } }
    }
    return fail(e instanceof Error ? e.message : String(e))
  } finally {
    if (!op.child) {
      if (snapshot) await snapshot.dispose().catch(() => undefined)
      if (current === op) current = null
    }
  }
}

async function libraryDirs(bin: string, fresh = false): Promise<{ dir?: string; data?: string }> {
  const { user, data } = await arduinoDirectories(bin, fresh)
  return { dir: user, data }
}

/**
 * Закрепить нужные библиотеки (см. libs/shadowing): актуальные сетевые, если рядом лежат старые копии,
 * и подходящие плате, если заголовок перехватывает библиотека для другой платы (ServoESP32 вместо Servo на Uno).
 */
async function pinnedLibraries(fqbn: string, root: string, profile: string | undefined, signal: AbortSignal): Promise<{ args: string[]; note?: string }> {
  const f = findCli()
  if (!f || profile) return { args: [] }
  const declared = await readLibraryRequests(root, signal)
  signal.throwIfAborted()
  const dirs = await libraryDirs(f.path)
  signal.throwIfAborted()
  const availability = declared.length ? libraryAvailability(arduinoLibraryRoots(dirs.dir, dirs.data), fqbn, [], declared) : null
  const missing = availability ? missingPinnedLibraries(declared, availability) : []
  if (missing.length) throw new Error('Установите версии библиотек из настроек проекта:\n' + missing.join('\n'))
  const selected = availability?.declaredLibraries ?? []
  const args = selected.flatMap((lib) => ['--library', lib.dir])
  try {
    const arch = fqbn.split(':')[1] ?? ''
    const notes: string[] = []
    const all: ShadowedLibrary[] = []
    if (dirs.dir) {
      const shadowed = await findShadowedLibraries(join(dirs.dir, 'libraries'), { arch, declared })
      if (shadowed.length) {
        all.push(...shadowed)
        notes.push('Выбраны версии сетевых библиотек для этого проекта.\n' + shadowNote(shadowed))
      }
    }
    const roots = [dirs.dir && join(dirs.dir, 'libraries'), dirs.data && join(dirs.data, 'libraries')].filter((x): x is string => !!x)
    if (arch && roots.length) {
      signal.throwIfAborted()
      const byArch = await findArchShadowed(roots, arch, ARCH_HEADERS, declared)
      if (byArch.length) {
        all.push(...byArch)
        notes.push('Библиотеки для другой платы не используются:\n' + shadowNote(byArch))
      }
    }
    const names = new Set(selected.map((lib) => lib.name.toLowerCase()))
    const others = all.filter((lib) => !names.has(lib.preferred.name.toLowerCase())
      && !lib.others.some((other) => names.has(other.name.toLowerCase())))
    return { args: [...args, ...pinArgs(others)], note: notes.join('\n') || undefined }
  } catch {
    return { args }
  }
}

function startOp(wc: WebContents, kind: OpKind, args: string[], note?: string, reserved?: Operation, snapshot?: BuildSnapshot, original?: string): CliResult<{ opId: number }> {
  const f = findCli()
  if (!f) return fail(INSTALL_HELP, true)
  if (current && current !== reserved) return busyError()
  const op = reserved ?? newOperation(kind)
  const opId = op.id
  const child = spawn(f.path, args, { windowsHide: true, shell: false, detached: process.platform !== 'win32' })
  op.child = child
  current = op
  if (note) send(wc, 'cli:log', { opId, stream: 'info', text: note + '\n' })
  send(wc, 'cli:log', { opId, stream: 'info', text: `$ arduino-cli ${args.join(' ')}\n` })
  // При сборке (-v) stdout полон длинных команд компилятора: оставляем этапы и короткие строки, а прогресс показываем счётчиком файлов
  const quiet = kind === 'compile' || kind === 'upload'
  let carry = ''
  let skipped = 0
  const mapPath = (text: string): string => snapshot && original
    ? text.replaceAll(snapshot.dir, original).replaceAll(snapshot.dir.replaceAll('\\', '/'), original.replaceAll('\\', '/')) : text
  const onOut = (text: string): void => {
    if (!quiet) return void send(wc, 'cli:log', { opId, stream: 'stdout', text })
    carry += text
    const lines = carry.split(/\r?\n/)
    carry = lines.pop() ?? ''
    const keep: string[] = []
    for (const l of lines) {
      if (l.length > 240) { skipped++; if (skipped % 25 === 0) keep.push(`[файлов обработано: ${skipped}]`) } else keep.push(mapPath(l))
    }
    if (keep.length) send(wc, 'cli:log', { opId, stream: 'stdout', text: keep.join('\n') + '\n' })
  }
  child.stdout.setEncoding('utf8').on('data', onOut)
  child.stderr.setEncoding('utf8').on('data', (text: string) => send(wc, 'cli:log', { opId, stream: 'stderr', text: mapPath(text) }))
  let finished = false
  const done = (code: number | null): void => {
    if (finished) return
    finished = true
    void (async () => {
      await snapshot?.dispose().catch(() => undefined)
      if (current === op) current = null
      send(wc, 'cli:done', { opId, kind, code, cancelled: op.cancelled })
    })()
  }
  child.on('error', (e) => {
    send(wc, 'cli:log', { opId, stream: 'stderr', text: `Не удалось запустить arduino-cli: ${String(e)}\n` })
    done(-1)
  })
  child.on('close', done)
  return { ok: true, data: { opId } }
}

/** Контекст асинхронной операции (скачивание + запуск arduino-cli), события идут в тот же поток cli:log / cli:done. */
export interface OpContext {
  opId: number
  signal: AbortSignal
  log: (stream: 'stdout' | 'stderr' | 'info', text: string) => void
  /** Своё событие в renderer (например, результат установки) — приходит до cli:done */
  emit: (channel: string, payload: unknown) => void
  /** Запускает arduino-cli с доп. переменными окружения только для этого процесса; возвращает код завершения */
  runCli: (args: string[], env?: Record<string, string>) => Promise<number | null>
}

/**
 * Операция, у которой есть подготовительный этап в самом приложении (скачивание архива).
 * work возвращает код завершения (0 — успех). Отмена прерывает signal и убивает дочерний процесс.
 */
export function startAsyncOp(wc: WebContents, kind: OpKind, work: (ctx: OpContext) => Promise<number | null>): CliResult<{ opId: number }> {
  const f = findCli()
  if (!f) return fail(INSTALL_HELP, true)
  if (current) return fail('Уже выполняется другая операция. Дождитесь окончания или нажмите «Отмена».')
  const opId = ++opSeq
  const op = { id: opId, kind, child: null as ChildProcess | null, abort: new AbortController(), cancelled: false }
  current = op
  const log = (stream: 'stdout' | 'stderr' | 'info', text: string): void => send(wc, 'cli:log', { opId, stream, text })
  const ctx: OpContext = {
    opId,
    signal: op.abort.signal,
    log,
    emit: (channel, payload) => send(wc, channel, payload),
    runCli: (args, env) =>
      new Promise((resolve) => {
        if (op.cancelled) return resolve(null)
        log('info', `$ arduino-cli ${args.join(' ')}
`)
        const child = spawn(f.path, args, { windowsHide: true, shell: false, detached: process.platform !== 'win32', env: env ? { ...process.env, ...env } : process.env })
        op.child = child
        child.stdout.setEncoding('utf8').on('data', (t: string) => log('stdout', t))
        child.stderr.setEncoding('utf8').on('data', (t: string) => log('stderr', t))
        child.on('error', (e) => { log('stderr', `Не удалось запустить arduino-cli: ${String(e)}
`); resolve(-1) })
        child.on('close', (code) => { op.child = null; resolve(code) })
      })
  }
  void (async () => {
    let code: number | null = -1
    try {
      code = await work(ctx)
    } catch (e) {
      if (!op.cancelled) log('stderr', `${e instanceof Error ? e.message : String(e)}
`)
    }
    if (current === op) current = null
    send(wc, 'cli:done', { opId, kind, code, cancelled: op.cancelled })
  })()
  return { ok: true, data: { opId } }
}

/** Имитация порта для проверки интерфейса без платы: включается только переменной окружения AVRIDE_SIM_MONITOR=1. */
let simTimer: ReturnType<typeof setInterval> | null = null
let simWc: WebContents | null = null

function startSimMonitor(wc: WebContents): void {
  let n = 0
  simWc = wc
  simTimer = setInterval(() => {
    n++
    const t = n / 10
    const line = `temp:${(24 + 3 * Math.sin(t)).toFixed(2)},hum:${(45 + 10 * Math.cos(t / 2)).toFixed(1)},pwm:${(n * 7) % 100}\n`
    // иногда строка приходит двумя порциями — как от настоящего порта
    if (n % 5 === 0) {
      send(wc, 'monitor:data', { text: line.slice(0, 9), stream: 'stdout' })
      send(wc, 'monitor:data', { text: line.slice(9), stream: 'stdout' })
    } else send(wc, 'monitor:data', { text: line, stream: 'stdout' })
    if (n % 40 === 0) send(wc, 'monitor:data', { text: 'Привет из имитации порта\n', stream: 'stdout' })
  }, 50)
}

function stopMonitor(): void {
  if (simTimer) {
    clearInterval(simTimer)
    simTimer = null
    if (simWc) send(simWc, 'monitor:closed', null)
    simWc = null
    monitorPort = null
  }
  if (monitor && !monitorClosing) { monitorClosing = true; killTree(monitor, process.platform !== 'win32') }
}

// ---------- Разбор JSON разных версий arduino-cli ----------

type Obj = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

function parsePorts(d: Obj): PortInfo[] {
  const arr: Obj[] = Array.isArray(d) ? d : (d.detected_ports ?? [])
  return arr.map((e) => {
    const p: Obj = e.port ?? e
    return {
      address: String(p.address ?? ''),
      label: String(p.label ?? p.address ?? ''),
      protocol: String(p.protocol ?? ''),
      boards: ((e.matching_boards ?? e.boards ?? []) as Obj[]).map((b) => ({ name: String(b.name), fqbn: b.fqbn }))
    }
  }).filter((p) => p.address)
}

async function resolveSerialAlias(alias: string): Promise<string | null> {
  if (process.platform !== 'linux' || !isSerialAlias(alias)) return null
  const target = await realpath(alias).catch(() => null)
  if (!target || !/^\/dev\/(?:ttyACM|ttyUSB|ttyAMA|ttyS|rfcomm)\d+$/.test(target)) return null
  return (await stat(target).catch(() => null))?.isCharacterDevice() ? target : null
}

async function localSerialPorts(): Promise<CliResult<PortInfo[]>> {
  try {
    let names: string[]
    if (process.platform === 'win32') {
      const reg = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'reg.exe')
      const result = await capture(reg, ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'])
      // Windows omits this registry key entirely when there are no serial ports.
      if (result.code !== 0 && result.code !== 1) return fail('Не удалось получить список COM-портов Windows.')
      names = Array.from(result.stdout.matchAll(/\bREG_SZ\s+(COM\d+)\s*$/gim), ([, name]) => name.toUpperCase())
    } else {
      const serial = process.platform === 'darwin' ? /^cu\.(?!Bluetooth)/ : /^(?:ttyACM|ttyUSB|ttyAMA|ttyS|rfcomm)\d+$/
      names = (await readdir('/dev')).filter((name) => serial.test(name)).map((name) => '/dev/' + name)
    }
    const data: PortInfo[] = Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((address) => ({ address, label: address, protocol: 'serial', boards: [] }))
    if (process.platform === 'linux') {
      const byAddress = new Map(data.map((port) => [port.address, port]))
      for (const dir of ['/dev/serial/by-id', '/dev/serial/by-path']) {
        for (const name of await readdir(dir).catch(() => [])) {
          const alias = dir + '/' + name
          const address = await resolveSerialAlias(alias)
          const port = address ? byAddress.get(address) : undefined
          if (port) (port.aliases ??= []).push(alias)
        }
      }
    }
    return { ok: true, data }
  } catch {
    return fail('Не удалось получить список локальных последовательных портов.')
  }
}


function parseCores(d: Obj): CoreInfo[] {
  const arr: Obj[] = Array.isArray(d) ? d : (d.platforms ?? [])
  return arr.map((p) => {
    const latest: string | undefined = p.latest_version ?? p.latest
    const rel: Obj | undefined = p.releases?.[latest ?? '']
    return {
      id: String(p.id),
      name: String(p.name ?? rel?.name ?? p.id),
      installed: p.installed_version ?? p.installed ?? undefined,
      latest
    }
  })
}

function parseLibs(d: Obj, installed: boolean): LibInfo[] {
  if (installed) {
    const arr: Obj[] = d.installed_libraries ?? (Array.isArray(d) ? d : [])
    return arr.map((e) => {
      const l: Obj = e.library ?? e
      return { name: String(l.name), version: l.version, sentence: l.sentence, latest: e.release?.version, installDir: typeof l.install_dir === 'string' ? l.install_dir : undefined, includes: Array.isArray(l.provides_includes) ? l.provides_includes.filter((x: unknown): x is string => typeof x === 'string') : undefined }
    })
  }
  const arr: Obj[] = d.libraries ?? []
  return arr.map((l) => ({
    name: String(l.name),
    latest: l.latest?.version,
    sentence: l.latest?.sentence
  }))
}

// ---------- Регистрация IPC ----------

export function registerCliIpc(): void {
  ipcMain.handle('cli:status', async (): Promise<CliStatus> => {
    const f = findCli()
    if (!f) return statusFromPath(null)
    const r = await capture(f.path, ['version', '--format', 'json'])
    let version: string | undefined
    try {
      const j = JSON.parse(r.stdout) as Obj
      version = j.VersionString ?? j.version
    } catch { /* не критично */ }
    return statusFromPath(f, version)
  })

  const discover = createPortDiscovery(localSerialPorts, async () => {
    const result = await json<Obj>(['board', 'list'])
    return result.ok ? { ok: true, data: parsePorts(result.data) } : result
  })
  ipcMain.handle('cli:boards', (_event, network: unknown) => discover(network === true))

  ipcMain.handle('cli:cores', async (): Promise<CliResult<CoreInfo[]>> => {
    const r = await json<Obj>(['core', 'list'])
    return r.ok ? { ok: true, data: parseCores(r.data) } : r
  })

  ipcMain.handle('cli:core-search', async (_e, q: unknown): Promise<CliResult<CoreInfo[]>> => {
    if (!isQuery(q)) return fail('Недопустимый поисковый запрос.')
    const r = await json<Obj>(['core', 'search', ...(q.trim() ? [q.trim()] : [])])
    return r.ok ? { ok: true, data: parseCores(r.data) } : r
  })

  ipcMain.handle('cli:lib-search', async (_e, q: unknown): Promise<CliResult<LibInfo[]>> => {
    if (!isQuery(q) || !q.trim()) return fail('Введите поисковый запрос (латиница, цифры, пробел, . _ + - :).')
    const r = await json<Obj>(['lib', 'search', q.trim()])
    return r.ok ? { ok: true, data: parseLibs(r.data, false).slice(0, 100) } : r
  })

  ipcMain.handle('cli:lib-list', async (): Promise<CliResult<LibInfo[]>> => {
    const r = await json<Obj>(['lib', 'list'])
    if (!r.ok) return r
    const libs = parseLibs(r.data, true)
    // Если в library.properties нет includes=, arduino-cli не отдаёт provides_includes: берём заголовки верхнего уровня из src.
    await Promise.all(libs.map(async (l) => {
      if (l.includes?.length || !l.installDir) return
      for (const dir of [join(l.installDir, 'src'), l.installDir]) {
        const names = await readdir(dir).catch(() => [] as string[])
        const headers = names.filter((n) => /^[A-Za-z0-9_.+-]+\.(?:h|hpp)$/.test(n)).slice(0, 20)
        if (headers.length) { l.includes = headers; return }
      }
    }))
    return { ok: true, data: libs }
  })

  ipcMain.handle('cli:core-install', (e, id: unknown) => {
    if (!isCoreId(id)) return fail('Недопустимый идентификатор ядра (ожидается вид vendor:arch).')
    return startOp(e.sender, 'core-install', ['core', 'install', id, '--no-color'])
  })

  ipcMain.handle('cli:lib-install', (e, name: unknown) => {
    if (!isLibName(name)) return fail('Недопустимое имя библиотеки.')
    return startOp(e.sender, 'lib-install', ['lib', 'install', name as string, '--no-color'])
  })

  ipcMain.handle('cli:update-index', (e) => startOp(e.sender, 'index-update', ['core', 'update-index', '--no-color']))

  // Явное действие пользователя: прописать в конфиг arduino-cli URL пакетов ESP, затем обновить индекс
  ipcMain.handle('cli:add-esp-urls', (e) => {
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    return startAsyncOp(e.sender, 'index-update', async (ctx) => {
      const config = await capture(f.path, ['config', 'dump', '--format', 'json'], undefined, 20_000, ctx.signal)
      ctx.signal.throwIfAborted()
      if (config.code !== 0) throw new Error((config.stderr || config.stdout).trim() || 'Не удалось прочитать настройки Arduino.')
      for (const url of ESP_URLS) {
        ctx.signal.throwIfAborted()
        if (config.stdout.includes(url)) continue
        const code = await ctx.runCli(['config', 'add', 'board_manager.additional_urls', url])
        if (code !== 0) return code
      }
      ctx.signal.throwIfAborted()
      return ctx.runCli(['core', 'update-index', '--no-color'])
    })
  })

  ipcMain.handle('cli:core-upgrade', (e, id: unknown) => {
    if (!isCoreId(id)) return fail('Недопустимый идентификатор ядра.')
    return startOp(e.sender, 'core-install', ['core', 'upgrade', (id as string).replace(/@.*$/, ''), '--no-color'])
  })

  ipcMain.handle('cli:core-uninstall', (e, id: unknown) => {
    if (!isCoreId(id)) return fail('Недопустимый идентификатор ядра.')
    return startOp(e.sender, 'core-install', ['core', 'uninstall', (id as string).replace(/@.*$/, ''), '--no-color'])
  })

  for (const action of ['upgrade', 'uninstall'] as const) {
    ipcMain.handle(`cli:lib-${action}`, (e, name: unknown, path: unknown) => {
      if (!isLibName(name)) return fail('Недопустимое имя библиотеки.')
      if (typeof path !== 'string' || !path) return fail('Не выбрана папка библиотеки.')
      const f = findCli()
      if (!f) return fail(INSTALL_HELP, true)
      const requested = name.replace(/@.*$/, '')
      return startAsyncOp(e.sender, 'lib-install', async (ctx) => {
        const { dir } = await libraryDirs(f.path, true)
        ctx.signal.throwIfAborted()
        if (!dir || !await matchesLibraryCopy(join(dir, 'libraries'), requested, path)) {
          throw new Error(`Arduino CLI не может однозначно выбрать эту копию «${requested}». Проверьте папку библиотеки.`)
        }
        ctx.signal.throwIfAborted()
        return ctx.runCli(['lib', action, requested, '--no-color'])
      })
    })
  }

  // Все платы установленных ядер (для выбора платы)
  ipcMain.handle('cli:board-listall', async (): Promise<CliResult<BoardEntry[]>> => {
    const r = await json<Obj>(['board', 'listall'])
    if (!r.ok) return r
    const arr: Obj[] = Array.isArray(r.data) ? r.data : (r.data.boards ?? [])
    return {
      ok: true,
      data: arr
        .filter((b) => b.fqbn && !b.hidden)
        .map((b) => ({ name: String(b.name), fqbn: String(b.fqbn), platform: String(b.platform?.id ?? String(b.fqbn).split(':').slice(0, 2).join(':')) }))
    }
  })

  // Параметры платы (config_options): способ загрузки, USB, частота… Значения «selected» — по умолчанию или из FQBN.
  ipcMain.handle('cli:board-details', async (_e, fqbn: unknown): Promise<CliResult<BoardDetails>> => {
    if (!isFqbn(fqbn)) return fail('Недопустимый FQBN платы.')
    const r = await json<Obj>(['board', 'details', '-b', fqbn])
    if (!r.ok) return r
    return { ok: true, data: parseBoardDetails(r.data, fqbn) }
  })

  // Какие адреса пакетов ESP уже прописаны в конфиге arduino-cli
  ipcMain.handle('cli:esp-urls-status', async (): Promise<CliResult<EspUrlsStatus>> => {
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    const out = (await capture(f.path, ['config', 'dump', '--format', 'json'])).stdout
    return { ok: true, data: { esp8266: out.includes(ESP_URLS[0]), esp32: out.includes(ESP_URLS[1]) } }
  })

  // Пользователь вручную указывает arduino-cli (путь выбирается диалогом, не приходит из renderer)
  ipcMain.handle('cli:pick-path', async (e): Promise<CliResult<string | null>> => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined
    const r = await dialog.showOpenDialog(win!, {
      title: 'Укажите arduino-cli',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'arduino-cli.exe', extensions: ['exe'] }, { name: 'Все файлы', extensions: ['*'] }] : []
    })
    if (r.canceled || !r.filePaths[0]) return { ok: true, data: null }
    const chk = await capture(r.filePaths[0], ['version', '--format', 'json'])
    if (chk.code !== 0) return fail('Выбранный файл не похож на arduino-cli (команда version завершилась с ошибкой).')
    try { await setCliPath(r.filePaths[0]) } catch (err) { return fail((err as Error).message) }
    return { ok: true, data: r.filePaths[0] }
  })

  ipcMain.handle('cli:reset-path', async () => {
    await setCliPath(null)
    return true
  })

  ipcMain.handle('cli:compile', async (e, path: unknown, fqbn: unknown) => {
    if (!isFqbn(fqbn)) return fail('Недопустимый FQBN платы.')
    // -v: arduino-cli печатает этапы («Compiling core…»); длинные строки с командами компилятора отбрасываются в startOp
    return withPreparedBuild(e.sender, path, fqbn)
  })

  ipcMain.handle('cli:upload-config', async (_e, path: unknown, fqbn: unknown): Promise<CliResult<string>> => {
    try {
      if (!isFqbn(fqbn)) return fail('Недопустимый FQBN платы.')
      const { root, revision } = openedProject()
      const sketch = await resolveMainSketch(root, path)
      const yaml = await readSketchYaml(sketch.dir) ?? ''
      const config = sketchBuildConfig(yaml)
      if (openedProject().revision !== revision || (config.profile && config.fqbn !== fqbn)) return fail('Проект или плата изменились.')
      if (config.hasPort) return fail('В sketch.yaml задан порт. Для BOOTSEL удалите его и сохраните файл.')
      return { ok: true, data: yamlHash(yaml) }
    } catch (e) { return fail((e as Error).message) }
  })

  ipcMain.handle('cli:profile-port-policy', async (e, path: unknown, fqbn: unknown): Promise<CliResult<{ opId: number; policy: PortPolicy } | null>> => {
    if (!isFqbn(fqbn) || platformOfFqbn(fqbn) !== 'stm32') return fail('Недопустимый FQBN платы STM32.')
    if (current) return busyError()
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    const op = newOperation('upload')
    const wc = e.sender
    const lostDocument = (): void => {
      op.abort.abort()
      if (!op.prepared || current !== op) return
      op.prepared = undefined
      current = null
      op.releasePreparation?.()
    }
    const navigating = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean): void => {
      if (mainFrame && !inPlace) lostDocument()
    }
    wc.on('did-start-navigation', navigating)
    wc.once('render-process-gone', lostDocument)
    wc.once('destroyed', lostDocument)
    op.releasePreparation = () => {
      wc.off('did-start-navigation', navigating)
      wc.off('render-process-gone', lostDocument)
      wc.off('destroyed', lostDocument)
      op.releasePreparation = undefined
    }
    current = op
    const { signal } = op.abort
    let snapshot: BuildSnapshot | undefined
    try {
      const { root, revision } = openedProject()
      const sketch = await resolveMainSketch(root, path)
      const yaml = await readSketchYaml(sketch.dir, signal) ?? ''
      signal.throwIfAborted()
      const config = sketchBuildConfig(yaml)
      if (!config.profile) return { ok: true, data: null }
      if (config.fqbn !== fqbn) return fail('Плата в профиле sketch.yaml изменилась.')
      snapshot = await snapshotSketch(sketch.dir, yaml, signal)
      const r = await capture(f.path, ['compile', '--fqbn', fqbn, '--profile', config.profile, '--show-properties=unexpanded', snapshot.dir], undefined, 90_000, signal)
      signal.throwIfAborted()
      if (openedProject().revision !== revision || (await readSketchYaml(sketch.dir, signal) ?? '') !== yaml) return fail('Настройки sketch.yaml изменились. Повторите загрузку.')
      if (r.code !== 0) return fail('Не удалось прочитать способ загрузки из профиля. Сначала проверьте скетч.')
      const policy = stm32ProfilePortPolicy(r.stdout)
      if (!policy) return fail('Не удалось определить способ загрузки STM32 в профиле.')
      signal.throwIfAborted()
      op.prepared = { owner: e.sender.id, path, fqbn, revision, policy, yaml }
      return { ok: true, data: { opId: op.id, policy } }
    } catch (e) {
      return signal.aborted ? { ok: true, data: null } : fail((e as Error).message)
    } finally {
      await snapshot?.dispose().catch(() => undefined)
      if (!op.prepared) {
        op.releasePreparation?.()
        if (current === op) current = null
      }
    }
  })

  ipcMain.handle('cli:release-profile-upload', (e, opId: unknown) => {
    const op = current
    if (!op || op.id !== opId || op.prepared?.owner !== e.sender.id) return
    op.prepared = undefined
    op.releasePreparation?.()
    op.abort.abort()
    current = null
  })

  // port === null — прошивка без порта (ST-Link/DFU, режим BOOTSEL у RP2040): флаг --port не передаётся
  ipcMain.handle('cli:upload', async (e, path: unknown, fqbn: unknown, port: unknown, confirmedYaml: unknown, preparationId: unknown) => {
    if (!isFqbn(fqbn)) return fail('Недопустимый FQBN платы.')
    if (port !== null && !isPort(port)) return fail('Недопустимое имя порта (ожидается COMn или /dev/...).')
    // compile --upload: собирает (если нужно) и прошивает за один вызов
    return withPreparedBuild(e.sender, path, fqbn, port, confirmedYaml, preparationId)
  })

  ipcMain.handle('cli:cancel', () => {
    if (!current) return false
    current.cancelled = true
    current.abort.abort()
    if (current.prepared) {
      current.prepared = undefined
      current.releasePreparation?.()
      current = null
    } else if (current.child) killTree(current.child, process.platform !== 'win32')
    return true
  })

  // ---- Монитор порта через `arduino-cli monitor` ----
  ipcMain.handle('monitor:start', async (e, port: unknown, baud: unknown): Promise<CliResult<null>> => {
    if (isPort(port) && current?.uploadPort === addressKey(port)) return fail('Идёт прошивка — порт занят.')
    if (process.env['AVRIDE_SIM_MONITOR'] === '1' && isPort(port) && isBaud(baud)) {
      if (simTimer || monitor) return fail('Сначала остановите открытый монитор порта.')
        monitorPort = addressKey(port)
      startSimMonitor(e.sender)
      return { ok: true, data: null }
    }
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    if (!isPort(port)) return fail('Недопустимое имя порта.')
    if (!isBaud(baud)) return fail('Недопустимая скорость порта.')
    const address = isSerialAlias(port) ? await resolveSerialAlias(port) : port
    if (!address) return fail('Последовательный порт отключён. Подключите плату и повторите попытку.')
    if (current?.uploadPort === addressKey(address)) return fail('Идёт прошивка — порт занят.')
    if (monitor || simTimer) return fail('Сначала остановите открытый монитор порта.')
    const wc = e.sender
    const child = spawn(f.path, ['monitor', '--port', address, '--config', `baudrate=${baud}`, '--quiet', '--no-color'], {
      windowsHide: true,
      shell: false,
      detached: process.platform !== 'win32'
    })
    monitor = child
    monitorPort = addressKey(address)
    child.stdin.on('error', (err) => send(wc, 'monitor:data', { text: String(err) + '\n', stream: 'stderr' }))
    child.stdout.setEncoding('utf8').on('data', (text: string) => send(wc, 'monitor:data', { text, stream: 'stdout' }))
    child.stderr.setEncoding('utf8').on('data', (text: string) => send(wc, 'monitor:data', { text, stream: 'stderr' }))
    const closed = (): void => {
      if (monitor !== child) return
      monitor = null
      monitorPort = null
      monitorClosing = false
      send(wc, 'monitor:closed', null)
    }
    child.on('error', (err) => {
      send(wc, 'monitor:data', { text: `Не удалось запустить монитор: ${String(err)}\n`, stream: 'stderr' })
      closed()
    })
    child.on('close', closed)
    return { ok: true, data: null }
  })

  ipcMain.handle('monitor:send', async (_e, text: unknown): Promise<boolean> => {
    if (!monitor || monitorClosing || monitor.killed || typeof text !== 'string' || text.length > 4096) return false
    const input = monitor.stdin
    return input ? writeStream(input, text, () => monitor?.stdin === input && !monitorClosing) : false
  })

  ipcMain.handle('monitor:stop', () => {
    stopMonitor()
    return true
  })
}

export function shutdownCli(): void {
  stopMonitor()
  if (current) {
    current.abort.abort()
    if (current.child) killTree(current.child, process.platform !== 'win32')
  }
}
