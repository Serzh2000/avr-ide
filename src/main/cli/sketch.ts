import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'

const SKETCH_INPUT = /\.(?:ino|pde|c|cc|cpp|cxx|h|hh|hpp|hxx|s|inc|inl|ipp|tpp|def|a|ld)$/i
const SNAPSHOT_SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'out', 'caches', 'cache'])

export function isArduinoSnapshotEntry(path: string, directory: boolean): boolean {
  const parts = path.toLowerCase().split(/[/\\]/)
  if (parts[0] === 'src') return true
  const name = parts.at(-1)!
  return !name.startsWith('.') && (directory
    ? parts.length !== 1 || !SNAPSHOT_SKIP_DIRS.has(name)
    : SKETCH_INPUT.test(name) || name === 'partitions.csv')
}

const sameName = (a: string, b: string): boolean => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

export function mainSketchName(dir: string, names: string[]): string | undefined {
  const expected = basename(dir) + '.ino'
  return names.find((name) => sameName(name, expected))
}

/** Главный скетч выбирается только в корне открытого проекта. */
export async function resolveMainSketch(root: string, requested: unknown): Promise<{ dir: string; file: string }> {
  const dir = await realpath(root).catch(() => null)
  if (!dir) throw new Error('Папка открытого проекта недоступна.')
  const expected = basename(dir) + '.ino'
  const name = mainSketchName(dir, await readdir(dir))
  if (!name) throw new Error(`В папке проекта нужен главный скетч «${expected}». Используйте «Сохранить как…».`)
  const file = join(dir, name)
  if (typeof requested !== 'string' || !sameName(relative(root, requested), name)) {
    throw new Error('Можно собрать или загрузить только главный скетч открытого проекта.')
  }
  const realFile = await realpath(file).catch(() => null)
  if (!realFile || !sameName(relative(dir, realFile), name) || !(await stat(realFile).catch(() => null))?.isFile()) {
    throw new Error('Главный скетч должен быть обычным файлом в папке проекта.')
  }
  return { dir, file }
}
