import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { assert, assertEq, assertIncludes, readText } from '../lib/kit.mjs'

async function checkProEditorLayout(page) {
  for (const width of [1600, 1180, 760]) {
    await page.setWindowSize(width, 860)
    const fits = await page.eval(`(() => {
      const bar = document.querySelector('[data-testid=pro-chips-bar]')
      const fields = [...bar.querySelectorAll(':scope > .pro-field')].map((el) => el.getBoundingClientRect()).filter((rect) => rect.width)
      const bounds = bar.getBoundingClientRect()
      const header = [...bar.parentElement.children].map((el) => el.getBoundingClientRect()).filter((rect) => rect.width)
      return fields.length === (innerWidth > 1100 ? 3 : 0) &&
        fields.every((rect, i) => rect.right < bounds.right && (!i || rect.left - fields[i - 1].right >= 8)) &&
        header.every((rect, i) => rect.right <= innerWidth && (!i || rect.left >= header[i - 1].right))
    })()`)
    assert(fits, `поля шапки не перекрываются при ширине ${width}`)
  }
  await page.click('[data-testid=pro-more]')
  await page.waitExists('.pro-more-pop select')
  await page.key('Escape')
  await page.waitGone('.pro-more-pop')
  await page.setWindowSize(1344, 860)

  const menuRoot = `document.querySelector('.shadow-root-host')?.shadowRoot`
  const menuItem = `${menuRoot}?.querySelector('.monaco-menu-container [role=menuitem]:not([aria-disabled=true])')`
  for (const theme of ['dark', 'light']) {
    await page.eval(`window.__avrStores.useUi.getState().setSettings({ theme: '${theme}' })`)
    await page.waitFor(`document.documentElement.dataset.theme === '${theme}'`)
    await page.click('.monaco-editor .view-line', { button: 'right' })
    await page.waitFor(`!!${menuItem}`, { what: 'контекстное меню редактора' })
    const colors = await page.eval(`(() => {
      const item = ${menuItem}
      const surface = item.closest('.monaco-scrollable-element')
      const rgb = (value) => value.slice(value.indexOf('(') + 1, -1).split(',').map(Number)
      const bg = rgb(getComputedStyle(surface).backgroundColor)
      const fg = rgb(getComputedStyle(item).color)
      const luminance = (rgb) => rgb.slice(0, 3).map((n) => n / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const pair = [luminance(bg), luminance(fg)]
      return {
        opaque: bg.length === 3 || bg[3] === 1,
        contrast: (Math.max(...pair) + 0.05) / (Math.min(...pair) + 0.05),
        light: pair[0] > 0.5,
        outlined: parseFloat(getComputedStyle(item.closest('.monaco-menu')).borderTopWidth) > 0
      }
    })()`)
    assert(colors.opaque && colors.outlined && colors.contrast >= 4.5 && colors.light === (theme === 'light'), `контекстное меню в теме ${theme}: ${JSON.stringify(colors)}`)
    await page.key('ArrowDown')
    await page.waitFor(`${menuRoot}?.activeElement?.matches('[role=menuitem]')`, { what: 'фокус на команде меню с клавиатуры' })
    await page.key('Escape')
    await page.waitFor(`!${menuItem}`, { what: 'закрытие контекстного меню' })
  }
  await page.eval(`window.__avrStores.useUi.getState().setSettings({ theme: 'dark' })`)
}

