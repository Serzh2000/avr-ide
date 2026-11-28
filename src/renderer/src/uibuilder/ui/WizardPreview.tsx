// Превью страницы ESPUI в мастере. Инлайн-скрипты фронта ESPUI в srcdoc блокирует CSP приложения,
// поэтому как и холст: iframe грузит пустую оболочку frame.html, а документ передаётся ей сообщением.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import frameUrl from '../preview/frame.html?url'
import { buildPreviewSrcdoc } from '../preview/srcdoc'
import type { UiProject } from '../core/index'

export function EspuiWizardPreview({ project }: { project: UiProject }): ReactNode {
  const html = useMemo(() => buildPreviewSrcdoc(project, { mode: 'test' }), [project])
  const ref = useRef<HTMLIFrameElement>(null)
  const htmlRef = useRef(html)
  htmlRef.current = html
  // Документ пишется в оболочку один раз — новая версия страницы = новый iframe
  const [gen, setGen] = useState(0)
  useEffect(() => setGen((g) => g + 1), [html])
  useEffect(() => {
    const onMsg = (e: MessageEvent): void => {
      const d = e.data as { espuiPreview?: boolean; kind?: string }
      if (!d || d.espuiPreview !== true || d.kind !== 'ready' || e.source !== ref.current?.contentWindow) return
      ;(e.source as Window).postMessage({ espuiDoc: htmlRef.current }, '*')
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])
  return <iframe key={gen} ref={ref} className="pw-preview" title="Как будет выглядеть страница" sandbox="allow-scripts" src={frameUrl} data-testid="wz-preview" />
}
