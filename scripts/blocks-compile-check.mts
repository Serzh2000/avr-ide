// Проверка блочного программирования: каждый образец (src/renderer/src/blocks/core/samples.ts) превращается в скетч
// генератором блоков и компилируется arduino-cli для разных плат.
// Запуск: npm run check:blocks -- [--boards uno,esp32,esp8266,pico] [--only servo]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SAMPLES, sampleJson, sketchFromJson } from '../src/renderer/src/blocks/core/index'
import type { BlocksBoard } from '../src/renderer/src/blocks/core/index'
import { findArchShadowed, pinArgs } from '../src/main/libs/shadowing'

const BOARDS: Record<string, { fqbn: string; board: BlocksBoard }> = {
  uno: { fqbn: 'arduino:avr:uno', board: 'uno' },
  nano: { fqbn: 'arduino:avr:nano', board: 'nano' },
  mega: { fqbn: 'arduino:avr:mega', board: 'mega' },
  esp32: { fqbn: 'esp32:esp32:esp32', board: 'esp32' },
  esp8266: { fqbn: 'esp8266:esp8266:nodemcuv2', board: 'esp8266' },
  pico: { fqbn: 'rp2040:rp2040:rpipico', board: 'rp2040' }
}
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const keys = (arg('boards') ?? 'uno,esp32,esp8266,pico').split(',').map((s) => s.trim())
const only = arg('only')
if (process.argv.includes('--only') && (!only || only.startsWith('--'))) throw new Error('После --only укажите имя примера.')
const samples = Object.keys(SAMPLES).filter((name) => !only || name === only)
if (!samples.length) throw new Error(`Пример блоков «${only}» не найден.`)
for (const key of keys) if (!BOARDS[key]) throw new Error(`Неизвестная плата «${key}».`)
const exe = process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli'
const local = join(process.cwd(), 'resources', exe)
const cli = existsSync(local) ? local : exe

// Как в IDE: библиотека для другой платы не перехватывает заголовок (ServoESP32 вместо Servo на Uno)
const cfg = (key: string): string => (spawnSync(cli, ['config', 'get', key], { encoding: 'utf8' }).stdout.trim().split('\n')[0] ?? '').trim()
const libRoots = [cfg('directories.user'), cfg('directories.data')].filter(Boolean).map((d) => join(d, 'libraries'))

const tmp = mkdtempSync(join(tmpdir(), 'avride-blocks-'))
let failed = 0
let total = 0
try {
  for (const key of keys) {
    const b = BOARDS[key]
    const pins = pinArgs(await findArchShadowed(libRoots, b.fqbn.split(':')[1]))
    for (const name of samples) {
      const dir = join(tmp, key, `blocks_${name}`)
      mkdirSync(dir, { recursive: true })
      const r = sketchFromJson(sampleJson(name, b.board), b.board)
      writeFileSync(join(dir, `blocks_${name}.ino`), r.code)
      const c = spawnSync(cli, ['compile', '--fqbn', b.fqbn, ...pins, dir], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      total++
      const ok = c.status === 0
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${key.padEnd(8)} ${name}${r.libraries.length ? ` (библиотеки: ${r.libraries.join(', ')})` : ''}`)
      if (!ok) {
        failed++
        const lines = `${c.stdout}\n${c.stderr}`.split('\n').filter((l) => /error|No such file/i.test(l)).slice(0, 6)
        for (const l of lines) console.log('     ' + l.trim())
      }
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\nИтого: ${total - failed} из ${total} собрались`)
process.exit(failed ? 1 : 0)
