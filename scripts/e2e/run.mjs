// Раннер сквозных тестов интерфейса.
//   node scripts/e2e/run.mjs            быстрые сценарии
//   node scripts/e2e/run.mjs --full     + сценарии с долгими компиляциями и установкой ядра
//   node scripts/e2e/run.mjs --only a,b запустить только указанные сценарии (по id)
// Каждый сценарий получает собственный экземпляр приложения и временные данные.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ARTIFACTS, ROOT, ensureBuilt, launch } from './lib/app.mjs'

const args = process.argv.slice(2)
const full = args.includes('--full')
const onlyValue = args.find((a) => a.startsWith('--only='))?.slice(7) ?? (args.includes('--only') ? args[args.indexOf('--only') + 1] ?? '' : undefined)
const only = onlyValue?.split(',').map((id) => id.trim()).filter(Boolean) ?? []

const dir = join(ROOT, 'scripts', 'e2e', 'scenarios')
const files = readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()
const scenarios = []
for (const f of files) scenarios.push((await import(pathToFileURL(join(dir, f)).href)).default)
const unknown = only.filter((id) => !scenarios.some((s) => s.id === id))
if (unknown.length || (onlyValue !== undefined && !only.length)) {
  console.error(unknown.length ? `Неизвестные сценарии: ${unknown.join(', ')}` : 'После --only укажите сценарии через запятую.')
  process.exit(2)
}
const chosen = scenarios.filter((s) => (only.length ? only.includes(s.id) : full || !s.full))

try { if (chosen.some((s) => !s.missingPrerequisite)) ensureBuilt() } catch (e) { console.error(String(e.message)); process.exit(2) }
mkdirSync(ARTIFACTS, { recursive: true })

const results = []
for (const s of chosen) {
  if (s.missingPrerequisite) {
    results.push({ s, status: 'SKIP', reason: s.missingPrerequisite })
    console.log(`SKIP [${s.id}] ${s.title}\n       ${s.missingPrerequisite}`)
    continue
  }
  const t0 = Date.now()
  let app = null
  let status = 'OK'
  let reason = ''
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`сценарий не уложился в ${Math.round(ms / 1000)} с`)), ms))])
  try {
    app = await launch({ arduino: s.arduino, files: s.files, projects: s.projects, env: s.env, hardware: s.hardware })
    await withTimeout(s.run({ app, page: app.page, sketchbook: app.sketchbook, tmp: app.tmp, log: (m) => console.log('    · ' + m) }), s.timeout ?? 120000)
  } catch (e) {
    status = 'FAIL'
    reason = String(e.message ?? e)
    if (app) {
      try {
        await withTimeout((async () => {
          await app.cdp.send('Page.bringToFront')
          await app.page.shot(join(ARTIFACTS, `${s.id}.png`))
        })(), 8000)
      } catch { /* окно недоступно */ }
      const buildLog = await withTimeout(app.page.eval('window.__avrStores?.useBuild?.getState().log.slice(-6000) ?? ""'), 2000).catch(() => '')
      writeFileSync(join(ARTIFACTS, `${s.id}.log`), `${reason}\n\n--- ошибки страницы ---\n${app.consoleErrors.join('\n')}\n\n--- журнал сборки ---\n${buildLog}\n\n--- вывод процесса ---\n${app.log()}\n`)
    }
  } finally {
    try { if (app) await app.close() } finally { s.cleanup?.() }
  }
  const sec = ((Date.now() - t0) / 1000).toFixed(1)
  results.push({ s, status, reason })
  console.log(`${status === 'OK' ? 'OK  ' : 'FAIL'} [${s.id}] ${s.title} (${sec} с)${reason ? '\n       ' + reason.split('\n').join('\n       ') : ''}`)
}

const bad = results.filter((r) => r.status === 'FAIL')
const skipped = results.filter((r) => r.status === 'SKIP')
console.log(`\nИтого: ${results.length - bad.length - skipped.length} из ${results.length} успешно.` +
  (skipped.length ? ` Пропущены: ${skipped.map((r) => r.s.id).join(', ')}.` : '') +
  (bad.length ? ` Упали: ${bad.map((r) => r.s.id).join(', ')}. Скриншоты и логи: ${ARTIFACTS}` : ''))
process.exit(bad.length || skipped.some((r) => only.includes(r.s.id)) ? 1 : 0)
