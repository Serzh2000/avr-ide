import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { readFile, readdir } from 'fs/promises'
import { join } from 'path'
import { findCli, INSTALL_HELP, statusFromPath } from './binary'
import { setCliPath } from '../files/store'
import { openedProject } from '../files/ipc'
import { hasUploadDefaults, SKETCH_YAML } from '../files/sketchyaml'
import { parseBoardDetails } from './details'
import { resolveMainSketch } from './sketch'
import { ARCH_HEADERS, duplicateLibraryNames, findArchShadowed, findShadowedLibraries, pinArgs, shadowNote } from '../libs/shadowing'
import type { ShadowedLibrary } from '../libs/shadowing'
import { defaultProfile } from '../libs/dependencies'
import { readLibraryRequests } from '../libs/project-dependencies'
import { isBaud, isCoreId, isFqbn, isLibName, isPort, isQuery, isUrl } from './validate'
import type { BoardDetails, BoardEntry, CliResult, CliStatus, CoreInfo, EspUrlsStatus, LibInfo, OpKind, PortInfo } from './types'

const ESP_URLS = [
  'https://arduino.esp8266.com/stable/package_esp8266com_index.json',
  'https://espressif.github.io/arduino-esp32/package_esp32_index.json'
]

const fail = (error: string, notFound = false): { ok: false; error: string; notFound?: boolean } => ({ ok: false, error, notFound })

// ---------- Запуск процессов ----------

/** Дерево процессов на Windows убивается через taskkill (аргументы массивом). */
function killTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    child.kill('SIGTERM')
  }
}

export interface Captured { code: number | null; stdout: string; stderr: string }

/** Запуск с накоплением вывода (для команд с --format json). */
export function capture(bin: string, args: string[], env?: Record<string, string>, timeoutMs = 0): Promise<Captured> {
  return new Promise((resolve) => {
    const c = spawn(bin, args, { windowsHide: true, shell: false, env: env ? { ...process.env, ...env } : process.env })
    let stdout = ''
    let stderr = ''
    c.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d))
    c.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d))
    const timer = timeoutMs > 0 ? setTimeout(() => {
      resolve({ code: -1, stdout, stderr: 'arduino-cli не ответил вовремя. Проверьте подключение к интернету и повторите попытку.' })
      killTree(c)
    }, timeoutMs) : undefined
    const finish = (result: Captured): void => { clearTimeout(timer); resolve(result) }
    c.on('error', (e) => finish({ code: -1, stdout, stderr: stderr + String(e) }))
    c.on('close', (code) => finish({ code, stdout, stderr }))
  })
}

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
interface Operation { id: number; kind: OpKind; child: ChildProcess | null; abort: AbortController; cancelled: boolean }
let current: Operation | null = null
let monitor: ChildProcess | null = null
const busyError = (): ReturnType<typeof fail> => fail('Уже выполняется другая операция. Дождитесь окончания или нажмите «Отмена».')
const newOperation = (kind: OpKind): Operation => ({ id: ++opSeq, kind, child: null, abort: new AbortController(), cancelled: false })

function send(wc: WebContents, channel: string, payload: unknown): void {
  if (!wc.isDestroyed()) wc.send(channel, payload)
}

/** Бронируем операцию до чтения файлов проекта. Отмена не запускает CLI. */
async function withPreparedBuild(wc: WebContents, path: unknown, fqbn: string, port?: string | null): Promise<CliResult<{ opId: number }>> {
  if (current) return busyError()
  const kind = port === undefined ? 'compile' : 'upload'
  const op = newOperation(kind)
  const { signal } = op.abort
  current = op
  try {
    const { root, revision } = openedProject()
    const sketch = await resolveMainSketch(root, path)
    signal.throwIfAborted()
    let yaml = ''
    try { yaml = await readFile(join(sketch.dir, SKETCH_YAML), { encoding: 'utf8', signal }) } catch (e) {
      if (port === null && (e as NodeJS.ErrnoException).code !== 'ENOENT' && !signal.aborted) {
        return fail('Не удалось прочитать sketch.yaml. Проверьте файл и повторите загрузку.')
      }
    }
    signal.throwIfAborted()
    if (port === null && hasUploadDefaults(yaml)) {
      return fail('В sketch.yaml задан порт или профиль по умолчанию. Для загрузки без COM-порта удалите default_port или default_profile и сохраните файл.')
    }
    const pin = await pinnedLibraries(fqbn, sketch.dir, yaml, signal)
    signal.throwIfAborted()
    const checked = await resolveMainSketch(root, path)
    signal.throwIfAborted()
    if (openedProject().revision !== revision || checked.dir !== sketch.dir || checked.file !== sketch.file) {
      return fail('Открытый скетч сменился. Запустите сборку или загрузку заново.')
    }
    const args = ['compile', ...(kind === 'upload' ? ['--upload'] : []), '-v', '--fqbn', fqbn,
      ...pin.args, ...(port ? ['--port', port] : []), '--no-color', checked.dir]
    return startOp(wc, kind, args, pin.note, op)
  } catch (e) {
    if (signal.aborted) {
      send(wc, 'cli:done', { opId: op.id, kind, code: null, cancelled: true })
      return { ok: true, data: { opId: op.id } }
    }
    return fail(e instanceof Error ? e.message : String(e))
  } finally {
    if (current === op && !op.child) current = null
  }
}

