// Единый вход «Веб-страница»: мастер сам выбирает конструктор (ESPUI или HTML/CSS) и ведёт до подключения к скетчу.
import { create } from 'zustand'
import type { PageKind } from '../uibuilder/sketch/integrate'
import { usePageLink } from './pageLink'
import { useProject } from './project'

interface State {
  /** Мастер открыт; prefer — с какого конструктора начинать (null — мастер спросит). */
  open: { prefer: PageKind | null; revision: number } | null
  openWizard: (prefer?: PageKind | null) => void
  close: () => void
}

export const usePageWizard = create<State>((set) => ({
  open: null,
  openWizard: (prefer = null) => set({ open: { prefer, revision: useProject.getState().projectRevision } }),
  close: () => set({ open: null })
}))

useProject.subscribe((state, previous) => {
  if (state.projectRevision !== previous.projectRevision) usePageWizard.getState().close()
})

/** Какая страница уже есть у проекта: подключённая важнее, потом непустая. */
export function existingPage(): PageKind | null {
  const st = usePageLink.getState()
  if (st.ui.connected) return 'ui'
  if (st.web.connected) return 'web'
  if (st.ui.items > 0) return 'ui'
  if (st.web.items > 0) return 'web'
  return null
}

/** Кнопка «Веб-страница»: есть страница — открыть её редактор, нет — мастер с самого начала. */
export function openPageSmart(): void {
  const k = existingPage()
  if (k) useProject.getState().openPanel(k)
  else usePageWizard.getState().openWizard(null)
}
