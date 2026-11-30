import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFakeProgram, fakeArmTools, fakeOpenOcd } from '../fakes/arm-tools.mjs'
import { advanceFlashWizard, assert, assertEq, assertIncludes } from '../lib/kit.mjs'
import serialScenario from './y-pro-flash.mjs'

let logPath

export default {
  id: 'ap',
  title: 'STM32: запись через единственный ST-Link V2 без серийного номера',
  files: Object.fromEntries(Object.entries(serialScenario.files).filter(([file]) => !file.includes('/build/'))),
  projects: serialScenario.projects,
  get env() {
    const work = mkdtempSync(join(tmpdir(), 'avride-stlink-v2-'))
    logPath = join(work, 'calls.jsonl')
    writeFileSync(logPath, '')
    return {
      AVRIDE_PRO_GCC: fakeArmTools(work),
      AVRIDE_PRO_OPENOCD: fakeOpenOcd(work),
      AVRIDE_PRO_PROBES: JSON.stringify([{ id: 'USB\\VID_0483&PID_3748\\5&ABCDEF01&0&1', kind: 'stlink', name: 'ST-Link V2', driver: 'ok', usbId: '0483:3748' }]),
      AVRIDE_FAKE_LOG: logPath
    }
  },
  async run({ page }) {
    await page.click({ sel: '[data-testid=start-recent]', text: 'FlashTest' })
    await page.waitFor(`document.querySelector('[data-testid=pro-build]')?.getAttribute('aria-disabled') === 'false'`, { what: 'проект STM32 готов к сборке' })
    await buildFakeProgram(page)
    await page.click('[data-testid=pro-flash]')
    await advanceFlashWizard(page)
    await page.waitExists('[data-testid=hw-probe]')
    assertIncludes(await page.text('[data-testid=hw-probe]'), 'ST-Link V2', 'адаптер обнаружен')
    await advanceFlashWizard(page)
    await page.waitFor(`document.querySelector('[data-testid=hw-flash]')?.disabled === false`, { what: 'можно прошить через единственный ST-Link V2' })
    assertEq(readFileSync(logPath, 'utf8'), '', 'переход на шаг записи не запускает OpenOCD')
    await page.click('[data-testid=hw-flash]')
    await page.waitExists('[data-testid=hw-done]', { timeout: 15000, what: 'прошивка через имитатор успешна' })
    const run = readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).find((entry) => entry.tool === 'openocd')
    assert(run?.args.includes('hla vid_pid 0x0483 0x3748'), 'запись ограничена моделью ST-Link V2')
    assert(!run.args.some((arg) => arg.startsWith('adapter serial')), 'USB-идентификатор не выдаётся за серийный номер')
    assert(run.args.some((arg) => /AVRIDE_CHIP_MATCH[\s\S]*program \{/.test(arg)), 'контроллер проверяется перед записью')
  }
}
