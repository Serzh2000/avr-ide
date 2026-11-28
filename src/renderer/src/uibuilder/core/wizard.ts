// Мастер «Страница для устройства» для ESPUI: те же ответы, что у веб-конструктора (webdesign/core/wizard.ts),
// собираются в проект ESPUI. Ответы хранятся в ui.json (поле wizard) — мастер можно открыть снова.
// Чистые функции без DOM: их проверяют тесты и сборка (scripts/compile-check.mts).
import { WIZ_KINDS } from '../../webdesign/core/wizard'
import type { WizAccent, WizItem, WizardSpec } from '../../webdesign/core/wizard'
import { createDefaultProject } from './factory'
import type { Binding, EspuiColor, Platform, UiElement, UiProject, UiVariable } from './types'

/** Цвет карточек ESPUI для акцента мастера. */
const ACCENT_COLOR: Record<WizAccent, EspuiColor> = {
  indigo: 'Wetasphalt',
  blue: 'Peterriver',
  green: 'Emerald',
  orange: 'Carrot',
  pink: 'Alizarin'
}
const ACCENT_CSS: Record<WizAccent, string> = {
  indigo: '#6366f1',
  blue: '#3b82f6',
  green: '#22c55e',
  orange: '#f97316',
  pink: '#ec4899'
}

/** Сетевое имя (hostname) из названия: только латиница, цифры и дефис. */
const hostName = (title: string): string => {
  const map: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ы: 'y', э: 'e', ю: 'yu', я: 'ya' }
  const lat = title.toLowerCase().split('').map((c) => map[c] ?? c).join('')
  return lat.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'espui'
}

function bindingFor(it: WizItem): Binding {
  const k = WIZ_KINDS[it.kind]
  if (it.link.kind === 'var') {
    const direction = it.kind === 'button' ? 'fromUi' : k.pinRole.startsWith('out') ? 'both' : 'toUi'
    return { kind: 'var', variable: it.link.name, direction }
  }
  const out = k.pinRole.startsWith('out')
  return {
    kind: 'pin',
    pin: it.link.pin,
    direction: out ? 'toPin' : 'fromPin',
    mode: k.pinRole === 'out-pwm' || k.pinRole === 'in-analog' ? 'analog' : 'digital'
  }
}

function elementFor(it: WizItem, idx: number, color: EspuiColor): UiElement {
  const id = `wz${it.kind[0].toUpperCase()}${it.kind.slice(1)}${idx + 1}`
  const unit = it.unit ? ' ' + it.unit : ''
  const range = { min: it.min ?? 0, max: it.max ?? 100 }
  const base = { id, label: it.label, binding: bindingFor(it) }
  switch (it.kind) {
    case 'switch':
      return { ...base, type: 'switcher', props: { color, on: false } }
    case 'button':
      return { ...base, type: 'button', props: { color, text: it.label, action: 'hold' } }
    case 'slider':
      return { ...base, type: 'slider', props: { color, ...range, step: 1 } }
    case 'sensor':
      return { ...base, type: 'label', props: { color, initial: '—', prefix: '', suffix: unit, decimals: 1, elementStyle: { fontSize: '28px', fontWeight: 'bold', textAlign: 'center' } } }
    case 'indicator':
      // У ESPUI нет «лампочки»: выключатель только для показа (нажать нельзя)
      return { ...base, type: 'switcher', props: { color, on: false, disabled: true } }
    case 'gauge':
      // Шкала — ползунок только для показа
      return { ...base, type: 'slider', props: { color, ...range, disabled: true } }
    case 'chart':
      return { ...base, type: 'graph', props: { color, scale: 1, graphMs: 2000, wide: true } }
  }
}

/** Собрать проект ESPUI по ответам мастера. Ответы сохраняются в project.wizard. */
export function buildUiFromWizard(spec: WizardSpec, platform: Platform): UiProject {
  const p = createDefaultProject(platform)
  p.wizard = JSON.parse(JSON.stringify(spec)) as WizardSpec
  const title = spec.title.trim() || 'Моё устройство'
  p.settings.title = title
  p.wifi = { ...p.wifi, ...spec.wifi, hostname: hostName(title) }
  const dark = spec.theme === 'dark'
  p.theme = { preset: dark ? 'dark' : 'light', vars: { accent: ACCENT_CSS[spec.accent] } }

  const vars: UiVariable[] = []
  const seen = new Set<string>()
  for (const it of spec.items) {
    if (it.link.kind !== 'var' || seen.has(it.link.name)) continue
    seen.add(it.link.name)
    const k = WIZ_KINDS[it.kind]
    vars.push(it.link.existing
      ? { name: it.link.name, type: k.varType, init: '', external: true }
      : { name: it.link.name, type: k.varType, init: k.varType === 'bool' ? 'false' : k.varType === 'float' ? '0.0' : String(it.min ?? 0) })
  }
  p.variables = vars
  const color = ACCENT_COLOR[spec.accent]
  p.tabs = [{ id: 'tabMain', title: 'Главная', elements: spec.items.map((it, i) => elementFor(it, i, color)) }]
  return p
}
