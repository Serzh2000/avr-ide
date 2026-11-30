import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { decodeUtf8 } from './safe-file'
import { SKETCH_YAML } from './sketchyaml'

export const MAX_SKETCH_YAML_BYTES = 128_000
const MAX_BYTES = MAX_SKETCH_YAML_BYTES

/** Читаем максимум MAX_BYTES + 1, даже если файл вырос после проверки размера. */
export async function readSketchYaml(root: string, signal?: AbortSignal): Promise<string | null> {
  const path = join(root, SKETCH_YAML)
  signal?.throwIfAborted()
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e })
  if (!info) return null
  if (!info.isFile()) throw new Error('sketch.yaml должен быть обычным файлом.')
  const tooLarge = (): Error => new Error('Файл sketch.yaml слишком большой. Уменьшите его до 128 000 байт.')
  if (info.size > MAX_BYTES) throw tooLarge()
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!(await file.stat()).isFile()) throw new Error('sketch.yaml должен быть обычным файлом.')
    const bytes = Buffer.alloc(MAX_BYTES + 1)
    let used = 0
    while (used < bytes.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(bytes, used, bytes.length - used)
      if (!bytesRead) break
      used += bytesRead
    }
    signal?.throwIfAborted()
    if (used > MAX_BYTES) throw tooLarge()
    return decodeUtf8(bytes.subarray(0, used))
  } finally { await file.close() }
}
