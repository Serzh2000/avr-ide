// Строка состояния «страница ↔ скетч» для полосы контекста конструкторов.
import type { ReactNode } from 'react'
import type { PageKind } from '../uibuilder/sketch/integrate'
import { checkPage } from './commands'
import { Icon } from './icons'
import { pageLinkState } from './pageGen'
import { usePageLink } from './pageLink'

const SHORT = { off: 'Не подключено', ok: 'Подключено', stale: 'Код устарел' } as const
const TEXT = {
  off: 'Не подключено к скетчу',
  ok: 'Подключено, код актуален',
  stale: 'Подключено, код устарел'
} as const

export function PageLinkChip({ kind, connected, liveHeader, onUpdate, testid, compact = false }: {
  kind: PageKind
  /** Заголовок подключён в тексте скетча (по живому тексту редактора). */
  connected: boolean
  /** Заголовок, который получится из страницы прямо сейчас. */
  liveHeader: string | null
  onUpdate: () => void
  testid: string
  /** Узкая панель: «Проверить страницу» значком, «Обновить» без заливки. */
  compact?: boolean
}): ReactNode {
  const disk = usePageLink((s) => s[kind].header)
  const headerOnly = usePageLink((s) => s[kind].headerOnly)
  const st = pageLinkState(connected, disk, liveHeader, kind)
  return (
    <span className={`pl-chip ${st}${compact ? ' compact' : ''}`} data-testid={testid} data-state={st}>
      <Icon name={st === 'ok' ? 'check' : st === 'stale' ? 'refresh' : 'plug'} size={13} />
      <span className="pl-chip-t" title={headerOnly ? 'Чтобы заменить страницу, подтвердите запись нового заголовка.' : st === 'off' ? 'Страница ещё не добавлена в скетч' : st === 'stale' ? 'Сгенерированный файл отличается от страницы: он обновится сам перед «Проверить»/«Загрузить» или по кнопке' : 'Файл страницы совпадает с тем, что в конструкторе'}><span className="pl-t-full">{headerOnly ? 'Есть только заголовок' : TEXT[st]}</span><span className="pl-t-short">{headerOnly ? 'Только заголовок' : SHORT[st]}</span></span>
      {st === 'stale' && <button className="pl-chip-btn" data-testid={`${testid}-update`} onClick={onUpdate}>Обновить</button>}
      {st !== 'off' && <button className="pl-chip-btn pl-check" data-testid={`${testid}-check`} onClick={() => void checkPage(kind)} title="Проверить страницу: собрать скетч вместе со страницей (плата не нужна) и показать ошибки в «Проблемах»" aria-label="Проверить страницу">{compact ? <Icon name="zap" size={14} /> : 'Проверить страницу'}</button>}
    </span>
  )
}
