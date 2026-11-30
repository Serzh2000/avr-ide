import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultProfile, declaredDependencies, directHeaders, matchesDependencyVersion, resolveDependencyPlan, resolveTransitivePlan } from '../dependencies'
import { planProjectDependencies } from '../project-dependencies'

test('совместимость SemVer сравнивает номер выпуска перед суффиксом', () => {
  assert.equal(matchesDependencyVersion('1.9.0', '>=2.0.0-beta.1'), false)
  assert.equal(matchesDependencyVersion('2.0.0-beta.2', '>2.0.0-beta.1 && <2.0.0'), true)
  assert.equal(matchesDependencyVersion('2.0.0+ci', '=2.0.0'), true)
  assert.equal(matchesDependencyVersion('2.0.0-beta.10', '>2.0.0-beta.2'), true)
})

test('прямой include подчиняется ограничениям установленной библиотеки', () => {
  const modern = { name: 'ArduinoJson', version: '7.4.3', architectures: ['*'] }
  const compatible = { ...modern, version: '6.21.5' }
  for (const candidates of [[modern, compatible], [modern]]) {
    const plan = { install: [{ name: modern.name, version: modern.version }], choose: [], unknown: [], conflicts: [], needsIndex: false }
    resolveTransitivePlan(plan, new Map([['azdeck', '0.2.1']]),
      new Map([['azdeck', ['ArduinoJson (>=6.21.0 && <7.0.0)']]]), ['AzDeck'], [], candidates, [modern], 'esp32', true)
    assert.deepEqual(plan.install.map((item) => item.version), candidates.length > 1 ? ['6.21.5'] : [])
    assert.equal(plan.conflicts.length, candidates.length > 1 ? 0 : 1)
  }
})

const index = [
  { name: 'Sensor Lib', version: '1.0.0', architectures: ['avr'], providesIncludes: ['Sensor.h'] },
  { name: 'Sensor Lib', version: '2.0.0', architectures: ['esp32'], providesIncludes: ['Sensor.h'] },
  { name: 'Sensor Lib', version: '1.1.0-beta', architectures: ['avr'], providesIncludes: ['Sensor.h'] },
  { name: 'Alternative', version: '1.0.0', architectures: ['*'], providesIncludes: ['Sensor.h'] },
  { name: 'WiFi', version: '1.2.7', architectures: ['avr'] },
  { name: 'ArduinoJson', version: '7.0.0', architectures: ['*'] },
  { name: 'ESP Async WebServer', version: '3.12.1', architectures: ['*'] },
  { name: 'RPAsyncTCP', version: '1.3.2', architectures: ['rp2040'] }
]
const plan = (headers: string[], extra: Partial<Parameters<typeof resolveDependencyPlan>[0]> = {}) =>
  resolveDependencyPlan({ headers, availableHeaders: new Set(), installed: new Map(), declared: [], index, arch: 'avr', ...extra })

test('распознаёт реальные #include, пропускает строки, комментарии и условные ветки', () => {
  const code = `#ifndef HEADER_H
#define HEADER_H
/* #include <Comment.h> */
const char *s = R"HTML(//
#include <InHtml.h>
)HTML";
#if FEATURE
  #include <Feature.h>
#elif OTHER
  #include <Other.h>
#else
  #include "Else.h"
#endif
# include \\
  "Sensor.h" // external quoted include
// keep commented \\
#include <AlsoComment.h>
#include <ArduinoJson.h>
#endif
`
  assert.deepEqual(directHeaders(code), ['Sensor.h', 'ArduinoJson.h'])
})

test('выбирает только однозначную совместимую версию и не угадывает по похожему имени', () => {
  const result = plan(['Sensor.h', 'ArduinoJson.h', 'NotFound.h', 'WiFi.h'])
  assert.deepEqual(result.install, [{ name: 'ArduinoJson', version: '7.0.0' }, { name: 'WiFi', version: '1.2.7' }])
  assert.deepEqual(result.unknown, ['NotFound.h'])
  assert.deepEqual(result.choose[0].libraries, [{ name: 'Alternative', version: '1.0.0' }, { name: 'Sensor Lib', version: '1.0.0' }])
  assert.equal(plan(['Sensor.h'], { index: null }).needsIndex, true)
})

