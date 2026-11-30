import { hasReadSideEffect } from '../../../main/pro/debug/svd'
import { safeWatch } from '../../../shared/pro/watch'
// Состояние прошивки, отладки и SWO Pro-режима (renderer): программатор (ST-Link, J-Link, CMSIS-DAP), инструменты, ход прошивки, сессия отладки, точки останова, данные панели «Отладка».
// Запись в устройство происходит только по явным действиям пользователя (flash, eraseAll, loadProgram, writeMemory) и только после подтверждения там, где оно нужно.
import { create } from 'zustand'
import type { Breakpoint, DebugEvent, DebugVar, DisasmLine, Probe, StackFrame } from '../../../main/pro/interfaces'
import type { FlashOutcome, SvdInfo, SvdPeripheralBrief, ToolsStatus } from '../../../main/pro/hardware'
import type { InstallPlan } from '../../../main/pro/tools/openocdInstall'
import type { ItmStats } from '../../../shared/pro/itm'
import { canFlashWithProbe, programmerLabel } from '../../../shared/pro/programmers'
import type { ProgrammerKind } from '../../../shared/pro/programmers'
import { decodeRegister, registerBytes } from '../../../main/pro/debug/svd'
import type { SvdPeripheral } from '../../../main/pro/debug/svd'
import type { FlashError } from '../../../main/pro/openocd/logParse'
import { useBuild } from '../build/useBuild'
import { confirmDialog } from '../shell/dialogs'
import { samePath } from '../shell/problems'
import { useProject } from '../shell/project'
import { lsGet, lsSet, useUi } from '../shell/ui'

const KEY = 'avride.pro.hw.v1'

export interface HwPrefs { speedKhz: number; resetMode: 'normal' | 'under-reset'; verify: boolean; reset: boolean; probeId: string; /** SWO: частота ядра, Гц (0 — из проекта) */ traceClockHz: number; swoHz: number }
export const SPEEDS = [100, 480, 1800, 4000] as const
const DEFAULT_PREFS: HwPrefs = { speedKhz: 1800, resetMode: 'normal', verify: true, reset: true, probeId: '', traceClockHz: 0, swoHz: 2_000_000 }

function loadPrefs(): HwPrefs {
  try {
    const j = JSON.parse(lsGet(KEY) ?? '{}') as Partial<HwPrefs>
    return {
      speedKhz: typeof j.speedKhz === 'number' && j.speedKhz > 0 ? j.speedKhz : DEFAULT_PREFS.speedKhz,
      resetMode: j.resetMode === 'under-reset' ? 'under-reset' : 'normal',
      verify: j.verify !== false, reset: j.reset !== false,
      probeId: typeof j.probeId === 'string' ? j.probeId : '',
      traceClockHz: typeof j.traceClockHz === 'number' && j.traceClockHz >= 0 ? j.traceClockHz : 0,
      swoHz: typeof j.swoHz === 'number' && j.swoHz >= 1000 ? j.swoHz : DEFAULT_PREFS.swoHz
    }
  } catch { return DEFAULT_PREFS }
}

export interface Bp { file: string; line: number; id?: number; verified?: boolean; condition?: string }
export type DebugStatus = 'off' | 'starting' | 'running' | 'stopped'
export interface Watch { expr: string; value?: string; error?: string }
export interface SvdState { status: 'idle' | 'none' | 'missing' | 'downloading' | 'loading' | 'ready' | 'error'; info?: SvdInfo; list?: SvdPeripheralBrief[]; error?: string }

export interface SwoState { status: 'off' | 'starting' | 'running'; text: string; /** Счётчики с начала приёма (их ведёт main) */ stats: ItmStats | null; /** Значения счётчиков в момент «Очистить»: показываем разницу */ base?: ItmStats | null; error?: FlashError; endedReason?: string }

