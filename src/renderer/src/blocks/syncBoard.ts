import { baseName } from '../shell/problems'
import { writeSketchFileSynced } from '../shell/host'
import { isDirty, queueFileWrite, useProject } from '../shell/project'
import { useUi } from '../shell/ui'
import { BLOCKS_FILE, BOARDS, boardForFqbn, sketchFromJson } from './core/index'
import { blocksSketchDiffers, parseSavedBlocks, saveBlocksSketch, writeBlocksRevision } from './save'
import { confirmDialog } from '../shell/dialogs'

/** Схема с совпавшим отпечатком принадлежит блокам, даже если вкладка закрыта. */
export async function syncClosedBlocksBeforeBuild(fqbn: string): Promise<boolean> {
  const { root, mainFile, projectRevision, docs } = useProject.getState()
  if (!root || !mainFile) return true
  const doc = docs[mainFile]
  if (!doc || doc.editRevision === undefined || isDirty(doc)) return true
  const path = root + (root.includes('\\') ? '\\' : '/') + BLOCKS_FILE
  const json = await window.api.fs.read(path)
  if (!json.ok && json.notFound) return true
  const notify = useUi.getState().notify
  const current = (): boolean => useProject.getState().projectRevision === projectRevision && useProject.getState().docs[mainFile] === doc
  if (!json.ok) { notify(json.error, { kind: 'error' }); return false }
  const saved = parseSavedBlocks(json.data.content)
  if (saved?.off) return true
  if (!saved) { notify('Не удалось прочитать blocks.json.', { kind: 'error' }); return false }
  if (!current()) return false
  try {
    const code = sketchFromJson(saved.workspace, boardForFqbn(fqbn)).code
    if (saved.sketchHash && code === doc.content && !await blocksSketchDiffers(saved, doc.content)) return true
    const owned = saved.sketchHash ? !await blocksSketchDiffers(saved, doc.content) :
      code === doc.content || Object.values(BOARDS).some((board) => sketchFromJson(saved.workspace, board.id).code === doc.content)
    if (!owned && code !== doc.content) {
      const choice = await confirmDialog({
        title: 'Какой код собрать?',
        message: 'Код из блоков отличается от кода в редакторе.',
        buttons: [
          { id: 'manual', label: 'Код из редактора', kind: 'primary' },
          { id: 'blocks', label: 'Код из блоков' },
          { id: 'cancel', label: 'Отмена' }
        ]
      })
      if (choice === 'manual') return current()
      if (choice !== 'blocks') return false
    }
    if (!current()) return false
    const before = useProject.getState().docs
    if (isDirty(before[path])) return false
    return await writeBlocksRevision({ json: json.data.content, sketch: { code, editRevision: doc.editRevision } },
      (sketch) => queueFileWrite(mainFile, async () => current() && (
        await saveBlocksSketch(sketch, doc, async (next, previous) => !!await writeSketchFileSynced(root, baseName(mainFile), next, previous))
      ) === true),
      async (next) => useProject.getState().projectRevision === projectRevision &&
        !!await writeSketchFileSynced(root, BLOCKS_FILE, next, json.data.content, before))
  } catch (error) {
    notify(`Не удалось подготовить блоки для этой платы. ${(error as Error).message}`, { kind: 'error' })
    return false
  }
}
