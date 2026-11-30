// Мастер «Новый проект» в профессиональном режиме: чип/плата, имя, папка, шаблон — всё на одном экране.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { validateSketchName } from '../../../main/files/naming'
import { matchesChipName } from '../../../shared/pro/chipdb'
import { PRO_PRESETS, presetByChip } from '../../../main/pro/project/presets'
import type { ProPreset } from '../../../main/pro/project/presets'
import { PRO_TEMPLATES, blinkGpios, defaultBlinkGpio, templateSupported, templateUnavailableReason } from '../../../main/pro/project/scaffold'
import type { BlinkOptions, ProTemplate } from '../../../main/pro/project/scaffold'
import { Icon } from '../shell/icons'
import { Button, Dialog, Field, Select, Spinner } from '../shell/kit'
import { useProject } from '../shell/project'
import { useUi } from '../shell/ui'
import { useProBuild } from './buildStore'
import './pro.css'

const KB = (n: number): string => `${n / 1024} КБ`

function matchesTarget(p: ProPreset, query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
  const description = `${p.board} ${p.family}`.toLowerCase()
  return tokens.every((word) => matchesChipName(p.chip, word) || description.includes(word) || (/^\d+$/.test(word) && p.flashBytes === Number(word) * 1024))
}

function Wizard(): ReactNode {
  const close = (): void => useUi.getState().setWizard(false)
  const [chip, setChip] = useState(() => {
    const { wizardChip, wizardQuery } = useUi.getState()
    return (presetByChip(wizardChip ?? '') ?? PRO_PRESETS.find((p) => matchesTarget(p, wizardQuery)) ?? PRO_PRESETS[0]).chip
  })
  const [q, setQ] = useState(() => useUi.getState().wizardQuery)
  const [name, setName] = useState('')
  const [preferredTemplate, setTemplate] = useState<ProTemplate>('blink')
  const preset = presetByChip(chip) ?? PRO_PRESETS[0]
  const defaultTemplate = templateSupported('blink', preset) ? 'blink' : 'empty'
  const template = templateSupported(preferredTemplate, preset) ? preferredTemplate : defaultTemplate
  const [ledChoices, setLedChoices] = useState<Record<string, BlinkOptions>>({})
  const gpios = useMemo(() => blinkGpios(preset), [preset])
  const blink = template === 'blink' && !preset.led
    ? ledChoices[chip] ?? { gpio: defaultBlinkGpio(gpios), active: 'high' as const }
    : undefined
  const setBlink = (options: BlinkOptions): void => setLedChoices((previous) => ({ ...previous, [chip]: options }))
  const [parent, setParent] = useState('')
  const [base, setBase] = useState('')
  const [remote, setRemote] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const touched = useRef(false)
  useEffect(() => () => { alive.current = false }, [])

  // Папка по умолчанию и первое свободное имя
  const suggest = async (dir?: string): Promise<void> => {
    for (let i = 1; i < 50; i++) {
      const nm = i === 1 ? 'stm32_project' : `stm32_project${i}`
      const r = await window.api.project.checkName(nm, dir)
      if (!alive.current || touched.current) return
      if (r.ok && r.data === null) { setName(nm); return }
    }
  }
  useEffect(() => {
    void (async () => {
      const sb = await window.api.project.sketchbook()
      if (sb.ok && alive.current) setBase(sb.data)
      await suggest(undefined)
    })()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const local = name ? validateSketchName(name) : 'Введите имя проекта.'
  useEffect(() => {
    setRemote(null)
    if (!name || validateSketchName(name)) { setChecking(false); return }
    setChecking(true)
    let ok = true
    const t = setTimeout(async () => {
      const r = await window.api.project.checkName(name, parent || undefined)
      if (!ok) return
      setChecking(false)
      setRemote(r.ok ? r.data : r.error)
    }, 200)
    return () => { ok = false; clearTimeout(t) }
  }, [name, parent])

  const shown = useMemo(() => PRO_PRESETS.filter((p) => matchesTarget(p, q)), [q])
  const nameError = name ? (local ?? remote) : null
  const canCreate = !!name && !local && !remote && !checking && !busy

  const pickFolder = async (): Promise<void> => {
    const r = await window.api.project.pickFolder()
    if (!r.ok) { setErr(r.error); return }
    if (!r.data) return
    setParent(r.data)
    if (!touched.current) await suggest(r.data)
  }

  const create = async (): Promise<void> => {
    if (!canCreate) return
    setBusy(true); setErr(null)
    const r = await useProject.getState().createStm32Project(name, parent || undefined, chip, template, blink)
    if (!r.ok) { if (alive.current) { setBusy(false); setErr(r.error) } return }
    if (!r.data) { setBusy(false); return }
    close()
    // Файлов CMSIS ещё нет в кэше: предлагаем скачать сразу (с подтверждением), чтобы проект собирался
    if (r.data.needsSupport) {
      const s = await window.api.pro.support()
      if (s.ok && !s.data.installed) useProBuild.getState().setDialog({ kind: 'support', status: s.data })
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close() }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); close() } }}>
      <Dialog className="wizard step2 pro-wizard" testid="pro-wizard" title="Новый проект STM32" ariaLabel="Новый проект STM32" onClose={close} closeDisabled={busy}
        footerStart={<span className="dim small">ST-Link, J-Link, CMSIS-DAP · SWD</span>}
        footer={<>
          <Button data-testid="wz-back" onClick={close} disabled={busy}>Отмена</Button>
          <Button variant="primary" data-testid="wz-create" onClick={() => void create()} disabled={!canCreate}>{busy ? <Spinner /> : null} Создать</Button>
        </>}>
        <div className="pro-wz">
          <div className="wz-search">
            <Icon name="search" size={15} />
            <input data-testid="pro-wz-search" placeholder="Найти чип или плату: F103, Nucleo, Black Pill…" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false} aria-label="Поиск чипа или платы" />
            {q && <button className="icon-btn" title="Очистить" aria-label="Очистить" onClick={() => setQ('')}><Icon name="x" size={13} /></button>}
          </div>
          <div className="pro-wz-list" role="listbox" aria-label="Чипы и платы">
            {shown.map((p) => (
              <button key={p.chip} role="option" data-testid="pro-wz-chip" data-chip={p.chip} aria-selected={p.chip === chip} className={'wz-board' + (p.chip === chip ? ' on' : '')} onClick={() => setChip(p.chip)}>
                <span className="pro-wz-chip">{p.chip}</span>
                <span className="grow dim small">{p.board} · Flash {KB(p.flashBytes)} · RAM {KB(p.ramBytes)}</span>
                {p.chip === chip && <Icon name="check" size={15} />}
              </button>
            ))}
            {shown.length === 0 && <div className="wz-empty">Ничего не найдено. Попробуйте «F103», «F4» или «Nucleo».</div>}
          </div>
          <div className="pro-wz-note">
            <button type="button" className="link-btn" data-testid="pro-wz-stm32duino" disabled={busy}
              onClick={() => useUi.getState().setWizard('arduino', { query: 'STM32' })}>Другие платы через STM32duino</button>
            <span className="dim small"> для проектов Arduino</span>
          </div>

          <Field label="Имя проекта" hint="Латинские буквы, цифры, «_» и «-». Это имя папки." error={nameError ?? undefined}>
            <input data-testid="wz-name" className={'input' + (nameError ? ' invalid' : '')} value={name} spellCheck={false} autoComplete="off" aria-invalid={!!nameError}
              onChange={(e) => { touched.current = true; setName(e.target.value); setErr(null) }} onKeyDown={(e) => { if (e.key === 'Enter') void create() }} />
          </Field>
          <Field label="Шаблон" hint={template === 'blink' && preset.led
            ? `Светодиод платы · ${preset.led.name} · включается ${preset.led.on === 'low' ? 'низким' : 'высоким'} уровнем`
            : PRO_TEMPLATES.find((t) => t.id === template)?.hint}>
            <div className="pro-template-select" role="group" aria-label="Шаблон">
              {PRO_TEMPLATES.map((t) => {
                const reason = templateUnavailableReason(t.id, preset)
                return <button key={t.id} data-testid={'pro-tpl-' + t.id} aria-pressed={template === t.id} className={template === t.id ? 'on' : ''} disabled={!!reason} title={reason ?? undefined} onClick={() => setTemplate(t.id)}>{t.title}</button>
              })}
            </div>
          </Field>
          {blink && <div className="pro-blink-fields">
            <Field stack label="GPIO светодиода">
              <Select data-testid="pro-blink-gpio" value={blink.gpio} disabled={busy} onChange={(e) => setBlink({ ...blink, gpio: e.target.value })}>
                {gpios.map((pin) => <option key={pin} value={pin}>{pin}</option>)}
              </Select>
            </Field>
            <Field stack label="Уровень включения">
              <Select data-testid="pro-blink-active" value={blink.active} disabled={busy}
                onChange={(e) => setBlink({ ...blink, active: e.target.value === 'low' ? 'low' : 'high' })}>
                <option value="high">Высокий (1)</option>
                <option value="low">Низкий (0)</option>
              </Select>
            </Field>
            <p className="dim small pro-blink-hint">Выберите вывод и полярность по схеме платы. Внешний светодиод подключайте через резистор.</p>
          </div>}
          <div className="form-row">
            <div className="form-label">Папка для проекта STM32</div>
            <div className="loc-row">
              <code className="loc" title={parent || base}>{parent || base || '…'}</code>
              <Button size="sm" onClick={() => void pickFolder()}>Изменить…</Button>
            </div>
          </div>
          <div className="wz-tree pro-wz-tree" aria-label="Что будет создано">
            <div className="wz-tree-title">Будет создано</div>
            <div className="pro-wz-files dim small" data-testid="pro-wz-preview">
              {name || '…'}: avride.project.json · src/main.c · include/ · startup/ · linker/ · drivers/CMSIS/ · .gitignore · README.md
            </div>
            <div className="dim small">{preset.chip}: {preset.board}, ядро {preset.core}, Flash {KB(preset.flashBytes)}, RAM {KB(preset.ramBytes)}</div>
          </div>
          {err && <div className="field-error">{err}</div>}
        </div>
      </Dialog>
    </div>
  )
}

export default function ProNewProjectWizard(): ReactNode {
  const open = useUi((s) => s.wizard)
  return open ? <Wizard /> : null
}
