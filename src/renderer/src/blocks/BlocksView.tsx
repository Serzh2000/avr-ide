// Вкладка «Блоки»: программа собирается из блоков (Blockly), рядом — получившийся код Arduino.
// Блоки хранятся в blocks.json в папке скетча; скетч (.ino) пишется генератором при каждом изменении.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import * as Blockly from 'blockly'
import './blocks.css'
import { BLOCKS_FILE, SAMPLES, STARTER, TOOLBOX, boardForFqbn, generateSketch, registerBlocks, setBlocksBoard, BOARDS } from './core/index'
import type { GenResult } from './core/index'
import { queueFileWrite, registerBlocksDraft, useProject } from '../shell/project'
import { useUi } from '../shell/ui'
import { writeSketchFileSynced } from '../shell/host'
import { baseName } from '../shell/problems'
import { createBlocksSaveQueue, saveBlocksSketch } from './save'
import { Button, Select } from '../shell/kit'
import { Icon } from '../shell/icons'

const pathIn = (root: string, name: string): string => root + (root.includes('\\') ? '\\' : '/') + name
const BACKUP = 'code_before_blocks.txt'

/** Пустой скетч (только пустые setup/loop и комментарии) можно сразу отдать блокам. */
export function isTrivialSketch(code: string): boolean {
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\s+/g, '')
  return bare === '' || bare === 'voidsetup(){}voidloop(){}'
}