interface HwState {
  prefs: HwPrefs
  /** Тип программатора из проекта (обновляет pro/programmer.ts) и частота ядра проекта для SWO */
  kind: ProgrammerKind
  sysclkHz: number
  swo: SwoState
  probes: Probe[]
  probesLoaded: boolean
  tools: ToolsStatus | null
  flash: { status: 'idle' | 'running' | 'ok' | 'error'; label: string; fraction: number; operation?: 'erase'; error?: FlashError; wrote?: number; seconds?: number; verified?: boolean; at?: number }
  install: { status: 'idle' | 'planning' | 'confirm' | 'running' | 'error'; plan?: InstallPlan; done?: number; total?: number; error?: string }
  debug: { status: DebugStatus; id?: string; error?: FlashError; reason?: string; stopFile?: string; stopLine?: number; elf?: string; busy: boolean }
  bps: Bp[]
  stack: StackFrame[]
  frame: number
  locals: DebugVar[]
  regs: Record<string, number>
  prevRegs: Record<string, number>
  watches: Watch[]
  mem: { address: number; bytes: number[] } | null
  disasm: DisasmLine[]
  svd: SvdState
  svdPeriph: SvdPeripheral | null
  svdValues: Record<string, number>

  setPrefs: (p: Partial<HwPrefs>) => void
  refreshProbes: () => Promise<void>
  refreshTools: () => Promise<void>
  pickTool: (tool: 'openocd' | 'arm-none-eabi-gdb') => Promise<void>
  planInstall: () => Promise<void>
  swoStart: (config: string) => Promise<void>
  swoStop: () => Promise<void>
  swoClear: () => void
  cancelInstall: () => void
  confirmInstall: () => Promise<void>
  flashNow: (config: string, target: Pick<Probe, 'id' | 'serial'>) => Promise<void>
  cancelFlash: () => void
  eraseAll: (config: string, chip?: string) => Promise<void>
  startDebug: (config: string) => Promise<void>
  stopDebug: () => Promise<void>
  run: (cmd: 'resume' | 'pause' | 'stepOver' | 'stepInto' | 'stepOut') => Promise<void>
  toggleBreakpoint: (file: string, line: number) => Promise<void>
  addFunctionBreakpoint: (name: string) => Promise<void>
  setCondition: (bp: Bp, condition: string) => Promise<void>
  removeBp: (bp: Bp) => Promise<void>
  selectFrame: (i: number) => Promise<void>
  addWatch: (expr: string) => Promise<void>
  removeWatch: (expr: string) => void
  readMem: (address: number, length?: number) => Promise<void>
  writeMem: (address: number, bytes: number[], what: string, stillCurrent?: () => boolean) => Promise<boolean>
  loadProgram: () => Promise<void>
  loadSvd: (config: string) => Promise<void>
  downloadSvd: (config: string) => Promise<void>
  openPeripheral: (name: string) => Promise<void>
  readPeripheral: () => Promise<void>
}

const unwrap = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => { if (!r.ok) throw new Error(r.error); return r.data }
const fail = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/** Итог уже виден внутри открытой вкладки нижней панели — отдельное всплывающее сообщение его только дублирует и закрывает содержимое. */
const notifyHere = (tab: 'hw' | 'debug', t: string, kind: 'ok' | 'error' | 'info' = 'info'): void => {
  const ui = useUi.getState()
  if (tab === 'hw' ? ui.flashOpen : useProject.getState().activeId === tab) return
  notify(t, kind)
}
const notify = (t: string, kind: 'ok' | 'error' | 'info' = 'info'): void => useUi.getState().notify(t, kind === 'info' ? undefined : { kind })
const log = (t: string): void => useBuild.getState().append(t + '\n')
const api = (): Window['api']['pro'] => window.api.pro
let svdEpoch = 0
let periphRequest = 0
let startupEvent: (DebugEvent & { id: string }) | undefined
const emptySvd = () => ({ svd: { status: 'idle' as const }, svdPeriph: null, svdValues: {} })
/** Программатор, выбранный в панели, — только если он того же типа, что в проекте (иначе OpenOCD получил бы чужой программатор). */
const probeIdFor = (): string | undefined => { const { probes, prefs, kind } = useHw.getState(); return probes.some((p) => p.id === prefs.probeId && p.kind === kind) ? prefs.probeId : undefined }

export function openBottom(tab: 'hw' | 'debug'): void {
  useUi.getState().showBottom(tab)
}

