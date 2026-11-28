// Узкая панель значков слева (как в VS Code).
import type { ReactNode } from 'react'
import { useBuild } from '../build/useBuild'
import { Icon } from './icons'
import type { IconName } from './icons'
import { useProject } from './project'
import type { TabKind } from './project'
import { useUi } from './ui'
import { openPageSmart } from './pageWizard'
import type { SideView } from './ui'
import { dependencyKey, useProjectDependencies } from '../libs/projectDependencies'

interface Item { id: string; icon: IconName; label: string; title: string; side?: SideView; tab?: Exclude<TabKind, 'file'>; tabs?: Array<Exclude<TabKind, 'file'>>; run?: () => void }
interface Group { id: string; title: string; items: Item[] }

// Три группы по смыслу: работа с кодом проекта, платы и справочные материалы, визуальные конструкторы.
const GROUPS: Group[] = [
  { id: 'code', title: 'Проект', items: [
    { id: 'files', icon: 'files', label: 'Файлы', title: 'Файлы проекта (Ctrl+Shift+E)', side: 'files' },
    { id: 'search', icon: 'search', label: 'Поиск', title: 'Поиск по проекту (Ctrl+Shift+F)', side: 'search' },
    { id: 'examples', icon: 'code', label: 'Примеры', title: 'Готовые скетчи, чтобы начать быстрее (Файл → Примеры)', side: 'examples' }
  ] },
  { id: 'hw', title: 'Платы и библиотеки', items: [
    { id: 'boards', icon: 'board', label: 'Платы', title: 'Платы — установка поддержки плат (ядер) и источники (Ctrl+Shift+X)', side: 'boards' },
    { id: 'libs', icon: 'library', label: 'Библиотеки', title: 'Библиотеки — готовый код для датчиков и модулей (Ctrl+Shift+K)', side: 'libs' },
    { id: 'ref', icon: 'book', label: 'Справочник', title: 'Справочник по функциям, платам и распиновке (F1)', tab: 'ref' }
  ] },
  { id: 'tools', title: 'Конструкторы', items: [
    { id: 'blocks', icon: 'blocks', label: 'Блоки', title: 'Программа из блоков, как в Scratch: код Arduino пишется сам', tab: 'blocks' },
    // Один вход для пульта ESPUI и своей страницы HTML/CSS: что именно собирать, спрашивает мастер
    { id: 'page', icon: 'web', label: 'Страница', title: 'Веб-страница для телефона: управлять платой по Wi‑Fi. Мастер проведёт по шагам', tabs: ['ui', 'web'], run: openPageSmart }
  ] }
]
const BOTTOM: Item[] = [{ id: 'settings', icon: 'gear', label: 'Настройки', title: 'Настройки (Ctrl+,)', tab: 'settings' }]

export default function ActivityBar(): ReactNode {
  const sideVisible = useUi((s) => s.sideVisible)
  const sideView = useUi((s) => s.sideView)
  const showSide = useUi((s) => s.showSide)
  const activeId = useProject((s) => s.activeId)
  const openPanel = useProject((s) => s.openPanel)
  const tabs = useProject((s) => s.tabs)
  const compact = useUi((s) => s.settings.compactRail)
  const needCores = useBuild((s) => s.status?.found && s.cores !== null && s.cores.length === 0)
  const root = useProject((s) => s.root)
  const fqbn = useUi((s) => s.fqbn)
  const needLibs = useProjectDependencies(({ key, plan, error, pending }) => !!root && key === dependencyKey(root, fqbn) &&
    !pending && (!!error || !!(plan && (plan.install.length || plan.choose.length || plan.unknown.length || plan.conflicts.length || plan.needsIndex))))

  const btn = (it: Item): ReactNode => {
    const own = it.tabs ?? (it.tab ? [it.tab] : [])
    const active = it.side ? sideVisible && sideView === it.side && activeId !== 'settings' : own.some((t) => t === activeId)
    const open = own.some((k) => tabs.some((t) => t.id === k))
    return (
      <button key={it.id} data-testid={'act-' + it.id} className={'act-btn' + (active ? ' active' : '') + (open && !active ? ' open' : '')} title={it.title} aria-label={it.label + (open && !active ? ' (открыто во вкладке)' : '')} aria-pressed={active}
        onClick={() => (it.run ? it.run() : it.side ? showSide(it.side) : openPanel(it.tab!))}>
        <Icon name={it.icon} size={22} />
        <span className="act-label">{it.label}</span>
        {it.id === 'boards' && needCores && <span className="act-badge" title="Нужно установить поддержку плат" />}
        {it.id === 'libs' && needLibs && <span className="act-badge" title="Проверьте зависимости скетча" />}
      </button>
    )
  }
  // Стрелки вверх/вниз переходят между пунктами
  const onKey = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.act-btn')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    if (i < 0) return
    e.preventDefault()
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
    all[next].focus()
  }
  return (
    <nav className={'activity' + (compact ? ' compact' : '')} data-testid="activity" aria-label="Разделы" onKeyDown={onKey}>
      <div className="act-scroll">
        {GROUPS.map((g) => <div className="act-group" key={g.id} role="group" aria-label={g.title}>{g.items.map(btn)}</div>)}
      </div>
      <div className="act-group act-bottom">{BOTTOM.map(btn)}</div>
    </nav>
  )
}