test('точное имя из манифеста разрешает неоднозначность, но не заменяет установленную версию', () => {
  const declared = declaredDependencies('{"libraries":["Sensor Lib@1.0.0"]}')
  assert.deepEqual(plan(['Sensor.h'], { declared }).install, declared)
  assert.deepEqual(plan(['Sensor.h'], { declared }).choose, [])
  const locked = plan(['Sensor.h'], { declared, installed: new Map([['sensor lib', '0.9.0']]) })
  assert.deepEqual(locked.install, [])
  assert.match(locked.conflicts[0], /0\.9\.0.*1\.0\.0/)
  assert.throws(() => declaredDependencies('{"libraries":["--zip-path","https://example.com/lib.zip"]}'))
  assert.equal(defaultProfile('profiles: {}\n"default_profile": portable\n'), 'portable')
})

test('на Pico подтягивает RPAsyncTCP, в том числе если заголовок сервера уже установлен', () => {
  const result = plan(['ESPAsyncWebServer.h'], { arch: 'rp2040', availableHeaders: new Set(['ESPAsyncWebServer.h']) })
  assert.deepEqual(result.install, [{ name: 'RPAsyncTCP', version: '1.3.2' }])
})

test('сканирование проекта учитывает локальные файлы, Arduino-профиль и установленные библиотеки', async () => {
  const work = await mkdtemp(join(tmpdir(), 'avride-dependency-test-'))
  try {
    const root = join(work, 'Blink')
    const data = join(work, 'data')
    const user = join(work, 'user')
    const put = async (file: string, text: string) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text) }
    await put(join(root, 'Blink.ino'), '#include "Sensor.h"\n#include <ArduinoJson.h>\n#include <Wire.h>\n')
    await put(join(root, 'Sensor.h'), '#pragma once\n')
    await put(join(root, 'src', 'other.cpp'), '#include <NotFound.h>\n')
    await put(join(root, 'ignored', 'file.cpp'), '#include <Ignored.h>\n')
    await put(join(data, 'library_index.json'), JSON.stringify({ libraries: index }))
    const scan = () => planProjectDependencies(root, 'arduino:avr:uno', user, data)
    const result = await scan()
    assert.deepEqual(result.install, [{ name: 'ArduinoJson', version: '7.0.0' }])
    assert.deepEqual(result.unknown, ['NotFound.h'])
    await put(join(user, 'libraries', 'ArduinoJson', 'src', 'ArduinoJson.h'), '')
    assert.deepEqual((await scan()).install, [])
    await put(join(root, 'sketch.yaml'), 'default_profile: portable\n')
    assert.deepEqual(await scan(), { profile: 'portable', install: [], choose: [], unknown: [], conflicts: [], needsIndex: false })
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('стандартные заголовки и заголовки ядра не считаются недостающими библиотеками', () => {
  const plan = resolveDependencyPlan({
    headers: ['math.h', 'stdint.h', 'Preferences.h', 'esp_wifi.h', 'WiFiClientSecure.h'], availableHeaders: new Set(), installed: new Map(),
    declared: [], index: [{ name: 'X', version: '1', architectures: ['*'], providesIncludes: ['x.h'] }], arch: 'esp32'
  })
  assert.deepEqual(plan.unknown, [])
  assert.deepEqual(plan.install, [])
})

test('при неполном индексе (только встроенные библиотеки) неизвестное требует индекс, а не считается ненайденным', () => {
  const plan = resolveDependencyPlan({
    headers: ['ESPUI.h', 'DHT.h'], availableHeaders: new Set(), installed: new Map(), declared: [], arch: 'esp32', partial: true,
    index: [{ name: 'ESPUI', version: '2.3.0', architectures: ['esp32'], providesIncludes: ['ESPUI.h'] }]
  })
  assert.deepEqual(plan.install.map((d) => d.name), ['ESPUI'])
  assert.deepEqual(plan.unknown, [])
  assert.equal(plan.needsIndex, true)
})

test('основная библиотека заголовка ставится без вопроса, даже если заголовок объявляют и другие', () => {
  const plan = resolveDependencyPlan({
    headers: ['ArduinoJson.h'], availableHeaders: new Set(), installed: new Map(), declared: [], arch: 'esp32',
    index: [
      { name: 'ArduinoJson', version: '7.4.3', architectures: ['*'], providesIncludes: ['ArduinoJson.h'] },
      { name: 'EasyMQTT', version: '1.0.0', architectures: ['esp32'], providesIncludes: ['ArduinoJson.h'] }
    ]
  })
  assert.deepEqual(plan.choose, [])
  assert.deepEqual(plan.install, [{ name: 'ArduinoJson', version: '7.4.3' }])
})

test('старая AsyncTCP (папка AsyncTCP) не заменяет актуальную: план ставит Async TCP, сборка закрепляет её', async () => {
  const { duplicateLibraryNames, findShadowedLibraries, pinArgs } = await import('../shadowing')
  const work = await mkdtemp(join(tmpdir(), 'avride-shadow-test-'))
  try {
    const root = join(work, 'Web')
    const data = join(work, 'data')
    const user = join(work, 'user')
    const libs = join(user, 'libraries')
    const put = async (file: string, text: string) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text) }
    await put(join(root, 'Web.ino'), '#include <ESPAsyncWebServer.h>\n')
    await put(join(data, 'library_index.json'), JSON.stringify({ libraries: [
      { name: 'Async TCP', version: '3.6.1', architectures: ['esp32'], providesIncludes: ['AsyncTCP.h'] },
      { name: 'AsyncTCP', version: '1.1.4', architectures: ['*'] },
      { name: 'ESP Async WebServer', version: '3.12.1', architectures: ['esp32', 'esp8266'], providesIncludes: ['ESPAsyncWebServer.h'] }
    ] }))
    await put(join(libs, 'ESP_Async_WebServer', 'library.properties'), 'name=ESP Async WebServer\nversion=3.12.1\narchitectures=*\n')
    await put(join(libs, 'ESP_Async_WebServer', 'src', 'ESPAsyncWebServer.h'), '')
    await put(join(libs, 'AsyncTCP', 'library.properties'), 'name=AsyncTCP\nversion=1.1.4\narchitectures=*\n')
    await put(join(libs, 'AsyncTCP', 'src', 'AsyncTCP.h'), '')
    const plan = await planProjectDependencies(root, 'esp32:esp32:esp32', user, data)
    assert.ok(plan.install.some((d) => d.name === 'Async TCP'), JSON.stringify(plan))
    assert.deepEqual(await findShadowedLibraries(libs), [])
    await put(join(libs, 'Async_TCP', 'library.properties'), 'name=Async TCP\nversion=3.6.1\narchitectures=esp32\n')
    await put(join(libs, 'Async_TCP', 'src', 'AsyncTCP.h'), '')
    const shadowed = await findShadowedLibraries(libs)
    assert.equal(shadowed.length, 1)
    assert.equal(shadowed[0].preferred.name, 'Async TCP')
    assert.deepEqual(shadowed[0].others.map((o) => o.version), ['1.1.4'])
    assert.deepEqual(pinArgs(shadowed), ['--library', join(libs, 'Async_TCP')])
    assert.ok(!(await planProjectDependencies(root, 'esp32:esp32:esp32', user, data)).install.some((d) => d.name === 'Async TCP'))
    await put(join(libs, 'A_Older', 'library.properties'), 'name=Async TCP\nversion=1.2.0\narchitectures=esp32\n')
    await put(join(libs, 'A_Older', 'src', 'AsyncTCP.h'), '')
    await put(join(libs, 'Z_AnotherArch', 'library.properties'), 'name=Async TCP\nversion=9.0.0\narchitectures=esp8266\n')
    await put(join(libs, 'Z_AnotherArch', 'src', 'AsyncTCP.h'), '')
    assert.deepEqual(await duplicateLibraryNames(libs), ['async tcp'])
    assert.equal((await findShadowedLibraries(libs, { arch: 'esp32' }))[0].preferred.version, '3.6.1')
    const declared = [{ name: 'Async TCP', version: '1.2.0' }]
    assert.equal((await findShadowedLibraries(libs, { arch: 'esp32', declared }))[0].preferred.version, '1.2.0')
    await put(join(root, 'avr-ide-libraries.json'), '{"libraries":["Async TCP@1.2.0"]}')
    assert.deepEqual((await planProjectDependencies(root, 'esp32:esp32:esp32', user, data)).conflicts, [])
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('Servo.h: на Uno берётся Servo, а не ServoESP32; на ESP32 — наоборот', async () => {
  const { findArchShadowed, pinArgs } = await import('../shadowing')
  const work = await mkdtemp(join(tmpdir(), 'avride-arch-test-'))
  try {
    const user = join(work, 'user', 'libraries')
    const builtin = join(work, 'data', 'libraries')
    const put = async (file: string, text: string) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text) }
    await put(join(user, 'ServoESP32', 'library.properties'), 'name=ServoESP32\nversion=1.1.1\narchitectures=esp32\n')
    await put(join(user, 'ServoESP32', 'src', 'Servo.h'), '')
    await put(join(builtin, 'Servo', 'library.properties'), 'name=Servo\nversion=1.2.2\narchitectures=avr,megaavr,sam,samd,nrf52,stm32f4,mbed,mbed_nano,mbed_portenta,mbed_rp2040,renesas,renesas_portenta,renesas_uno\n')
    await put(join(builtin, 'Servo', 'src', 'Servo.h'), '')
    const avr = await findArchShadowed([user, builtin], 'avr')
    assert.deepEqual(pinArgs(avr), ['--library', join(builtin, 'Servo')])
    assert.deepEqual(avr[0].others.map((o) => o.name), ['ServoESP32'])
    const esp = await findArchShadowed([user, builtin], 'esp32')
    assert.deepEqual(pinArgs(esp), ['--library', join(user, 'ServoESP32')])
    assert.deepEqual(await findArchShadowed([user], 'esp8266'), [])
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('зависимость берётся из library.properties установленной копии и учитывает версию', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'avride-library-dep-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const root = join(work, 'Sketch')
  const data = join(work, 'data')
  const user = join(work, 'user')
  const lib = join(user, 'libraries', 'OwnSensors')
  await mkdir(join(lib, 'src'), { recursive: true })
  await mkdir(root)
  await mkdir(data)
  await writeFile(join(root, 'Sketch.ino'), '#include <UniqueSensor.h>\n')
  await writeFile(join(lib, 'src', 'UniqueSensor.h'), '')
  await writeFile(join(lib, 'library.properties'), 'name=OwnSensors\nversion=1.0.0\ndepends=UniqueHelper (>=1.2.0 && <2.0.0)\n')
  await writeFile(join(data, 'library_index.json'), JSON.stringify({ libraries: ['1.0.0', '1.9.0', '2.0.0'].map((version) => ({ name: 'UniqueHelper', version, architectures: ['*'] })) }))
  const plan = await planProjectDependencies(root, 'arduino:avr:uno', user, data)
  assert.deepEqual(plan.install, [{ name: 'UniqueHelper', version: '1.9.0' }])
})

test('ESPUI не подменяет закреплённую версию ArduinoJson до получения индекса', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'avride-pinned-transitive-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'App.ino'), '#include <ESPUI.h>\n')
  await writeFile(join(root, 'avr-ide-libraries.json'), '{"libraries":["ArduinoJson@6.21.5"]}')
  const plan = await planProjectDependencies(root, 'esp32:esp32:esp32', join(root, 'user'), join(root, 'data'))
  assert.equal(plan.needsIndex, true)
  assert.equal(plan.install.some((item) => item.name === 'ArduinoJson'), false)
})

test('восстановление пробует прежнюю версию родителя, сохраняя закрепление', () => {
  const declared = [{ name: 'Sensor' }]
  const candidate = (name: string, version: string, depends: string[] = []) => ({ name, version, architectures: ['*'], depends })
  const catalog = [candidate('Sensor', '2.0.0', ['Common (>=2.0.0)']), candidate('Sensor', '1.0.0', ['Common (>=1.0.0)'])]
  const have = new Map([['common', '1.0.0']])
  for (const request of [declared, [{ name: 'Sensor', version: '2.0.0' }]]) {
    const plan = resolveDependencyPlan({ headers: [], availableHeaders: new Set(), installed: have, declared: request, arch: 'esp32', index: catalog })
    resolveTransitivePlan(plan, have, new Map(), [], request, catalog, [], 'esp32', true)
    if ('version' in request[0]) assert.ok(plan.conflicts.some((message) => message.includes('Common')))
    else {
      assert.deepEqual(plan.install, [{ name: 'Sensor', version: '1.0.0' }])
      assert.deepEqual(plan.conflicts, [])
    }
  }
})

test('ESPUI в depends подтягивает сервер и транспорт нужной платы', () => {
  const catalog = [
    { name: 'Panel', version: '1.0.0', architectures: ['*'], depends: ['ESPUI'] },
    ...['ESPUI', 'ESP Async WebServer', 'Async TCP', 'ESP Async TCP'].map((name) => ({ name, version: '1.0.0', architectures: ['*'] }))
  ]
  const declared = [{ name: 'Panel' }]
  for (const [arch, transport] of [['esp32', 'Async TCP'], ['esp8266', 'ESP Async TCP']]) {
    const have = new Map()
    const plan = resolveDependencyPlan({ headers: [], availableHeaders: new Set(), installed: have, declared, arch, index: catalog })
    resolveTransitivePlan(plan, have, new Map(), [], declared, catalog, [], arch, true)
    assert.deepEqual(plan.install.map(({ name }) => name), ['Panel', 'ESPUI', 'ESP Async WebServer', transport])
  }
})
