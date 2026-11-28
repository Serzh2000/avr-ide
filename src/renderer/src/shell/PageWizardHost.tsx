// Мастер «Страница для устройства» на уровне оболочки: один для пульта ESPUI и для своей страницы HTML/CSS.
// Сам выбирает конструктор по ответу школьника, собирает проект, открывает редактор и предлагает подключить к скетчу.
import { useMemo } from 'react'
import type { ReactNode } from 'react'
import PageWizard from '../webdesign/PageWizard'
import { buildFromWizard } from '../webdesign/core/wizard'
import type { WizTarget, WizardSpec } from '../webdesign/core/wizard'
import { webPlatformFor } from '../webdesign/core/targets'
import { useWebDesigner } from '../webdesign/store'
import { buildUiFromWizard } from '../uibuilder/core/index'
import { useUiBuilder } from '../uibuilder/store'
import { EspuiWizardPreview } from '../uibuilder/ui/WizardPreview'
import { parseSketch } from '../uibuilder/sketch/parse'
import type { PageKind } from '../uibuilder/sketch/integrate'
import { usePageWizard, existingPage } from './pageWizard'
import { usePageLink, requestConnect } from './pageLink'
import { useProject } from './project'
import { useUi } from './ui'

const kindOf = (t: WizTarget): PageKind => (t === 'web' ? 'web' : 'ui')
const targetOf = (k: PageKind): WizTarget => (k === 'web' ? 'web' : 'espui')

export default function PageWizardHost(): ReactNode {
  const open = usePageWizard((s) => s.open)
  if (!open) return null
  return <Inner prefer={open.prefer} />
}

function Inner({ prefer }: { prefer: PageKind | null }): ReactNode {
  const close = usePageWizard((s) => s.close)
  const fqbn = useUi((s) => s.fqbn)
  const root = useProject((s) => s.root)
  const code = useProject((s) => (s.mainFile ? s.docs[s.mainFile]?.content ?? '' : ''))
  const sketch = useMemo(() => (root ? parseSketch(code) : null), [root, code])
  const link = usePageLink()
  const uiProject = useUiBuilder((s) => s.project)
  const webProject = useWebDesigner((s) => s.project)

  const webPlatform = webPlatformFor(fqbn)
  const espuiOk = webPlatform === 'esp32' || webPlatform === 'esp8266'
  const espuiPlatform = espuiOk ? webPlatform : uiProject.platform
  // Ответы прошлого раза — у той страницы, с которой начинаем
  const startKind = prefer ?? existingPage()
  const initial = useMemo<WizardSpec | null>(() => {
    const w = startKind === 'web' ? webProject.wizard : startKind === 'ui' ? uiProject.wizard : null
    return w ? { ...w, target: startKind ? targetOf(startKind) : w.target } : null
    // ответы берутся один раз при открытии
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const defaultTarget: WizTarget = startKind ? targetOf(startKind) : espuiOk ? 'espui' : 'web'

  const platformFor = (t: WizTarget): 'esp32' | 'esp8266' | 'pico-w' => (t === 'espui' ? espuiPlatform : webPlatform ?? webProject.platform)
  const manual = (t: WizTarget): boolean => t === 'espui'
    ? !uiProject.wizard && uiProject.tabs.some((tab) => tab.elements.length > 0)
    : !webProject.wizard && link.web.items > 0

  const finish = (spec: WizardSpec): void => {
    const t = spec.target ?? defaultTarget
    const k = kindOf(t)
    if (t === 'espui') useUiBuilder.getState().replaceProject(buildUiFromWizard(spec, espuiPlatform))
    else useWebDesigner.getState().replaceProject(buildFromWizard(spec, platformFor('web')))
    close()
    if (t === 'web') useWebDesigner.getState().setView('design')
    else useUiBuilder.getState().setView('design')
    if (!root) {
      useProject.getState().openPanel(k)
      return
    }
    if (link[k].connected) {
      useProject.getState().openPanel(k)
      useUi.getState().notify('Страница сохранена. Нажмите «Загрузить», чтобы прошить плату.', { kind: 'ok' })
    } else requestConnect(k)
  }

  return (
    <PageWizard
      initial={initial}
      defaultTarget={defaultTarget}
      targets={{ espui: espuiOk || !webPlatform, web: true }}
      platformFor={platformFor}
      replacesManualFor={manual}
      connectedFor={(t) => link[kindOf(t)].connected}
      noBoardFor={(t) => !root ? false : t === 'espui' ? !espuiOk : !webPlatform}
      sketch={sketch}
      onClose={close}
      onFinish={finish}
      renderPreview={(sp) => (sp.target ?? defaultTarget) === 'espui' ? <EspuiWizardPreview project={buildUiFromWizard(sp, espuiPlatform)} /> : null}
    />
  )
}
