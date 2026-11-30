// Вкладка «Блоки»: программа собирается из блоков (Blockly), рядом — получившийся код Arduino.
// Блоки хранятся в blocks.json в папке скетча; скетч (.ino) пишется генератором при каждом изменении.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import * as Blockly from 'blockly'
import './blocks.css'
import { BLOCKS_FILE, SAMPLES, sampleJson, STARTER, TOOLBOX, boardForFqbn, generateSketch, registerBlocks, setBlocksBoard, BOARDS, loadBlocksWorkspace } from './core/index'
import { duplicateBlocksRoots, ROOT_BLOCK_LIMITS } from './core/generator'
import type { GenResult } from './core/index'
import { queueFileWrite, registerBlocksDraft, useProject } from '../shell/project'
import { confirmDialog } from '../shell/dialogs'
import { useUi } from '../shell/ui'
import { writeSketchFileSynced } from '../shell/host'
import { baseName, samePath } from '../shell/problems'
import { BLOCKS_PENDING_FILE, blocksSketchDiffers, createBlocksSaveQueue, isTrivialSketch, parseSavedBlocks, saveBlocksSketch, writeBlocksRevision } from './save'
import type { SavedBlocks } from './save'
import { Button, Select } from '../shell/kit'
import { Icon } from '../shell/icons'

const pathIn = (root: string, name: string): string => root + (root.includes('\\') ? '\\' : '/') + name
async function readBlocks(root: string): Promise<string | null | undefined> {
  const r = await window.api.fs.read(pathIn(root, BLOCKS_FILE))
  if (r.ok) return r.data.content
  if (r.notFound) return null
  useUi.getState().notify(r.error, { kind: 'error' })
}

const BACKUP = 'code_before_blocks.txt'

type Phase = { kind: 'loading' } | { kind: 'invalid' } | { kind: 'ask' } | { kind: 'off'; saved: SavedBlocks } | { kind: 'ready'; workspace: unknown; initialEditRevision?: number; recheckBoard?: boolean }

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

function makeTheme(dark: boolean): Blockly.Theme {
  return Blockly.Theme.defineTheme(dark ? 'avride-dark' : 'avride-light', {
    name: dark ? 'avride-dark' : 'avride-light',
    base: Blockly.Themes.Classic,
    componentStyles: {
      workspaceBackgroundColour: cssVar('--bg', dark ? '#1b1d23' : '#ffffff'),
      toolboxBackgroundColour: cssVar('--bg-elev', dark ? '#22252b' : '#f5f6f8'),
      toolboxForegroundColour: cssVar('--fg', dark ? '#e6e6e6' : '#1f2328'),
      flyoutBackgroundColour: cssVar('--bg-hover', dark ? '#2a2d34' : '#eceef2'),
      flyoutForegroundColour: cssVar('--fg', dark ? '#e6e6e6' : '#1f2328'),
      flyoutOpacity: 1,
      scrollbarColour: dark ? '#5a5f6a' : '#b8bcc4',
      insertionMarkerColour: dark ? '#ffffff' : '#000000',
      insertionMarkerOpacity: 0.3,
      cursorColour: dark ? '#d0d0d0' : '#333333'
    },
    fontStyle: { family: 'Segoe UI, system-ui, sans-serif', size: 11 }
  })
}

export default function BlocksView(): ReactNode {
  const revision = useProject((s) => s.projectRevision)
  const file = useProject((s) => s.mainFile)
  return <ProjectBlocks key={JSON.stringify([revision, file])} projectRevision={revision} />
}

