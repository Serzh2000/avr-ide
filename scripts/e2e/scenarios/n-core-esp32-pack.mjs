import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, rmTemp } from '../lib/app.mjs'
import { assert, assertIncludes, readText } from '../lib/kit.mjs'
import { sleep } from '../lib/cdp.mjs'

const release = join(ROOT, 'release')
const archive = existsSync(release) ? readdirSync(release)
  .filter((name) => /^AVR-IDE-core-esp32-[\w.+-]+\.zip$/.test(name))
  .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0] : undefined
const packName = archive?.slice(0, -4)
let extracted
let version

export default {
  id: 'n',
  title: '[full] ESP32 из ВНЕШНЕГО пакета (release/AVR-IDE-core-esp32-…) БЕЗ ИНТЕРНЕТА → проект → сборка (нужен собранный пакет, иначе пропуск)',
  full: true,
  arduino: 'empty',
  timeout: 45 * 60 * 1000,
  missingPrerequisite: archive ? null : 'Пакет ESP32 не собран. Запустите npm run build:cores -- esp32.',
  get env() {
    extracted = mkdtempSync(join(tmpdir(), 'avride-core-zip-'))
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe') : 'tar'
    const result = spawnSync(tar, ['-xf', join(release, archive), '-C', extracted], { encoding: 'utf8', timeout: 5 * 60 * 1000 })
    if (result.error || result.status !== 0) throw new Error('Не удалось распаковать релизный ZIP: ' + (result.error ?? result.stderr))
    version = JSON.parse(readText(join(extracted, packName, 'manifest.json'))).version
    return { ARDUINO_NETWORK_PROXY: 'http://127.0.0.1:1', AVRIDE_CORES_DIRS: extracted }
  },
  cleanup() { if (extracted) rmTemp(extracted) },
  async run({ page, sketchbook, app, log }) {
    await page.click('[data-testid=start-create]')
    await page.click('[data-testid=project-kind-arduino]')
    await page.waitExists('[data-testid=wizard]')
    await page.waitExists('[data-testid=wz-board]', { timeout: 60000, what: 'список плат в мастере' })
    await page.fill('[data-testid=wz-search]', 'esp32')
    await page.click('[data-testid=wz-board][data-fqbn="esp32:esp32:esp32"]')
    const row = `[data-testid=wz-external-pack][data-version="${version}"]`
    await page.waitExists(row, { timeout: 30000, what: 'внешний пакет ESP32 нужной версии найден' })
    await page.click({ sel: row + ' button', text: 'Установить внешний комплект' })
    const dialog = '[role="dialog"][aria-label="Установить внешний комплект?"]'
    await page.waitExists(dialog, { what: 'подтверждение источника' })
    const confirmation = await page.text(dialog)
    assertIncludes(confirmation, version, 'версия пакета указана перед установкой')
    assertIncludes(confirmation, 'Адрес из комплекта:', 'адрес из манифеста указан перед установкой')
    assertIncludes(confirmation, 'Издатель не подтверждён', 'непроверенный издатель явно указан')
    await page.click({ within: dialog, sel: 'button', re: '^Установить\\s*$' })

    const t0 = Date.now()
    let last = ''
    for (;;) {
      const st = await page.eval(`(() => { const c = document.querySelector('[data-testid=wz-core]'); return c ? { state: c.dataset.state, text: c.innerText.replace(/\\s+/g, ' ').slice(0, 220) } : null })()`)
      if (st && st.text !== last) { last = st.text; log(`${Math.round((Date.now() - t0) / 1000)} с: ${st.state}: ${st.text.slice(0, 140)}`) }
      if (st?.state === 'installed') break
      if (st?.state === 'failed') throw new Error('установка ESP32 из пакета не удалась: ' + st.text)
      if (Date.now() - t0 > 40 * 60 * 1000) throw new Error('установка не завершилась за 40 минут: ' + st?.text)
      await sleep(2000)
    }
    log(`ESP32 установлен из пакета за ${Math.round((Date.now() - t0) / 1000)} с`)
    assert(readdirSync(join(app.ard.data, 'packages', 'esp32', 'hardware', 'esp32')).includes(version), 'установлена выбранная версия ядра ESP32')
    const leftovers = readdirSync(join(app.ard.dl, 'packages')).filter((f) => /esp|xtensa|riscv|openocd|mk(spiffs|littlefs)|dfu-util/i.test(f))
    assert(leftovers.length === 0, 'временные копии архивов удалены из staging: ' + leftovers.join(', '))

    await page.click('[data-testid=wz-next]')
    await page.waitExists('[data-testid=wz-name]')
    await page.fill('[data-testid=wz-name]', 'KitEsp32')
    await page.waitFor(`!document.querySelector('[data-testid=wz-create]').disabled`, { what: 'кнопка «Создать» доступна' })
    await page.click('[data-testid=wz-create]')
    await page.waitExists('[data-testid=header]', { timeout: 15000, what: 'открыт проект' })
    assertIncludes(readText(join(sketchbook, 'KitEsp32', 'sketch.yaml')), 'default_fqbn: esp32:esp32:esp32', 'sketch.yaml')
    await page.waitFor(`!document.querySelector('[data-testid=hdr-verify]')?.disabled`, { timeout: 30000, what: 'кнопка «Проверить» доступна' })
    await page.click('[data-testid=hdr-verify]')
    await page.waitFor(`/Собрано|Ошибка сборки/.test(document.querySelector('[data-testid=statusbar]')?.innerText ?? '')`, { timeout: 15 * 60 * 1000, interval: 2000, what: 'сборка для ESP32 завершилась' })
    assertIncludes(await page.text('[data-testid=statusbar]'), 'Собрано', 'сборка ESP32 без интернета успешна')
    log('ESP32: ' + (await page.text('[data-testid=statusbar]')).split('\n').find((l) => l.includes('Собрано')))
  }
}
