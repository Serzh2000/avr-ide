import { mergeGenerated } from '../uibuilder/core/generate'
// Связь «страница конструктора ↔ скетч»: что лежит на диске, подключена ли страница к скетчу, актуален ли сгенерированный код.
// Здесь же — тихое обновление *_generated.h перед сборкой и переход к проблеме в конструкторе.
import { create } from 'zustand'
import { parseSketch, type SketchInfo } from '../uibuilder/sketch/parse'
import { isPageInclude, PAGE_SPECS } from '../uibuilder/sketch/integrate'
import type { PageKind } from '../uibuilder/sketch/integrate'
import { parseProject as parseWeb, serializeProject as serializeWeb } from '../webdesign/core/index'
import { webPlatformFor } from '../webdesign/core/targets'
import { parseProject as parseUi } from '../uibuilder/core/index'
import { useUiBuilder } from '../uibuilder/store'
import { useWebDesigner } from '../webdesign/store'
import { type BoardPlatform, countPageItems, genPage, ledcApiFromHeader, ledcApiFromJson, serializeUiPage } from './pageGen'
import { writeSketchFileSynced } from './host'
import { isDirty, queueFileWrite, setProjectDraftFlusher, useProject } from './project'
import { samePath } from './problems'
import { useUi } from './ui'
import { confirmDialog } from './dialogs'

export interface KindInfo {
  /** Текст файла страницы (ui.json / web_design.json) на диске или null. */
  json: string | null
  /** Текст сгенерированного заголовка на диске или null. */
  header: string | null
  /** Заголовок подключён в одном из исходников скетча. */
  connected: boolean
  headerOnly: boolean
  /** Страницу правили в этой сессии в этом проекте. */
  touched: boolean
  /** Элементов на странице (по сохранённому файлу или по живой модели). */
  items: number
}

const blank = (): KindInfo => ({ json: null, header: null, connected: false, headerOnly: false, touched: false, items: 0 })

interface LinkState {
  root: string | null
  loading: boolean
  ui: KindInfo
  web: KindInfo
  /** Запрос конструктору: открыть окно «Вставить в скетч» (nonce меняется при каждом запросе). */
  insertRequest: { kind: PageKind; nonce: number } | null
  patch: (kind: PageKind, p: Partial<KindInfo>) => void
}

export const usePageLink = create<LinkState>((set) => ({
  root: null,
  loading: false,
  ui: blank(),
  web: blank(),
  insertRequest: null,
  patch: (kind, p) => set((s) => ({ [kind]: { ...s[kind], ...p } }) as Partial<LinkState>)
}))

const KINDS: PageKind[] = ['ui', 'web']

const pathIn = (root: string, name: string): string => root + (root.includes('\\') ? '\\' : '/') + name

async function readIn(root: string, name: string): Promise<string | null> {
  const r = await window.api.fs.read(pathIn(root, name))
  return r.ok ? r.data.content : null
}

function mainCode(): string | null {
  const p = useProject.getState()
  return p.mainFile ? p.docs[p.mainFile]?.content ?? null : null
}

