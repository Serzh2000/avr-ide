// Вкладка «Блоки»: программа собирается из блоков (Blockly), рядом — получившийся код Arduino.
// Блоки хранятся в blocks.json в папке скетча; скетч (.ino) пишется генератором при каждом изменении.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import * as Blockly from 'blockly'
import './blocks.css'
import { BLOCKS_FILE, SAMPLES, STARTER, TOOLBOX, boardForFqbn, generateSketch, registerBlocks, setBlocksBoard, BOARDS } from './core/index'
import type { GenResult } from './core/index'
import { useProject } from '../shell/project'
import { useUi } from '../shell/ui'
import { writeSketchFileSynced } from '../shell/host'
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
type Phase = { kind: 'loading' } | { kind: 'ask' } | { kind: 'off'; saved: Saved } | { kind: 'ready'; workspace: unknown; fresh: boolean }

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
  const mainCode = useProject((s) => (s.mainFile ? s.docs[s.mainFile]?.content ?? null : null))
  const fqbn = useUi((s) => s.fqbn)
  const theme = useUi((s) => s.settings.theme)
  const board = boardForFqbn(fqbn)
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [result, setResult] = useState<GenResult | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const ws = useRef<Blockly.WorkspaceSvg | null>(null)
  const lastWritten = useRef<string | null>(null)
  /** Состояние рабочей области при пересоздании (смена темы): правки не теряются. */
  const snapshot = useRef<{ phase: Phase; json: unknown } | null>(null)

  // Загрузка blocks.json при открытии проекта
  useEffect(() => {
    let alive = true
    setPhase({ kind: 'loading' })
    setResult(null)
    lastWritten.current = null
    if (!root) return
    void (async () => {
      const r = await window.api.fs.read(pathIn(root, BLOCKS_FILE))
      if (!alive) return
      let saved: Saved | null = null
      if (r.ok) {
        try { saved = JSON.parse(r.data.content) as Saved } catch { saved = null }
      }
      if (saved?.off) setPhase({ kind: 'off', saved })
      else if (saved) setPhase({ kind: 'ready', workspace: saved.workspace, fresh: false })
      else if (isTrivialSketch(useProject.getState().mainFile ? useProject.getState().docs[useProject.getState().mainFile!]?.content ?? '' : '')) setPhase({ kind: 'ready', workspace: STARTER, fresh: true })
      else setPhase({ kind: 'ask' })
    })()
    return () => { alive = false }
  }, [root])

  /** Записать скетч и blocks.json по текущей рабочей области. */
  const apply = (w: Blockly.Workspace, write: boolean): void => {
    setBlocksBoard(board)
    const r = generateSketch(w)
    setResult(r)
    if (!write || !root) return
    const p = useProject.getState()
    if (p.root !== root || !p.mainFile) return
    if (p.docs[p.mainFile]?.content !== r.code) {
      p.setContent(p.mainFile, r.code)
      void p.saveFile(p.mainFile)
    }
    lastWritten.current = r.code
    const json = JSON.stringify({ version: 1, workspace: Blockly.serialization.workspaces.save(w) } satisfies Saved, null, 2) + '\n'
    void writeSketchFileSynced(root, BLOCKS_FILE, json)
  }

  // Рабочая область Blockly
  const workspaceJson = phase.kind === 'ready' ? phase.workspace : null
  const fresh = phase.kind === 'ready' && phase.fresh
  useEffect(() => {
    if (phase.kind !== 'ready' || !host.current) return
    registerBlocks()
    setBlocksBoard(board)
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
    ws.current = w
    // для автотестов: доступ к рабочей области
    ;(window as unknown as { __blocksWs?: Blockly.WorkspaceSvg }).__blocksWs = w
    const again = snapshot.current?.phase === phase
    try {
      Blockly.serialization.workspaces.load((again ? snapshot.current!.json : workspaceJson) as Record<string, unknown>, w)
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
    w.addChangeListener(Blockly.Events.disableOrphans)
    // Новая программа сразу пишет скетч; сохранённая — только сравнивается с ним (ручные правки не затираются молча)
    apply(w, fresh && !again)
    if (!fresh && !again) lastWritten.current = generateSketch(w).code
    let timer: ReturnType<typeof setTimeout> | null = null
    // События загрузки Blockly приходят следующим тиком — их пропускаем, чтобы не переписать скетч при открытии
    let armed = false
    const arm = setTimeout(() => { armed = true }, 0)
    // Скетч пишется, только если сами блоки изменились (служебные события Blockly после загрузки — не правка)
    let saved = JSON.stringify(Blockly.serialization.workspaces.save(w))
    w.addChangeListener((e) => {
      if (!armed || e.isUiEvent || e.type === Blockly.Events.FINISHED_LOADING) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        const now = JSON.stringify(Blockly.serialization.workspaces.save(w))
        const changed = now !== saved
        saved = now
        apply(w, changed)
      }, 250)
    })
    const ro = new ResizeObserver(() => Blockly.svgResize(w))
    ro.observe(host.current)
    return () => {
      if (timer) {
        clearTimeout(timer)
        if (JSON.stringify(Blockly.serialization.workspaces.save(w)) !== saved) apply(w, true)
      }
      clearTimeout(arm)
      snapshot.current = { phase, json: Blockly.serialization.workspaces.save(w) }
      ro.disconnect()
      w.dispose()
      ws.current = null
    }
    // рабочая область пересоздаётся при смене проекта, темы или загрузке
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, theme])

  // Смена платы: другие пины по умолчанию, скорость порта, библиотека сервопривода
  useEffect(() => {
    // скетч переписывается, только если его не правили вручную
    if (ws.current) apply(ws.current, lastWritten.current !== null && useProject.getState().docs[useProject.getState().mainFile ?? '']?.content === lastWritten.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board])

  const manual = phase.kind === 'ready' && !!result && mainCode !== null && lastWritten.current !== null && mainCode !== lastWritten.current && mainCode !== result.code
  const startFromBlocks = async (): Promise<void> => {
    if (!root) return
    const code = mainCode ?? ''
    if (code.trim() && !(await writeSketchFileSynced(root, BACKUP, code))) return
    setPhase({ kind: 'ready', workspace: STARTER, fresh: true })
    useUi.getState().notify(`Прежний код сохранён в файл ${BACKUP}.`, { kind: 'info' })
  }
  const turnOff = async (): Promise<void> => {
    if (!root || !ws.current) return
    const saved: Saved = { version: 1, workspace: Blockly.serialization.workspaces.save(ws.current), off: true }
    if (!(await writeSketchFileSynced(root, BLOCKS_FILE, JSON.stringify(saved, null, 2) + '\n'))) return
    setPhase({ kind: 'off', saved })
    if (mainFile) void useProject.getState().openFile(mainFile)
  }
  const turnOn = (saved: Saved): void => {
    setPhase({ kind: 'ready', workspace: saved.workspace, fresh: true })
  }

  const code = useMemo(() => result?.code ?? '', [result])

  if (!root) return <div className="blk blk-msg"><p>Откройте или создайте скетч, чтобы собирать программу из блоков.</p></div>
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
          setPhase({ kind: 'ready', workspace: s.json, fresh: true })
        }}>
          <option value="">Пример…</option>
          {Object.entries(SAMPLES).map(([id, s]) => <option key={id} value={id}>{s.title}</option>)}
        </Select>
        <span className="blk-spacer" />
        {result && result.loose > 0 && <span className="blk-warn" data-testid="blocks-loose">Серые блоки не подключены к программе и не попадут в код</span>}
        <Button data-testid="blocks-off-btn" onClick={() => void turnOff()} title="Дальше писать скетч кодом; блоки сохранятся">Перейти на код</Button>
      </div>
      {manual && (
        <div className="blk-banner" role="status" data-testid="blocks-manual">
          Код скетча изменили вручную. При следующем изменении блоков он заменится программой из блоков.
          <Button onClick={() => ws.current && apply(ws.current, true)}>Вернуть код из блоков</Button>
          <Button onClick={() => void turnOff()}>Оставить код и выключить блоки</Button>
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
