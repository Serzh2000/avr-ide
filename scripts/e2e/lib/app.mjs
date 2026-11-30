// Запуск собранного приложения Electron с изолированными данными и подключение к нему по CDP.
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Cdp, Page, sleep } from './cdp.mjs'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const ARTIFACTS = join(ROOT, 'scripts', 'e2e', 'artifacts')
/** Готовая изолированная среда arduino-cli (ядро ESP32 + библиотеки ESPUI) */
export const ARD2 = join(tmpdir(), 'ard2')

function newestMtime(dir) {
  let m = statSync(dir).mtimeMs
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    m = Math.max(m, e.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs)
  }
  return m
}

/** Собирает приложение, если исходники новее сборки. */
export function ensureBuilt() {
  const out = join(ROOT, 'out', 'main', 'index.js')
  const renderer = join(ROOT, 'out', 'renderer', 'index.html')
  const changed = ['src', 'data'].map((dir) => newestMtime(join(ROOT, dir))).concat(
    ['package.json', 'package-lock.json', 'electron.vite.config.ts', 'tsconfig.json'].map((file) => statSync(join(ROOT, file)).mtimeMs))
  const stale = !existsSync(out) || !existsSync(renderer) || Math.max(...changed) > Math.min(statSync(out).mtimeMs, statSync(renderer).mtimeMs)
  if (!stale) return false
  console.log('Сборка приложения (npm run build)…')
  const r = spawnSync('npm run build', { cwd: ROOT, shell: true, stdio: 'inherit' })
  if (r.status !== 0) throw new Error('npm run build завершился с ошибкой')
  return true
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) })
    s.on('error', rej)
  })
}

/** Убивает процесс и его потомков по PID (taskkill /T), только по PID. */
export function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  else { try { process.kill(pid, 'SIGKILL') } catch { /* уже завершён */ } }
}

export function rmTemp(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch { /* занято — не страшно */ }
}

/**
 * Запускает приложение.
 * opts.arduino: 'empty' | 'ard2' (готовая среда с ядром esp32) | 'clean-libraries' (индексы и встроенные инструменты, без библиотек)
 * opts.files: { 'имя/в/папке/скетчей': 'содержимое' } — заготовки проектов в папке скетчей
 * opts.projects: ['Имя', …] — какие из них показать в «Недавних»
 * opts.hardware: { 'путь/в/каталоге/user': 'содержимое' } — свои платформы (hardware/<vendor>/<arch>/boards.txt) в пустой среде arduino-cli;
 *   встроенные инструменты (discovery) берутся из готовой среды ard2, чтобы не качать их из сети
 */
export async function launch(opts = {}) {
  // сразу после сборки первые запуски иногда не успевают загрузить интерфейс (антивирус проверяет свежие файлы, холодный кэш) — перезапускаем
  let lastErr
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await launchOnce(opts) } catch (e) {
      lastErr = e
      if (!/загрузка интерфейса|не открыло порт|завершилось при запуске/.test(String(e.message))) throw e
      console.log(`    · запуск не удался (попытка ${attempt}): ${String(e.message).split(String.fromCharCode(10))[0]}`)
    }
  }
  throw lastErr
}

async function launchOnce(opts = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'avride-e2e-'))
  const userData = join(tmp, 'userData')
  const sketchbook = join(tmp, 'sketchbook')
  mkdirSync(userData, { recursive: true })
  mkdirSync(sketchbook, { recursive: true })
  // Папка скетчей в настройках приложения — временная, чтобы не писать в Documents\Arduino пользователя
  for (const [rel, content] of Object.entries(opts.files ?? {})) {
    const p = join(sketchbook, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  // opts.projects — имена готовых папок из files; попадают в «Недавние» на стартовом экране
  const recent = (opts.projects ?? []).map((n, i) => ({ path: join(sketchbook, n), lastOpened: Date.now() - i * 1000 }))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ cliPath: null, sketchbookDir: sketchbook, recent }))
  const ard = opts.arduino === 'ard2'
    ? { data: join(ARD2, 'data'), user: join(ARD2, 'user'), dl: join(ARD2, 'dl') }
    : { data: join(tmp, 'ard', 'data'), user: join(tmp, 'ard', 'user'), dl: join(tmp, 'ard', 'dl') }
  if (opts.arduino !== 'ard2') for (const d of Object.values(ard)) mkdirSync(d, { recursive: true })
  for (const [rel, content] of Object.entries(opts.hardware ?? {})) {
    const p = join(ard.user, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  if ((opts.hardware || opts.arduino === 'clean-libraries') && existsSync(join(ARD2, 'data', 'packages', 'builtin'))) {
    cpSync(join(ARD2, 'data', 'packages', 'builtin'), join(ard.data, 'packages', 'builtin'), { recursive: true })
    for (const f of ['inventory.yaml', 'package_index.json', 'package_index.json.sig', 'library_index.json', 'library_index.json.sig']) if (existsSync(join(ARD2, 'data', f))) cpSync(join(ARD2, 'data', f), join(ard.data, f))
  }

  const port = await freePort()
  const env = { ...process.env, AVRIDE_E2E: '1', AVRIDE_E2E_NODE: process.execPath, AVRIDE_SIM_MONITOR: '1', ARDUINO_DIRECTORIES_DATA: ard.data, ARDUINO_DIRECTORIES_USER: ard.user, ARDUINO_DIRECTORIES_DOWNLOADS: ard.dl, ...(opts.env ?? {}) }
  delete env.ELECTRON_RENDERER_URL
  delete env.ELECTRON_RUN_AS_NODE
  // AVRIDE_E2E_EXE — проверить установленную сборку («AVR IDE.exe» из установщика) теми же сценариями
  const packaged = process.env.AVRIDE_E2E_EXE
  const exe = packaged || join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  const child = spawn(exe, [
    ...(packaged ? [] : ['.']), `--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${userData}`,
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion'
  ], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', (d) => { log += d })
  child.stderr.on('data', (d) => { log += d })
  let exited = false
  child.on('exit', () => { exited = true })

  const close = async () => {
    try { cdp?.close() } catch { /* */ }
    killTree(child.pid)
    for (let i = 0; i < 20 && !exited; i++) await sleep(100)
    rmTemp(tmp)
  }

  let cdp = null
  try {
    let target = null
    const t0 = Date.now()
    while (!target) {
      if (exited) throw new Error('приложение завершилось при запуске:\n' + log.slice(-800))
      if (Date.now() - t0 > 30000) throw new Error('приложение не открыло порт отладки за 30 с')
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
        target = list.find((t) => t.type === 'page' && t.url.startsWith('file:'))
      } catch { /* ещё не готово */ }
      if (!target) await sleep(200)
    }
    cdp = await Cdp.connect(target.webSocketDebuggerUrl)
    const page = new Page(cdp)
    const consoleErrors = []
    cdp.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    })
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    // окно запущено без фокуса (AVRIDE_E2E): страница должна вести себя как активная
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('#root')?.children.length`, { timeout: 30000, what: 'загрузка интерфейса' })
    return { page, cdp, tmp, sketchbook, userData, pid: child.pid, port, close, consoleErrors, log: () => log, ard }
  } catch (e) {
    await close()
    throw e
  }
}