export async function inspectSketchPages(code: string, board?: BoardPlatform) {
  const { root, tree, docs, mainFile } = useProject.getState()
  const main = parseSketch(code, board)
  const connections = new Map<PageKind, Array<{ path: string; line: number }>>()
  const unreadableSources: string[] = []
  const sources: Array<{ name: string; sketch: SketchInfo }> = []
  if (!root || !mainFile) return { main, connections, sources, unreadableSources }
  const files = new Map<string, string>()
  const compiled: string[] = []
  const visit = (nodes: typeof tree, dir = ''): void => {
    for (const item of nodes) {
      const name = dir + item.name
      if (item.dir) visit(item.children ?? [], name + '/')
      else {
        files.set(name, item.path)
        if ((!dir && /\.(?:ino|pde|c|cc|cpp|cxx)$/i.test(name)) || (dir.startsWith('src/') && /\.(?:c|cc|cpp|cxx)$/i.test(name))) compiled.push(name)
      }
    }
  }
  visit(tree)
  const mainName = mainFile.split(/[/\\]/).at(-1)!
  const read = async (name: string): Promise<string | null> => {
    const path = files.get(name)
    if (!path) return null
    const doc = Object.entries(docs).find(([key]) => samePath(key, path))?.[1]
    return doc?.content ?? await readIn(root, name)
  }
  const seen = new Set<string>()
  const trace = async (name: string, sketch: SketchInfo, mainEntry?: SketchInfo['includes'][number]): Promise<void> => {
    if (seen.has(name)) return
    seen.add(name)
    for (const entry of [...sketch.includes]) {
      const fromMain = mainEntry ?? (name === mainName ? entry : undefined)
      const kind = KINDS.find((k) => isPageInclude(entry.header, k))
      if (kind) {
        const references = connections.get(kind) ?? []
        references.push({ path: name, line: entry.line })
        connections.set(kind, references)
        if (fromMain && fromMain !== entry) main.includes.push({ ...fromMain, header: entry.header })
        continue
      }
      if (!/\.(?:h|hh|hpp|hxx|inc|inl)$/i.test(entry.header) || /^[\\/]/.test(entry.header)) continue
      const child = [name.slice(0, name.lastIndexOf('/') + 1), ''].map((dir) => {
        const parts: string[] = []
        for (const part of (dir + entry.header).split('/')) {
          if (part === '..') { if (!parts.length) return ''; parts.pop() }
          else if (part && part !== '.') parts.push(part)
        }
        return parts.join('/')
      }).find((path) => files.has(path))
      if (!child || seen.has(child)) continue
      const text = await read(child)
      if (text !== null) await trace(child, parseSketch(text, board), fromMain)
    }
  }
  await trace(mainName, main)
  for (const name of compiled) {
    if (name === mainName) continue
    const text = await read(name)
    if (text === null) { unreadableSources.push(name); continue }
    const sketch = parseSketch(text, board)
    sources.push({ name, sketch })
    await trace(name, sketch)
  }
  return { main, connections, sources, unreadableSources }
}

let connectionSeq = 0
async function recomputeConnected(): Promise<void> {
  const seq = ++connectionSeq
  const code = mainCode()
  const { projectRevision } = useProject.getState()
  const board = webPlatformFor(useUi.getState().fqbn)
  const connections = code === null ? null : (await inspectSketchPages(code, board)).connections
  if (seq !== connectionSeq || useProject.getState().projectRevision !== projectRevision || code !== mainCode() ||
      board !== webPlatformFor(useUi.getState().fqbn)) return
  const st = usePageLink.getState()
  for (const k of KINDS) {
    const c = connections?.has(k) ?? false
    if (st[k].connected !== c) st.patch(k, { connected: c })
  }
}

let diskSeq = 0
let rootSeq = 0
let adopting = false
let connTimer: ReturnType<typeof setTimeout> | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined
const pending = new Map<string, Map<PageKind, string>>()
const inFlight = new Map<string, Promise<boolean>>()
const unreadable = new Set<PageKind>()
// Версия, из которой построен холст, не обязательно совпадает с последней прочитанной версией на диске.
const jsonBase: Record<PageKind, string | null> = { ui: null, web: null }
const jsonWrites: Partial<Record<PageKind, Promise<boolean>>> = {}

const ser = {
  ui: (): string => serializeUiPage(useUiBuilder.getState().project, useUiBuilder.getState().ledcApi),
  web: (): string => serializeWeb(useWebDesigner.getState().project)
}

async function readPageFiles(root: string): Promise<Record<PageKind, { json: string | null; header: string | null }>> {
  const [ui, uiHeader, web, webHeader] = await Promise.all([
    readIn(root, PAGE_SPECS.ui.json), readIn(root, PAGE_SPECS.ui.header),
    readIn(root, PAGE_SPECS.web.json), readIn(root, PAGE_SPECS.web.header)
  ])
  return { ui: { json: ui, header: uiHeader }, web: { json: web, header: webHeader } }
}

