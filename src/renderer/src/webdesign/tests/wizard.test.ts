import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as wd from '../core/index'
import * as ui from '../../uibuilder/core/index'
import { wizardRevision } from '../core/wizardRevision'
import { parseSketch } from '../../uibuilder/sketch/parse'

const PLATFORMS: wd.Platform[] = ['esp32', 'esp8266', 'pico-w']

test('мастер выбирает вход АЦП для платы и отклоняет GPIO16 на ESP32 DevKit', () => {
  const spec = wd.defaultWizardSpec('esp32')
  spec.items = [{ id: 'sensor1', kind: 'sensor', label: 'Датчик', link: { kind: 'pin', pin: 16 } }]
  assert.equal(wd.suggestPin('esp32', 'in-analog', new Set()), 32)
  assert.ok(wd.wizardProblems(spec, 'esp32').some((p) => p.step === 'links'))
  const s3 = 'esp32:esp32:esp32s3'
  assert.equal(wd.suggestPin('esp32', 'in-analog', new Set(), s3), 4)
  spec.items[0].link = { kind: 'pin', pin: 6 }
  assert.deepEqual(wd.wizardProblems(spec, 'esp32', null, s3), [])
})

test('мастер проверяет видимость выбранной переменной в заголовке', () => {
  const spec = wd.defaultWizardSpec('esp32')
  spec.target = 'espui'
  spec.items = [{ id: 'sensor1', kind: 'sensor', label: 'Датчик', link: { kind: 'var', name: 'temperature', existing: true } }]
  const late = parseSketch('#include "ui_generated.h"\nfloat temperature;\nvoid setup() {}\nvoid loop() {}')
  assert.match(wd.wizardProblems(spec, 'esp32', late)[0].text, /строке 2.*строки 1/)
  const visible = parseSketch('float temperature;\n#include "ui_generated.h"\nvoid setup() {}\nvoid loop() {}')
  assert.deepEqual(wd.wizardProblems(spec, 'esp32', visible), [])
})

test('мастер: оба конструктора читают все 25 сохранённых элементов', () => {
  const spec = wd.defaultWizardSpec('esp32')
  spec.items = Array.from({ length: 25 }, (_, i) => ({
    id: `sensor${i}`, kind: 'sensor', label: `Датчик ${i + 1}`, link: { kind: 'var', name: `sensor${i}`, existing: false }
  }))
  const web = wd.parseProject(wd.serializeProject(wd.buildFromWizard(spec, 'esp32')))
  const panel = ui.parseProject(ui.serializeProject(ui.buildUiFromWizard(spec, 'esp32')))
  assert.ok(web.ok && panel.ok)
  assert.equal(web.project.wizard?.items[24]?.label, 'Датчик 25')
  assert.equal(panel.project.wizard?.items[24]?.label, 'Датчик 25')
  assert.equal(panel.project.tabs[0].elements.length, 25)
})

test('мастер: отпечаток сохраняется при чтении проекта и меняется после ручной правки', () => {
  const spec = starter('esp32', 'light')
  const created = wd.parseProject(wd.serializeProject(wd.buildFromWizard(spec, 'esp32')))
  assert.ok(created.ok)
  created.project.wizardRevision = wizardRevision(created.project)
  const reopened = wd.parseProject(wd.serializeProject(created.project))
  assert.ok(reopened.ok)
  assert.equal(wizardRevision(reopened.project), reopened.project.wizardRevision)
  reopened.project.pages.push({ id: 'extra', title: 'Другая страница' })
  assert.notEqual(wizardRevision(reopened.project), reopened.project.wizardRevision)
})

function starter(platform: wd.Platform, id: string): wd.WizardSpec {
  const spec = wd.defaultWizardSpec(platform)
  const st = wd.WIZ_STARTERS.find((s) => s.id === id)!
  spec.title = st.title2
  spec.items = wd.starterItems(platform, st)
  return spec
}

test('мастер: каждый готовый набор даёт проект без ошибок на всех платах', () => {
  for (const platform of PLATFORMS) {
    for (const st of wd.WIZ_STARTERS.filter((s) => s.kinds.length)) {
      const spec = starter(platform, st.id)
      assert.deepEqual(wd.wizardProblems(spec), [], `${platform}/${st.id}`)
      const p = wd.buildFromWizard(spec, platform)
      p.wifi.apPassword = 'test-wizard-panel-785'
      const errs = wd.validate(p).filter((i) => i.severity === 'error')
      assert.deepEqual(errs.map((e) => e.message), [], `${platform}/${st.id}`)
      assert.equal(wd.allBlocks(p).filter((b) => b.binding.kind !== 'none').length, st.kinds.length)
    }
  }
})

