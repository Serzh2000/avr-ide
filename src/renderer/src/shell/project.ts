// Проект: открытая папка, дерево файлов, открытые документы и вкладки.
import { create } from 'zustand'
import type { ProjectInfo, RecentItem, TreeNode } from '../../../main/files/types'
import type { CliResult } from '../../../main/cli/types'
import type { BlinkOptions, ProTemplate } from '../../../main/pro/project/scaffold'
import { BLOCKS_PENDING_FILE, blocksSketchDiffers, interruptedBlocksSave, parseSavedBlocks } from '../blocks/save'
import { BLOCKS_FILE } from '../blocks/core/starter'
import { useBuild } from '../build/useBuild'
import { confirmDialog } from './dialogs'
import { useUi } from './ui'
import { baseName, normPath, samePath } from './problems'

import type { UtilityTab } from './ui'

export type TabKind = UtilityTab | 'file' | 'ref' | 'ui' | 'web' | 'blocks' | 'settings' | 'example' | 'pins'
export interface Tab { id: string; kind: TabKind; path?: string }
export interface Doc { content: string; saved: string; mtime: number; editRevision?: number }
type CreateProjectResult = { kind: 'created'; revision: number } | { kind: 'cancelled' } | { kind: 'error'; error: string }
export interface Reveal { path: string; line: number; column?: number; nonce: number }

interface ProjectStore {
  switchingProject: boolean
  root: string | null
  projectRevision: number
  name: string
  kind: ProjectInfo['kind'] | null
  mainFile: string | null
  tree: TreeNode[]
  docs: Record<string, Doc>
  tabs: Tab[]
  activeId: string | null
  recent: RecentItem[]
  refQuery: string
  reveal: Reveal | null
  ready: boolean
  /** Меняется при правках исходников и при переключении проекта. */
  buildRevision: number
  invalidateBuild: () => void

  init: () => Promise<void>
  refreshRecent: () => Promise<void>
  pickOpen: () => Promise<void>
  pickOpenFile: () => Promise<void>
  openRecent: (path: string) => Promise<void>
  /** Мастер: создаёт проект с выбранной платой и открывает его. */
  createProject: (name: string, parent: string | undefined, fqbn: string | null) => Promise<CreateProjectResult>
  createStm32Project: (name: string, parent: string | undefined, chip: string, template: ProTemplate, blink?: BlinkOptions) => Promise<CliResult<{ needsSupport: boolean } | null>>
  /** Копирует пример в папку скетчей под именем и открывает его как проект. Возвращает текст ошибки или null. */
  openExample: (id: string, name: string) => Promise<string | null>
  closeProject: () => Promise<void>
  refreshTree: () => Promise<void>

  openFile: (path: string, at?: { line: number; column?: number }) => Promise<void>
  openPanel: (kind: Exclude<TabKind, 'file'>, query?: string) => void
  activate: (id: string) => void
  closeTab: (id: string) => Promise<boolean>
  closeMany: (ids: string[]) => Promise<void>
  cycleTab: (dir: 1 | -1) => void

  setContent: (path: string, content: string) => void
  saveFile: (path: string) => Promise<boolean>
  saveAll: (skipBlocks?: boolean) => Promise<boolean>
  hasDirty: () => boolean
  confirmDiscard: () => Promise<boolean>

  createEntry: (dir: string, name: string, kind: 'file' | 'dir') => Promise<boolean>
  renameEntry: (path: string, newName: string) => Promise<boolean>
  deleteEntry: (path: string) => Promise<boolean>
  syncFromDisk: () => Promise<void>
}

const fail = (text: string): void => useUi.getState().notify(text)

/** Плата, уже записанная в sketch.yaml (или выбранная при открытии проекта). */
let projectFqbn = ''
let boardSelection = 0
const projectDraftFlushers = new Set<() => Promise<boolean>>()
let blocksDraft: { flush: () => Promise<boolean>; forBuild?: () => Promise<boolean>; hasDirty: () => boolean } | undefined

export function checkOpenBlocksBeforeBuild(): Promise<boolean> | undefined {
  return blocksDraft?.forBuild?.()
}

export function setProjectDraftFlusher(flush: () => Promise<boolean>): void {
  projectDraftFlushers.add(flush)
}