export default {
  id: 'w',
  timeout: 180000,
  env: { AVRIDE_PRO_GCC: 'none' },
  title: 'Типы проектов, загрузка ESP32, шапка STM32 и контекстное меню редактора',
  files: { 'Blinky/Blinky.ino': 'void setup() {}\nvoid loop() {}\n', 'Blinky/sketch.yaml': 'default_fqbn: esp32:esp32:esp32s3\n', 'Broken/avride.project.json': '{' },
  projects: ['Blinky', 'Broken'],
  async run({ page, sketchbook }) {
    // 1. Стартовый экран предлагает тип проекта и отдельный путь для одного Python-файла.
    await page.waitExists('[data-testid=start-screen]')
    assertEq(await page.count('[data-testid=mode-switch]'), 0, 'глобального переключателя нет')
    assertEq(await page.count('.start-actions button'), 2, 'на старте две кнопки проектов')
    await page.click('[data-testid=start-create]')
    await page.waitExists('[data-testid=project-kind-arduino]')
    await page.click('[data-testid=project-kind-circuitpython]')
    await page.waitExists('[data-testid=circuitpython]')
    await page.key('Escape')
    await page.waitGone('[data-testid=circuitpython]')

    // 2. Мастер: кристалл STM32F103C8T6 (Blue Pill), имя, создание
    await page.click('[data-testid=start-create]')
    await page.click('[data-testid=project-kind-stm32]')
    await page.waitExists('[data-testid=pro-wizard]')
    assertEq(await page.count('[data-testid=wz-board]'), 0, 'мастер Pro не показывает платы Arduino')
    await page.fill('[data-testid=pro-wz-search]', 'STM32f4rct6')
    await page.waitExists('[data-testid=pro-wz-chip][data-chip=STM32F401RCT6]')
    await page.waitExists('[data-testid=pro-wz-chip][data-chip=STM32F411RCT6]')
    await page.waitExists('[data-testid=pro-wz-chip][data-chip=STM32F446RCT6]')
    await page.click('[data-testid=pro-wz-chip][data-chip=STM32F401RCT6]')
    assert(await page.exists('[data-testid=pro-tpl-blink][aria-pressed=true]'), 'мигание доступно для STM32F401RCT6')
    assertEq(await page.eval(`document.querySelector('[data-testid=pro-blink-gpio]').value`), 'PA5', 'начальный GPIO')
    await page.setWindowSize(760, 660)
    await page.eval(`(() => {
      const gpio = document.querySelector('[data-testid=pro-blink-gpio]')
      gpio.value = 'PC13'
      gpio.dispatchEvent(new Event('change', { bubbles: true }))
      document.querySelector('[data-testid=pro-blink-active]').focus()
    })()`)
    await page.key('ArrowDown')
    await page.waitFor(`document.querySelector('[data-testid=pro-blink-active]').value === 'low'`, { what: 'уровень включения меняется клавиатурой' })
    await page.fill('[data-testid=wz-name]', 'F401Blink')
    await page.waitExists('[data-testid=wz-create]')
    await page.click('[data-testid=wz-create]')
    await page.waitGone('[data-testid=pro-wizard]')
    const blink = readText(join(sketchbook, 'F401Blink', 'src/main.c'))
    assertIncludes(blink, 'RCC_AHB1ENR_GPIOCEN', 'использован выбранный порт')
    assertIncludes(blink, 'GPIOC->BSRR = (1u << 29u)', 'включение низким уровнем')
    await page.waitExists('[data-testid=pb-support]')
    await page.click('[data-testid=pb-later]')
    await page.eval(`window.__avrStores.useProject.getState().closeProject()`)
    await page.waitExists('[data-testid=start-screen]')
    await page.setWindowSize(1344, 860)
    await page.click('[data-testid=start-create]')
    await page.click('[data-testid=project-kind-stm32]')
    await page.click('[data-testid=pro-wz-stm32duino]')
    await page.waitExists('[data-testid=wizard]')
    assertEq(await page.eval(`document.querySelector('[data-testid=wz-search]').value`), 'STM32', 'каталог Arduino открыт с фильтром STM32')
    await page.click('[data-testid=wz-board][data-fqbn="STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RCTX"]')
    await page.waitExists('[data-testid=wz-install-core]', { timeout: 45000, what: 'установка STM32duino для F401RCT6' })
    await page.click('[data-testid=wz-back]')
    await page.waitGone('[data-testid=wizard]')
    await page.click('[data-testid=start-create]')
    await page.click('[data-testid=project-kind-stm32]')
    await page.fill('[data-testid=pro-wz-search]', 'F103')
    await page.waitExists('[data-testid=pro-wz-chip][data-chip=STM32F103C8T6]')
    await page.click('[data-testid=pro-wz-chip][data-chip=STM32F103C8T6]')
    assertEq(await page.count('[data-testid=pro-blink-gpio]'), 0, 'Blue Pill использует штатный светодиод')
    await page.fill('[data-testid=wz-name]', 'BluePillBlink')
    await page.waitFor(`!!document.querySelector('[data-testid=wz-create]') && !document.querySelector('[data-testid=wz-create]').disabled`, { what: 'кнопка «Создать» доступна' })
    await page.click('[data-testid=wz-create]')
    await page.waitExists('[data-testid=header][data-mode=pro]', { timeout: 40000, what: 'шапка Pro-режима' })
    await page.waitFor(`document.querySelector('[data-testid=tab][aria-selected=true]')?.innerText.includes('main.c')`, { what: 'во вкладке открыт main.c' })

    // Файлов CMSIS ещё нет: после создания проекта IDE предлагает их скачать (подтверждение пользователя); пока отказываемся
    await page.waitExists('[data-testid=pb-support]', { timeout: 20000, what: 'карточка скачивания файлов CMSIS' })
    await page.click('[data-testid=pb-later]')
    await page.waitGone('[data-testid=pb-support]')

    // 3. Структура на диске
    const proj = join(sketchbook, 'BluePillBlink')
    for (const rel of ['avride.project.json', 'src/main.c', 'include', 'startup/startup_stm32f103xb.s', 'linker/STM32F103C8T6_FLASH.ld', '.gitignore', 'README.md']) assert(existsSync(join(proj, rel)), 'создан ' + rel)
    const json = JSON.parse(readText(join(proj, 'avride.project.json')))
    assertEq(json.schemaVersion, 1, 'версия схемы')
    assertEq(json.target.chip, 'STM32F103C8T6', 'кристалл в файле проекта')
    assertEq(json.target.core, 'cortex-m3', 'ядро')
    assertEq(json.programmer.kind, 'stlink', 'программатор')
    assertIncludes(readText(join(proj, 'src/main.c')), 'stm32f1xx.h', 'main.c подключает CMSIS')

    // 4. Шапка: конфигурация, цель, программатор; кнопки «ещё не реализовано»; нет плат и портов Arduino
    await page.waitFor(`/STM32F103C8/.test(document.querySelector('[data-testid=pro-target]')?.innerText ?? '')`, { what: 'цель в шапке' })
    assertEq(await page.eval(`document.querySelector('[data-testid=pro-config]').value`), 'Debug', 'конфигурация по умолчанию')
    assertIncludes(await page.text('[data-testid=pro-programmer]'), 'ST-Link', 'программатор в шапке')
    assertEq(await page.count('[data-testid=hdr-board], [data-testid=hdr-port], [data-testid=hdr-verify], [data-testid=hdr-upload]'), 0, 'в шапке Pro нет плат и портов Arduino')
    await page.waitFor(`document.querySelector('[data-testid=pro-build]').getAttribute('aria-disabled') === 'false'`, { what: '«Собрать» доступна: провайдер сборки подключён' })
    await page.waitFor(`document.querySelector('[data-testid=pro-flash]').getAttribute('aria-disabled') === 'false'`, { what: '«Прошить» доступна: провайдер программатора подключён' })
    await page.click('[data-testid=pro-build]')
    await page.waitExists('[data-testid=pb-toolchain]', { what: 'карточка «Установить компилятор ARM» (компилятора в тестовой среде нет)' })
    await page.click('[data-testid=pb-later]')
    assertEq(await page.text('[data-testid=hdr-title]'), 'BluePillBlink', 'имя проекта в шапке')
    await checkProEditorLayout(page)

    // 5. Боковая панель: Pro-разделы есть, Arduino-разделов нет
    for (const id of ['files', 'search', 'project', 'chips', 'settings']) assert(await page.exists(`[data-testid=act-${id}]`), 'есть раздел ' + id)
    for (const id of ['examples', 'boards', 'libs', 'ref', 'ui']) assertEq(await page.count(`[data-testid=act-${id}]`), 0, 'нет раздела Arduino ' + id)
    await page.click('[data-testid=act-project]')
    await page.waitExists('[data-testid=pro-project]')
    await page.waitExists('[data-testid=pro-file][data-name="main.c"]')
    for (const g of ['sources', 'includes', 'startup', 'linker', 'docs', 'configs', 'targets']) assert(await page.exists(`[data-testid=pro-${g}]`), 'группа ' + g)
    assertEq(await page.count('[data-testid=pro-cfg]'), 2, 'конфигурации Debug и Release')
    await page.click('[data-testid=pro-cfg][data-name=Release]')
    await page.waitFor(`document.querySelector('[data-testid=pro-config]').value === 'Release'`, { what: 'выбор конфигурации в панели меняет шапку' })
    await page.click('[data-testid=act-chips]')
    await page.waitFor(`document.querySelectorAll('[data-testid=pro-chip-item]').length >= 5`, { what: 'список чипов и плат' })
    await page.click('[data-testid=act-web]')
    await page.waitExists('[data-testid=wd-publish]', { what: 'веб-дизайнер доступен для STM32 в автономном режиме' })

    // 6. Смена проекта закрывает мастер прошивки STM32. Сохранённый Pro-режим не влияет на старт.
    await page.eval(`window.__avrStores.useUi.getState().showBottom('hw')`)
    await page.waitExists('[data-testid=hw-panel]')
    assertIncludes(await page.text('[data-testid=hw-panel]'), 'Мастер прошивки STM32', 'мастер явно показывает платформу')
    await page.eval(`window.__avrStores.useProject.getState().closeProject()`)
    await page.waitExists('[data-testid=start-screen]')
    assertEq(await page.eval(`window.__avrStores.useUi.getState().flashOpen`), false, 'закрытие проекта сбрасывает мастер')
    await new Promise((r) => setTimeout(r, 500))
    await page.eval(`localStorage.setItem('avride.pro.v1', JSON.stringify({proMode:true, config:'Release'})); location.reload()`)
    await page.waitExists('[data-testid=start-screen]', { timeout: 20000 })
    await page.click('[data-testid=start-create]')
    await page.waitExists('[data-testid=project-kind-dialog]')
    await page.key('Escape')
    await page.waitGone('[data-testid=project-kind-dialog]')

    // 7. Arduino-скетч открывается в своей рабочей области.
    await page.click({ sel: '[data-testid=start-recent]', text: 'Blinky' })
    await page.waitExists('[data-testid=header]:not([data-mode=pro])', { timeout: 40000, what: 'шапка Arduino после открытия скетча' })
    assert(await page.exists('[data-testid=hdr-board]'), 'в шапке снова плата Arduino')
    assert(await page.exists('[data-testid=act-examples]'), 'вернулись разделы Arduino')
    assertEq(await page.count('[data-testid=act-project]'), 0, 'Pro-разделов нет')
    assertEq(await page.eval(`window.__avrStores.useUi.getState().fqbn`), 'esp32:esp32:esp32s3', 'плата ESP32-S3 из скетча')
    await page.waitFor(`document.querySelector('[data-testid=hdr-upload]')?.disabled === false`, { what: 'arduino-cli доступен' })
    await page.click('[data-testid=hdr-upload]')
    await page.waitExists('.port-pop', { what: 'для загрузки ESP32 предлагается выбрать порт' })
    assertEq(await page.count('[data-testid=hw-panel]'), 0, 'загрузка ESP32 не открывает мастер STM32')
    await page.key('Escape')

    // 8. STM32 определяется по манифесту, настройки сборки доступны без переключателя.
    await page.click('[data-testid=hdr-close-project]')
    await page.waitExists('[data-testid=start-screen]')
    await page.click({ sel: '[data-testid=start-recent]', text: 'BluePillBlink' })
    await page.waitExists('[data-testid=header][data-mode=pro]', { timeout: 40000, what: 'шапка Pro после открытия проекта STM32' })
    await page.click('[data-testid=act-settings]')
    await page.waitExists('[data-testid=settings-toolchain]')
    assertEq(await page.count('[data-testid=mode-switch]'), 0, 'в настройках доступны инструменты без ручного переключения')
    assert(await page.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`), 'нет горизонтального скролла')

    // 9. Ошибка манифеста остаётся доступной в правильной оболочке.
    await page.click('[data-testid=hdr-close-project]')
    await page.waitExists('[data-testid=start-screen]')
    await page.click({ sel: '[data-testid=start-recent]', text: 'Broken' })
    await page.waitExists('[data-testid=header][data-mode=pro]')
    await page.waitFor(`document.querySelector('[data-testid=pro-noproject]')?.innerText === 'Файл проекта с ошибкой'`, { what: 'ошибка манифеста STM32' })
  }
}
