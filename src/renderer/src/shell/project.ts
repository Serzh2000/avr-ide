// Проект: открытая папка, дерево файлов, открытые документы и вкладки.
import { create } from 'zustand'
import type { ProjectInfo, RecentItem, TreeNode } from '../../../main/files/types'
import type { CliResult } from '../../../main/cli/types'
import type { ProTemplate } from '../../../main/pro/project/scaffold'
import { useBuild } from '../build/useBuild'
import { confirmDialog } from './dialogs'
import { useUi } from './ui'
import { baseName, normPath, samePath } from './problems'

import type { UtilityTab } from './ui'

export type TabKind = UtilityTab | 'file' | 'ref' | 'ui' | 'web' | 'blocks' | 'settings' | 'example' | 'pins'
export interface Tab { id: string; kind: TabKind; path?: string }
export interface Doc { content: string; saved: string; mtime: number; editRevision?: number }
export interface Reveal { path: string; line: number; column?: number; nonce: number }

interface ProjectStore {
  root: string | null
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
  /** Мастер: создаёт проект с выбранной платой и открывает его. Возвращает текст ошибки или null. */
  createProject: (name: string, parent: string | undefined, fqbn: string | null) => Promise<string | null>
  createStm32Project: (name: string, parent: string | undefined, chip: string, template: ProTemplate) => Promise<CliResult<{ needsSupport: boolean } | null>>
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
  saveAll: () => Promise<boolean>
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
let flushProjectDrafts: (() => Promise<boolean>) | undefined
let blocksDraft: { flush: () => Promise<boolean>; hasDirty: () => boolean } | undefined

export function setProjectDraftFlusher(flush: () => Promise<boolean>): void {
  flushProjectDrafts = flush
}

export function registerBlocksDraft(draft: NonNullable<typeof blocksDraft>): () => void {
  blocksDraft = draft
  return () => { if (blocksDraft === draft) blocksDraft = undefined }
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
    reset()
    // Плата проекта из sketch.yaml становится выбранной сверху (без записи обратно)
    projectFqbn = info.fqbn ?? useUi.getState().fqbn
    useUi.getState().set({ fqbn: projectFqbn, port: info.kind === 'arduino' ? info.port ?? '' : '' })
    set({ root: info.root, name: info.name, kind: info.kind, mainFile: info.mainFile })
    await get().refreshTree()
    if (info.mainFile) await loadDoc(info.mainFile)
    const first = openPath ?? info.mainFile
    if (first) await get().openFile(first)
    void get().refreshRecent()
  }

  return {
    root: null, name: '', kind: null, mainFile: null, tree: [], docs: {}, tabs: [], activeId: null,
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
      if (!(await get().confirmDiscard())) return
      const r = await window.api.project.pickOpen()
      if (!r.ok) return fail(r.error)
      if (r.data) await applyProject(r.data)
    },

    pickOpenFile: async () => {
      if (!(await get().confirmDiscard())) return
      const r = await window.api.project.pickFile()
      if (!r.ok) return fail(r.error)
      if (r.data) await applyProject(r.data.project, r.data.file)
    },

    openRecent: async (path) => {
      if (get().root && samePath(get().root!, path)) return
      if (!(await get().confirmDiscard())) return
      const r = await window.api.project.open(path)
      if (!r.ok) {
        fail(r.error)
        await window.api.project.removeRecent(path)
        return get().refreshRecent()
      }
      await applyProject(r.data)
    },

    createProject: async (name, parent, fqbn) => {
      if (!(await get().confirmDiscard())) return null
      const r = await window.api.project.create(name, parent, fqbn)
      if (!r.ok) return r.error
      await applyProject(r.data)
      return null
    },

    createStm32Project: async (name, parent, chip, template) => {
      if (!(await get().confirmDiscard())) return { ok: true, data: null }
      const r = await window.api.pro.create(name, parent, chip, template)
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
      await window.api.project.close()
      reset()
      void get().refreshRecent()
    },

    refreshTree: async () => {
      if (!get().root) return
      const r = await window.api.project.tree()
      if (r.ok) set({ tree: r.data })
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
      if (tab.kind === 'blocks' && blocksDraft && !(await blocksDraft.flush())) return false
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
      const content = d.content
      return queueFileWrite(path, async () => {
        if (session !== opened) return false
        const r = await window.api.fs.write(path, content)
        if (session !== opened) return false
        if (!r.ok) { fail(r.error); return false }
        set((s) => (s.docs[path] ? { docs: { ...s.docs, [path]: { ...s.docs[path], saved: content, mtime: r.data.mtime } } } : {}))
        return true
      })
    },

    saveAll: async () => {
      const root = get().root
      if (blocksDraft && !(await blocksDraft.flush())) return false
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
      if (flushProjectDrafts && !(await flushProjectDrafts())) return false
      if (blocksDraft && !(await blocksDraft.flush())) return false
      const dirty = Object.entries(get().docs).filter(([, d]) => isDirty(d)).map(([p]) => baseName(p))
      if (!dirty.length) return true
      const a = await confirmDialog({
        title: 'Есть несохранённые изменения',
        message: `Не сохранены: ${dirty.join(', ')}.`,
        buttons: [{ id: 'save', label: 'Сохранить всё', kind: 'primary' }, { id: 'discard', label: 'Не сохранять', kind: 'danger' }, { id: 'cancel', label: 'Отмена' }]
      })
      if (a === null || a === 'cancel') return false
      if (a === 'save') return get().saveAll()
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
      const r = await window.api.fs.rename(path, newName)
      if (!r.ok) { fail(r.error); return false }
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
  const { root, kind } = useProject.getState()
  if (!root || kind !== 'arduino' || !u.fqbn || u.fqbn === projectFqbn) return
  projectFqbn = u.fqbn
  useProject.getState().invalidateBuild()
  void window.api.project.setBoard(u.fqbn).then(async (r) => {
    if (!r.ok) { fail(r.error); return }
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
