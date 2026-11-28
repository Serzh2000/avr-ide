import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { assert, assertIncludes, openRecent, readText, selectOption, waitFile } from '../lib/kit.mjs'
import { sleep } from '../lib/cdp.mjs'

const EMPTY = 'void setup() {\n}\n\nvoid loop() {\n}\n'
const CODE = 'void setup() {\n  Serial.begin(9600);\n}\n\nvoid loop() {\n  Serial.println(42);\n}\n'

export default {
  id: 'ao',
  title: 'Блоки: программа из блоков пишет скетч, код виден рядом, ручные правки не теряются',
  arduino: 'ard2',
  files: {
    'Blk/Blk.ino': EMPTY, 'Blk/sketch.yaml': 'default_fqbn: arduino:avr:uno\n',
    'BlkCode/BlkCode.ino': CODE, 'BlkCode/sketch.yaml': 'default_fqbn: arduino:avr:uno\n'
  },
  projects: ['Blk', 'BlkCode'],
  async run({ page, sketchbook, log }) {
    const shots = process.env.WZ_SHOTS
    const shot = async (name) => { if (shots) { await sleep(500); await page.shot(join(shots, `blocks-${name}.png`)).catch(() => {}) } }
    const dir = join(sketchbook, 'Blk')
    await openRecent({ page }, 'Blk')
    await page.click('[data-testid=act-blocks]')
    await page.waitExists('[data-testid=blocks-view]', { what: 'вкладка «Блоки»' })
    // Пустой скетч сразу получает стартовую программу «мигание»
    await page.waitFor(`(document.querySelector('[data-testid=blocks-code]')?.textContent ?? '').includes('digitalWrite(LED_BUILTIN, HIGH)')`, { what: 'код мигания рядом с блоками' })
    await waitFile(join(dir, 'Blk.ino'), 'digitalWrite(LED_BUILTIN, HIGH)')
    assertIncludes(await waitFile(join(dir, 'blocks.json'), 'arduino_loop'), '"version": 1', 'блоки сохранены в blocks.json')
    assertIncludes(await page.text('.blk-board'), 'Arduino Uno', 'плата видна')
    await shot('1-start')

    // Добавляем блок «написать в монитор порта» в начало «повторять всегда»
    await page.eval(`(() => {
      const w = window.__blocksWs
      const loop = w.getTopBlocks(false).find((b) => b.type === 'arduino_loop')
      const b = w.newBlock('serial_println')
      b.initSvg(); b.render()
      const t = w.newBlock('math_number'); t.setFieldValue(7, 'NUM'); t.initSvg(); t.render()
      b.getInput('TEXT').connection.connect(t.outputConnection)
      loop.getInput('DO').connection.connect(b.previousConnection)
    })()`)
    await page.waitFor(`(document.querySelector('[data-testid=blocks-code]')?.textContent ?? '').includes('Serial.println(7)')`, { what: 'новый блок в коде' })
    const ino = await waitFile(join(dir, 'Blk.ino'), 'Serial.println(7)')
    assertIncludes(ino, 'Serial.begin(9600);', 'монитор порта включается сам')
    await shot('2-added')

    // Готовый пример: парктроник с датчиком HC-SR04
    await page.eval('window.confirm = () => true')
    await selectOption(page, '[data-testid=blocks-sample]', 'sonar')
    await waitFile(join(dir, 'Blk.ino'), 'sonarCm(7, 8)')
    await page.waitFor("(document.querySelector('[data-testid=blocks-code]')?.textContent ?? '').includes('float sonarCm')", { what: 'код примера' })
    await shot('2b-sample')

    // Ручная правка кода: предупреждение и возврат кода из блоков
    await page.eval('(() => { const p = window.__avrStores.useProject.getState(); p.setContent(p.mainFile, "// руками" + String.fromCharCode(10) + p.docs[p.mainFile].content) })()')
    await page.waitExists('[data-testid=blocks-manual]', { what: 'предупреждение о ручной правке' })
    await page.click({ sel: '[data-testid=blocks-manual] button', text: 'Вернуть код из блоков' })
    await page.waitGone('[data-testid=blocks-manual]')

    // «Перейти на код» выключает блоки, их можно включить снова
    await page.click('[data-testid=blocks-off-btn]')
    await waitFile(join(dir, 'blocks.json'), '"off": true')
    await page.eval("window.__avrStores.useProject.getState().openPanel('blocks')")
    await page.waitExists('[data-testid=blocks-off]')
    await page.click('[data-testid=blocks-on]')
    await page.waitExists('[data-testid=blocks-view]')

    // Ручная правка сохраняется и переживает повторное открытие: блоки только предупреждают
    await page.eval('(async () => { const p = window.__avrStores.useProject.getState(); p.setContent(p.mainFile, "// руками2" + String.fromCharCode(10) + p.docs[p.mainFile].content); await p.saveFile(p.mainFile) })()')
    await waitFile(join(dir, 'Blk.ino'), '// руками2')
    await page.click('[data-testid=hdr-close-project]')
    await page.waitExists('[data-testid=start-screen]')
    await openRecent({ page }, 'Blk')
    await page.eval("window.__avrStores.useProject.getState().openPanel('blocks')")
    await page.waitExists('[data-testid=blocks-manual]', { what: 'после открытия — предупреждение, а не перезапись' })
    await sleep(800)
    assert(readText(join(dir, 'Blk.ino')).includes('// руками2'), 'ручная правка не затёрта при открытии')

    // Скетч с кодом: сначала вопрос, прежний код сохраняется в файл
    await page.click('[data-testid=hdr-close-project]')
    await page.waitExists('[data-testid=start-screen]')
    await openRecent({ page }, 'BlkCode')
    await page.eval("window.__avrStores.useProject.getState().openPanel('blocks')")
    await page.waitExists('[data-testid=blocks-ask]', { what: 'вопрос перед заменой кода' })
    await shot('3-ask')
    await page.click('[data-testid=blocks-start]')
    await page.waitExists('[data-testid=blocks-view]')
    const code2 = join(sketchbook, 'BlkCode')
    await waitFile(join(code2, 'code_before_blocks.txt'), 'Serial.println(42)')
    await waitFile(join(code2, 'BlkCode.ino'), 'LED_BUILTIN')
    assert(existsSync(join(code2, 'blocks.json')), 'blocks.json создан')
    assert(!readText(join(code2, 'BlkCode.ino')).includes('println(42)'), 'код заменён блоками')
    // Новый проект «Блоками»: мастер сразу открывает вкладку «Блоки» с миганием
    await page.click('[data-testid=hdr-close-project]')
    await page.waitExists('[data-testid=start-screen]')
    await page.click('[data-testid=start-create]')
    await page.click('[data-testid=project-kind-arduino]')
    await page.fill('[data-testid=wz-search]', 'arduino uno')
    await page.click('[data-testid=wz-board][data-fqbn="arduino:avr:uno"]')
    await page.click('[data-testid=wz-next]')
    await page.waitExists('[data-testid=wz-name]')
    await page.click('[data-testid=wz-mode-blocks]')
    await page.fill('[data-testid=wz-name]', 'KidBlocks')
    await page.waitFor(`!document.querySelector('[data-testid=wz-create]').disabled`, { what: 'имя принято' })
    await shot('4-new-project')
    await page.click('[data-testid=wz-create]')
    await page.waitExists('[data-testid=blocks-view]', { what: 'новый проект открылся во вкладке «Блоки»' })
    await waitFile(join(sketchbook, 'KidBlocks', 'KidBlocks.ino'), 'LED_BUILTIN', 15000)
    log('блоки: стартовая программа, новый блок, ручная правка, выключение и включение, скетч с кодом')
  }
}
