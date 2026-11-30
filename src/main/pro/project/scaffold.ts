// Заготовки файлов нового Pro-проекта (чистые функции: возвращают «путь → содержимое», запись на диск делает main).
import { defaultProject, linkerPathOf, startupPathOf } from './presets'
import type { LedLevel, ProPreset } from './presets'
import { EXTRA_RAM_INIT, EXTRA_RAM_SOURCE, generateLinkerScript } from '../build/linkerGen'
import { serializeProject } from './serialize'
import { coreHasItm, swoMainC } from '../../../shared/pro/swoCode'
import { listChips } from '../../../shared/pro/chipdb'

export type ProTemplate = 'empty' | 'blink' | 'swo'
export interface BlinkOptions { gpio: string; active: LedLevel }
export const PRO_TEMPLATES: { id: ProTemplate; title: string; hint: string }[] = [
  { id: 'blink', title: 'Мигание светодиодом', hint: 'Прямая работа с регистрами через CMSIS, без HAL' },
  { id: 'swo', title: 'printf через SWO', hint: 'Текст из программы во вкладке «SWO» (ITM, Cortex-M3 и новее; нужен вывод SWO программатора)' },
  { id: 'empty', title: 'Пустой проект', hint: 'Только main.c с подключением CMSIS-заголовка' }
]

const gpioClockRegister: Record<string, string | undefined> = {
  STM32F0: 'AHBENR', STM32F1: 'APB2ENR', STM32F3: 'AHBENR', STM32F4: 'AHB1ENR',
  STM32G4: 'AHB2ENR', STM32H7: 'AHB4ENR', STM32L0: 'IOPENR', STM32L1: 'AHBENR', STM32L4: 'AHB2ENR'
}

