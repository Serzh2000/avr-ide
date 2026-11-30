import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { sketchBuildConfig, snapshotYaml } from './sketchyaml'
import { buildSketchYaml, hasUploadDefaults, isFqbn, parseSketchYaml, updateSketchYaml } from './sketchyaml'

test('загрузка без порта: обнаружение скрытых целей Arduino CLI', () => {
  assert.equal(hasUploadDefaults('default_fqbn: rp2040:rp2040:rpipico2w\n# default_port: COM3'), false)
  assert.equal(hasUploadDefaults('default_port: COM3\n'), true)
  assert.equal(hasUploadDefaults('{ "default_port": "COM3" }\n'), true)
  assert.equal(hasUploadDefaults('default_profile: usb\n'), false)
})

test('parse: fqbn и порт, кавычки и комментарии', () => {
  assert.deepEqual(parseSketchYaml('default_fqbn: esp32:esp32:esp32\ndefault_port: COM3\n'), { fqbn: 'esp32:esp32:esp32', port: 'COM3' })
  assert.deepEqual(parseSketchYaml("default_fqbn: 'arduino:avr:uno' # плата\r\ndefault_port: \"/dev/ttyUSB0\"\r\n"), { fqbn: 'arduino:avr:uno', port: '/dev/ttyUSB0' })
  assert.deepEqual(parseSketchYaml(''), { fqbn: null, port: null })
  assert.deepEqual(parseSketchYaml('default_fqbn:\n'), { fqbn: null, port: null })
})

test('parse: вложенные ключи и мусор игнорируются', () => {
  const t = 'profiles:\n  uno:\n    default_fqbn: arduino:avr:nano\ndefault_fqbn: esp8266:esp8266:nodemcuv2\n'
  assert.equal(parseSketchYaml(t).fqbn, 'esp8266:esp8266:nodemcuv2')
  assert.equal(parseSketchYaml('default_fqbn: не плата\n').fqbn, null)
  assert.equal(parseSketchYaml('default_fqbn: a:b\n').fqbn, null)
})

test('isFqbn: опции платы', () => {
  assert.ok(isFqbn('esp32:esp32:esp32'))
  assert.ok(isFqbn('esp32:esp32:esp32:CPUFreq=240,FlashMode=qio'))
  assert.ok(!isFqbn('esp32:esp32'))
  assert.ok(!isFqbn('a:b:c; rm -rf'))
  assert.ok(!isFqbn(42))
})

test('update: заменяет только свои строки, остальное не трогает', () => {
  const src = '# мой скетч\nprofiles:\n  x:\n    default_fqbn: arduino:avr:nano\ndefault_fqbn: arduino:avr:uno\nadditional: 1\n'
  const out = updateSketchYaml(src, { fqbn: 'esp32:esp32:esp32' })
  assert.equal(out, '# мой скетч\nprofiles:\n  x:\n    default_fqbn: arduino:avr:nano\ndefault_fqbn: esp32:esp32:esp32\nadditional: 1\n')
})

test('update: добавляет недостающее, сохраняет CRLF, удаляет по null', () => {
  assert.equal(updateSketchYaml('', { fqbn: 'arduino:avr:uno' }), 'default_fqbn: arduino:avr:uno\n')
  assert.equal(updateSketchYaml('foo: 1\r\n', { fqbn: 'arduino:avr:uno', port: 'COM5' }), 'foo: 1\r\ndefault_fqbn: arduino:avr:uno\r\ndefault_port: COM5\r\n')
  assert.equal(updateSketchYaml('default_fqbn: a:b:c\ndefault_port: COM1\n', { port: null }), 'default_fqbn: a:b:c\n')
  assert.equal(updateSketchYaml('x: 1', { fqbn: undefined }), 'x: 1\n')
})

test('update: недопустимые значения отклоняются', () => {
  assert.throws(() => updateSketchYaml('', { fqbn: 'bad' }))
  assert.throws(() => updateSketchYaml('', { port: 'COM3\nfoo: bar' }))
})

test('build: новый файл читается обратно', () => {
  const t = buildSketchYaml('esp32:esp32:esp32s3', 'COM4')
  assert.equal(t, 'default_fqbn: esp32:esp32:esp32s3\ndefault_port: COM4\n')
  assert.deepEqual(parseSketchYaml(t), { fqbn: 'esp32:esp32:esp32s3', port: 'COM4' })
})

test('sketch.yaml: FQBN с параметрами платы читается, пишется и обновляется', () => {
  const fq = 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8,upload_method=swdMethod,usb=CDCgen'
  const t = buildSketchYaml(fq, 'COM4')
  assert.equal(t, `default_fqbn: ${fq}\ndefault_port: COM4\n`)
  assert.deepEqual(parseSketchYaml(t), { fqbn: fq, port: 'COM4' })
  // параметры в кавычках и с комментарием (так может записать другая IDE)
  assert.equal(parseSketchYaml(`default_fqbn: "${fq}" # Blue Pill\n`).fqbn, fq)
  const pico = 'rp2040:rp2040:rpipico:flash=2097152_0,freq=133,usbstack=picosdk'
  assert.equal(parseSketchYaml(`default_fqbn: ${pico}\n`).fqbn, pico)
  // смена способа загрузки не трогает остальные строки
  const next = updateSketchYaml('# плата\ndefault_fqbn: ' + fq + '\ndefault_port: COM4\nextra: 1\n', { fqbn: fq.replace('swdMethod', 'dfuMethod') })
  assert.equal(next, '# плата\ndefault_fqbn: ' + fq.replace('swdMethod', 'dfuMethod') + '\ndefault_port: COM4\nextra: 1\n')
})

