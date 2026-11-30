// Состояние конфигуратора «Пины и тактирование»: рабочая копия avride.pins.json, выбор, вкладка, автосохранение.
import { create } from 'zustand'
import type { PinsState } from '../../../../main/pro/pinconfig/ipc'
import { getChip } from '../../../../shared/pro/chipdb'
import type { ChipRecord } from '../../../../shared/pro/chipdb'
import { serializePins } from '../../../../shared/pro/pinconfig/schema'
import type { PinsConfig } from '../../../../shared/pro/pinconfig/types'
import { setProjectDraftFlusher, useProject } from '../../shell/project'
import { confirmDialog } from '../../shell/dialogs'
import { useUi } from '../../shell/ui'

export type PinsTab = 'pinout' | 'clock' | 'table'
export type PinsSel = { kind: 'pin'; pin: string } | { kind: 'periph'; name: string } | null

interface PinsStore {
  loading: boolean
  /** Ответ main: чип, наличие файла, HAL … null — ещё не загружено или нет проекта */
  state: PinsState | null
  error: string | null
  cfg: PinsConfig | null
  tab: PinsTab
  sel: PinsSel
  /** Рабочая копия отличается от сохранённой на диске */
  dirty: boolean
  saveError: string | null
  load: () => Promise<void>
  create: () => Promise<void>
  edit: (fn: (c: PinsConfig) => PinsConfig) => void
  setTab: (t: PinsTab) => void
  select: (s: PinsSel) => void
  flush: () => Promise<boolean>
}

let timer: ReturnType<typeof setTimeout> | undefined
let savedText = ''
let savedHash: string | null = null
let loadSeq = 0
let saving: Promise<boolean> | undefined

export const usePins = create<PinsStore>((set, get) => ({
  loading: false, state: null, error: null, cfg: null, tab: 'pinout', sel: null, dirty: false, saveError: null,

  load: async () => {
    const { root, projectRevision } = useProject.getState()
    const request = ++loadSeq
    if (!root) { set({ state: null, cfg: null, error: null, sel: null }); return }
    set({ loading: true })
    const r = await window.api.pins.read()
    if (useProject.getState().projectRevision !== projectRevision || request !== loadSeq) return
    if (!r.ok && get().dirty) { set({ loading: false, error: r.error }); return }
    if (!r.ok) { set({ loading: false, state: null, cfg: null, error: r.error }); return }
    const st = r.data
    const f = st.file
    const cfg = f.exists && f.ok ? f.config : null
    // Рабочая копия сохраняет исходный отпечаток даже после обновления панели.
    const keep = get().dirty && !!get().cfg
    if (!keep) {
      savedText = cfg ? serializePins(cfg) : ''
      savedHash = st.fileHash
    }
    set({ loading: false, state: st, error: null, cfg: keep ? get().cfg : cfg, dirty: keep, sel: keep ? get().sel : null })
  },

  create: async () => {
    const root = useProject.getState().root
    const r = await window.api.pins.defaultConfig()
    if (root !== useProject.getState().root) return
    if (!r.ok) { useUi.getState().notify(r.error, { kind: 'error' }); return }
    set({ cfg: r.data, dirty: true, sel: null })
    await get().flush()
    await get().load()
  },

  edit: (fn) => {
    const cur = get().cfg
    if (!cur) return
    const next = fn(cur)
    if (next === cur) return
    set({ cfg: next, dirty: serializePins(next) !== savedText, saveError: null })
    clearTimeout(timer)
    timer = setTimeout(() => { void get().flush() }, 700)
  },

  setTab: (t) => set({ tab: t }),
  select: (s) => set({ sel: s }),

  flush: async () => {
    clearTimeout(timer)
    if (saving) return saving
    const { projectRevision } = useProject.getState()
    saving = (async () => {
      while (get().cfg && projectRevision === useProject.getState().projectRevision) {
        const cfg = get().cfg!
        const text = serializePins(cfg)
        if (text === savedText) { set({ dirty: false }); return true }
        const r = await window.api.pins.save(cfg, savedHash, projectRevision)
        if (projectRevision !== useProject.getState().projectRevision) return false
        if (!r.ok) { set({ saveError: r.error, dirty: true }); return false }
        savedText = text
        savedHash = r.data.fileHash
        loadSeq++
        set({ saveError: null, loading: false })
        void useProject.getState().refreshTree()
      }
      return !get().dirty
    })().finally(() => { saving = undefined })
    return saving
  }
}))

// Открыли другой проект — старую конфигурацию и отложенное сохранение сбрасываем, чтобы они не попали в чужой проект
useProject.subscribe((s, prev) => {
  if (s.projectRevision === prev.projectRevision) return
  loadSeq++
  clearTimeout(timer)
  savedText = ''
  savedHash = null
  usePins.setState({ state: null, cfg: null, error: null, sel: null, dirty: false, saveError: null })
})

setProjectDraftFlusher(async () => {
  const pins = usePins.getState()
  if (await pins.flush()) return true
  const action = await confirmDialog({
    title: 'Пины не сохранены',
    message: usePins.getState().saveError ?? 'Не удалось сохранить назначения пинов.',
    buttons: [{ id: 'retry', label: 'Повторить', kind: 'primary' }, { id: 'discard', label: 'Не сохранять', kind: 'danger' }, { id: 'cancel', label: 'Отмена' }]
  })
  return action === 'retry' ? pins.flush() : action === 'discard'
})

/** Запись базы чипов для текущего состояния. */
export async function savedPinsForGeneration(): Promise<{ hash: string; revision: number } | null> {
  const revision = useProject.getState().projectRevision
  if (!await usePins.getState().flush() || revision !== useProject.getState().projectRevision || !savedHash) return null
  return { hash: savedHash, revision }
}

export function chipOf(st: PinsState | null): ChipRecord | undefined { return st?.chipId ? getChip(st.chipId) : undefined }

/** Открывает вкладку конфигуратора. */
export function openPins(): void {
  useProject.getState().openPanel('pins')
  void usePins.getState().load()
}