let userDirCache: { bin: string; dir: string | undefined; data: string | undefined; at: number } | null = null
async function libraryDirs(bin: string, fresh = false): Promise<{ dir?: string; data?: string }> {
  if (fresh || !userDirCache || userDirCache.bin !== bin || Date.now() - userDirCache.at > 5 * 60_000) {
    const first = async (key: string): Promise<string> => {
      const r = await capture(bin, ['config', 'get', key], undefined, 8000)
      return r.code === 0 ? r.stdout.trim().split(/\r?\n/)[0]?.trim() ?? '' : ''
    }
    const [dir, data] = await Promise.all([first('directories.user'), first('directories.data')])
    userDirCache = { bin, dir: dir || undefined, data: data || undefined, at: Date.now() }
  }
  return userDirCache
}

/**
 * Закрепить нужные библиотеки (см. libs/shadowing): актуальные сетевые, если рядом лежат старые копии,
 * и подходящие плате, если заголовок перехватывает библиотека для другой платы (ServoESP32 вместо Servo на Uno).
 */
async function pinnedLibraries(fqbn: string, root: string, yaml: string, signal: AbortSignal): Promise<{ args: string[]; note?: string }> {
  try {
    const f = findCli()
    if (!f || defaultProfile(yaml)) return { args: [] }
    const declared = await readLibraryRequests(root, signal)
    signal.throwIfAborted()
    const dirs = await libraryDirs(f.path)
    signal.throwIfAborted()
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
    if (!all.length) return { args: [] }
    return { args: pinArgs(all), note: notes.join('\n') }
  } catch {
    return { args: [] }
  }
}

