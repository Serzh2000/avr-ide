// Переходы редактора Pro между файлами: файл проекта открывается как обычно, заголовок CMSIS/HAL вне папки проекта — во вкладке «только чтение».
// Применение переименования: запись файлов на диск и обновление открытых вкладок.
import { create } from 'zustand'
import { queueFileWrite, useProject } from '../../shell/project'
import { normPath, samePath } from '../../shell/problems'
import { syncWrittenDoc } from '../../shell/host'
import { useUi } from '../../shell/ui'
import { sym } from './proClient'

/** Пути вкладок, открытых только для чтения (заголовки вне папки проекта). */
export const useExternal = create<{ paths: Record<string, true> }>(() => ({ paths: {} }))

const sepOf = (root: string): string => (root.includes('\\') ? '\\' : '/')

export async function openLocation(loc: { path: string; line: number; column?: number }): Promise<void> {
  const st = useProject.getState()
  const at = { line: loc.line, column: loc.column }
  // уже открытый документ
  const known = Object.keys(st.docs).find((k) => samePath(k, loc.path))
  if (known) { await st.openFile(known, at); return }
  const root = st.root
  if (root) {
    const r = normPath(root).replace(/\/$/, '') + '/'
    if (normPath(loc.path).startsWith(r)) {
      const rel = loc.path.replace(/\\/g, '/').slice(r.length)
      await st.openFile(root.replace(/[\\/]+$/, '') + sepOf(root) + rel.split('/').join(sepOf(root)), at)
      return
    }
  }
  // заголовок вне проекта: читаем через индекс (только файлы, которые в нём есть)
  const res = await sym<{ text: string }>('read', { path: loc.path })
  if (!res) { useUi.getState().notify('Не удалось открыть заголовок: он не входит в индекс проекта.'); return }
  useExternal.setState((s) => ({ paths: { ...s.paths, [loc.path]: true } }))
  useProject.setState((s) => ({
    docs: { ...s.docs, [loc.path]: { content: res.text, saved: res.text, mtime: 0 } },
    tabs: s.tabs.some((t) => t.id === loc.path) ? s.tabs : [...s.tabs, { id: loc.path, kind: 'file', path: loc.path }],
    activeId: loc.path,
    reveal: { path: loc.path, line: loc.line, column: loc.column, nonce: Date.now() }
  }))
}

/** Записывает изменённые тексты (переименование): на диск и в открытые документы. */
export async function applyEdits(files: { path: string; text: string; previous: string; previousDisk: string }[]): Promise<void> {
  const st = useProject.getState()
  if (!st.root) return
  const changed = (path: string): void => useUi.getState().notify(`Файл ${path} изменился. Повторите предпросмотр.`, { kind: 'error' })
  const targets = []
  for (const f of files) {
    const key = Object.keys(st.docs).find((k) => samePath(k, f.path))
    let native = key
    if (!native && st.root) {
      const r = normPath(st.root).replace(/\/$/, '') + '/'
      if (!normPath(f.path).startsWith(r)) return
      const rel = f.path.replace(/\\/g, '/').slice(r.length)
      native = st.root.replace(/[\\/]+$/, '') + sepOf(st.root) + rel.split('/').join(sepOf(st.root))
    }
    if (!native) return
    const disk = await window.api.fs.read(native)
    const doc = key ? st.docs[key] : undefined
    if (!disk.ok || disk.data.content !== f.previousDisk || (doc && (doc.content !== f.previous || doc.saved !== f.previousDisk))) {
      changed(native)
      return
    }
    targets.push({ ...f, native, doc, disk: disk.data.content })
  }
  let written = 0
  for (const f of targets) {
    if (!await queueFileWrite(f.native, async () => {
      const p = useProject.getState()
      const key = Object.keys(p.docs).find((k) => samePath(k, f.native))
      const doc = key ? p.docs[key] : undefined
      if (p.projectRevision !== st.projectRevision || (doc && (doc.content !== f.previous || doc.saved !== f.disk || (f.doc && doc.editRevision !== f.doc.editRevision)))) {
        changed(f.native)
        return false
      }
      const w = await window.api.fs.write(f.native, f.text, f.disk, st.projectRevision)
      if (!w.ok) { useUi.getState().notify(`Не удалось записать ${f.native}: ${w.error}`, { kind: 'error' }); return false }
      useProject.setState((s) => {
        const key = Object.keys(s.docs).find((k) => samePath(k, f.native))
        if (!key || s.projectRevision !== st.projectRevision) return {}
        return { docs: { ...s.docs, [key]: { ...syncWrittenDoc(s.docs[key], doc, f.text), mtime: w.data.mtime } } }
      })
      return true
    })) break
    written++
  }
  void useProject.getState().refreshTree()
  if (written) useUi.getState().notify(`Изменено файлов: ${written} из ${files.length}.`)
}