export function registerBlocksDraft(draft: NonNullable<typeof blocksDraft>): () => void {
  blocksDraft = draft
  return () => { if (blocksDraft === draft) blocksDraft = undefined }
}

async function closeBlocksDraft(): Promise<boolean | 'discard'> {
  const draft = blocksDraft
  if (!draft || await draft.flush() || !draft.hasDirty()) return true
  return (await confirmDialog({
    title: 'Закрыть блоки без сохранения?',
    message: 'Последние изменения блоков будут потеряны.',
    buttons: [{ id: 'discard', label: 'Не сохранять', kind: 'danger' }, { id: 'cancel', label: 'Отмена' }]
  })) === 'discard' ? 'discard' : false
}

export const isDirty = (d: Doc | undefined): boolean => !!d && d.content !== d.saved

// Сохранение из редактора и генерация скетча используют одну очередь для каждого файла.
const fileWrites = new Map<string, Promise<boolean>>()
export function queueFileWrite(path: string, write: () => Promise<boolean>): Promise<boolean> {
  const key = normPath(path)
  const previous = fileWrites.get(key) ?? Promise.resolve(true)
  const done = previous.then(write, write).finally(() => {
    if (fileWrites.get(key) === done) fileWrites.delete(key)
  })
  fileWrites.set(key, done)
  return done
}

