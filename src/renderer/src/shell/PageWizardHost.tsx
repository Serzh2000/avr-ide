// Мастер «Страница для устройства» на уровне оболочки: один для пульта ESPUI и для своей страницы HTML/CSS.
// Сам выбирает конструктор по ответу школьника, собирает проект, открывает редактор и предлагает подключить к скетчу.
import { useMemo } from 'react'
import type { ReactNode } from 'react'
import PageWizard from '../webdesign/PageWizard'
import { buildFromWizard } from '../webdesign/core/wizard'
import type { WizTarget, WizardSpec } from '../webdesign/core/wizard'
import { webPlatformFor } from '../webdesign/core/targets'
import { parseProject as parseWeb, serializeProject as serializeWeb } from '../webdesign/core/serialize'
import { pageHasManualChanges, wizardRevision } from '../webdesign/core/wizardRevision'
import { useWebDesigner } from '../webdesign/store'
import { buildUiFromWizard, createDefaultProject, parseProject as parseUi, serializeProject as serializeUi } from '../uibuilder/core/index'
import { createDefaultProject as createWebProject } from '../webdesign/core/factory'
import { useUiBuilder } from '../uibuilder/store'
import { EspuiWizardPreview } from '../uibuilder/ui/WizardPreview'
import { parseSketch } from '../uibuilder/sketch/parse'
import type { PageKind } from '../uibuilder/sketch/integrate'
import { usePageWizard, existingPage } from './pageWizard'
import { usePageLink, requestConnect } from './pageLink'
import { useProject } from './project'
import { useUi } from './ui'
import { confirmDialog } from './dialogs'

const kindOf = (t: WizTarget): PageKind => (t === 'web' ? 'web' : 'ui')
const targetOf = (k: PageKind): WizTarget => (k === 'web' ? 'web' : 'espui')

const webRevision = (project: ReturnType<typeof buildFromWizard>): string => {
  const normalized = parseWeb(serializeWeb(project))
  return wizardRevision(normalized.ok ? normalized.project : project)
}

const uiRevision = (project: ReturnType<typeof buildUiFromWizard>): string => {
  const normalized = parseUi(serializeUi(project))
  return wizardRevision(normalized.ok ? normalized.project : project)
}

export default function PageWizardHost(): ReactNode {
  const open = usePageWizard((s) => s.open)
  const loading = usePageLink((s) => s.loading)
  const revision = useProject((s) => s.projectRevision)
  if (!open || loading || open.revision !== revision) return null
  return <Inner key={revision} prefer={open.prefer} revision={revision} />
}

function Inner({ prefer, revision }: { prefer: PageKind | null; revision: number }): ReactNode {
  const close = usePageWizard((s) => s.close)
  const fqbn = useUi((s) => s.fqbn)
  const root = useProject((s) => s.root)
  const code = useProject((s) => (s.mainFile ? s.docs[s.mainFile]?.content ?? '' : ''))
  const sketch = useMemo(() => (root ? parseSketch(code, webPlatformFor(fqbn)) : null), [root, code, fqbn])
  const link = usePageLink()
  const uiProject = useUiBuilder((s) => s.project)
  const webProject = useWebDesigner((s) => s.project)

  const webPlatform = webPlatformFor(fqbn)
  const espuiOk = webPlatform === 'esp32' || webPlatform === 'esp8266'
  const espuiPlatform = espuiOk ? webPlatform : uiProject.platform
  // Ответы прошлого раза — у той страницы, с которой начинаем
  const startKind = webPlatform === 'pico-w' ? 'web' : prefer ?? existingPage()
  const initial = useMemo<WizardSpec | null>(() => {
    const w = startKind === 'web' ? webProject.wizard : startKind === 'ui' ? uiProject.wizard : null
    return w ? { ...w, target: startKind ? targetOf(startKind) : w.target } : null
    // ответы берутся один раз при открытии
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const defaultTarget: WizTarget = startKind ? targetOf(startKind) : espuiOk ? 'espui' : 'web'

  const platformFor = (t: WizTarget): 'esp32' | 'esp8266' | 'pico-w' => (t === 'espui' ? espuiPlatform : webPlatform ?? webProject.platform)
  const uiManual = useMemo(() => pageHasManualChanges(uiProject, () => createDefaultProject(uiProject.platform), uiRevision), [uiProject])
  const webManual = useMemo(() => pageHasManualChanges(webProject, () => createWebProject(webProject.platform), webRevision), [webProject])
  const manual = (t: WizTarget): boolean => t === 'espui' ? uiManual : webManual

  const finish = async (spec: WizardSpec): Promise<void> => {
    const t = spec.target ?? defaultTarget
    const k = kindOf(t)
    const opened = usePageWizard.getState().open
    if (manual(t) || (k !== startKind && (link[k].json !== null || link[k].items > 0))) {
      const answer = await confirmDialog({
        title: 'Заменить страницу?',
        message: 'Мастер соберёт страницу заново. Добавленные вручную вкладки, блоки и другие правки этой страницы пропадут.',
        buttons: [
          { id: 'cancel', label: 'Отмена' },
          { id: 'replace', label: 'Заменить страницу', kind: 'danger' }
        ]
      })
      if (answer !== 'replace') return
    }
    if (opened !== usePageWizard.getState().open || revision !== useProject.getState().projectRevision || root !== useProject.getState().root) return
    if (t === 'espui') {
      if (uiProject !== useUiBuilder.getState().project) return
      const p = buildUiFromWizard(spec, espuiPlatform)
      p.wizardRevision = uiRevision(p)
      useUiBuilder.getState().replaceProject(p)
    } else {
      if (webProject !== useWebDesigner.getState().project) return
      const p = buildFromWizard(spec, platformFor('web'))
      const normalized = parseWeb(serializeWeb(p))
      if (!normalized.ok) {
        useUi.getState().notify(`Не удалось сохранить страницу: ${normalized.error}.`, { kind: 'error' })
        return
      }
      p.wizardRevision = wizardRevision(normalized.project)
      useWebDesigner.getState().replaceProject(p)
    }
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
      initialFor={{ espui: uiProject.wizard, web: webProject.wizard }}
      defaultTarget={defaultTarget}
      targets={{ espui: espuiOk || !webPlatform, web: true }}
      platformFor={platformFor}
      replacesManualFor={manual}
      connectedFor={(t) => link[kindOf(t)].connected}
      noBoardFor={(t) => !root ? false : t === 'espui' ? !espuiOk : !webPlatform}
      sketch={sketch}
      fqbn={fqbn}
      onClose={close}
      onFinish={finish}
      renderPreview={(sp) => (sp.target ?? defaultTarget) === 'espui' ? <EspuiWizardPreview project={buildUiFromWizard(sp, espuiPlatform)} /> : null}
    />
  )
}