/** Обновляет сведения о диске; живую модель загружаем только при открытии проекта. */
export async function reloadPageFiles(): Promise<void> {
  const { root, loading } = usePageLink.getState()
  if (!root || loading) return
  const seq = ++diskSeq
  const got = await readPageFiles(root)
  if (seq !== diskSeq || useProject.getState().root !== root) return
  const st = usePageLink.getState()
  for (const k of KINDS) {
    const { json, header } = got[k]
    if (unreadable.has(k) && (json === null || (k === 'ui' ? parseUi(json) : parseWeb(json)).ok)) {
      const draft = pending.get(root)?.get(k)
      if (draft !== undefined) {
        const choice = await confirmDialog({
          title: 'Файл страницы исправлен',
          message: 'Открыть страницу из исправленного файла или сохранить черновик конструктора?',
          buttons: [{ id: 'disk', label: 'Открыть файл', kind: 'primary' }, { id: 'draft', label: 'Сохранить черновик' }, { id: 'cancel', label: 'Отмена' }]
        })
        if (seq !== diskSeq || useProject.getState().root !== root || pending.get(root)?.get(k) !== draft) return
        if (choice !== 'disk' && choice !== 'draft') continue
        if (choice === 'disk') pending.get(root)?.delete(k)
      }
      const board = webPlatformFor(useUi.getState().fqbn)
      if (pending.get(root)?.has(k)) scheduleSave(root)
      else {
        adopting = true
        try {
          if (k === 'web') useWebDesigner.getState().hydrateProject(json, board)
          else useUiBuilder.getState().hydrateProject(json, board === 'esp32' || board === 'esp8266' ? board : null,
            (json && ledcApiFromJson(json)) || ledcApiFromHeader(header))
        } finally { adopting = false }
        st.patch(k, { touched: false, items: json === null ? 0 : countPageItems(k, json) })
      }
      jsonBase[k] = json
      unreadable.delete(k)
    }
    const current = usePageLink.getState()[k]
    const items = current.touched ? current.items : json === null ? 0 : countPageItems(k, json)
    st.patch(k, { json, header, items, headerOnly: st[k].headerOnly || (json === null && header !== null) })
  }
  void recomputeConnected()
}

function scheduleSave(root: string): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { void flushPageDrafts(root) }, 500)
}

/** Общая запись для автосохранения, подключения и ручного обновления. */
export async function savePageJson(root: string | null, kind: PageKind, text: string, confirmHeader = false): Promise<boolean> {
  if (!root) return false
  const seq = rootSeq
  const name = PAGE_SPECS[kind].json
  const pass = Promise.resolve(jsonWrites[kind]).then(async () => {
    const state = usePageLink.getState()
    if (seq !== rootSeq || state.root !== root || state.loading || (state[kind].headerOnly && !confirmHeader)) return false
    if (kind === 'web') {
      const parsed = parseWeb(text)
      if (!parsed.ok) {
        useUi.getState().notify(`Страница не сохранена. ${parsed.error}.`, { kind: 'error' })
        return false
      }
    }
    if (unreadable.has(kind)) {
      useUi.getState().notify(`Не могу сохранить ${name} поверх повреждённого файла. Экспортируйте черновик или исправьте исходный JSON.`, { kind: 'error' })
      return false
    }
    const previous = jsonBase[kind]
    if (!confirmHeader && previous === null && await readIn(root, PAGE_SPECS[kind].header) !== null) {
      if (seq === rootSeq) usePageLink.getState().patch(kind, { headerOnly: true })
      return false
    }
    if (seq !== rootSeq) return false
    const doc = Object.entries(useProject.getState().docs).find(([path]) => path.toLowerCase() === pathIn(root, name).toLowerCase())?.[1]
    if (doc && doc.content !== doc.saved && doc.content !== text) {
      useUi.getState().notify(`${name} изменён в редакторе. Сохраните или отмените правки файла перед записью из конструктора.`, { kind: 'error' })
      return false
    }
    if (text === previous && (await readIn(root, name)) === previous) return true
    if (seq !== rootSeq || !await writeSketchFileSynced(root, name, text, previous)) return false
    if (seq !== rootSeq) return false
    jsonBase[kind] = text
    ++diskSeq
    usePageLink.getState().patch(kind, { json: text })
    if (confirmHeader && pending.get(root)?.get(kind) === text) pending.get(root)?.delete(kind)
    return true
  })
  jsonWrites[kind] = pass
  try { return await pass }
  finally { if (jsonWrites[kind] === pass) delete jsonWrites[kind] }
}