export const useProject = create<ProjectStore>((set, get) => {
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let session = 0
  let editRevision = 0

  /** Сбрасывает всё, связанное с прежним проектом (вкладки не восстанавливаются). */
  const reset = (): void => {
    session++
    saveTimers.forEach((t) => clearTimeout(t))
    saveTimers.clear()
    useUi.getState().closeFlash()
    set((s) => ({ root: null, name: '', kind: null, mainFile: null, tree: [], docs: {}, tabs: [], activeId: null, reveal: null, refQuery: '', buildRevision: s.buildRevision + 1 }))
    useUi.getState().set({ port: '' })
    void window.api.monitor.stop()
    useBuild.setState({ problems: [], result: null })
    useBuild.getState().clear()
  }

  const loadDoc = async (path: string): Promise<boolean> => {
    const opened = session
    const before = get().docs[path]
    const r = await window.api.fs.read(path)
    if (session !== opened) return false
    if (get().docs[path] !== before) return !!get().docs[path]
    if (!r.ok) { fail(r.error); return false }
    const { content, mtime } = r.data
    const revision = before?.content === content ? before.editRevision : undefined
    set((s) => ({
      docs: { ...s.docs, [path]: { content, saved: content, mtime, editRevision: revision ?? ++editRevision } },
      buildRevision: s.buildRevision + (before && before.saved !== content ? 1 : 0)
    }))
    return true
  }

  const applyProject = async (info: ProjectInfo, openPath?: string | null): Promise<void> => {
    if (info.revision <= get().projectRevision) return
    reset()
    const opened = session
    // Плата проекта из sketch.yaml становится выбранной сверху (без записи обратно)
    projectFqbn = info.fqbn ?? useUi.getState().fqbn
    useUi.getState().set({ fqbn: projectFqbn, port: info.kind === 'arduino' ? info.port ?? '' : '' })
    set({ root: info.root, projectRevision: info.revision, name: info.name, kind: info.kind, mainFile: info.mainFile })
    await get().refreshTree()
    if (opened !== session) return
    if (info.mainFile) await loadDoc(info.mainFile)
    if (opened !== session) return
    const first = openPath ?? info.mainFile
    if (first) await get().openFile(first)
    void get().refreshRecent()
    if (info.warning) fail(info.warning)
    if (info.kind === 'arduino' && info.mainFile) {
      const file = get().tree.find((entry) => !entry.dir && entry.name === BLOCKS_FILE)
      const doc = get().docs[info.mainFile]
      if (doc) {
        const pendingPath = info.root + (info.root.includes('\\') ? '\\' : '/') + BLOCKS_PENDING_FILE
        const [r, pending] = await Promise.all([file && window.api.fs.read(file.path), window.api.fs.read(pendingPath)])
        const json = r?.ok ? r.data.content : null
        const differs = await blocksSketchDiffers(parseSavedBlocks(json), doc.content)
          || await interruptedBlocksSave(pending.ok ? pending.data.content : null, json, doc.content)
        if (differs && get().root === info.root) fail('Блоки и код скетча различаются. Откройте «Блоки» и выберите, какую версию оставить.')
      }
    }
  }

  return {
    switchingProject: false,
    root: null,
    projectRevision: 0, name: '', kind: null, mainFile: null, tree: [], docs: {}, tabs: [], activeId: null,
    recent: [], refQuery: '', reveal: null, ready: false, buildRevision: 0,
    invalidateBuild: () => set((s) => ({ buildRevision: s.buildRevision + 1 })),

    /** Приложение всегда стартует со стартового экрана: проект и вкладки прошлого сеанса не восстанавливаются. */
    init: async () => {
      await get().refreshRecent()
      set({ ready: true })
    },

    refreshRecent: async () => {
      const r = await window.api.project.recent()
      if (r.ok) set({ recent: r.data })
    },

    pickOpen: async () => {
      if (get().switchingProject) return
      set({ switchingProject: true })
      try {
        if (!(await get().confirmDiscard())) return
        const r = await window.api.project.pickOpen()
        if (!r.ok) return fail(r.error)
        if (r.data) await applyProject(r.data)
      } finally { set({ switchingProject: false }) }
    },

    pickOpenFile: async () => {
      if (get().switchingProject) return
      set({ switchingProject: true })
      try {
        if (!(await get().confirmDiscard())) return
        const r = await window.api.project.pickFile()
        if (!r.ok) return fail(r.error)
        if (r.data) await applyProject(r.data.project, r.data.file)
      } finally { set({ switchingProject: false }) }
    },

    openRecent: async (path) => {
      if (get().root && samePath(get().root!, path)) return
      if (!(await get().confirmDiscard())) return
      const r = await window.api.project.open(path)
      if (!r.ok) {
        fail(r.error)
        if (r.notFound) await window.api.project.removeRecent(path)
        return get().refreshRecent()
      }
      await applyProject(r.data)
    },

    createProject: async (name, parent, fqbn) => {
      if (!(await get().confirmDiscard())) return { kind: 'cancelled' }
      const r = await window.api.project.create(name, parent, fqbn)
      if (!r.ok) return { kind: 'error', error: r.error }
      await applyProject(r.data)
      return { kind: 'created', revision: r.data.revision }
    },

    createStm32Project: async (name, parent, chip, template, blink) => {
      if (!(await get().confirmDiscard())) return { ok: true, data: null }
      const r = await window.api.pro.create(name, parent, chip, template, blink)
      if (!r.ok) return r
      await applyProject(r.data.project, r.data.mainFile)
      return { ok: true, data: { needsSupport: r.data.needsSupport } }
    },

    openExample: async (id, name) => {
      if (!(await get().confirmDiscard())) return 'cancel'
      const r = await window.api.examples.copy(id, name)
      if (!r.ok) return r.error
      await applyProject(r.data)
      return null
    },

    closeProject: async () => {
      useUi.setState({ notice: null })
      if (!(await get().confirmDiscard())) return
      const r = await window.api.project.close()
      if (!r.ok || r.data < get().projectRevision) return
      reset()
      set({ projectRevision: r.data })
      void get().refreshRecent()
    },

    refreshTree: async () => {
      if (!get().root) return
      const opened = session
      const r = await window.api.project.tree(get().projectRevision)
      if (r.ok && session === opened) set({ tree: r.data })
    },

    openFile: async (path, at) => {
      if (!get().docs[path] && !(await loadDoc(path))) return
      set((s) => ({
        tabs: s.tabs.some((t) => t.id === path) ? s.tabs : [...s.tabs, { id: path, kind: 'file', path }],
        activeId: path,
        reveal: at ? { path, line: at.line, column: at.column, nonce: Date.now() } : s.reveal
      }))
    },

    openPanel: (kind, query) => {
      set((s) => ({
        tabs: s.tabs.some((t) => t.id === kind) ? s.tabs : [...s.tabs, { id: kind, kind }],
        activeId: kind,
        refQuery: kind === 'ref' && query !== undefined ? query : s.refQuery
      }))
    },

    activate: (id) => set({ activeId: id }),

    closeTab: async (id) => {
      const tab = get().tabs.find((t) => t.id === id)
      if (!tab) return true
      if (tab.kind === 'blocks' && !(await closeBlocksDraft())) return false
      if (tab.kind === 'file' && tab.path) {
        const d = get().docs[tab.path]
        if (isDirty(d)) {
          const a = await confirmDialog({
            title: `Сохранить изменения в «${baseName(tab.path)}»?`,
            message: 'Если не сохранить, изменения будут потеряны.',
            buttons: [{ id: 'save', label: 'Сохранить', kind: 'primary' }, { id: 'discard', label: 'Не сохранять', kind: 'danger' }, { id: 'cancel', label: 'Отмена' }]
          })
          if (a === null || a === 'cancel') return false
          if (a === 'save' && !(await get().saveFile(tab.path))) return false
        }
      }
      set((s) => {
        const tabs = s.tabs.filter((t) => t.id !== id)
        let activeId = s.activeId
        if (activeId === id) {
          const i = s.tabs.findIndex((t) => t.id === id)
          activeId = tabs[Math.min(i, tabs.length - 1)]?.id ?? null
        }
        const docs = { ...s.docs }
        if (tab.path && tab.path !== s.mainFile) delete docs[tab.path]
        else if (tab.path && isDirty(docs[tab.path])) docs[tab.path] = { ...docs[tab.path], content: docs[tab.path].saved, editRevision: ++editRevision }
        return { tabs, activeId, docs }
      })
      return true
    },

    closeMany: async (ids) => {
      for (const id of ids) if (!(await get().closeTab(id))) return
    },

    cycleTab: (dir) => {
      const { tabs, activeId } = get()
      if (tabs.length < 2) return
      const i = tabs.findIndex((t) => t.id === activeId)
      set({ activeId: tabs[(i + dir + tabs.length) % tabs.length].id })
    },

    setContent: (path, content) => {
      const d = get().docs[path]
      if (!d || d.content === content) return
      set((s) => ({ docs: { ...s.docs, [path]: { ...d, content, editRevision: ++editRevision } }, buildRevision: s.buildRevision + 1 }))
      if (useUi.getState().settings.autosave) {
        clearTimeout(saveTimers.get(path))
        saveTimers.set(path, setTimeout(() => { void get().saveFile(path) }, 1000))
      }
    },

    saveFile: async (path) => {
      const d = get().docs[path]
      if (!d) return false
      const opened = session
      return queueFileWrite(path, async () => {
        if (session !== opened) return false
        const current = get().docs[path]
        if (!current) return false
        const content = current.content
        const r = await window.api.fs.write(path, content, current.saved)
        if (session !== opened) return false
        if (!r.ok) { fail(r.error); return false }
        set((s) => (s.docs[path] ? { docs: { ...s.docs, [path]: { ...s.docs[path], saved: content, mtime: r.data.mtime } } } : {}))
        return true
      })
    },

    saveAll: async (skipBlocks = false) => {
      const root = get().root
      if (!skipBlocks && blocksDraft && !(await blocksDraft.flush())) return false
      let allOk = true
      for (const [p, d] of Object.entries(get().docs)) {
        if (root !== get().root) return false
        if (isDirty(d) && !(await get().saveFile(p))) allOk = false
      }
      return allOk && root === get().root
    },

    hasDirty: () => !!blocksDraft?.hasDirty() || Object.values(get().docs).some(isDirty),

    /** Перед закрытием проекта/приложения: предлагает сохранить. false — пользователь отменил. */
    confirmDiscard: async () => {
      for (const flush of projectDraftFlushers) if (!(await flush())) return false
      const blocks = await closeBlocksDraft()
      if (!blocks) return false
      const dirty = Object.entries(get().docs).filter(([, d]) => isDirty(d)).map(([p]) => baseName(p))
      if (!dirty.length) return true
      const a = await confirmDialog({
        title: 'Есть несохранённые изменения',
        message: `Не сохранены: ${dirty.join(', ')}.`,
        buttons: [{ id: 'save', label: 'Сохранить всё', kind: 'primary' }, { id: 'discard', label: 'Не сохранять', kind: 'danger' }, { id: 'cancel', label: 'Отмена' }]
      })
      if (a === null || a === 'cancel') return false
      if (a === 'save') return get().saveAll(blocks === 'discard')
      return true
    },

    createEntry: async (dir, name, kind) => {
      const path = dir.replace(/[\\/]+$/, '') + (dir.includes('\\') ? '\\' : '/') + name
      const r = await window.api.fs.create(path, kind)
      if (!r.ok) { fail(r.error); return false }
      get().invalidateBuild()
      await get().refreshTree()
      if (kind === 'file') await get().openFile(r.data)
      return true
    },

    renameEntry: async (path, newName) => {
      const { mainFile, projectRevision } = get()
      const source = normPath(path)
      if (mainFile && (normPath(mainFile) === source || normPath(mainFile).startsWith(source + '/'))) {
        if (blocksDraft && !await blocksDraft.flush()) return false
        if (get().projectRevision !== projectRevision || get().mainFile !== mainFile) return false
      }
      const r = await window.api.fs.rename(path, newName)
      if (!r.ok) { fail(r.error); return false }
      if (get().projectRevision !== projectRevision) return false
      const to = r.data
      const from = normPath(path)
      const remap = (p: string): string => {
        const n = normPath(p)
        return n === from ? to : n.startsWith(from + '/') ? to + p.slice(path.length) : p
      }
      set((s) => {
        const docs: Record<string, Doc> = {}
        for (const [p, d] of Object.entries(s.docs)) docs[remap(p)] = d
        const tabs = s.tabs.map((t) => (t.path ? { ...t, id: remap(t.path), path: remap(t.path) } : t))
        return { docs, tabs, activeId: s.activeId ? remap(s.activeId) : null, mainFile: s.mainFile ? remap(s.mainFile) : null, buildRevision: s.buildRevision + 1 }
      })
      await get().refreshTree()
      return true
    },

    deleteEntry: async (path) => {
      const { mainFile, projectRevision } = get()
      if (mainFile && normPath(mainFile) === normPath(path) && !await closeBlocksDraft()) return false
      if (get().projectRevision !== projectRevision) return false
      const r = await window.api.fs.trash(path)
      if (!r.ok) { fail(r.error); return false }
      const from = normPath(path)
      const gone = (p: string): boolean => { const n = normPath(p); return n === from || n.startsWith(from + '/') }
      set((s) => {
        const docs = Object.fromEntries(Object.entries(s.docs).filter(([p]) => !gone(p)))
        const tabs = s.tabs.filter((t) => !(t.path && gone(t.path)))
        const activeId = tabs.some((t) => t.id === s.activeId) ? s.activeId : tabs[tabs.length - 1]?.id ?? null
        return { docs, tabs, activeId, mainFile: s.mainFile && gone(s.mainFile) ? null : s.mainFile, buildRevision: s.buildRevision + 1 }
      })
      await get().refreshTree()
      return true
    },

    /** При возврате в окно: подхватываем изменения на диске (несохранённые правки не трогаем). */
    syncFromDisk: async () => {
      if (!get().root) return
      await get().refreshTree()
      const docs = get().docs
      const paths = Object.keys(docs)
      if (!paths.length) return
      const r = await window.api.fs.mtimes(paths)
      if (!r.ok) return
      for (const p of paths) {
        const m = r.data[p]
        const d = get().docs[p]
        if (!d || m == null || m === d.mtime || isDirty(d)) continue
        await loadDoc(p)
      }
    }
  }
})

// Плата сверху сменилась — записываем default_fqbn в sketch.yaml открытого проекта
useUi.subscribe((u) => {
  const { root, kind, projectRevision } = useProject.getState()
  if (!root || kind !== 'arduino' || !u.fqbn || u.fqbn === projectFqbn) return
  projectFqbn = u.fqbn
  const selection = ++boardSelection
  useProject.getState().invalidateBuild()
  void window.api.project.setBoard(u.fqbn, projectRevision).then(async (r) => {
    if (useProject.getState().projectRevision !== projectRevision || boardSelection !== selection || useUi.getState().fqbn !== u.fqbn) return
    if (!r.ok) { fail(r.error); return }
    if (r.data.error) {
      projectFqbn = r.data.fqbn ?? ''
      useUi.getState().set({ fqbn: projectFqbn })
      fail(r.data.error)
    }
    void useProject.getState().refreshRecent()
    await useProject.getState().syncFromDisk()
  })
})

useUi.subscribe((state, previous) => {
  const request = state.utilityRequest
  const project = useProject.getState()
  if (!request || request === previous.utilityRequest || !project.root) return
  project.openPanel(request.tab)
})