export const useHw = create<HwState>((set, get) => ({
  prefs: loadPrefs(),
  kind: 'stlink',
  sysclkHz: 0,
  swo: { status: 'off', text: '', stats: null },
  probes: [],
  probesLoaded: false,
  tools: null,
  flash: { status: 'idle', label: '', fraction: 0 },
  install: { status: 'idle' },
  debug: { status: 'off', busy: false },
  bps: [],
  stack: [], frame: 0, locals: [], regs: {}, prevRegs: {}, watches: [],
  mem: null, disasm: [],
  svd: { status: 'idle' }, svdPeriph: null, svdValues: {},

  setPrefs: (p) => { const prefs = { ...get().prefs, ...p }; set({ prefs }); lsSet(KEY, JSON.stringify(prefs)) },

  refreshProbes: async () => {
    const r = await api().probes()
    set({ probes: r.ok ? r.data : [], probesLoaded: true })
    const { probes, prefs, kind } = get()
    const mine = probes.filter((p) => p.kind === kind)
    if (mine.length && !mine.some((p) => p.id === prefs.probeId)) get().setPrefs({ probeId: mine[0].id })
  },
  refreshTools: async () => { const r = await api().tools(); if (r.ok) set({ tools: r.data }) },
  pickTool: async (tool) => { const r = await api().pickTool(tool); if (r.ok) set({ tools: r.data }); else notify(r.error, 'error') },

  planInstall: async () => {
    set({ install: { status: 'planning' } })
    const r = await api().openocdPlan()
    set({ install: r.ok ? { status: 'confirm', plan: r.data } : { status: 'error', error: r.error } })
  },
  cancelInstall: () => set({ install: { status: 'idle' } }),
  confirmInstall: async () => {
    const plan = get().install.plan
    if (!plan) return
    set({ install: { status: 'running', plan, done: 0, total: plan.size } })
    const r = await api().openocdInstall(plan.sha256)
    if (r.ok) { set({ install: { status: 'idle' } }); notify('OpenOCD установлен.', 'ok'); await get().refreshTools() }
    else set({ install: { status: 'error', plan, error: r.error } })
  },

  flashNow: async (config, target) => {
    const revision = useProject.getState().projectRevision
    const kind = get().kind
    const { flash, prefs, tools } = get()
    if (flash.status === 'running') return
    if (get().debug.status !== 'off') { notify('Идёт отладка: остановите её перед прошивкой.', 'error'); return }
    if (get().swo.status !== 'off') { notify('Идёт приём SWO: остановите его перед прошивкой (программатор занят).', 'error'); return }
    if (!tools) await get().refreshTools()
    if (!get().tools?.openocd) { openBottom('hw'); return }
    const probes = get().probes
    const probe = probes.find((p) => p.kind === kind && p.id === target.id && p.serial === target.serial)
    if (useProject.getState().projectRevision !== revision || get().kind !== kind || get().flash.status === 'running' ||
        !probe || !canFlashWithProbe(probe, probes)) return
    set({ flash: { status: 'running', label: 'Подключение к плате', fraction: 0.03 } })
    log(`--- Прошивка через ${programmerLabel(get().kind)} ---`)
    const r = await api().flash({ config, probeId: target.id, verify: prefs.verify, reset: prefs.reset, speedKhz: prefs.speedKhz, resetMode: prefs.resetMode })
    if (!r.ok) { set({ flash: { status: 'error', label: '', fraction: 0, error: { kind: 'unknown', title: 'Прошивка не выполнена', hint: r.error } } }); notify(r.error, 'error'); return }
    done(r.data)
  },
  swoStart: async (config) => {
    const { swo, prefs, sysclkHz } = get()
    if (swo.status !== 'off') return
    if (get().flash.status === 'running' || get().debug.status !== 'off') { notify('Программатор занят прошивкой или отладкой: остановите их перед приёмом SWO.', 'error'); return }
    if (!get().tools) await get().refreshTools()
    if (!get().tools?.openocd) { openBottom('hw'); return }
    const clk = prefs.traceClockHz || sysclkHz
    if (!clk) { set({ swo: { ...swo, error: { kind: 'unknown', title: 'Не задана частота ядра', hint: 'Введите частоту ядра (Гц) в поле «Частота ядра»: по ней OpenOCD считает скорость SWO.' } } }); return }
    set({ swo: { status: 'starting', text: get().swo.text, stats: get().swo.stats } })
    log('--- Приём SWO ---')
    const probeId = probeIdFor()
    const r = await api().swoStart({ config, probeId, traceClockHz: clk, swoHz: prefs.swoHz, speedKhz: prefs.speedKhz })
    if (!r.ok) { set({ swo: { status: 'off', text: get().swo.text, stats: get().swo.stats, error: { kind: 'unknown', title: 'SWO не запущен', hint: r.error } } }); return }
    if (!r.data.ok) { set({ swo: { status: 'off', text: get().swo.text, stats: get().swo.stats, error: r.data.error } }); return }
    set({ swo: { status: 'running', text: get().swo.text, stats: get().swo.stats } })
  },
  swoStop: async () => { await api().swoStop(); set((s) => ({ swo: { ...s.swo, status: 'off', error: undefined } })) },
  swoClear: () => set((s) => ({ swo: { ...s.swo, text: '', base: s.swo.stats ?? s.swo.base ?? null, stats: null } })),

  cancelFlash: () => { void api().cancel() },

  eraseAll: async (config, chip) => {
    const { prefs, flash, kind, probes } = get()
    const project = useProject.getState()
    const probe = probes.find((p) => p.id === prefs.probeId && p.kind === kind && p.serial)
    if (!project.root || !chip) return
    if (!probe?.serial) { notify('Выберите программатор с серийным номером.', 'error'); return }
    if (flash.status === 'running') return
    if (get().swo.status !== 'off') { notify('Идёт приём SWO: остановите его перед стиранием (программатор занят).', 'error'); return }
    const c = await confirmDialog({
      title: 'Стереть всю память микроконтроллера?',
      message: `Проект «${project.name}», ${chip}, ${probe.name}, серийный номер ${probe.serial}. Вся прошивка будет удалена безвозвратно. Продолжить?`,
      buttons: [{ id: 'no', label: 'Отмена' }, { id: 'yes', label: 'Стереть всё', kind: 'danger' }]
    })
    if (c !== 'yes') return
    if (useProject.getState().projectRevision !== project.projectRevision || get().kind !== kind ||
        !get().probes.some((p) => p.id === probe.id && p.kind === kind && p.serial === probe.serial)) {
      notify('Проект или программатор сменился. Повторите действие.', 'error'); return
    }
    set({ flash: { operation: 'erase', status: 'running', label: 'Стирание памяти', fraction: 0.2 } })
    log('--- Стирание Flash ---')
    const r = await api().erase({ config, probeId: probe.id, speedKhz: prefs.speedKhz, resetMode: prefs.resetMode }, true, project.projectRevision, chip)
    if (!r.ok) { set({ flash: { operation: 'erase', status: 'error', label: '', fraction: 0, error: { kind: 'unknown', title: 'Стирание не выполнено', hint: r.error } } }); return }
    if (r.data.ok) { set({ flash: { operation: 'erase', status: 'ok', label: 'Память стёрта', fraction: 1, at: Date.now() } }); notifyHere('hw', 'Память микроконтроллера стёрта.', 'ok') }
    else { set({ flash: { operation: 'erase', status: 'error', label: '', fraction: 0, error: r.data.error } }); notifyHere('hw', r.data.error.title, 'error') }
  },

  startDebug: async (config) => {
    const { debug, prefs } = get()
    if (debug.status !== 'off' || debug.busy) return
    if (get().flash.status === 'running') { notify('Дождитесь окончания прошивки.', 'error'); return }
    if (get().swo.status !== 'off') { notify('Идёт приём SWO: остановите его перед отладкой (программатор занят).', 'error'); return }
    if (!get().tools) await get().refreshTools()
    const t = get().tools
    if (!t?.openocd) { openBottom('hw'); return }
    if (!t.gdb) { openBottom('debug'); set({ debug: { status: 'off', busy: false, error: { kind: 'unknown', title: 'Не найден arm-none-eabi-gdb', hint: t.gdbHint } } }); return }
    openBottom('debug')
    const root = useProject.getState().root
    startupEvent = undefined
    svdEpoch++
    set({ debug: { status: 'starting', busy: true }, ...emptySvd() })
    log('--- Запуск отладки ---')
    const r = await api().debugStart({ config, probeId: probeIdFor(), speedKhz: prefs.speedKhz, resetMode: prefs.resetMode, verify: true })
    if (root !== useProject.getState().root || get().debug.status !== 'starting') return
    if (!r.ok) { set({ debug: { status: 'off', busy: false, error: { kind: 'unknown', title: 'Отладка не запущена', hint: r.error } } }); notify(r.error, 'error'); return }
    if (!r.data.ok) { set({ debug: { status: 'off', busy: false, error: r.data.error } }); notify(r.data.error.title, 'error'); return }
    const { id, elf } = r.data
    const event = startupEvent as (DebugEvent & { id: string }) | undefined
    const latest = event?.id === id ? event : undefined
    const status = latest?.state ?? r.data.state
    if (status === 'exited') { resetDebug(); return }
    svdEpoch++
    set({ debug: { status, id, busy: false, elf, stopFile: latest?.file, stopLine: latest?.line }, ...emptySvd() })
    // Применяем точки останова, расставленные до запуска
    const applied: Bp[] = []
    for (const b of get().bps) {
      if (get().debug.id !== id) return
      const x = await api().debug.setBreakpoint(b.file, b.line, b.condition)
      applied.push(x.ok ? { ...b, id: x.data.id, verified: x.data.verified } : { ...b, id: undefined, verified: false })
    }
    if (get().debug.id !== id) return
    set({ bps: applied })
    if (get().debug.status === 'stopped') await refreshData()
    if (get().debug.id === id) notifyHere('debug', get().debug.status === 'running' ? 'Отладка запущена. Программа выполняется.' : 'Отладка запущена. Программа остановлена.', 'ok')
  },

  stopDebug: async () => {
    await api().debugStop()
    resetDebug()
  },

  run: async (cmd) => {
    if (get().debug.status === 'off') return
    if (cmd === 'pause' ? get().debug.status !== 'running' : get().debug.status !== 'stopped') return
    const r = await api().debug.run(cmd)
    if (!r.ok) notify(r.error, 'error')
  },

  toggleBreakpoint: async (file, line) => {
    const cur = get().bps.find((b) => b.line === line && samePath(b.file, file))
    if (cur) { await get().removeBp(cur); return }
    const bp: Bp = { file, line }
    if (get().debug.status === 'off') { set({ bps: [...get().bps, bp] }); return }
    const r = await api().debug.setBreakpoint(file, line)
    if (!r.ok) { notify(r.error, 'error'); return }
    set({ bps: [...get().bps, { ...bp, id: r.data.id, verified: r.data.verified }] })
  },
  addFunctionBreakpoint: async (name) => {
    if (get().debug.status === 'off') { notify('Точку по имени функции можно поставить после запуска отладки.'); return }
    const r = await api().debug.setFunctionBreakpoint(name)
    if (!r.ok) { notify(r.error, 'error'); return }
    set({ bps: [...get().bps, { file: r.data.file, line: r.data.line, id: r.data.id, verified: r.data.verified }] })
  },
  setCondition: async (bp, condition) => {
    // условие задаётся пересозданием точки
    const id = get().debug.id
    let selected = bp
    if (bp.id !== undefined && id) {
      const r = await api().debug.removeBreakpoint(bp.id, id)
      if (!r.ok) { notify(r.error, 'error'); return }
      if (get().debug.id !== id) return
      selected = { ...bp, id: undefined, verified: false }
      set({ bps: get().bps.map((b) => b === bp ? selected : b) })
    }
    let next: Bp = { ...bp, condition: condition || undefined, id: undefined }
    if (get().debug.status !== 'off') {
      const r = await api().debug.setBreakpoint(bp.file, bp.line, condition || undefined)
      if (!r.ok) { notify(r.error, 'error'); return }
      next = { ...next, id: r.data.id, verified: r.data.verified }
    }
    if (get().debug.id === id) set({ bps: get().bps.map((b) => b === selected ? next : b) })
  },
  removeBp: async (bp) => {
    const id = get().debug.id
    if (bp.id !== undefined && id) {
      const r = await api().debug.removeBreakpoint(bp.id, id)
      if (!r.ok) { notify(r.error, 'error'); return }
      if (get().debug.id !== id) return
    }
    set({ bps: get().bps.filter((b) => b !== bp) })
  },

  selectFrame: async (i) => {
    const r = await api().debug.selectFrame(i)
    if (!r.ok) return
    set({ frame: i })
    const [l, w] = await Promise.all([api().debug.locals(), evalWatches(get().watches, get().debug.id)])
    set({ locals: l.ok ? l.data : [], watches: w })
    const f = get().stack[i]
    if (f?.file && f.line) void openDebugSource(f.file, f.line)
  },

  addWatch: async (expr) => {
    const e = expr.trim()
    if (!e || get().watches.length >= 30 || get().watches.some((w) => w.expr === e)) return
    if (!safeWatch(e)) { notifyHere('debug', 'Введите имя переменной или её поля, например state.count.', 'error'); return }
    const watches = [...get().watches, { expr: e }]
    set({ watches })
    saveWatches(useProject.getState().root, watches)
    const id = get().debug.id
    if (id && get().debug.status === 'stopped') {
      const values = await evalWatches(watches, id)
      if (get().debug.id === id && get().watches === watches) set({ watches: values })
    }
  },
  removeWatch: (expr) => {
    const watches = get().watches.filter((w) => w.expr !== expr)
    set({ watches })
    saveWatches(useProject.getState().root, watches)
  },

  readMem: async (address, length = 256) => {
    const id = get().debug.id
    if (!id) return
    const r = await api().debug.readMemory(address, length, id)
    if (get().debug.id !== id) return
    if (r.ok) set({ mem: { address, bytes: r.data } })
    else notify(r.error, 'error')
  },
  writeMem: async (address, bytes, what, stillCurrent) => {
    const id = get().debug.id
    if (!id || get().debug.status !== 'stopped' || (stillCurrent && !stillCurrent())) return false
    const c = await confirmDialog({
      title: 'Записать значение в память устройства?',
      message: `${what}\nАдрес 0x${address.toString(16).toUpperCase()}, значение: ${bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')}. Запись сразу изменит состояние платы (например, включит или выключит вывод).`,
      buttons: [{ id: 'no', label: 'Отмена' }, { id: 'yes', label: 'Записать', kind: 'primary' }]
    })
    if (c !== 'yes' || get().debug.id !== id || get().debug.status !== 'stopped' || (stillCurrent && !stillCurrent())) return false
    const r = await api().debug.writeMemory(address, bytes, true, id)
    if (!r.ok) { notify(r.error, 'error'); return false }
    return true
  },

  loadProgram: async () => {
    const id = get().debug.id
    if (get().debug.status !== 'stopped') { notify('Сначала остановите программу (кнопка «Пауза»).'); return }
    const c = await confirmDialog({
      title: 'Загрузить программу в устройство?',
      message: 'Файл .elf будет записан во Flash микроконтроллера и заменит то, что там сейчас. Обычная отладка этого не делает: символы берутся из файла, а в плате остаётся прошивка как есть.',
      buttons: [{ id: 'no', label: 'Отмена' }, { id: 'yes', label: 'Загрузить программу', kind: 'danger' }]
    })
    if (c !== 'yes' || !id || get().debug.id !== id || get().debug.status !== 'stopped') return
    const r = await api().debug.loadProgram(true, id)
    if (r.ok) { notify('Программа загружена в устройство.', 'ok'); await refreshData() } else notify(r.error, 'error')
  },

  loadSvd: async (config) => {
    const epoch = ++svdEpoch
    set({ ...emptySvd(), svd: { status: 'loading' } })
    const i = await api().svdInfo(config)
    if (epoch !== svdEpoch) return
    if (!i.ok) { set({ svd: { status: 'error', error: i.error } }); return }
    if (!i.data) { set({ svd: { status: 'none' } }); return }
    if (!i.data.cached) { set({ svd: { status: 'missing', info: i.data } }); return }
    const l = await api().svdLoad(config)
    if (epoch !== svdEpoch) return
    set({ svd: l.ok ? { status: 'ready', info: i.data, list: l.data } : { status: 'error', error: l.error } })
  },
  downloadSvd: async (config) => {
    const epoch = svdEpoch
    const info = get().svd.info
    const c = await confirmDialog({
      title: 'Скачать описание регистров (SVD)?',
      message: `Файл ${info?.url.split('/').slice(-2).join('/') ?? ''} (около 1 МБ) будет скачан с github.com/modm-io/cmsis-svd-stm32 (лицензия Apache-2.0) и сохранён в папку данных приложения.`,
      buttons: [{ id: 'no', label: 'Отмена' }, { id: 'yes', label: 'Скачать', kind: 'primary' }]
    })
    if (c !== 'yes' || epoch !== svdEpoch) return
    set({ svd: { status: 'downloading', info } })
    const r = await api().svdDownload(config, true)
    if (epoch !== svdEpoch) return
    if (!r.ok) { set({ svd: { status: 'error', info, error: r.error } }); return }
    await get().loadSvd(config)
  },
  openPeripheral: async (name) => {
    if (get().svd.status !== 'ready') return
    const epoch = svdEpoch
    const request = ++periphRequest
    set({ svdPeriph: null, svdValues: {} })
    const r = await api().svdPeripheral(name)
    if (epoch !== svdEpoch || request !== periphRequest) return
    set({ svdPeriph: r.ok ? r.data : null, svdValues: {} })
    if (r.ok && get().debug.status === 'stopped') await get().readPeripheral()
  },
  readPeripheral: async () => {
    const p = get().svdPeriph
    const id = get().debug.id
    const current = (): boolean => get().debug.id === id && get().debug.status === 'stopped' && get().svdPeriph === p
    if (!p || !id || !current()) return
    const vals: Record<string, number> = {}
    for (const reg of p.registers) {
      // регистры данных (DR, RDR…) при чтении меняют состояние периферии (сбрасывают флаги): читаем только по явному клику
      const count = registerBytes(reg.size)
      if (!count || hasReadSideEffect(reg) || /^write-only$/i.test(reg.access ?? '')) continue
      if (!current()) return
      const r = await api().debug.readMemory(p.base + reg.offset, count, id)
      const v = r.ok ? decodeRegister(r.data, reg.size) : undefined
      if (v !== undefined) vals[reg.name] = v
    }
    if (current()) set({ svdValues: vals })
  }
}))