function startOp(wc: WebContents, kind: OpKind, args: string[], note?: string, reserved?: Operation): CliResult<{ opId: number }> {
  const f = findCli()
  if (!f) return fail(INSTALL_HELP, true)
  if (current && current !== reserved) return busyError()
  // Порт нельзя держать открытым во время прошивки
  if (kind === 'upload') stopMonitor()

  const op = reserved ?? newOperation(kind)
  const opId = op.id
  const child = spawn(f.path, args, { windowsHide: true, shell: false })
  op.child = child
  current = op
  if (note) send(wc, 'cli:log', { opId, stream: 'info', text: note + '\n' })
  send(wc, 'cli:log', { opId, stream: 'info', text: `$ arduino-cli ${args.join(' ')}\n` })
  // При сборке (-v) stdout полон длинных команд компилятора: оставляем этапы и короткие строки, а прогресс показываем счётчиком файлов
  const quiet = kind === 'compile' || kind === 'upload'
  let carry = ''
  let skipped = 0
  const onOut = (text: string): void => {
    if (!quiet) return void send(wc, 'cli:log', { opId, stream: 'stdout', text })
    carry += text
    const lines = carry.split(/\r?\n/)
    carry = lines.pop() ?? ''
    const keep: string[] = []
    for (const l of lines) {
      if (l.length > 240) { skipped++; if (skipped % 25 === 0) keep.push(`[файлов обработано: ${skipped}]`) } else keep.push(l)
    }
    if (keep.length) send(wc, 'cli:log', { opId, stream: 'stdout', text: keep.join('\n') + '\n' })
  }
  child.stdout.setEncoding('utf8').on('data', onOut)
  child.stderr.setEncoding('utf8').on('data', (text: string) => send(wc, 'cli:log', { opId, stream: 'stderr', text }))
  let finished = false
  const done = (code: number | null): void => {
    if (finished) return
    finished = true
    if (current === op) current = null
    send(wc, 'cli:done', { opId, kind, code, cancelled: op.cancelled })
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
        const child = spawn(f.path, args, { windowsHide: true, shell: false, env: env ? { ...process.env, ...env } : process.env })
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
  }
  if (monitor) {
    killTree(monitor)
    monitor = null
  }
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

  ipcMain.handle('cli:boards', async (_event, network: unknown): Promise<CliResult<PortInfo[]>> => {
    if (network !== true) return localSerialPorts()
    const [local, discovered] = await Promise.all([localSerialPorts(), json<Obj>(['board', 'list'])])
    if (!discovered.ok) return local.ok ? local : discovered
    const ports = new Map((local.ok ? local.data : []).map((port) => [port.address, port]))
    for (const port of parsePorts(discovered.data)) ports.set(port.address, port)
    return { ok: true, data: [...ports.values()] }
  })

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
  ipcMain.handle('cli:add-esp-urls', async (e) => {
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    const have = (await capture(f.path, ['config', 'dump', '--format', 'json'])).stdout
    for (const u of ESP_URLS) {
      if (!isUrl(u)) return fail('Внутренняя ошибка: некорректный URL.')
      if (have.includes(u)) continue
      const r = await capture(f.path, ['config', 'add', 'board_manager.additional_urls', u])
      if (r.code !== 0) return fail((r.stderr || r.stdout).trim())
    }
    return startOp(e.sender, 'index-update', ['core', 'update-index', '--no-color'])
  })

  ipcMain.handle('cli:core-upgrade', (e, id: unknown) => {
    if (!isCoreId(id)) return fail('Недопустимый идентификатор ядра.')
    return startOp(e.sender, 'core-install', ['core', 'upgrade', (id as string).replace(/@.*$/, ''), '--no-color'])
  })

  ipcMain.handle('cli:core-uninstall', (e, id: unknown) => {
    if (!isCoreId(id)) return fail('Недопустимый идентификатор ядра.')
    return startOp(e.sender, 'core-install', ['core', 'uninstall', (id as string).replace(/@.*$/, ''), '--no-color'])
  })

  ipcMain.handle('cli:lib-upgrade', (e, name: unknown) => {
    if (!isLibName(name)) return fail('Недопустимое имя библиотеки.')
    return startOp(e.sender, 'lib-install', ['lib', 'upgrade', (name as string).replace(/@.*$/, ''), '--no-color'])
  })

  ipcMain.handle('cli:lib-uninstall', (e, name: unknown) => {
    if (!isLibName(name)) return fail('Недопустимое имя библиотеки.')
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    const requested = (name as string).replace(/@.*$/, '')
    return startAsyncOp(e.sender, 'lib-install', async (ctx) => {
      const { dir } = await libraryDirs(f.path, true)
      if (!dir) throw new Error('Не удалось определить папку библиотек Arduino.')
      ctx.signal.throwIfAborted()
      if ((await duplicateLibraryNames(join(dir, 'libraries'))).includes(requested.toLowerCase())) {
        throw new Error(`Есть несколько библиотек «${requested}». Откройте нужную папку, чтобы выбрать копию.`)
      }
      return ctx.runCli(['lib', 'uninstall', requested, '--no-color'])
    })
  })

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
    setCliPath(r.filePaths[0])
    return { ok: true, data: r.filePaths[0] }
  })

  ipcMain.handle('cli:reset-path', () => {
    setCliPath(null)
    return true
  })

  ipcMain.handle('cli:compile', async (e, path: unknown, fqbn: unknown) => {
    if (!isFqbn(fqbn)) return fail('Недопустимый FQBN платы.')
    // -v: arduino-cli печатает этапы («Compiling core…»); длинные строки с командами компилятора отбрасываются в startOp
    return withPreparedBuild(e.sender, path, fqbn)
  })

  // port === null — прошивка без порта (ST-Link/DFU, режим BOOTSEL у RP2040): флаг --port не передаётся
  ipcMain.handle('cli:upload', async (e, path: unknown, fqbn: unknown, port: unknown) => {
    if (!isFqbn(fqbn)) return fail('Недопустимый FQBN платы.')
    if (port !== null && !isPort(port)) return fail('Недопустимое имя порта (ожидается COMn или /dev/...).')
    // compile --upload: собирает (если нужно) и прошивает за один вызов
    return withPreparedBuild(e.sender, path, fqbn, port)
  })

  ipcMain.handle('cli:cancel', () => {
    if (!current) return false
    current.cancelled = true
    current.abort.abort()
    if (current.child) killTree(current.child)
    return true
  })

  // ---- Монитор порта через `arduino-cli monitor` ----
  ipcMain.handle('monitor:start', (e, port: unknown, baud: unknown): CliResult<null> => {
    if (process.env['AVRIDE_SIM_MONITOR'] === '1' && isPort(port) && isBaud(baud)) {
      stopMonitor()
      startSimMonitor(e.sender)
      return { ok: true, data: null }
    }
    const f = findCli()
    if (!f) return fail(INSTALL_HELP, true)
    if (!isPort(port)) return fail('Недопустимое имя порта.')
    if (!isBaud(baud)) return fail('Недопустимая скорость порта.')
    if (current?.kind === 'upload') return fail('Идёт прошивка — порт занят.')
    stopMonitor()
    const wc = e.sender
    const child = spawn(f.path, ['monitor', '--port', port, '--config', `baudrate=${baud}`, '--quiet', '--no-color'], {
      windowsHide: true,
      shell: false
    })
    monitor = child
    child.stdout.setEncoding('utf8').on('data', (text: string) => send(wc, 'monitor:data', { text, stream: 'stdout' }))
    child.stderr.setEncoding('utf8').on('data', (text: string) => send(wc, 'monitor:data', { text, stream: 'stderr' }))
    const closed = (): void => {
      if (monitor === child) monitor = null
      send(wc, 'monitor:closed', null)
    }
    child.on('error', (err) => {
      send(wc, 'monitor:data', { text: `Не удалось запустить монитор: ${String(err)}\n`, stream: 'stderr' })
      closed()
    })
    child.on('close', closed)
    return { ok: true, data: null }
  })

  ipcMain.handle('monitor:send', (_e, text: unknown): boolean => {
    if (!monitor || typeof text !== 'string' || text.length > 4096) return false
    return monitor.stdin?.write(text) ?? false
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
    if (current.child) killTree(current.child)
  }
}
