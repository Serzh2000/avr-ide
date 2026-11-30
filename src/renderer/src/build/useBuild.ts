// Состояние arduino-cli: статус, журнал операций, проблемы сборки, ядра, платы и порты.
import { create } from 'zustand'
import type { BoardEntry, CliStatus, CoreInfo, DoneEvent, EspUrlsStatus, LibInfo, OpKind, PortInfo } from '../../../main/cli/types'
import { parseProblems, parseSize, phaseOf } from '../shell/problems'
import type { Problem, SizeInfo } from '../shell/problems'
import { useUi } from '../shell/ui'

const MAX_LOG = 300_000
const MAX_DIAGNOSTICS = 500
const MAX_LINE = 8192

export interface BuildSource {
  root: string
  fqbn: string
  revision: number
  /** Порт, с которым запускалась загрузка, либо null для DFU/BOOTSEL. */
  port: string | null
}

export interface BuildResult {
  kind: 'compile' | 'upload'
  ok: boolean
  cancelled: boolean
  size: SizeInfo | null
  at: number
  source?: BuildSource
  error?: string
}

type OpResult = { ok: true; data: { opId: number } } | { ok: false; error: string; notFound?: boolean }

interface BuildStore {
  status: CliStatus | null
  log: string
  busy: boolean
  kind: OpKind | null
  /** Подпись текущего этапа и процент (null — неопределённый прогресс) */
  progress: { label: string; pct: number | null } | null
  /** Время запуска текущей операции (мс), для таймера «Сборка идёт 0:42» */
  startedAt: number | null
  lastDone: DoneEvent | null
  result: BuildResult | null
  problems: Problem[]
  cores: CoreInfo[] | null
  libs: LibInfo[] | null
  boards: BoardEntry[]
  ports: PortInfo[]
  espUrls: EspUrlsStatus | null

  append: (text: string) => void
  clear: () => void
  /** Запускает операцию и ждёт её завершения. null — операция не запустилась (ошибка напечатана в журнал). */
  run: (launch: (signal: AbortSignal) => Promise<OpResult | null>, kind: OpKind, label?: string, context?: ArduinoBuildContext) => Promise<DoneEvent | null>
  cancel: () => void
  recheck: () => Promise<CliStatus>
  refreshInstalled: () => Promise<void>
  refreshPorts: () => Promise<PortInfo[] | null>
}

interface ArduinoBuildContext {
  source: BuildSource
  isCurrent: () => boolean
}

class BuildOutput {
  private pending = { stdout: '', stderr: '' }
  private truncated = { stdout: false, stderr: false }
  private seen = new Set<string>()
  problems: Problem[] = []
  size: SizeInfo | null = null

  push(stream: 'stdout' | 'stderr', text: string, onLine: (line: string) => void): void {
    let start = 0
    while (start < text.length) {
      const end = text.indexOf('\n', start)
      const stop = end < 0 ? text.length : end
      if (!this.truncated[stream] && this.pending[stream].length + stop - start <= MAX_LINE) {
        this.pending[stream] += text.slice(start, stop)
      } else {
        this.truncated[stream] = true
        this.pending[stream] = ''
      }
      if (end < 0) break
      if (!this.truncated[stream]) this.line(this.pending[stream], onLine)
      this.pending[stream] = ''
      this.truncated[stream] = false
      start = end + 1
    }
  }

  finish(): void {
    for (const line of Object.values(this.pending)) if (line) this.line(line, () => undefined)
  }

  private line(line: string, onLine: (line: string) => void): void {
    onLine(line)
    const size = parseSize(line)
    if (size) this.size = { flash: size.flash ?? this.size?.flash, ram: size.ram ?? this.size?.ram }
    if (!line.includes(':')) return
    const problem = parseProblems(line)[0]
    if (!problem) return
    const key = JSON.stringify(problem)
    if (this.seen.has(key)) return
    if (this.problems.length >= MAX_DIAGNOSTICS) {
      if (problem.severity !== 'error') return
      const discard = this.problems.findIndex((p) => p.severity !== 'error')
      if (discard < 0) return
      this.seen.delete(JSON.stringify(this.problems[discard]))
      this.problems.splice(discard, 1)
    }
    this.seen.add(key)
    this.problems.push(problem)
  }
}

let output: BuildOutput | undefined
let currentKind: OpKind | null = null
let currentBuildContext: ArduinoBuildContext | undefined
let activeId: number | null = null
let finish: ((done: DoneEvent) => void) | undefined
let awaitingId = false
let launchAbort: AbortController | undefined
const early: { id: number; apply: () => void }[] = []

function route(id: number, apply: () => void): void {
  if (activeId === id) apply()
  else if (awaitingId) early.push({ id, apply })
}