/** Регистры, чтение которых меняет состояние (очередь приёма, сброс флагов). */


function done(o: FlashOutcome): void {
  if (o.ok) {
    useHw.setState({ flash: { status: 'ok', label: 'Готово', fraction: 1, wrote: o.summary.wroteBytes, seconds: o.summary.seconds, verified: o.summary.verified, at: Date.now() } })
    const bytes = o.summary.wroteBytes ? ` (${o.summary.wroteBytes} байт${o.summary.seconds ? ` за ${o.summary.seconds.toFixed(1).replace('.', ',')} с` : ''}${o.summary.verified ? ', проверка пройдена' : ''})` : ''
    notifyHere('hw', 'Плата прошита' + bytes, 'ok')
    log('--- Прошивка завершена' + bytes + ' ---')
  } else {
    useHw.setState({ flash: { status: 'error', label: '', fraction: 0, error: o.error } })
    notifyHere('hw', `${o.error.title}. ${o.error.hint}`, 'error')
    log('--- Прошивка не выполнена: ' + o.error.title + ' ---')
  }
}

function resetDebug(): void {
  svdEpoch++
  useHw.setState({
    ...emptySvd(),
    debug: { status: 'off', busy: false }, stack: [], frame: 0, locals: [], regs: {}, prevRegs: {}, disasm: [], mem: null,
    bps: useHw.getState().bps.map((b) => ({ ...b, id: undefined, verified: undefined })),
    watches: useHw.getState().watches.map((w) => ({ expr: w.expr }))
  })
}

