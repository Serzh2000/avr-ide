import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../core/index'
import * as wd from '../../webdesign/core/index'

const PLATFORMS: ui.Platform[] = ['esp32', 'esp8266']

function starter(platform: ui.Platform, id: string): wd.WizardSpec {
  const spec = wd.defaultWizardSpec(platform)
  const st = wd.WIZ_STARTERS.find((s) => s.id === id)!
  spec.title = st.title2
  spec.items = wd.starterItems(platform, st)
  return spec
}

test('мастер ESPUI: каждый готовый набор даёт проект без ошибок', () => {
  for (const platform of PLATFORMS) {
    for (const st of wd.WIZ_STARTERS.filter((s) => s.kinds.length)) {
      const p = ui.buildUiFromWizard(starter(platform, st.id), platform)
      const errs = ui.validate(p).filter((i) => i.severity === 'error')
      assert.deepEqual(errs.map((e) => e.message), [], `${platform}/${st.id}`)
      assert.equal(p.tabs[0].elements.length, st.kinds.length)
      assert.ok(p.tabs[0].elements.every((e) => e.binding.kind !== 'none'))
      const g = ui.generateWithIssues(p, platform, { ledcApi: 'v3' })
      assert.ok(g.code.includes('ESPUI.begin'), `${platform}/${st.id}`)
    }
  }
})

test('мастер ESPUI: все виды элементов и привязки', () => {
  const spec = wd.defaultWizardSpec('esp32')
  for (const k of Object.keys(wd.WIZ_KINDS) as wd.WizKind[]) spec.items.push(wd.newWizItem('esp32', k, spec.items))
  spec.items[0].link = { kind: 'var', name: 'lamp', existing: true }
  const p = ui.buildUiFromWizard(spec, 'esp32')
  assert.deepEqual(p.tabs[0].elements.map((e) => e.type), ['switcher', 'button', 'slider', 'label', 'switcher', 'slider', 'graph'])
  assert.deepEqual(p.variables[0], { name: 'lamp', type: 'bool', init: '', external: true })
  assert.equal(p.tabs[0].elements[4].props.disabled, true)
  assert.deepEqual(ui.validate(p).filter((i) => i.severity === 'error').map((e) => e.message), [])
})

test('мастер ESPUI: ответы сохраняются в ui.json и читаются обратно', () => {
  const spec = starter('esp8266', 'meteo')
  spec.accent = 'orange'
  spec.theme = 'dark'
  const p = ui.buildUiFromWizard(spec, 'esp8266')
  const back = ui.parseProject(ui.serializeProject(p))
  assert.ok(back.ok)
  assert.deepEqual(back.ok && back.project.wizard, spec)
  assert.equal(back.ok && back.project.theme.preset, 'dark')
  assert.equal(back.ok && back.project.wifi.apSsid, 'ESP8266-Web')
})

test('мастер: у влажности в метеостанции проценты, а не градусы', () => {
  const st = wd.WIZ_STARTERS.find((s) => s.id === 'meteo')!
  const items = wd.starterItems('esp32', st)
  assert.equal(items[1].unit, '%')
  assert.equal(items[0].unit, '°C')
  const p = ui.buildUiFromWizard({ ...wd.defaultWizardSpec('esp32'), items }, 'esp32')
  assert.equal(p.tabs[0].elements[1].props.suffix, ' %')
})
