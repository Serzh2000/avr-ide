import type { Doc } from '../shell/project'

/** Одна правка блоков — схема и соответствующий ей скетч. */
export interface BlocksRevision {
  json: string
  sketch: { code: string; editRevision: number } | null
}

/** null — после создания черновика код отредактировали вручную. */
export async function saveBlocksSketch(sketch: NonNullable<BlocksRevision['sketch']>, doc: Doc | undefined,
  write: (code: string, previous: string) => Promise<boolean>): Promise<boolean | null> {
  if (!doc || doc.editRevision !== sketch.editRevision) return null
  if (doc.content === sketch.code && doc.saved === sketch.code) return true
  return write(sketch.code, doc.saved)
}

export function createBlocksSaveQueue(write: (revision: BlocksRevision) => Promise<boolean>) {
  let pending: BlocksRevision | null = null
  let writing: Promise<boolean> | null = null
  return {
    stage(revision: BlocksRevision): void { pending = revision },
    hasDirty: (): boolean => pending !== null,
    flush(): Promise<boolean> {
      if (!pending) return Promise.resolve(true)
      if (writing) return writing
      writing = Promise.resolve().then(async () => {
        while (pending) {
          const revision = pending
          if (!await write(revision)) return false
          if (pending === revision) pending = null
        }
        return true
      }).finally(() => { writing = null })
      return writing
    }
  }
}