/** Дописывает только черновики выбранной папки до закрытия, смены проекта или сборки. */
async function flushPageDrafts(root = useProject.getState().root): Promise<boolean> {
  if (!root || !pending.get(root)?.size) return true
  const current = inFlight.get(root)
  if (current) return current
  const drafts = pending.get(root)!
  const pass = (async (): Promise<boolean> => {
    const failures = new Set<PageKind>()
    while (drafts.size > failures.size) {
      for (const [kind, text] of [...drafts]) {
        if (failures.has(kind)) continue
        if (useProject.getState().root !== root) return false
        if (!await savePageJson(root, kind, text)) failures.add(kind)
        else if (drafts.get(kind) === text) drafts.delete(kind)
      }
    }
    if (drafts.size) return false
    pending.delete(root)
    return true
  })()
  inFlight.set(root, pass)
  try {
    return await pass
  } finally {
    inFlight.delete(root)
  }
}

setProjectDraftFlusher(async () => {
  const root = useProject.getState().root
  if (await flushPageDrafts(root)) return true
  if (!root || useProject.getState().root !== root) return false
  const failed = new Map(pending.get(root))
  const answer = await confirmDialog({
    title: 'Правки страницы не сохранены',
    message: `Не удалось сохранить ${[...failed.keys()].map((kind) => PAGE_SPECS[kind].json).join(', ')}. Останьтесь в проекте, чтобы исправить файлы или экспортировать страницы.`,
    buttons: [
      { id: 'stay', label: 'Остаться в проекте', kind: 'primary' },
      { id: 'discard', label: 'Продолжить без правок страницы', kind: 'danger' }
    ]
  })
  if (answer !== 'discard' || useProject.getState().root !== root) return false
  const drafts = pending.get(root)
  for (const [kind, text] of failed) if (drafts?.get(kind) === text) drafts.delete(kind)
  if (!drafts?.size) pending.delete(root)
  return !drafts?.size
})

/** Загружает сохранённые модели или создаёт чистое состояние для папки без страниц. */
async function adoptRoot(root: string, seq: number): Promise<void> {
  const got = await readPageFiles(root)
  if (seq !== rootSeq || useProject.getState().root !== root) return
  const board = webPlatformFor(useUi.getState().fqbn)
  const platform = board === 'esp32' || board === 'esp8266' ? board : null
  const drafts = pending.get(root)
  const ui = drafts?.get('ui') ?? got.ui.json
  const web = drafts?.get('web') ?? got.web.json
  const ledc = (ui && ledcApiFromJson(ui)) || ledcApiFromHeader(got.ui.header)
  adopting = true
  try {
    const errors = {
      ui: useUiBuilder.getState().hydrateProject(ui, platform, ledc),
      web: useWebDesigner.getState().hydrateProject(web, board)
    }
    const st = usePageLink.getState()
    for (const k of KINDS) {
      if (errors[k]) {
        unreadable.add(k)
        useUi.getState().notify(`Файл ${PAGE_SPECS[k].json} не разобрать: ${errors[k]}. Исходный файл сохранён.`, { kind: 'error' })
      }
      const text = k === 'ui' ? ui : web
      jsonBase[k] = got[k].json
      st.patch(k, { ...got[k], headerOnly: got[k].json === null && got[k].header !== null, touched: drafts?.has(k) === true, items: text === null || errors[k] ? 0 : countPageItems(k, text) })
    }
    void recomputeConnected()
  } finally {
    adopting = false
    usePageLink.setState({ loading: false })
  }
  if (drafts?.size) scheduleSave(root)
}

useUi.subscribe((s, prev) => { if (s.fqbn !== prev.fqbn) void recomputeConnected() })