test('мастер: пины по умолчанию разные, переменные — новые и из скетча', () => {
  const spec = starter('esp32', 'light')
  const pins = spec.items.map((i) => (i.link.kind === 'pin' ? i.link.pin : -1))
  assert.equal(new Set(pins).size, pins.length)
  spec.items[0].link = { kind: 'var', name: wd.suggestVarName('Свет на кухне', new Set()), existing: false }
  assert.equal(spec.items[0].link.name, 'svetNaKuhne')
  spec.items[1].link = { kind: 'var', name: 'relayOn', existing: true }
  const p = wd.buildFromWizard(spec, 'esp32')
  assert.deepEqual(p.variables, [
    { name: 'svetNaKuhne', type: 'bool', init: 'false' },
    { name: 'relayOn', type: 'bool', init: '', external: true }
  ])
})

test('мастер: ответы сохраняются в web_design.json и читаются обратно', () => {
  const spec = starter('esp8266', 'meteo')
  spec.accent = 'green'
  spec.theme = 'dark'
  const p = wd.buildFromWizard(spec, 'esp8266')
  const back = wd.parseProject(wd.serializeProject(p))
  assert.ok(back.ok)
  assert.deepEqual(back.ok && back.project.wizard, spec)
  assert.equal(back.ok && back.project.page.theme.light.primary, wd.WIZ_ACCENTS.green.light)
})

test('мастер: понятные проблемы — один пин дважды, пустая сеть, короткий пароль', () => {
  const spec = starter('esp32', 'light')
  spec.items[1].link = { ...spec.items[0].link }
  spec.wifi.apPassword = '123'
  const pr = wd.wizardProblems(spec)
  assert.ok(pr.some((p) => p.step === 'links' && /одному пину/.test(p.text)))
  assert.ok(pr.some((p) => p.step === 'wifi' && /8 символов/.test(p.text)))
  assert.deepEqual(wd.parseWizardSpec({ items: [{ kind: 'nope' }], accent: 'x' }, 'esp32')?.items, [])
})

test('мастер: длинное имя переменной скетча сохраняется в обоих конструкторах', () => {
  const spec = starter('esp32', 'light')
  const link = { kind: 'var' as const, name: 'lampStateForTheClassroomNextToThePhysicsLaboratory', existing: true }
  spec.items[0].link = link
  const web = wd.parseProject(wd.serializeProject(wd.buildFromWizard(spec, 'esp32')))
  const panel = ui.parseProject(ui.serializeProject(ui.buildUiFromWizard(spec, 'esp32')))
  assert.ok(web.ok && panel.ok)
  assert.deepEqual(web.project.wizard?.items[0].link, link)
  assert.deepEqual(panel.project.wizard?.items[0].link, link)
})

test('штатная секция новой страницы не требует подтверждения замены', async () => {
  const { createDefaultProject } = await import('../core/factory')
  const { pageHasManualChanges, wizardRevision } = await import('../core/wizardRevision')
  const blank = () => createDefaultProject('esp32')
  const draft = blank()
  assert.ok(draft.blocks.length)
  assert.equal(pageHasManualChanges(draft, blank, wizardRevision), false)
  draft.wifi.apSsid = 'Моя сеть'
  assert.equal(pageHasManualChanges(draft, blank, wizardRevision), true)
})

test('ESP32-C3 получает только GPIO с разъёма DevKitM-1', () => {
  const fqbn = 'esp32:esp32:esp32c3:CDCOnBoot=cdc'
  const spec = wd.defaultWizardSpec('esp32')
  spec.items = wd.starterItems('esp32', wd.WIZ_STARTERS.find((s) => s.id === 'light')!, fqbn)
  assert.deepEqual(spec.items.map((item) => item.link), [{ kind: 'pin', pin: 4 }, { kind: 'pin', pin: 6 }])
  spec.items[1].link = { kind: 'pin', pin: 13 }
  assert.ok(wd.wizardProblems(spec, 'esp32', null, fqbn).some((issue) => /13/.test(issue.text)))
})

test('сохранённая привязка к переменной из другой ветки недоступна', () => {
  const spec = wd.defaultWizardSpec('esp32')
  const sensor = wd.newWizItem('esp32', 'sensor', [])
  sensor.link = { kind: 'var', name: 'temperature', existing: true }
  spec.items = [sensor]
  const src = '#ifdef ESP8266\nfloat temperature;\n#endif\nvoid setup() {}\nvoid loop() {}'
  assert.ok(wd.wizardProblems(spec, 'esp32', parseSketch(src, 'esp32')).some((issue) => issue.step === 'links'))
  assert.ok(!wd.wizardProblems(spec, 'esp8266', parseSketch(src, 'esp8266')).some((issue) => issue.step === 'links'))
  assert.ok(wd.wizardProblems(spec, 'esp32', parseSketch(src.replace('ESP8266', 'CUSTOM_MACRO'), 'esp32')).some((issue) => issue.step === 'links'))
})