const watchKey = (root: string): string => 'avr-ide.watches:' + root

function loadWatches(root: string | null): Watch[] {
  if (!root) return []
  try {
    const value: unknown = JSON.parse(localStorage.getItem(watchKey(root)) ?? '[]')
    return Array.isArray(value) ? value.filter(safeWatch).slice(0, 30).map((expr) => ({ expr })) : []
  } catch { return [] }
}

function saveWatches(root: string | null, list: Watch[]): void {
  if (!root) return
  try { localStorage.setItem(watchKey(root), JSON.stringify(list.map((w) => w.expr))) } catch { /* Хранилище недоступно. */ }
}

async function evalWatches(list: Watch[], id: string | undefined): Promise<Watch[]> {
  if (!id) return []
  const out: Watch[] = []
  for (const w of list) {
    if (useHw.getState().debug.id !== id || useHw.getState().debug.status !== 'stopped') break
    if (!safeWatch(w.expr)) continue
    const r = await api().debug.evaluate(w.expr, id)
    out.push(r.ok ? { expr: w.expr, value: r.data } : { expr: w.expr, error: r.error })
  }
  return out
}

export async function openDebugSource(file: string, line: number): Promise<void> {
  const root = useProject.getState().root
  if (!root) return
  const n = (p: string): string => p.replace(/\\/g, '/').toLowerCase()
  if (!n(file).startsWith(n(root) + '/')) return
  await useProject.getState().openFile(file.replace(/\//g, '\\').replace(/^([a-z]):/, (m) => m.toUpperCase()), { line })
}

/** Подтягивает данные панели «Отладка» после остановки. */
async function refreshData(): Promise<void> {
  const s = useHw.getState()
  if (!s.debug.id || s.debug.status !== 'stopped') return
  const [st, loc, reg, dis] = await Promise.all([api().debug.stack(), api().debug.locals(), api().debug.registers(), api().debug.disassemble(null, 24)])
  if (useHw.getState().debug.id !== s.debug.id || useHw.getState().debug.status !== 'stopped') return
  const watches = await evalWatches(s.watches, s.debug.id)
  if (useHw.getState().debug.id !== s.debug.id || useHw.getState().debug.status !== 'stopped') return
  useHw.setState({
    stack: st.ok ? st.data : [], frame: 0, locals: loc.ok ? loc.data : [],
    prevRegs: s.regs, regs: reg.ok ? reg.data : {}, disasm: dis.ok ? dis.data : [], ...(useHw.getState().watches === s.watches ? { watches } : {})
  })
  const top = st.ok ? st.data[0] : undefined
  if (top) useHw.setState({ debug: { ...useHw.getState().debug, stopFile: top.file, stopLine: top.line } })
  const workspace = useProject.getState()
  const activeTab = workspace.tabs.find(({ id }) => id === workspace.activeId)
  if (activeTab?.kind === 'file' && top?.file && top.line) void openDebugSource(top.file, top.line)
  const m = useHw.getState().mem
  if (m) void useHw.getState().readMem(m.address, m.bytes.length)
  if (useHw.getState().svdPeriph) void useHw.getState().readPeripheral()
}

let wired = false
/** Подписки на события main (один раз за жизнь окна). */
export function initHw(): void {
  if (wired) return
  wired = true
  api().onLog((l) => log(l))
  api().onSwoData((c) => useHw.setState((s) => {
    // текст копится, но не бесконечно: хвост 200 000 символов
    const text = (s.swo.text + c.text).slice(-200_000)
    return { swo: { ...s.swo, text, stats: c.stats } }
  }))
  api().onSwoState((e) => useHw.setState((s) => (e.running ? { swo: { ...s.swo, status: 'running', error: undefined, endedReason: undefined } } : { swo: { ...s.swo, status: 'off', endedReason: e.reason === 'stopped' ? undefined : e.reason } })))
  api().onFlashPhase((p) => useHw.setState((s) => (s.flash.status === 'running' ? { flash: { ...s.flash, label: p.label, fraction: p.fraction } } : {})))
  api().onInstallProgress((p) => useHw.setState((s) => (s.install.status === 'running' ? { install: { ...s.install, done: p.done, total: p.total } } : {})))
  api().onDebugEvent((e) => {
    const d = useHw.getState().debug
    if (d.status === 'starting') { startupEvent = e; return }
    if (e.id !== d.id) return
    if (e.state === 'exited') { resetDebug(); if (d.status !== 'off') notifyHere('debug', 'Отладка завершена.'); return }
    if (d.status === 'off') return
    if (e.state === 'running') { useHw.setState({ debug: { ...d, status: 'running', stopFile: undefined, stopLine: undefined } }); return }
    useHw.setState({ debug: { ...d, status: 'stopped', reason: e.reason, stopFile: e.file, stopLine: e.line } })
    void refreshData()
  })
}

const projectBreakpoints = new Map<string, Bp[]>()

useProject.subscribe((state, previous) => {
  if (state.projectRevision === previous.projectRevision) return
  const active = useHw.getState().debug.status !== 'off'
  resetDebug()
  if (previous.root) projectBreakpoints.set(previous.root, useHw.getState().bps)
  useHw.setState({ bps: state.root ? projectBreakpoints.get(state.root) ?? [] : [], watches: loadWatches(state.root) })
  if (active) void api().debugStop()
})

export type { Breakpoint }
