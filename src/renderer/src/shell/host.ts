// Реализация контракта UiBuilderHost для конструкторов (ESPUI и веб-дизайнер).
import { useMemo } from 'react'
import type { UiBuilderHost } from '../contracts'
import { platformOf } from '../build/boards'
import { useProject } from './project'
import type { Doc } from './project'
import { samePath } from './problems'
import { useUi } from './ui'

/** Записывает файл в папку скетча; если он открыт в редакторе — обновляет и его, чтобы не затереть записанное. Возвращает путь или null. */
export async function writeSketchFileSynced(root: string | null, name: string, content: string, previous?: string | null,
  before = useProject.getState().docs): Promise<string | null> {
  if (!root) {
    useUi.getState().notify('Откройте или создайте скетч, чтобы сохранить файл в его папку.')
    return null
  }
  if (useProject.getState().root !== root) return null
  const revision = useProject.getState().projectRevision
  const r = await window.api.fs.writeSketchFile(root, name, content, previous)
  if (!r.ok) {
    if (useProject.getState().root === root) useUi.getState().notify(r.error, { kind: 'error' })
    return null
  }
  const p = r.data
  if (useProject.getState().projectRevision === revision) {
    useProject.setState((s) => {
      const key = Object.keys(s.docs).find((path) => samePath(path, p)) ?? p
      const doc = s.docs[key]
      if (!doc) return {}
      const original = before[key]
      return { docs: { ...s.docs, [key]: syncWrittenDoc(doc, original, content) } }
    })
    if (/\.(?:h|hpp|c|cpp|ino)$/i.test(name)) useProject.getState().invalidateBuild()
    void useProject.getState().refreshTree()
  }
  return p
}

export function syncWrittenDoc(doc: Doc, original: Doc | undefined, saved: string): Doc {
  const changed = doc.content !== original?.content || doc.editRevision !== original?.editRevision
  return { ...doc, content: changed ? doc.content : saved, saved, mtime: Date.now() }
}

export function useUiHost(): UiBuilderHost {
  const root = useProject((s) => s.root)
  const mainFile = useProject((s) => s.mainFile)
  const sketchCode = useProject((s) => (s.mainFile ? s.docs[s.mainFile]?.content ?? '' : ''))
  const sketchRevision = useProject((s) => (s.mainFile ? s.docs[s.mainFile]?.editRevision : undefined))
  const fqbn = useUi((s) => s.fqbn)

  return useMemo<UiBuilderHost>(() => ({
    sketchCode,
    sketchRevision,
    sketchPath: mainFile,
    sketchDir: root,
    platform: platformOf(fqbn),
    writeFile: (name, content) => writeSketchFileSynced(root, name, content),
    replaceSketchCode: (code, expected) => {
      const p = useProject.getState()
      if (!root || p.root !== root || !mainFile || p.mainFile !== mainFile) return false
      const doc = p.docs[mainFile]
      if (!doc || (expected && (doc.editRevision !== expected.revision || doc.content !== expected.code))) return false
      p.setContent(mainFile, code)
      return true
    },
    goToLine: (line) => {
      const m = useProject.getState().mainFile
      if (m) void useProject.getState().openFile(m, { line, column: 1 })
    }
  }), [root, mainFile, sketchCode, sketchRevision, fqbn])
}
