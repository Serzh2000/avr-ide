import { join } from 'node:path'
import { assert, assertIncludes, openRecent, waitFile } from '../lib/kit.mjs'
import { sleep } from '../lib/cdp.mjs'

const INO = 'void setup() {\n}\n\nvoid loop() {\n}\n'

export default {
  id: 'an',
  title: 'Мастер ESPUI: сам открывается, тот же путь по шагам, подключение к скетчу',
  arduino: 'ard2',
  files: { 'UWiz/UWiz.ino': INO, 'UWiz/sketch.yaml': 'default_fqbn: esp32:esp32:esp32\n' },
  projects: ['UWiz'],
  async run({ page, sketchbook, log }) {
    const shots = process.env.WZ_SHOTS
    const dir = join(sketchbook, 'UWiz')
    const shot = async (name) => { if (shots) { await sleep(400); await page.shot(join(shots, `espui-wizard-${name}.png`)).catch(() => {}) } }
    await openRecent({ page }, 'UWiz')
    await page.click('[data-testid=act-page]')
    await page.waitExists('[data-testid=wz]', { what: 'мастер открылся по кнопке «Веб-страница»' })
    // Для ESP32 по умолчанию — пульт ESPUI
    assert(await page.eval(`document.querySelector('[data-testid=wz-target-espui]').getAttribute('aria-pressed') === 'true'`), 'по умолчанию выбран пульт')
    await page.click('[data-testid=wz-target-espui]')
    // У ESPUI нет подзаголовка
    assert(!(await page.text('[data-testid=wz-page-start]')).includes('подзаголовок'), 'без подзаголовка')
    await page.click('[data-testid=wz-starter-meteo]')
    await page.waitExists('[data-testid=wz-page-items]')
    await page.click('[data-testid=wz-add-switch]')
    assert((await page.eval('document.querySelectorAll("[data-testid=wz-item]").length')) === 4, 'набор + переключатель')
    await page.click('[data-testid=wz-next]')
    await page.waitExists('[data-testid=wz-page-links]')
    await page.click('[data-testid=wz-next]')
    await page.waitExists('[data-testid=wz-page-wifi]')
    await page.click('[data-testid=wz-next]')
    await page.waitExists('[data-testid=wz-page-look]')
    const look = await page.text('[data-testid=wz-page-look]')
    assert(!look.includes('Как на телефоне'), 'у ESPUI только светлая и тёмная тема')
    await page.click({ sel: '[data-testid=wz-page-look] .pw-seg button', text: 'Тёмная' })
    await page.waitExists('[data-testid=wz-preview]')
    await shot('look')
    await page.click('[data-testid=wz-next]')
    await page.waitExists('[data-testid=wz-page-done]')
    assertIncludes(await page.text('[data-testid=wz-page-done]'), 'Всё готово', 'без проблем')
    await shot('done')

    await page.click('[data-testid=wz-finish]')
    await page.waitGone('[data-testid=wz]')
    await page.waitExists('[data-testid=uib-insert-confirm]', { what: 'диалог подключения ESPUI' })
    await page.click('[data-testid=uib-insert-confirm]')
    await page.waitExists('[data-testid=uib-insert-result].ok', { what: 'страница ESPUI подключена' })
    const json = await waitFile(join(dir, 'ui.json'), '"wizard"')
    assertIncludes(json, 'Моя метеостанция', 'название из мастера')
    assertIncludes(json, '"preset": "dark"', 'тёмная тема')
    const header = await waitFile(join(dir, 'ui_generated.h'), 'ESPUI')
    assertIncludes(header, 'temperatura', 'переменная датчика объявлена страницей')
    await page.click({ sel: '.uib-modal button', text: 'Закрыть' })
    assert((await page.eval('document.querySelectorAll("[data-testid=uib] .uib-canvas, [data-testid=uib]").length')) > 0, 'редактор ESPUI на месте')
    await shot('editor')

    await page.click('[data-testid=uib-wizard]')
    await page.waitExists('[data-testid=wz-page-done]')
    await page.key('Escape')
    await page.waitGone('[data-testid=wz]')
    log('мастер ESPUI: шаги, тёмная тема, подключение к скетчу, повторное открытие')
  }
}
