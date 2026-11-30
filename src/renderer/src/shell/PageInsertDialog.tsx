// «Вставить в скетч» — общее окно для конструктора ESPUI и веб-дизайнера: что будет создано и изменено, diff, подтверждение.
// Без host (конструктор открыт вне IDE) показывает инструкцию «как подключить вручную».
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { UiBuilderHost } from '../contracts'
import { PAGE_SPECS, diffHunks, includeLineOf, integrationDiff, otherKind, planIntegration } from '../uibuilder/sketch/integrate'
import type { PageKind } from '../uibuilder/sketch/integrate'
import { Icon } from '../uibuilder/ui/icons'
import { CopyButton } from '../uibuilder/ui/Panels'
import { Dialog } from './kit'
import { inspectSketchPages, savePageJson, usePageLink, writePageHeader } from './pageLink'
import { useProject } from './project'
import { useUi } from './ui'
import { confirmDialog } from './dialogs'
import { webPlatformFor } from '../webdesign/core/targets'
import { resolveWdProjectFromCode } from '../webdesign/core/sketchlink'
import { parseProject as parseWeb } from '../webdesign/core/serialize'
import { parseProject as parseUi } from '../uibuilder/core/serialize'
import { parseSketch } from '../uibuilder/sketch/parse'
import { resolveProject } from '../uibuilder/sketch/resolve'

async function findSketchConflict(kind: PageKind, sketchCode: string): Promise<string | null> {
  const { mainFile } = useProject.getState()
  const { main, sources, connections, unreadableSources } = await inspectSketchPages(sketchCode, webPlatformFor(useUi.getState().fqbn))
  const mainName = mainFile?.split(/[/\\]/).at(-1)
  if (unreadableSources.length) return 'Не удалось проверить файл ' + unreadableSources[0] + '. Откройте его и повторите вставку.'
  const link = connections.get(otherKind(kind))?.find((entry) => entry.path !== mainName)
  if (link && link.path !== mainName) return 'Другая страница уже подключена в файле ' + link.path + '. Уберите это подключение и повторите вставку.'
  const existing = connections.get(kind)?.find((entry) => entry.path !== mainName)
  if (existing && existing.path !== mainName) return 'Эта страница уже подключена в файле ' + existing.path + '. Проверьте подключение в этом файле.'
  const missing = (['setup', 'loop'] as const).filter((fn) => !main[fn])
  for (const { name, sketch } of sources) {
    const found = missing.find((fn) => sketch[fn])
    if (found) return 'Функция ' + found + '() уже есть в файле ' + name + '. Подключите страницу в этом файле вручную.'
    if (missing.length && sketch.ambiguousEntrypoints) return 'Проверьте setup() и loop() в файле ' + name + ' перед вставкой.'
  }
  return null
}

export interface PageInsertIds {
  dialog: string
  confirm: string
  result: string
  replace: string
}

