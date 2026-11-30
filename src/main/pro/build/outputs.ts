import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import type { ProjectContext } from '../interfaces'

const dirId = (path: string): string => {
  const { dev, ino } = lstatSync(path, { bigint: true })
  return dev.toString() + ':' + ino.toString()
}

const MARKER = '.avride-owner'
const FOREIGN = 'Эта папка сборки создана вне AVR IDE. Переименуйте её или выберите другую конфигурацию.'

export const outputKey = (p: string): string => process.platform === 'win32' ? p.toLowerCase() : p
export const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

export function checkedBuildDir({ root, configuration }: ProjectContext): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(configuration)) throw new Error('Неверное имя конфигурации.')
  const realRoot = realpathSync(root)
  return checkedOutputDir(realRoot, join(realRoot, 'build', configuration))
}

/** Проверяем каждый родительский каталог, включая вложенные папки объектов. */
export function checkedOutputDir(root: string, dir: string, create = false): string {
  const parts = relative(root, dir).split(sep)
  if (parts.some((part) => !part || part === '..' || part.includes(':'))) throw new Error('Недопустимый путь папки сборки.')
  let path = root
  for (const part of parts) {
    path = join(path, part)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info && create) {
      try { mkdirSync(path) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    }
    const current = info ?? lstatSync(path, { throwIfNoEntry: false })
    if (current && (!current.isDirectory() || relative(path, realpathSync(path)) !== '')) {
      throw new Error('Папка сборки перенаправлена. Используйте обычную папку build внутри проекта.')
    }
  }
  return dir
}

interface BuildRecord {
  root: string
  configuration: string
  owner: string
  directory: string
  elf?: { manifest: string; size: number; hash: string }
}

export function recordPath(dataDir: string, dir: string): string {
  return join(dataDir, 'build-records', sha256(outputKey(dir)) + '.json')
}

export function readBuildRecord(path: string, dir: string, configuration: string): BuildRecord | null {
  try {
    const record = JSON.parse(readFileSync(path, 'utf8')) as BuildRecord
    const marker = join(dir, MARKER)
    const info = lstatSync(marker)
    return record.directory === dirId(dir) && record.root === outputKey(dirname(dirname(dir))) && record.configuration === configuration
      && info.size === 36 && info.isFile() && readFileSync(marker, 'utf8') === record.owner ? record : null
  } catch { return null }
}

export async function atomicOutput(file: string, data: string): Promise<void> {
  const temp = join(dirname(file), '.avride-' + randomUUID() + '.tmp')
  try {
    await writeFile(temp, data, { encoding: 'utf8', flag: 'wx' })
    await rename(temp, file)
  } finally { await unlink(temp).catch(() => undefined) }
}

export async function ownBuildDir(path: string, dir: string, configuration: string, create: boolean): Promise<BuildRecord | null> {
  const record = readBuildRecord(path, dir, configuration)
  if (record) return record
  if (lstatSync(dir, { throwIfNoEntry: false })) throw new Error(FOREIGN)
  if (!create) return null
  const root = dirname(dirname(dir))
  checkedOutputDir(root, dirname(dir), true)
  try { mkdirSync(dir) } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(FOREIGN)
    throw e
  }
  const created = { root: outputKey(root), configuration, owner: randomUUID(), directory: dirId(dir) }
  writeFileSync(join(dir, MARKER), created.owner, { flag: 'wx' })
  mkdirSync(dirname(path), { recursive: true })
  await atomicOutput(path, JSON.stringify(created))
  return created
}
