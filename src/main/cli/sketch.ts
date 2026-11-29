import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'

/** Главный скетч выбирается только в корне открытого проекта. */
export async function resolveMainSketch(root: string, requested: unknown): Promise<{ dir: string; file: string }> {
  const dir = await realpath(root).catch(() => null)
  if (!dir) throw new Error('Папка открытого проекта недоступна.')
  const expected = basename(dir) + '.ino'
  const same = (a: string, b: string): boolean => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  const name = (await readdir(dir)).find((n) => same(n, expected))
  if (!name) throw new Error(`В папке проекта нужен главный скетч «${expected}». Используйте «Сохранить как…».`)
  const file = join(dir, name)
  if (typeof requested !== 'string' || !same(relative(root, requested), name)) {
    throw new Error('Можно собрать или загрузить только главный скетч открытого проекта.')
  }
  const realFile = await realpath(file).catch(() => null)
  if (!realFile || !same(relative(dir, realFile), name) || !(await stat(realFile).catch(() => null))?.isFile()) {
    throw new Error('Главный скетч должен быть обычным файлом в папке проекта.')
  }
  return { dir, file }
}