export function PageInsertDialog({ kind, host, header, json, errorCount, blockingError, errorsSlot, ids, extraLibs, onClose }: {
  kind: PageKind
  host: UiBuilderHost | undefined
  /** Содержимое заголовка, которое будет записано. */
  header: string
  /** Содержимое файла страницы (ui.json / web_design.json). */
  json: string
  errorCount: number
  blockingError?: string
  errorsSlot?: ReactNode
  ids: PageInsertIds
  /** Подсказка о нужных библиотеках (для режима без IDE). */
  extraLibs: string
  onClose: () => void
}): ReactNode {
  const platform = useUi((state) => webPlatformFor(state.fqbn))
  const spec = PAGE_SPECS[kind]
  const other = PAGE_SPECS[otherKind(kind)]
  const [replace, setReplace] = useState(false)
  const [saveJson, setSaveJson] = useState(true)
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState(false)
  const [changedWhileWriting, setChangedWhileWriting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [localCheck, setLocalCheck] = useState<{ ready: boolean; error: string | null }>({ ready: false, error: null })
  const plan = useMemo(() => (host ? planIntegration(host.sketchCode, kind, { replaceOther: replace, platform }) : null), [host?.sketchCode, kind, replace, platform]) // eslint-disable-line react-hooks/exhaustive-deps
  const diff = useMemo(() => (plan && host ? diffHunks(integrationDiff(host.sketchCode, plan), 2) : []), [plan, host?.sketchCode]) // eslint-disable-line react-hooks/exhaustive-deps
  const conflict = plan?.conflict ?? (replace ? { with: otherKind(kind), message: '' } : undefined)
  const visibilityError = useMemo(() => {
    if (!host || !plan) return undefined
    if (kind === 'web') {
      const model = parseWeb(json)
      return model.ok ? resolveWdProjectFromCode(model.project, plan.code).issues.find((i) => i.code === 'sketch-var-after-include')?.message : undefined
    }
    const model = parseUi(json)
    return model.ok ? resolveProject(model.project, parseSketch(plan.code, platform)).issues.find((issue) => ['sketch-var-after-include', 'sketch-pin-after-include'].includes(issue.code))?.message : undefined
  }, [host, json, kind, plan, platform])
  const blocked = blockingError ?? plan?.error ?? localCheck.error ?? visibilityError

  useEffect(() => {
    if (!host?.sketchDir) return
    let alive = true
    setLocalCheck({ ready: false, error: null })
    void findSketchConflict(kind, host.sketchCode).then((error) => { if (alive) setLocalCheck({ ready: true, error }) })
    return () => { alive = false }
  }, [host?.sketchDir, host?.sketchCode, kind, platform])

  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose, busy])

  const apply = async (): Promise<void> => {
    if (!host || !plan || plan.conflict || blocked || busy) return
    setBusy(true)
    const revision = useProject.getState().projectRevision
    await useProject.getState().refreshTree()
    const local = await findSketchConflict(kind, host.sketchCode)
    if (local || revision !== useProject.getState().projectRevision) {
      setBusy(false)
      if (local) setLocalCheck({ ready: true, error: local })
      return
    }
    const orphan = usePageLink.getState()[kind].headerOnly
    if (orphan && await confirmDialog({
      title: 'Заменить единственную копию страницы?',
      message: 'У этой страницы есть только заголовок. Скопируйте его, если хотите сохранить прежнюю страницу.',
      buttons: [{ id: 'cancel', label: 'Отмена' }, { id: 'replace', label: 'Заменить страницу', kind: 'danger' }]
    }) !== 'replace') { setBusy(false); return }
    if (revision !== useProject.getState().projectRevision || platform !== webPlatformFor(useUi.getState().fqbn)) { setBusy(false); return }
    if (!orphan && saveJson && !await savePageJson(host.sketchDir, kind, json)) {
      setBusy(false)
      setResult({ ok: false, text: `Не удалось записать ${spec.json}. Скетч и заголовок не изменены.` })
      return
    }
    const path = await writePageHeader(host.sketchDir, kind, header, orphan)
    if (!path) {
      setBusy(false)
      setResult({ ok: false, text: `Не удалось записать ${spec.header}. Сохраните скетч (папка должна существовать) и повторите.` })
      return
    }
    if (orphan && saveJson && !await savePageJson(host.sketchDir, kind, json, true)) {
      setBusy(false)
      setResult({ ok: false, text: 'Заголовок записан. Не удалось сохранить модель страницы. Повторите вставку.' })
      return
    }
    if (orphan && saveJson) usePageLink.getState().patch(kind, { headerOnly: false })
    if (host.sketchDir !== usePageLink.getState().root) { setBusy(false); return }
    if (host.replaceSketchCode(plan.code, { revision: host.sketchRevision ?? -1, code: host.sketchCode }) === false) {
      setBusy(false)
      setArmed(false)
      setChangedWhileWriting(true)
      setResult({ ok: false, text: 'Скетч изменился. Проверьте обновлённые изменения и подтвердите вставку ещё раз.' })
      return
    }
    setChangedWhileWriting(false)
    usePageLink.getState().patch(kind, { touched: true })
    setBusy(false)
    setResult({
      ok: true,
      text: plan.changed
        ? 'Готово: страница подключена. Сохраните скетч и нажмите «Загрузить» — дальше код страницы обновляется сам.'
        : 'Готово: код страницы обновлён. Скетч уже подключён — менять его не пришлось.'
    })
  }

  return (
    <div className="uib-modal-back pl-scope" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <Dialog className="uib-modal" testid={ids.dialog} onClose={onClose} closeDisabled={busy}
        title={<><Icon name="insert" size={18} /> Вставить страницу в скетч</>}
        footerStart={blockingError ? null : <CopyButton text={header} />}
        footer={<>
          <button className="uib-btn" onClick={onClose} disabled={busy}>
            {result?.ok ? 'Закрыть' : 'Отмена'}
          </button>
          {host && plan && !result?.ok && plan.conflict && !blocked && (
            <button className="uib-btn primary" data-testid={ids.replace} onClick={() => setReplace(true)}>
              Заменить {other.title} этой страницей
            </button>
          )}
          {host && plan && !result?.ok && !plan.conflict && !blocked && (
            <button className={'uib-btn primary' + (errorCount > 0 ? ' danger' : '')} data-testid={ids.confirm} disabled={busy || !localCheck.ready} onClick={() => { if (errorCount > 0 && plan.changed && !armed) { setArmed(true); return } void apply() }}>
              {busy ? 'Записываю…' : plan.changed ? (errorCount > 0 ? (armed ? 'Да, вставить с ошибками' : 'Вставить, несмотря на ошибки') : 'Подтвердить и вставить') : `Обновить ${spec.header}`}
            </button>
          )}
        </>}>
        <div className="uib-modal-body">
          {blocked && <p className="uib-note err" role="alert">{blocked}</p>}
          {armed && errorCount > 0 && (
            <div className="uib-note err" data-testid="uib-insert-armed">
              <Icon name="warn" size={14} />
              <span>Вы уверены? В файл попадёт <code>#error</code>: скетч не соберётся, пока ошибки не исправлены. Нажмите «Да, вставить с ошибками» ещё раз или вернитесь и исправьте модель.</span>
            </div>
          )}
          {errorCount > 0 && (
            <div className="uib-insert-errors" onClickCapture={(e) => !busy && (e.target as HTMLElement).closest('button') && setTimeout(onClose, 0)}>
              <div className="uib-note err">
                <Icon name="error" size={14} />
                <span>Ошибок в странице: {errorCount}. С ними скетч не соберётся — исправьте:</span>
              </div>
              {errorsSlot}
            </div>
          )}

          {host && plan ? (
            <>
              {plan.conflict && (
                <div className="uib-note err" data-testid="pl-conflict">
                  <Icon name="warn" size={14} />
                  <span>{plan.conflict.message}</span>
                </div>
              )}
              <p className="pl-summary">
                {!host.sketchDir ? <>Скетч ещё не сохранён: <b>сначала сохраните его</b>, чтобы файлам было куда лечь.</>
                  : plan.changed ? 'Подключим страницу к скетчу: запишем её код рядом со скетчем и добавим в скетч несколько строк.'
                  : plan.conflict ? null
                  : 'Скетч уже подключён — обновим только код страницы.'}
              </p>
              {plan.warnings.filter((w) => w !== plan.conflict?.message).map((w, i) => (
                <div key={i} className="uib-note warn">
                  <Icon name="warn" size={14} />
                  <span>{w}</span>
                </div>
              ))}
              <details className="uib-more-details" open={changedWhileWriting || undefined}>
                <summary>Подробности и изменения в скетче</summary>
                <ul className="uib-todo">
                  <li>
                    <Icon name="doc" size={14} /> <span>{host.sketchDir ? <>В папку скетча запишется <code>{spec.header}</code>{saveJson && <> и <code>{spec.json}</code> (по нему код обновляется сам)</>}.</> : <>Скетч ещё не сохранён: <b>сначала сохраните его</b>, чтобы файлам было куда лечь.</>}</span>
                  </li>
                  {plan.changes.map((c, i) => (
                    <li key={i}>
                      <Icon name="code" size={14} /> {c}
                    </li>
                  ))}
                  {plan.already.map((c, i) => (
                    <li key={`a${i}`} className="done">
                      <Icon name="ok" size={14} /> {c}
                    </li>
                  ))}
                </ul>
                <label className="uib-check">
                  <input type="checkbox" checked={saveJson} onChange={(e) => setSaveJson(e.target.checked)} />
                  <span>Сохранить также {spec.json}</span>
                </label>
                {plan.changed ? (
                  <pre className="uib-diff">
                    {diff.map((l, i) =>
                      l.kind === 'gap' ? (
                        <div key={i} className="gap">⋯ {l.count} строк без изменений ⋯</div>
                      ) : (
                        <div key={i} className={l.kind}>
                          <span className="sg">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                          {l.text || ' '}
                        </div>
                      )
                    )}
                  </pre>
                ) : plan.conflict ? (
                  <p className="uib-hint">Скетч пока не менялся: выберите, какая страница останется.</p>
                ) : (
                  <p className="uib-hint">Скетч менять не нужно — всё уже на месте.</p>
                )}
                <p className="uib-hint">{extraLibs}</p>
              </details>
              {conflict && replace && <p className="uib-hint">Подключение {other.title} будет убрано из скетча; файлы {other.header} и {other.json} останутся в папке.</p>}
            </>
          ) : (
            <>
              <h3>Как подключить вручную</h3>
              <ol className="uib-howto">
                <li>
                  Нажмите «Копировать код» и сохраните его в файл <code>{spec.header}</code> в папке вашего скетча (рядом с .ino).
                </li>
                <li>
                  В скетче <b>после объявления ваших переменных</b>, но до <code>setup()</code>, добавьте: <code>{includeLineOf(kind)}</code>
                </li>
                <li>
                  В конец <code>setup()</code> добавьте <code>{spec.setupCall}();</code>, а в <code>loop()</code> — <code>{spec.loopCall}();</code>
                </li>
                <li>Соберите и загрузите скетч. Адрес страницы появится в мониторе порта.</li>
              </ol>
              <p className="uib-hint">{extraLibs} Переменные скетча использовать можно — главное, чтобы include стоял ниже их объявления.</p>
            </>
          )}
          {result && (
            <div className={`uib-note ${result.ok ? 'ok' : 'err'}`} data-testid={ids.result}>
              <Icon name={result.ok ? 'ok' : 'error'} size={14} />
              <span>{result.text}</span>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  )
}