export const useBuild = create<BuildStore>((set, get) => ({
  status: null,
  log: '',
  busy: false,
  kind: null,
  progress: null,
  startedAt: null,
  lastDone: null,
  result: null,
  problems: [],
  cores: null,
  libs: null,
  boards: [],
  ports: [],
  espUrls: null,

  append: (text) => set((s) => {
    const n = s.log + text
    return { log: n.length > MAX_LOG ? n.slice(n.length - MAX_LOG) : n }
  }),
  clear: () => set({ log: '' }),

  run: async (launch, kind, label, context) => {
    if (get().busy) { get().append('Уже идёт другая операция. Дождитесь окончания или нажмите «Отмена».\n'); return null }
    awaitingId = true
    const isBuild = kind === 'compile' || kind === 'upload'
    output = isBuild ? new BuildOutput() : undefined
    currentKind = kind
    currentBuildContext = context
    set({ ...(isBuild ? { problems: [], result: null } : {}), busy: true, kind, startedAt: Date.now(), progress: { label: label ?? 'Выполняется…', pct: null } })
    const abort = new AbortController()
    launchAbort = abort
    const r = await Promise.resolve().then(() => launch(abort.signal)).catch((error: unknown): OpResult => ({ ok: false, error: String(error) }))
    launchAbort = undefined
    awaitingId = false
    const queued = early.splice(0)
    if (!r?.ok) {
      output = undefined
      currentKind = null
      currentBuildContext = undefined
      set({ busy: false, kind: null, progress: null, startedAt: null })
      if (!r || abort.signal.aborted) return null
      if ((kind === 'compile' || kind === 'upload') && (!context || context.isCurrent())) {
        set({ result: { kind, ok: false, cancelled: false, size: null, at: Date.now(), source: context?.source, error: r.error },
          problems: [{ severity: 'error', file: null, line: 1, column: 1, message: r.error }] })
      }
      get().append(`error: ${r.error}\n`)
      if (r.notFound) void get().recheck()
      return null
    }
    activeId = r.data.opId
    return new Promise<DoneEvent>((resolve) => {
      finish = resolve
      for (const e of queued) if (e.id === r.data.opId) route(e.id, e.apply)
    })
  },

  cancel: () => { launchAbort?.abort(); void window.api.cli.cancel(); void window.api.pro.buildCancel() },

  recheck: async () => {
    const st = await window.api.cli.status()
    set({ status: st })
    if (st.found) {
      void get().refreshInstalled()
      void get().refreshPorts()
    }
    return st
  },

  refreshInstalled: async () => {
    await Promise.all([
      window.api.cli.cores().then((c) => set((s) => ({ cores: c.ok ? c.data : s.cores ?? [] }))),
      window.api.cli.allBoards().then((b) => { if (b.ok) set({ boards: b.data }) }),
      window.api.cli.installedLibs().then((l) => set((s) => ({ libs: l.ok ? l.data : s.libs ?? [] }))),
      window.api.cli.espUrls().then((u) => { if (u.ok) set({ espUrls: u.data }) })
    ])
  },

  refreshPorts: async () => {
    const network = useUi.getState().settings.networkBoardDiscovery
    const r = await window.api.cli.boards(network)
    if (!r.ok || network !== useUi.getState().settings.networkBoardDiscovery) return null
    set({ ports: r.data })
    return r.data
  }
}))

let inited = false
/** Подписка на события main (один раз за жизнь страницы). */
export function initBuild(): void {
  if (inited) return
  inited = true
  const st = useBuild
  window.api.cli.onLog((e) => route(e.opId, () => {
    const s = st.getState()
    s.append(e.text)
    if (e.stream === 'info') return
    if (output) {
      output.push(e.stream, e.text, (line) => {
        const ph = phaseOf(line)
        if (ph && (currentKind === 'upload' || ph.label !== 'Загрузка на плату')) st.setState({ progress: ph })
        const cnt = /файлов обработано:\s*(\d+)/.exec(line)
        if (cnt) { const cur = st.getState().progress; if (cur) st.setState({ progress: { ...cur, label: cur.label.replace(/ · \d+ файл.*$/, '') + ` · ${cnt[1]} файлов` } }) }
      })
    } else {
      const m = /(\d{1,3}(?:\.\d+)?)%/.exec(e.text)
      if (m) st.setState({ progress: { label: 'Загрузка и установка', pct: Math.min(100, Number(m[1])) } })
    }
  }))
  // Этапы установки из пакета ядра (проверка файлов, копирование) — со своими подписями
  window.api.cores.onProgress((e) => route(e.opId, () => st.setState({ progress: { label: e.label, pct: e.pct } })))
  window.api.cli.onDone((e) => route(e.opId, () => {
    const complete = finish
    finish = undefined
    activeId = null
    const kind = currentKind ?? e.kind
    const context = currentBuildContext
    const diagnostics = output
    output = undefined
    currentKind = null
    currentBuildContext = undefined
    const s = st.getState()
    s.append(e.cancelled ? '\n--- Отменено ---\n' : e.code === 0 ? '\n--- Готово ---\n' : `\n--- Ошибка: код завершения ${e.code} ---\n`)
    const patch: Partial<BuildStore> = { busy: false, kind: null, progress: null, startedAt: null, lastDone: e }
    if ((kind === 'compile' || kind === 'upload') && (!context || context.isCurrent())) {
      diagnostics?.finish()
      patch.problems = diagnostics?.problems ?? []
      patch.result = { kind, ok: e.code === 0 && !e.cancelled, cancelled: e.cancelled, size: diagnostics?.size ?? null, at: Date.now(), source: context?.source }
    }
    st.setState(patch)
    if (kind !== 'compile' && kind !== 'upload') void s.refreshInstalled()
    complete?.(e)
  }))
}