useProject.subscribe((s, prev) => {
  if (s.root !== prev.root) {
    ++diskSeq
    const seq = ++rootSeq
    clearTimeout(saveTimer)
    clearTimeout(connTimer)
    unreadable.clear()
    jsonBase.ui = jsonBase.web = null
    usePageLink.setState({ root: s.root, loading: s.root !== null, ui: blank(), web: blank(), insertRequest: null })
    if (s.root) void adoptRoot(s.root, seq)
    return
  }
  if (s.tree !== prev.tree) void reloadPageFiles()
  const a = s.mainFile ? s.docs[s.mainFile]?.content : undefined
  const b = prev.mainFile ? prev.docs[prev.mainFile]?.content : undefined
  if (a !== b) {
    clearTimeout(connTimer)
    connTimer = setTimeout(recomputeConnected, 250)
  }
})

export function syncPagePlatform(kind: PageKind, change: () => void): void {
  const wasAdopting = adopting
  if (usePageLink.getState()[kind].headerOnly) adopting = true
  try { change() } finally { adopting = wasAdopting }
}

/** Снимок сохраняется с папкой, которой принадлежал в момент правки. */
function onModelChange(kind: PageKind, items: number): void {
  const st = usePageLink.getState()
  if (adopting || st.loading || !st.root) return
  st.patch(kind, { touched: true, items })
  const drafts = pending.get(st.root) ?? new Map<PageKind, string>()
  drafts.set(kind, ser[kind]())
  pending.set(st.root, drafts)
  if (!st[kind].headerOnly) scheduleSave(st.root)
}

useUiBuilder.subscribe((s, prev) => {
  if (s.project !== prev.project || s.ledcApi !== prev.ledcApi) onModelChange('ui', s.project.tabs.reduce((n, t) => n + t.elements.length, 0))
})
useWebDesigner.subscribe((s, prev) => {
  if (s.project !== prev.project) {
    let n = 0
    const go = (bs: typeof s.project.blocks): void => {
      for (const b of bs) {
        n++
        go(b.children)
      }
    }
    go(s.project.blocks)
    onModelChange('web', n)
  }
})

// ---------- действия ----------

/** Открыть конструктор и подсветить проблему (элемент/блок и вкладка «Проблемы»). */
export function openPageProblem(kind: PageKind, targetId?: string): void {
  useProject.getState().openPanel(kind)
  if (kind === 'ui') {
    const s = useUiBuilder.getState()
    if (targetId) s.reveal(targetId)
    s.setView('issues')
  } else {
    const s = useWebDesigner.getState()
    if (targetId) s.select(targetId)
    s.setView('issues')
  }
}

/** «Подключить»: открыть конструктор и окно «Вставить в скетч». */
export function requestConnect(kind: PageKind): void {
  useProject.getState().openPanel(kind)
  usePageLink.setState({ insertRequest: { kind, nonce: Date.now() } })
}

/** Записать заголовок в исходную папку проекта. */
export async function writePageHeader(root: string | null, kind: PageKind, header: string, confirmHeader = false): Promise<string | null> {
  if (!root) return null
  const spec = PAGE_SPECS[kind]
  const path = pathIn(root, spec.header)
  const revision = useProject.getState().projectRevision
  const notify = useUi.getState().notify
  const ok = await queueFileWrite(path, async () => {
    if (useProject.getState().projectRevision !== revision) return false
    const existing = await window.api.fs.read(path)
    if (useProject.getState().projectRevision !== revision) return false
    if (!existing.ok && !existing.notFound) { notify(existing.error, { kind: 'error' }); return false }
    const previous = existing.ok ? existing.data.content : null
    if (previous !== null && !confirmHeader && (usePageLink.getState()[kind].headerOnly || !await readIn(root, spec.json))) return false
    const docs = useProject.getState().docs
    if (isDirty(Object.entries(docs).find(([p]) => samePath(p, path))?.[1])) {
      notify(`Сохраните правки ${spec.header} в редакторе и повторите обновление.`, { kind: 'error' })
      return false
    }
    const next = kind === 'ui' ? mergeGenerated(previous, header) : header
    if (next === null) {
      notify(`В ${spec.header} повреждены строки GEN BEGIN или GEN END. Исправьте их и повторите обновление.`, { kind: 'error' })
      return false
    }
    if (next !== previous && !await writeSketchFileSynced(root, spec.header, next, previous, docs)) return false
    if (useProject.getState().projectRevision !== revision) return false
    usePageLink.getState().patch(kind, { header: next, headerOnly: usePageLink.getState()[kind].json === null })
    return true
  })
  return ok ? path : null
}