function ProjectBlocks({ projectRevision }: { projectRevision: number }): ReactNode {
  const root = useProject((s) => s.root)
  const mainFile = useProject((s) => s.mainFile)
  const mainDoc = useProject((s) => (s.mainFile ? s.docs[s.mainFile] : undefined))
  const hasMainCode = !!mainDoc
  const fqbn = useUi((s) => s.fqbn)
  const theme = useUi((s) => s.settings.theme)
  const board = boardForFqbn(fqbn)
  const boardRef = useRef(board)
  boardRef.current = board
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [result, setResult] = useState<GenResult | null>(null)
  const switchingProject = useProject((s) => s.switchingProject)
  const host = useRef<HTMLDivElement>(null)
  const lastWritten = useRef<string | null>(null)
  const actions = useRef<{ generate: () => void; boardChanged: () => void; turnOff: (preserveCode?: boolean) => Promise<void> } | null>(null)
  const workspaceRef = useRef<Blockly.WorkspaceSvg | null>(null)
  const starting = useRef(false)
  const disk = useMemo(() => ({ json: null as string | null, conflict: undefined as string | null | undefined }), [root])
  const writes = useMemo(() => createBlocksSaveQueue(async (revision) => {
    if (!root || !mainFile) return false
    const current = await readBlocks(root)
    const p = useProject.getState()
    if (current === undefined || p.projectRevision !== projectRevision || p.mainFile !== mainFile) return false
    if (current !== disk.json) { disk.conflict = current; return false }
    disk.conflict = undefined
    const blocksPath = pathIn(root, BLOCKS_FILE)
    const blocksDoc = Object.entries(p.docs).find(([path]) => samePath(path, blocksPath))?.[1]
    if (blocksDoc && blocksDoc.content !== blocksDoc.saved && blocksDoc.content !== revision.json) {
      useUi.getState().notify('Сначала сохраните или отмените правки blocks.json в редакторе.', { kind: 'error' })
      return false
    }
    return writeBlocksRevision(revision, (sketch) => queueFileWrite(mainFile, async () => {
      const current = useProject.getState()
      if (current.projectRevision !== projectRevision || current.mainFile !== mainFile) return false
      const saved = await saveBlocksSketch(sketch, current.docs[mainFile], async (code, previous) =>
        !!await writeSketchFileSynced(root, baseName(mainFile), code, previous))
      if (saved) lastWritten.current = sketch.code
      return saved !== false
    }), (json) => queueFileWrite(blocksPath, async () => {
      if (useProject.getState().projectRevision !== projectRevision || useProject.getState().mainFile !== mainFile) return false
      if (await writeSketchFileSynced(root, BLOCKS_FILE, json, disk.json, p.docs)) {
        disk.json = json
        return true
      }
      const after = await readBlocks(root)
      if (after !== disk.json) disk.conflict = after
      return false
    }), {
      previous: disk.json,
      write: async (pending) => {
        const r = await window.api.fs.read(pathIn(root, BLOCKS_PENDING_FILE))
        if (!r.ok && !r.notFound) return false
        return !!await writeSketchFileSynced(root, BLOCKS_PENDING_FILE, pending, r.ok ? r.data.content : null)
      }
    })
  }), [root, mainFile, disk, projectRevision])
  // Загрузка blocks.json при открытии проекта
  useEffect(() => {
    let alive = true
    setPhase({ kind: 'loading' })
    setResult(null)
    lastWritten.current = null
    if (!root || !mainFile || !hasMainCode) return
    void (async () => {
      const json = await readBlocks(root)
      const p = useProject.getState()
      const doc = p.docs[mainFile]
      if (!alive || p.projectRevision !== projectRevision || p.mainFile !== mainFile || !doc) return
      if (json === undefined) { setPhase({ kind: 'invalid' }); return }
      disk.json = json
      const saved = parseSavedBlocks(json)
      if (json !== null && !saved) { setPhase({ kind: 'invalid' }); return }
      if (saved?.off) setPhase({ kind: 'off', saved })
      else if (saved) {
        const trusted = saved.sketchHash && doc.content === doc.saved && !await blocksSketchDiffers(saved, doc.content)
        if (alive) setPhase({ kind: 'ready', workspace: saved.workspace, recheckBoard: true, initialEditRevision: trusted ? doc.editRevision : undefined })
      }
      else if (isTrivialSketch(doc.content)) setPhase({ kind: 'ready', workspace: STARTER, initialEditRevision: doc.editRevision })
      else setPhase({ kind: 'ask' })
    })()
    return () => { alive = false }
  }, [root, mainFile, hasMainCode, disk, projectRevision])

  // Рабочая область Blockly
  useEffect(() => {
    if (!root || !mainFile || phase.kind !== 'ready' || !host.current) return
    registerBlocks()
    setBlocksBoard(boardRef.current)
    const w = Blockly.inject(host.current, {
      toolbox: TOOLBOX,
      renderer: 'zelos',
      theme: makeTheme(theme === 'dark'),
      media: './blockly-media/',
      grid: { spacing: 24, length: 2, colour: 'var(--blk-grid)', snap: true },
      maxInstances: ROOT_BLOCK_LIMITS,
      zoom: { controls: true, wheel: true, startScale: 0.8, maxScale: 2, minScale: 0.4, scaleSpeed: 1.15 },
      trashcan: true,
      move: { scrollbars: true, drag: true, wheel: false },
      sounds: false
    })
    // При загрузке Blockly ставит события в очередь до следующего кадра.
    let initial: GenResult
    Blockly.Events.disable()
    try {
      loadBlocksWorkspace(phase.workspace, w)
      if (duplicateBlocksRoots(w)) throw new Error('В схеме несколько блоков «при запуске» или «повторять всегда». Оставьте по одному в blocks.json.')
      // Обязательные «при запуске» и «повторять всегда»
      for (const type of ['arduino_setup', 'arduino_loop']) {
        if (!w.getTopBlocks(false).some((b) => b.type === type)) {
          const b = w.newBlock(type)
          b.initSvg()
          b.render()
          b.moveBy(40, type === 'arduino_setup' ? 40 : 220)
        }
      }
      for (const block of w.getTopBlocks(false)) Blockly.Events.disableOrphans(new Blockly.Events.BlockCreate(block))
      initial = generateSketch(w)
    } catch (e) {
      useUi.getState().notify('Не удалось открыть blocks.json: ' + (e as Error).message, { kind: 'error' })
      w.dispose()
      setResult(null)
      setPhase({ kind: 'invalid' })
      return
    } finally {
      Blockly.Events.enable()
    }
    // для автотестов: доступ к рабочей области
    const testWindow = window as Window & { __blocksWs?: Blockly.WorkspaceSvg }
    if (window.api.app.isE2E) testWindow.__blocksWs = w
    workspaceRef.current = w
    const paste = (event: KeyboardEvent): void => {
      if (event.code !== 'KeyV' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      if (w.isReadOnly() || w.isDragging()) return
      if ((event.target as Element | null)?.closest('input, textarea, [contenteditable]')) return
      const source = Blockly.clipboard.getLastCopiedWorkspace()
      const data = Blockly.clipboard.getLastCopiedData()
      if (!data || !source || source.rendered) return
      if (Blockly.clipboard.paste(data, w)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const container = host.current
    container.addEventListener('keydown', paste, true)
    w.addChangeListener(Blockly.Events.disableOrphans)
    let generatedFor = boardRef.current
    const generate = (): GenResult => {
      generatedFor = boardRef.current
      setBlocksBoard(boardRef.current)
      const r = generateSketch(w)
      setResult(r)
      return r
    }
    const workspace = (): Record<string, unknown> => Blockly.serialization.workspaces.save(w)
    let observed = JSON.stringify(workspace())
    let timer: ReturnType<typeof setTimeout> | null = null
    let pendingEdit: { revision: number | undefined } | null = null
    let off = false
    let changingMode = false
    let disposed = false
    let stagedEditRevision: number | undefined
    const capture = (force = false, editRevision = useProject.getState().docs[mainFile]?.editRevision): void => {
      const json = workspace()
      const current = JSON.stringify(json)
      if (!force && current === observed) return
      const saved: SavedBlocks = { version: 1, workspace: json, ...(off ? { off: true } : {}) }
      stagedEditRevision = keepCode ? undefined : editRevision
      const code = keepCode ? null : generate().code
      const sketch = code !== null && editRevision !== undefined ? { code, editRevision } : null
      writes.stage({ json: JSON.stringify(saved) + '\n', sketch })
      observed = current
    }
    let reloading = false
    let keepCode = false
    let flushing: Promise<boolean> | null = null
    const flush = (): Promise<boolean> => {
      if (flushing) return flushing
      flushing = (async () => {
        try {
          while (!disposed && !reloading) {
            if (timer !== null) clearTimeout(timer)
            timer = null
            const edit = pendingEdit
            pendingEdit = null
            capture(false, edit ? edit.revision : useProject.getState().docs[mainFile]?.editRevision)
            if (await writes.flush()) {
              if (disposed || (!writes.hasDirty() && !pendingEdit)) return true
              continue
            }
            const conflict = disk.conflict
            if (conflict === undefined) return false
            const saved = parseSavedBlocks(conflict)
            const answer = await confirmDialog({
              title: 'Файл blocks.json изменился',
              message: 'На диске другая версия блоков. Выберите, какую оставить.',
              buttons: [
                ...(saved || conflict === null ? [{ id: 'reload', label: 'Загрузить с диска', kind: 'primary' as const }] : []),
                { id: 'overwrite', label: 'Перезаписать своей', kind: 'danger' },
                { id: 'cancel', label: 'Отмена' }
              ]
            })
            if (disposed || useProject.getState().root !== root) return false
            if (answer === 'overwrite') {
              disk.json = conflict
              continue
            }
            if (answer === 'reload') {
              reloading = true
              writes.discard()
              disk.json = conflict
              disk.conflict = undefined
              const file = pathIn(root, BLOCKS_FILE)
              useProject.setState((s) => {
                const doc = s.docs[file]
                return doc && doc.content === doc.saved ? { docs: { ...s.docs, [file]: { ...doc, content: conflict ?? '', saved: conflict ?? '' } } } : {}
              })
              const doc = useProject.getState().docs[mainFile]
              const previous = lastWritten.current
              lastWritten.current = null
              const trusted = saved && doc && doc.content === doc.saved &&
                (doc.content === previous || (saved.sketchHash && !await blocksSketchDiffers(saved, doc.content)))
              if (disposed || useProject.getState().projectRevision !== projectRevision || useProject.getState().mainFile !== mainFile) return false
              setPhase(saved?.off ? { kind: 'off', saved } : saved ? {
                kind: 'ready', workspace: saved.workspace, recheckBoard: true, initialEditRevision: trusted ? doc?.editRevision : undefined
              } : { kind: 'ask' })
              // Подождём, пока новая схема откроется, прежде чем продолжать сборку или переход на код.
              return false
            }
            return false
          }
          return !reloading
        } catch (e) {
          useUi.getState().notify('Не удалось сохранить блоки: ' + (e as Error).message, { kind: 'error' })
          return false
        }
      })().finally(() => { flushing = null })
      return flushing
    }
    const apply = (): void => { capture(true); void flush() }
    const forBuild = async (): Promise<boolean> => {
      if (!await flush() || disposed) return false
      const current = await readBlocks(root)
      if (disposed || useProject.getState().projectRevision !== projectRevision) return false
      if (current === undefined || current !== disk.json) {
        useUi.getState().notify('Файл blocks.json изменился. Закройте и снова откройте «Блоки» перед сборкой.', { kind: 'error' })
        return false
      }
      if (off) return true
      const doc = useProject.getState().docs[mainFile]
      if (!doc) return false
      const code = generate().code
      if (doc.content === code) return true
      const answer = await confirmDialog({
        title: 'Какой код собрать?',
        message: 'Код из блоков отличается от кода в редакторе.',
        buttons: [
          { id: 'manual', label: 'Код из редактора', kind: 'primary' },
          { id: 'blocks', label: 'Код из блоков' },
          { id: 'cancel', label: 'Отмена' }
        ]
      })
      if (disposed || useProject.getState().docs[mainFile] !== doc) return false
      if (answer === 'blocks') { capture(true, doc.editRevision); return flush() }
      return answer === 'manual'
    }
    const unregister = registerBlocksDraft({ flush, forBuild, hasDirty: () => !disposed && !reloading && (!!pendingEdit || writes.hasDirty()) })
    actions.current = {
      generate: apply,
      boardChanged: () => {
        const p = useProject.getState()
        if (off || generatedFor === boardRef.current || p.root !== root) return
        const doc = p.docs[mainFile]
        if (doc && ((writes.hasDirty() && stagedEditRevision === doc.editRevision) || doc.content === lastWritten.current)) apply()
        else generate()
      },
      turnOff: async (preserveCode = false) => {
        if (changingMode || useProject.getState().root !== root) return
        changingMode = true
        keepCode = preserveCode
        off = true
        capture(true)
        if (await flush() && !disposed && useProject.getState().root === root) {
          setPhase({ kind: 'off', saved: { version: 1, workspace: workspace(), off: true } })
          const file = useProject.getState().mainFile
          if (file) void useProject.getState().openFile(file)
        } else if (!disposed && !reloading) {
          off = false
          capture(true)
        }
        keepCode = false
        changingMode = false
      }
    }
    // Новая схема сразу пишет скетч. Сохранённая сначала только сравнивается с кодом.
    const current = initial
    setResult(current)
    const loaded = useProject.getState().docs[mainFile]
    if (phase.recheckBoard && phase.initialEditRevision !== undefined && loaded?.editRevision === phase.initialEditRevision) {
      lastWritten.current = loaded.content
    }
    if (phase.initialEditRevision !== undefined && (!phase.recheckBoard || loaded?.content !== current.code)) {
      capture(true, phase.initialEditRevision)
      void flush()
    } else {
      if (loaded?.content === current.code) lastWritten.current = current.code
      if (writes.hasDirty()) void flush()
    }
    w.addChangeListener((e) => {
      if (e.isUiEvent || e.type === Blockly.Events.FINISHED_LOADING) return
      pendingEdit ??= { revision: useProject.getState().docs[mainFile]?.editRevision }
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => { void flush() }, 250)
    })
    const ro = new ResizeObserver(() => Blockly.svgResize(w))
    ro.observe(host.current)
    return () => {
      if (timer !== null) clearTimeout(timer)
      disposed = true
      unregister()
      ro.disconnect()
      container.removeEventListener('keydown', paste, true)
      workspaceRef.current = null
      if (testWindow.__blocksWs === w) delete testWindow.__blocksWs
      w.clearUndo()
      w.dispose()
      actions.current = null
    }
    // Рабочая область пересоздаётся при смене проекта или загрузке схемы.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, mainFile, phase, writes, projectRevision])

  useEffect(() => { workspaceRef.current?.setTheme(makeTheme(theme === 'dark')) }, [theme])

  // Смена платы: другие пины по умолчанию, скорость порта, библиотека сервопривода
  useEffect(() => {
    actions.current?.boardChanged()
  }, [board])

  const manual = phase.kind === 'ready' && result && mainDoc &&
    (phase.recheckBoard || lastWritten.current !== null || mainDoc.editRevision !== phase.initialEditRevision) &&
    mainDoc.content !== lastWritten.current && mainDoc.content !== result.code
  const start = (workspace: unknown, editRevision: number): void => {
    setPhase({ kind: 'ready', workspace, initialEditRevision: editRevision })
  }
  const startFromBlocks = async (): Promise<void> => {
    if (!root || !mainFile || starting.current) return
    const doc = useProject.getState().docs[mainFile]
    if (doc?.editRevision === undefined) return
    const code = doc.content
    const current = (): boolean => {
      const p = useProject.getState()
      return p.projectRevision === projectRevision && p.mainFile === mainFile && p.docs[mainFile]?.editRevision === doc.editRevision
    }
    starting.current = true
    try {
      if (code.trim()) {
        for (let n = 1; ; n++) {
          if (!current()) return
          const name = n === 1 ? BACKUP : `code_before_blocks_${n}.txt`
          const path = pathIn(root, name)
          if (Object.keys(useProject.getState().docs).some((file) => samePath(file, path))) continue
          const previous = await window.api.fs.read(path)
          if (previous.ok) continue
          if (!current()) return
          if (!previous.notFound) { useUi.getState().notify(previous.error, { kind: 'error' }); return }
          const saved = await window.api.fs.writeSketchFile(root, name, code, null)
          if (!saved.ok) {
            if ((await window.api.fs.read(path)).ok) continue
            useUi.getState().notify(saved.error, { kind: 'error' })
            return
          }
          void useProject.getState().refreshTree()
          useUi.getState().notify(`Прежний код сохранён в файл ${name}.`, { kind: 'info' })
          break
        }
      }
      if (current()) start(STARTER, doc.editRevision)
    } finally {
      starting.current = false
    }
  }
  const turnOn = (saved: SavedBlocks): void => {
    const doc = mainFile ? useProject.getState().docs[mainFile] : undefined
    if (doc?.editRevision !== undefined) start(saved.workspace, doc.editRevision)
  }

  const code = useMemo(() => result?.code ?? '', [result])
  const switchToCode = async (): Promise<void> => {
    const action = actions.current
    const doc = mainFile ? useProject.getState().docs[mainFile] : undefined
    if (!action || !doc) return
    if (!result || doc.content === result.code || doc.content === lastWritten.current) return action.turnOff(!result)
    const answer = await confirmDialog({
      title: 'Какой код оставить?',
      message: 'Код из блоков отличается от кода в редакторе.',
      buttons: [
        { id: 'manual', label: 'Оставить код из редактора', kind: 'primary' },
        { id: 'blocks', label: 'Записать код из блоков', kind: 'danger' },
        { id: 'cancel', label: 'Отмена' }
      ]
    })
    if (actions.current !== action || useProject.getState().docs[mainFile!]?.editRevision !== doc.editRevision) return
    if (answer === 'manual' || answer === 'blocks') await action.turnOff(answer === 'manual')
  }

  if (!root || !mainFile) return <div className="blk blk-msg"><p>Откройте или создайте скетч, чтобы собирать программу из блоков.</p></div>
  if (phase.kind === 'loading') return <div className="blk blk-msg" aria-busy="true"><p role="status">Загружаем блоки…</p></div>
  if (phase.kind === 'invalid') return <div className="blk blk-msg"><p role="alert">Не удалось открыть blocks.json. Исправьте файл или восстановите его из копии, затем снова откройте «Блоки».</p></div>
  if (phase.kind === 'ask') {
    return (
      <div className="blk blk-msg" data-testid="blocks-ask" inert={switchingProject}>
        <Icon name="blocks" size={32} />
        <h2>Собрать программу из блоков?</h2>
        <p>Блоки начнут программу заново. Имя файла с копией прежнего кода появится после сохранения.</p>
        <div className="blk-acts">
          <Button variant="primary" data-testid="blocks-start" onClick={() => void startFromBlocks()}>Начать с блоков</Button>
          {mainFile && <Button onClick={() => void useProject.getState().openFile(mainFile)}>Остаться в коде</Button>}
        </div>
      </div>
    )
  }
  if (phase.kind === 'off') {
    return (
      <div className="blk blk-msg" data-testid="blocks-off" inert={switchingProject}>
        <Icon name="blocks" size={32} />
        <h2>Блоки выключены</h2>
        <p>Скетч сейчас пишется кодом. Если включить блоки снова, код скетча заменится программой из блоков.</p>
        <div className="blk-acts">
          <Button variant="primary" data-testid="blocks-on" onClick={() => turnOn(phase.saved)}>Включить блоки</Button>
        </div>
      </div>
    )
  }
  return (
    <div className="blk" data-testid="blocks-view" inert={switchingProject}>
      <div className="blk-bar">
        <span className="blk-board" title="Пины в списках блоков — для этой платы">Плата: <b>{BOARDS[board].title}</b></span>
        <Select className="blk-sample" aria-label="Открыть пример" data-testid="blocks-sample" value="" onChange={(e) => {
          const s = SAMPLES[e.target.value]
          if (!s || !window.confirm(`Открыть пример «${s.title}»? Текущие блоки заменятся.`)) return
          const doc = useProject.getState().docs[mainFile]
          if (doc?.editRevision !== undefined) start(sampleJson(e.target.value, board), doc.editRevision)
        }}>
          <option value="">Пример…</option>
          {Object.entries(SAMPLES).map(([id, s]) => <option key={id} value={id}>{s.title}</option>)}
        </Select>
        <span className="blk-spacer" />
        {result && result.loose > 0 && <span className="blk-warn" data-testid="blocks-loose">Серые блоки не подключены к программе и не попадут в код</span>}
        <Button data-testid="blocks-off-btn" onClick={() => void switchToCode()} title="Дальше писать скетч кодом; блоки сохранятся">Перейти на код</Button>
      </div>
      {manual && (
        <div className="blk-banner" role="status" data-testid="blocks-manual">
          Код скетча изменили вручную. При следующем изменении блоков он заменится программой из блоков.
          <Button onClick={() => actions.current?.generate()}>Вернуть код из блоков</Button>
          <Button onClick={() => void switchToCode()}>Выбрать код и выключить блоки</Button>
        </div>
      )}
      <div className="blk-main">
        <div className="blk-ws" ref={host} data-testid="blocks-ws" />
        <aside className="blk-code" aria-label="Код Arduino">
          <div className="blk-code-head">Код Arduino <span className="blk-dim">— пишется сам</span></div>
          {result && result.libraries.length > 0 && (
            <p className="blk-libs" data-testid="blocks-libs">Нужны библиотеки: {result.libraries.join(', ')}. Если их нет, IDE предложит установить при проверке.</p>
          )}
          <pre className="blk-pre" data-testid="blocks-code">{code}</pre>
        </aside>
      </div>
    </div>
  )
}