test('sketch.yaml: недопустимые параметры не попадают в файл', () => {
  assert.throws(() => updateSketchYaml('', { fqbn: 'a:b:c:k=v\nevil: 1' }))
  assert.throws(() => updateSketchYaml('', { fqbn: 'a:b:c:k=v,k=w' }))
  assert.throws(() => updateSketchYaml('', { fqbn: 'a:b:c:k=' }))
  assert.equal(parseSketchYaml('default_fqbn: a:b:c:k=v;calc\n').fqbn, null)
})

test('плата и порт берутся из активного профиля, его зависимости сохраняются', () => {
  const src = 'default_fqbn: arduino:avr:uno\nprofiles:\n  pico:\n    fqbn: rp2040:rp2040:rpipico # плата\n    libraries: [Servo]\n  usb:\n    port: COM8\ndefault_profile: pico\n'
  assert.deepEqual(parseSketchYaml(src), { fqbn: 'rp2040:rp2040:rpipico', port: null })
  assert.equal(hasUploadDefaults(src), false)
  assert.equal(hasUploadDefaults(src.replace('default_profile: pico', 'default_profile: usb')), true)
  const next = updateSketchYaml(src, { fqbn: 'rp2040:rp2040:rpipico2' })
  assert.equal(parseSketchYaml(next).fqbn, 'rp2040:rp2040:rpipico2')
  assert.match(next, /fqbn: rp2040:rp2040:rpipico2 # плата/)
  assert.match(next, /libraries: \[\s*Servo\s*\]/)
})

test('ключ в кавычках меняется на месте, BOM и комментарий сохраняются', () => {
  const updated = updateSketchYaml('\uFEFF"default_fqbn": arduino:avr:uno # плата\r\n', { fqbn: 'arduino:avr:nano' })
  assert.equal(updated, '\uFEFF"default_fqbn": arduino:avr:nano # плата\r\n')
  assert.throws(() => updateSketchYaml('default_fqbn: a:b:c\n"default_fqbn": a:b:d\n', { fqbn: 'a:b:e' }), /разобрать/)
})

test('снимок разрешает якорь списка библиотек и алиас отдельного правила', () => {
  const yaml = `default_profile: active
profiles:
  base:
    fqbn: arduino:avr:uno
    libraries: &libs
      - &local {dir: ../MyLib}
      - Servo
  active:
    fqbn: arduino:avr:nano
    libraries: *libs
`
  const root = resolve('source', 'Sketch')
  const snapshot = snapshotYaml(yaml, root)
  assert.ok(snapshot.includes(join(root, '..', 'MyLib')))
  assert.match(snapshot, /dir: \.\.\/MyLib/)
  assert.equal(sketchBuildConfig(snapshot).fqbn, 'arduino:avr:nano')
  assert.ok(snapshotYaml(yaml.replace('libraries: *libs', 'libraries: [*local]'), root).includes(join(root, '..', 'MyLib')))
})

test('снимок берёт точное имя профиля и сохраняет пути локальных библиотек', () => {
  const short = 'p'.repeat(100)
  const long = short + '2'
  const yaml = `default_profile: ${long}\nprofiles:\n  ${short}:\n    fqbn: arduino:avr:uno\n  ${long}:\n    fqbn: arduino:avr:nano\n    libraries:\n      - dir: ../lib\n`
  assert.deepEqual(sketchBuildConfig(yaml), { profile: long, fqbn: 'arduino:avr:nano', hasPort: false })
  const path = resolve('projects', 'Sketch')
  const snapshot = snapshotYaml(yaml, path)
  assert.ok(snapshot.includes(join(path, '..', 'lib')))
  assert.deepEqual(sketchBuildConfig(snapshot), sketchBuildConfig(yaml))
  assert.equal(sketchBuildConfig('default_fqbn: arduino:avr:uno\ndefault_profile: missing').fqbn, null)
})

test('правка активного профиля сохраняет соседний профиль с общим якорем', () => {
  const profiles = 'profiles:\n  first: &base\n    fqbn: arduino:avr:uno\n    port: COM4\n  second: *base\n'
  for (const [active, inactive] of [['first', 'second'], ['second', 'first']]) {
    const next = updateSketchYaml(profiles + 'default_profile: ' + active + '\n', { fqbn: 'arduino:avr:nano', port: null })
    assert.deepEqual(parseSketchYaml(next), { fqbn: 'arduino:avr:nano', port: null })
    const other = next.replace('default_profile: ' + active, 'default_profile: ' + inactive)
    assert.deepEqual(parseSketchYaml(other), { fqbn: 'arduino:avr:uno', port: 'COM4' })
  }
})
