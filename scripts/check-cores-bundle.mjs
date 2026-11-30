// Проверка перед сборкой установщика: пакеты ядер, которые вкладываются в установщик, должны быть собраны.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SPECS, verifyPack } from './build-core-packs.mjs'
import { verifyLibraryBundle } from './build-lib-pack.mjs'
import { createHash } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, 'resources', 'arduino-cli.exe')
// arduino-cli 1.6.0, Windows x64, из архива с контрольной суммой в windows-build.yml.
const cliSha256 = 'dcdb8823469d2590fbc9690d704efeebb458077ee249dbaae10556140be1f4c2'
if (!existsSync(cli) || createHash('sha256').update(readFileSync(cli)).digest('hex') !== cliSha256) {
  throw new Error('Для установщика нужен официальный resources/arduino-cli.exe 1.6.0 (Windows x64).')
}
verifyLibraryBundle(join(root, 'build', 'libs-bundle'))
const need = ['avr', 'esp8266']
const missing = need.filter((id) => !existsSync(join(root, 'build', 'cores-bundle', id, 'manifest.json')))
if (missing.length) {
  console.error(`Нет пакетов ядер для установщика: ${missing.join(', ')}.\nСначала выполните: npm run build:cores  (нужен интернет, один раз; повторный запуск берёт файлы из кэша build/cores-cache)`)
  process.exit(1)
}
for (const id of need) {
  const folder = join(root, 'build', 'cores-bundle', id)
  await verifyPack(folder, JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')), SPECS.find((spec) => spec.id === id))
}
console.log('Пакеты ядер для установщика на месте: ' + need.join(', '))

console.log('Пакет встроенных библиотек на месте')