export function blinkGpios(p: ProPreset): string[] {
  const pins = listChips().find((chip) => chip.name === p.chip)?.packages[0]?.pins ?? []
  return [...new Set(pins.filter(([, name, type]) => type === 'io' && /^P[A-K](?:[0-9]|1[0-5])$/.test(name)).map(([, name]) => name))]
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

export function defaultBlinkGpio(gpios: string[]): string {
  return gpios.includes('PA5') ? 'PA5' : gpios[0] ?? ''
}

export function templateUnavailableReason(t: ProTemplate, p: ProPreset): string | null {
  if (t === 'blink' && (!gpioClockRegister[p.family] || (!p.led && !blinkGpios(p).length))) return 'Для этого чипа нет данных о выводах GPIO.'
  if (t === 'swo' && !coreHasItm(p.core)) return 'У ядра этого чипа нет блока ITM.'
  return null
}

export const templateSupported = (t: ProTemplate, p: ProPreset): boolean => templateUnavailableReason(t, p) === null

const emptyMain = (p: ProPreset): string => `// Проект: пустой каркас. Кристалл ${p.chip}.
// CMSIS-заголовок устройства: определяет регистры (RCC, GPIOx …) и макросы битов.
#include "${p.header}"

int main(void)
{
    for (;;) {
    }
}
`

/** Проверяем параметры до создания папки и перед подстановкой в код. */
export function blinkOptionsError(p: ProPreset, options: unknown): string | null {
  if (options === undefined) return null
  const value = options as Partial<BlinkOptions> | null
  if (!value || !value.gpio || !blinkGpios(p).includes(value.gpio)) return 'Выберите GPIO светодиода из списка выводов чипа.'
  if (value.active !== 'low' && value.active !== 'high') return 'Выберите уровень включения светодиода.'
  return null
}

function blinkMain(p: ProPreset, options?: BlinkOptions): string {
  const configured = options ?? { gpio: defaultBlinkGpio(blinkGpios(p)), active: 'high' }
  const led = !options && p.led ? p.led : { port: configured.gpio[1], pin: Number(configured.gpio.slice(2)), on: configured.active, name: configured.gpio }
  const { port, pin, on, name } = led
  const gpio = `GPIO${port}`
  const bus = gpioClockRegister[p.family]
  const f1 = p.family === 'STM32F1'
  const clock = `RCC_${bus}_${f1 ? 'IOP' : 'GPIO'}${port}EN`
  const lit = `${gpio}->BSRR = (1u << ${on === 'low' ? pin + 16 : pin}u)`
  const dark = `${gpio}->BSRR = (1u << ${on === 'low' ? pin : pin + 16}u)`
  let mode: string
  if (f1) {
    const reg = pin < 8 ? 'CRL' : 'CRH'
    const sh = (pin % 8) * 4
    mode = `    // MODE = 10 (2 МГц), CNF = 00 (двухтактный выход)
    ${gpio}->${reg} = (${gpio}->${reg} & ~(0xFu << ${sh})) | (0x2u << ${sh});`
  } else {
    mode = `    // MODER = 01 (выход)
    ${gpio}->MODER = (${gpio}->MODER & ~(3u << ${pin * 2}u)) | (1u << ${pin * 2}u);`
  }
  return `// Мигание светодиодом ${name} (${p.board}, ${p.chip}). Светодиод включается ${on === 'low' ? 'низким' : 'высоким'} уровнем.
// GPIO через CMSIS. SysTick отсчитывает миллисекунды.
#include "${p.header}"
#include <stdint.h>

static volatile uint32_t ticks_ms;

void SysTick_Handler(void)
{
    ++ticks_ms;
}

static void delay_ms(uint32_t duration)
{
    const uint32_t start = ticks_ms;
    while ((uint32_t)(ticks_ms - start) < duration) {
    }
}

int main(void)
{
    RCC->${bus} |= ${clock};
    (void)RCC->${bus};
    ${dark};
${mode}

    SystemCoreClockUpdate();
    SysTick_Config(SystemCoreClock / 1000u);

    for (;;) {
        ${lit};
        delay_ms(500u);
        ${dark};
        delay_ms(500u);
    }
}
`
}

/** Метка заготовки startup: пока она в файле, сборка просит скачать пакет поддержки чипа (CMSIS ST) и заменяет файл настоящим. */
export const STARTUP_PLACEHOLDER = 'AVRIDE-PLACEHOLDER'
export function isStartupStub(text: string): boolean {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const signature = /^\/\* AVRIDE-PLACEHOLDER: заготовка файла запуска \(startup\) для (\w+)\.\n   Настоящий файл \(([\w.]+)\)/.exec(normalized)
  return !!signature && normalized === startupStub({ chip: signature[1], startup: signature[2] })
}

const startupStub = (p: Pick<ProPreset, 'chip' | 'startup'>): string => `/* ${STARTUP_PLACEHOLDER}: заготовка файла запуска (startup) для ${p.chip}.
   Настоящий файл (${p.startup}) берётся из репозитория ST cmsis-device (Apache-2.0): нажмите «Собрать» и подтвердите
   скачивание пакета поддержки чипа — IDE проверит файлы по контрольным суммам и подставит их в проект. */
`

export function scaffoldFiles(name: string, p: ProPreset, template: ProTemplate, blink?: BlinkOptions): Record<string, string> {
  const unavailable = templateUnavailableReason(template, p) ?? (template === 'blink' ? blinkOptionsError(p, blink) : null)
  if (unavailable) throw new Error(unavailable)
  const project = defaultProject(name, p)
  return {
    'avride.project.json': serializeProject(project),
    'src/main.c': template === 'blink' ? blinkMain(p, blink) : template === 'swo' ? swoMainC(p.header, p.chip, p.board) : emptyMain(p),
    ...(project.target.memory.extra?.length ? { [EXTRA_RAM_INIT]: EXTRA_RAM_SOURCE } : {}),
    'include/README.txt': 'Заголовочные файлы проекта.\nЭта папка указана в includes файла avride.project.json.\n',
    [startupPathOf(p)]: startupStub(p),
    [linkerPathOf(p)]: generateLinkerScript(project.target.memory, { chip: p.chip }),
    '.gitignore': '# Результаты сборки\nbuild/\n*.o\n*.elf\n*.bin\n*.hex\n*.map\n',
    'README.md': `# ${name}

Проект для ${p.board} (${p.chip}), профессиональный режим AVR IDE.

- \`avride.project.json\` — описание проекта: кристалл, память, исходники, конфигурации Debug и Release, программатор (ST-Link, SWD).
- \`src/\` — исходники, \`include/\` — заголовки, \`startup/\` и \`linker/\` — файл запуска и скрипт компоновщика.

Сборка: кнопка «Собрать» (Ctrl+B) в шапке. Файлы CMSIS (\`drivers/\`, \`startup/\`) IDE скачивает из репозиториев ST по вашему подтверждению и проверяет по контрольным суммам; скрипт компоновки \`linker/\` создан по карте памяти чипа и его можно править.
Вне IDE проект собирается через «Экспорт сборки» (Makefile и CMakeLists.txt).
`
  }
}

/** Имя проекта → папка и main-файл: те же правила, что у скетчей (латиница, цифры, «_» и «-»), см. files/naming.ts. */
export const MAIN_FILE = 'src/main.c'