interface Saved { version: 1; workspace: unknown; off?: boolean }
type Phase = { kind: 'loading' } | { kind: 'ask' } | { kind: 'off'; saved: Saved } | { kind: 'ready'; workspace: unknown; initialEditRevision?: number }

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
  const host = useRef<HTMLDivElement>(null)
  const lastWritten = useRef<string | null>(null)
  const actions = useRef<{ generate: () => void; boardChanged: () => void; turnOff: () => Promise<void> } | null>(null)
  /** Состояние рабочей области при пересоздании (смена темы): правки не теряются. */
  const snapshot = useRef<{ phase: Phase; json: unknown } | null>(null)
  const disk = useMemo(() => ({ json: null as string | null }), [root])
  const writes = useMemo(() => createBlocksSaveQueue(async ({ json, sketch }) => {
    if (!root || !mainFile) return false
    const p = useProject.getState()
    if (p.root !== root || p.mainFile !== mainFile) return false
    const blocksDoc = p.docs[pathIn(root, BLOCKS_FILE)]
    if (blocksDoc && blocksDoc.content !== blocksDoc.saved && blocksDoc.content !== json) {
      useUi.getState().notify('Сначала сохраните или отмените правки blocks.json в редакторе.', { kind: 'error' })
      return false
    }
    if (!await writeSketchFileSynced(root, BLOCKS_FILE, json, disk.json)) return false
    disk.json = json
    if (!sketch) return true
    return queueFileWrite(mainFile, async () => {
      const current = useProject.getState()
      if (current.root !== root || current.mainFile !== mainFile) return false
      const saved = await saveBlocksSketch(sketch, current.docs[mainFile], async (code, previous) =>
        !!await writeSketchFileSynced(root, baseName(mainFile), code, previous))
      if (saved) lastWritten.current = sketch.code
      return saved !== false
    })
  }), [root, mainFile, disk])

  // Загрузка blocks.json при открытии проекта
  useEffect(() => {
    let alive = true
    setPhase({ kind: 'loading' })
    setResult(null)
    lastWritten.current = null
    if (!root || !mainFile || !hasMainCode) return
    void (async () => {
      const r = await window.api.fs.read(pathIn(root, BLOCKS_FILE))
      const p = useProject.getState()
      const doc = p.docs[mainFile]
      if (!alive || p.root !== root || p.mainFile !== mainFile || !doc) return
      let saved: Saved | null = null
      if (r.ok) {
        disk.json = r.data.content
        try { saved = JSON.parse(r.data.content) as Saved } catch { saved = null }
      }
      if (saved?.off) setPhase({ kind: 'off', saved })
      else if (saved) setPhase({ kind: 'ready', workspace: saved.workspace })
      else if (isTrivialSketch(doc.content)) setPhase({ kind: 'ready', workspace: STARTER, initialEditRevision: doc.editRevision })
      else setPhase({ kind: 'ask' })
    })()
    return () => { alive = false }
  }, [root, mainFile, hasMainCode, disk])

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
      grid: { spacing: 24, length: 2, colour: theme === 'dark' ? '#2c3038' : '#e3e6ea', snap: true },
      zoom: { controls: true, wheel: true, startScale: 0.8, maxScale: 2, minScale: 0.4, scaleSpeed: 1.15 },
      trashcan: true,
      move: { scrollbars: true, drag: true, wheel: false },
      sounds: false
    })
    // для автотестов: доступ к рабочей области
    ;(window as unknown as { __blocksWs?: Blockly.WorkspaceSvg }).__blocksWs = w
    const again = snapshot.current?.phase === phase
    // При загрузке Blockly ставит события в очередь до следующего кадра.
    Blockly.Events.disable()
    try {
      try {
        Blockly.serialization.workspaces.load((again ? snapshot.current!.json : phase.workspace) as Record<string, unknown>, w)
      } catch (e) {
        useUi.getState().notify('Не удалось прочитать blocks.json: ' + (e as Error).message, { kind: 'error' })
        Blockly.serialization.workspaces.load(STARTER, w)
      }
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
    } finally {
      Blockly.Events.enable()
    }
    w.addChangeListener(Blockly.Events.disableOrphans)
    let generatedFor = boardRef.current
    const generate = (): GenResult => {
      generatedFor = boardRef.current
      setBlocksBoard(boardRef.current)
      const r = generateSketch(w)
      setResult(r)
      return r
    }
    const workspace = (): unknown => Blockly.serialization.workspaces.save(w)
    let observed = JSON.stringify(workspace())
    let timer: ReturnType<typeof setTimeout> | null = null
    let off = false
    let changingMode = false
    let disposed = false
    let stagedEditRevision: number | undefined
    const capture = (force = false, editRevision = useProject.getState().docs[mainFile]?.editRevision): void => {
      const json = workspace()
      const current = JSON.stringify(json)
      if (!force && current === observed) return
      const saved: Saved = { version: 1, workspace: json, ...(off ? { off: true } : {}) }
      stagedEditRevision = off ? undefined : editRevision
      const code = off ? null : generate().code
      const sketch = code !== null && editRevision !== undefined ? { code, editRevision } : null
      writes.stage({ json: JSON.stringify(saved, null, 2) + '\n', sketch })
      observed = current
    }
    const flush = async (): Promise<boolean> => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      try {
        do {
          capture()
          if (!await writes.flush()) return false
        } while (!disposed && (writes.hasDirty() || JSON.stringify(workspace()) !== observed))
        return true
      } catch (e) {
        useUi.getState().notify(`Не удалось сохранить блоки: ${(e as Error).message}`, { kind: 'error' })
        return false
      }
    }
    const apply = (): void => { capture(true); void flush() }
    const unregister = registerBlocksDraft({ flush, hasDirty: () => writes.hasDirty() || JSON.stringify(workspace()) !== observed })
    actions.current = {
      generate: apply,
      boardChanged: () => {
        const p = useProject.getState()
        if (off || generatedFor === boardRef.current || p.root !== root) return
        const doc = p.docs[mainFile]
        if (doc && ((writes.hasDirty() && stagedEditRevision === doc.editRevision) || doc.content === lastWritten.current)) apply()
        else generate()
      },
      turnOff: async () => {
        if (changingMode || useProject.getState().root !== root) return
        changingMode = true
        off = true
        capture(true)
        if (await flush() && !disposed && useProject.getState().root === root) {
          setPhase({ kind: 'off', saved: { version: 1, workspace: workspace(), off: true } })
          const file = useProject.getState().mainFile
          if (file) void useProject.getState().openFile(file)
        } else if (!disposed) {
          off = false
          const saved: Saved = { version: 1, workspace: workspace() }
          writes.stage({ json: JSON.stringify(saved, null, 2) + '\n', sketch: null })
        }
        changingMode = false
      }
    }
    // Новая схема сразу пишет скетч. Сохранённая сначала только сравнивается с кодом.
    if (!again && phase.initialEditRevision !== undefined) {
      capture(true, phase.initialEditRevision)
      void flush()
    } else {
      const current = generate()
      if (!again) lastWritten.current = current.code
      if (writes.hasDirty()) void flush()
    }
    w.addChangeListener((e) => {
      if (e.isUiEvent || e.type === Blockly.Events.FINISHED_LOADING) return
      capture()
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => { void flush() }, 250)
    })
    const ro = new ResizeObserver(() => Blockly.svgResize(w))
    ro.observe(host.current)
    return () => {
      if (timer !== null) clearTimeout(timer)
      if (useProject.getState().root === root) capture()
      snapshot.current = { phase, json: workspace() }
      disposed = true
      unregister()
      ro.disconnect()
      w.dispose()
      actions.current = null
    }
    // рабочая область пересоздаётся при смене проекта, темы или загрузке
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, mainFile, phase, theme, writes])

  // Смена платы: другие пины по умолчанию, скорость порта, библиотека сервопривода
  useEffect(() => {
    actions.current?.boardChanged()
  }, [board])

  const manual = phase.kind === 'ready' && result && mainDoc &&
    (lastWritten.current !== null || mainDoc.editRevision !== phase.initialEditRevision) &&
    mainDoc.content !== lastWritten.current && mainDoc.content !== result.code
  const start = (workspace: unknown, editRevision: number): void => {
    setPhase({ kind: 'ready', workspace, initialEditRevision: editRevision })
  }
  const startFromBlocks = async (): Promise<void> => {
    if (!root || !mainFile) return
    const doc = useProject.getState().docs[mainFile]
    if (doc?.editRevision === undefined) return
    const code = doc.content
    if (code.trim()) {
      const previous = await window.api.fs.read(pathIn(root, BACKUP))
      if (!(await writeSketchFileSynced(root, BACKUP, code, previous.ok ? previous.data.content : null))) return
    }
    if (useProject.getState().root !== root) return
    start(STARTER, doc.editRevision)
    useUi.getState().notify(`Прежний код сохранён в файл ${BACKUP}.`, { kind: 'info' })
  }
  const turnOn = (saved: Saved): void => {
    const doc = mainFile ? useProject.getState().docs[mainFile] : undefined
    if (doc?.editRevision !== undefined) start(saved.workspace, doc.editRevision)
  }

  const code = useMemo(() => result?.code ?? '', [result])

  if (!root || !mainFile) return <div className="blk blk-msg"><p>Откройте или создайте скетч, чтобы собирать программу из блоков.</p></div>
  if (phase.kind === 'loading') return <div className="blk blk-msg" aria-busy="true"><p role="status">Загружаем блоки…</p></div>
  if (phase.kind === 'ask') {
    return (
      <div className="blk blk-msg" data-testid="blocks-ask">
        <Icon name="blocks" size={32} />
        <h2>Собрать программу из блоков?</h2>
        <p>Этот скетч уже написан кодом. Блоки начнут программу заново: прежний код сохранится в файл <code>{BACKUP}</code>, его можно будет открыть в любой момент.</p>
        <div className="blk-acts">
          <Button variant="primary" data-testid="blocks-start" onClick={() => void startFromBlocks()}>Начать с блоков</Button>
          {mainFile && <Button onClick={() => void useProject.getState().openFile(mainFile)}>Остаться в коде</Button>}
        </div>
      </div>
    )
  }
  if (phase.kind === 'off') {
    return (
      <div className="blk blk-msg" data-testid="blocks-off">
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
    <div className="blk" data-testid="blocks-view">
      <div className="blk-bar">
        <span className="blk-board" title="Пины в списках блоков — для этой платы">Плата: <b>{BOARDS[board].title}</b></span>
        <Select className="blk-sample" aria-label="Открыть пример" data-testid="blocks-sample" value="" onChange={(e) => {
          const s = SAMPLES[e.target.value]
          if (!s || !window.confirm(`Открыть пример «${s.title}»? Текущие блоки заменятся.`)) return
          const doc = useProject.getState().docs[mainFile]
          if (doc?.editRevision !== undefined) start(s.json, doc.editRevision)
        }}>
          <option value="">Пример…</option>
          {Object.entries(SAMPLES).map(([id, s]) => <option key={id} value={id}>{s.title}</option>)}
        </Select>
        <span className="blk-spacer" />
        {result && result.loose > 0 && <span className="blk-warn" data-testid="blocks-loose">Серые блоки не подключены к программе и не попадут в код</span>}
        <Button data-testid="blocks-off-btn" onClick={() => void actions.current?.turnOff()} title="Дальше писать скетч кодом; блоки сохранятся">Перейти на код</Button>
      </div>
      {manual && (
        <div className="blk-banner" role="status" data-testid="blocks-manual">
          Код скетча изменили вручную. При следующем изменении блоков он заменится программой из блоков.
          <Button onClick={() => actions.current?.generate()}>Вернуть код из блоков</Button>
          <Button onClick={() => void actions.current?.turnOff()}>Оставить код и выключить блоки</Button>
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