/**
 * Перед «Проверить»/«Загрузить»: если страница подключена к скетчу, а заголовок на диске устарел — тихо перегенерировать его
 * из сохранённой страницы. Ошибки в модели не глотаются: понятное сообщение с кнопкой «Открыть конструктор».
 * Ошибка записи останавливает сборку, чтобы в неё не попали старые файлы.
 */
export async function syncPagesBeforeBuild(fqbn: string): Promise<boolean> {
  const root = useProject.getState().root
  const code = mainCode()
  if (!root || code === null) return false
  const orphanDraft = KINDS.find((kind) => usePageLink.getState()[kind].headerOnly && pending.get(root)?.has(kind))
  if (orphanDraft) {
    useUi.getState().notify('У страницы есть только заголовок. Откройте конструктор и подтвердите замену, чтобы использовать правки.', {
      kind: 'error', action: { label: 'Открыть конструктор', run: () => requestConnect(orphanDraft) }
    })
    return false
  }
  if (!await flushPageDrafts(root) || useProject.getState().root !== root) return false
  if (!useUi.getState().settings.autoRegenPage) return true
  const board = webPlatformFor(fqbn)
  if (!board) return true
  const notify = useUi.getState().notify
  const { main, connections } = await inspectSketchPages(code, board)
  if (useProject.getState().root !== root) return false
  const updated: string[] = []
  for (const kind of KINDS) {
    if (kind === 'ui' && board === 'pico-w') continue
    if (!connections.has(kind) || usePageLink.getState()[kind].headerOnly) continue
    const spec = PAGE_SPECS[kind]
    const model = await window.api.fs.read(pathIn(root, spec.json))
    const header = await readIn(root, spec.header)
    if (useProject.getState().root !== root) return false
    if (!model.ok) {
      if (model.notFound && header !== null) continue
      notify(`Не удалось открыть ${spec.json}. ${model.error}`, { kind: 'error' })
      return false
    }
    const json = model.data.content
    const gen = genPage(kind, { json, sketchCode: code, sketch: main, board, fqbn, existingHeader: header })
    if (!gen.ok) {
      notify(`Исправьте ${spec.json} перед сборкой. ${gen.error}`, {
        kind: 'error',
        action: { label: 'Открыть конструктор', run: () => openPageProblem(kind) }
      })
      return false
    }
    if (gen.errors.length) {
      const first = gen.errors[0]
      const more = gen.errors.length > 1 ? ` (и ещё ${gen.errors.length - 1})` : ''
      notify(`Исправьте ошибки страницы «${spec.title}» перед сборкой. ${first.message}${more}`, {
        kind: 'error',
        action: { label: 'Открыть конструктор', run: () => openPageProblem(kind, first.targetId) }
      })
      return false
    }
    if (header === null || header !== (kind === 'ui' ? mergeGenerated(header, gen.header) : gen.header)) {
      if (!(await writePageHeader(root, kind, gen.header))) return false
      updated.push(spec.header)
    }
  }
  if (useProject.getState().root !== root) return false
  if (updated.length) notify(`Код страницы обновлён (${updated.join(', ')}).`, { kind: 'ok' })
  return true
}

/** Какую страницу стоит подключить: есть элементы, файл сохранён или страницу правили, а include в скетче нет. */
export function unlinkedKind(s: Pick<LinkState, 'ui' | 'web'>, allowEspUi = true): PageKind | null {
  if (s.ui.connected || s.web.connected) return null
  for (const k of KINDS) {
    if (k === 'ui' && !allowEspUi) continue
    const i = s[k]
    if (i.items > 0 && (i.json !== null || i.touched)) return k
  }
  return null
}
