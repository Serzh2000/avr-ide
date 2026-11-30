import type { Doc } from '../shell/project'
import { BLOCKS_MAX_BYTES } from '../../../shared/blocks-limits'
import { EMPTY_SKETCH } from '../../../main/files/templates'

export function isTrivialSketch(code: string): boolean {
  const normalized = code.replace(/\r\n/g, '\n').trim()
  return !normalized || normalized === EMPTY_SKETCH.trim() || /^void\s+setup\s*\(\s*\)\s*\{\s*\}\s*void\s+loop\s*\(\s*\)\s*\{\s*\}$/.test(normalized)
}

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
    discard(): void { pending = null },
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

export interface SavedBlocks {
  version: 1
  workspace: Record<string, unknown>
  off?: boolean
  sketchHash?: string
}

export function parseSavedBlocks(text: string | null): SavedBlocks | null {
  try {
    const data = text === null ? null : JSON.parse(text) as SavedBlocks
    return data?.version === 1 && data.workspace && typeof data.workspace === 'object' && !Array.isArray(data.workspace) ? data : null
  } catch { return null }
}

async function sketchHash(code: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function blocksSketchDiffers(saved: SavedBlocks | null, code: string): Promise<boolean> {
  return Boolean(saved && !saved.off && saved.sketchHash && saved.sketchHash !== await sketchHash(code))
}

export const BLOCKS_PENDING_FILE = '.avride-blocks-pending.json'

function checkBlocksSize(json: string): void {
  // Оставляем место для BOM, если он есть у исходного файла.
  if (new TextEncoder().encode(json).byteLength > BLOCKS_MAX_BYTES - 3) throw new Error('Схема больше 8 МБ. Уберите часть блоков и попробуйте снова.')
}

interface PendingBlocksSave { previous: string; next: string; sketch: string }

export async function interruptedBlocksSave(pending: string | null, json: string | null, code: string): Promise<boolean> {
  if (!pending) return false
  let info: PendingBlocksSave | null
  try { info = JSON.parse(pending) as PendingBlocksSave | null } catch { return false }
  if (!info || info.previous === info.next) return false
  const hash = await sketchHash(json ?? '')
  return hash !== info.next && (hash === info.previous || !parseSavedBlocks(json)) && info.sketch === await sketchHash(code)
}

/** Сначала скетч, затем схема с отпечатком кода. После сбоя новую схему нельзя принять за записанную. */
export async function writeBlocksRevision(revision: BlocksRevision,
  writeSketch: (sketch: NonNullable<BlocksRevision['sketch']>) => Promise<boolean | null>,
  writeJson: (json: string) => Promise<boolean>,
  prepare?: { previous: string | null; write: (pending: string) => Promise<boolean> }): Promise<boolean> {
  if (!revision.sketch) {
    checkBlocksSize(revision.json)
    return writeJson(revision.json)
  }
  const saved = JSON.parse(revision.json) as SavedBlocks
  saved.sketchHash = await sketchHash(revision.sketch.code)
  const json = JSON.stringify(saved) + '\n'
  checkBlocksSize(json)
  if (prepare) {
    // У старой или выключенной схемы может не быть отпечатка, с которым можно сверить скетч после сбоя.
    const old = parseSavedBlocks(prepare.previous)
    if (!old?.sketchHash || old.off) {
      const pending: PendingBlocksSave = { previous: await sketchHash(prepare.previous ?? ''), next: await sketchHash(json), sketch: saved.sketchHash }
      if (pending.previous !== pending.next && !await prepare.write(JSON.stringify(pending))) return false
    }
  }
  if (await writeSketch(revision.sketch) === false) return false
  return writeJson(json)
}
