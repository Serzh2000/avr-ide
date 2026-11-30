// Поиск и замена по текстовым файлам открытого проекта. Пути в запись попадают только из ответа поиска и проверяются inside().
/// <reference types="electron-vite/node" />
import searchWorker from './search-worker?modulePath'
import { startSearchTask } from './search-task'
import { ipcMain } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { checkedPath, decodeUtf8, writeAtomic } from './safe-file'
import { readdir, readFile, stat } from 'fs/promises'
import { join, relative } from 'path'
import { guard, inside, openedProject, UserError } from './ipc'
import { buildMatcher, hasBinaryExt, looksBinary, skipEntry } from './searchcore'
import type { LineMatch, SearchOptions } from './searchcore'

const MAX_FILE = 1024 * 1024
const MAX_FILES = 3000
const MAX_DEPTH = 10
const MAX_MATCHES = 2000
const MAX_PER_FILE = 300
const MAX_MS = 8000
const MAX_REPLACE_FILES = 500

export interface SearchFile { path: string; rel: string; matches: LineMatch[] }
export interface SearchResponse {
  files: SearchFile[]
  total: number
  scanned: number
  preview: string
  encodingSkipped: number
  /** Поиск остановлен по лимиту (совпадений, файлов или времени) */
  truncated: boolean
}
export interface ReplaceResponse { replaced: number; files: number; skipped: string[] }

function opts(o: unknown): SearchOptions {
  const x = (o ?? {}) as Partial<SearchOptions>
  return { caseSensitive: x.caseSensitive === true, wholeWord: x.wholeWord === true, regex: x.regex === true }
}

async function* walk(dir: string, depth: number, state: { n: number }): AsyncGenerator<string> {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }))
  for (const e of entries) {
    if (e.isSymbolicLink() || skipEntry(e.name, e.isDirectory())) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (depth < MAX_DEPTH) yield* walk(p, depth + 1, state) }
    else if (e.isFile() && !hasBinaryExt(e.name)) {
      if (state.n++ >= MAX_FILES) return
      yield p
    }
  }
}

const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex")
const previews = new Map<string, { revision: number; query: unknown; options: string; files: Map<string, { hash: string; matches: LineMatch[] }> }>()

async function readText(p: string): Promise<Buffer | null> {
  const s = await stat(p)
  if (!s.isFile() || s.size > MAX_FILE) return null
  const buf = await readFile(p)
  if (looksBinary(buf)) return null
  return buf
}

export function registerSearchIpc(): void {
  ipcMain.handle('search:run', (_e, query: unknown, o: unknown) =>
    guard(async (): Promise<SearchResponse> => {
      const { root, revision, identity } = openedProject()
      const op = opts(o)
      const m = buildMatcher(query as string, opts(o))
      if (!m.ok) throw new UserError(m.error)
      const deadline = Date.now() + MAX_MS
      const out: SearchResponse = { files: [], total: 0, scanned: 0, truncated: false, preview: randomUUID(), encodingSkipped: 0 }
      const shown = new Map<string, { hash: string; matches: LineMatch[] }>()
      const state = { n: 0 }
      const task = startSearchTask(searchWorker, deadline)
      try {
        for await (const p of walk(root, 0, state)) {
          if (Date.now() > deadline) { out.truncated = true; break }
          if (revision !== openedProject().revision) throw new UserError('Проект изменился. Повторите поиск.')
          let bytes: Buffer | null
          try { bytes = await readText(await checkedPath(root, p, identity)) } catch { continue }
          if (bytes === null) continue
          let text: string
          try { text = decodeUtf8(bytes).replace(/^\uFEFF/, '') } catch { out.encodingSkipped++; continue }
          out.scanned++
          const r = await task.run({ text, re: m.re, limit: Math.min(MAX_PER_FILE, MAX_MATCHES - out.total), deadline, regex: op.regex })
          if (!r) { out.truncated = true; break }
          if (r.truncated) out.truncated = true
          if (r.matches.length) {
            out.files.push({ path: p, rel: relative(root, p).replace(/\\/g, '/'), matches: r.matches })
            shown.set(p, { hash: hash(bytes), matches: r.matches })
            out.total += r.matches.length
          }
          if (out.total >= MAX_MATCHES) { out.truncated = true; break }
        }
      } finally { task.close() }

      if (state.n >= MAX_FILES) out.truncated = true
      previews.set(out.preview, { revision, query, options: JSON.stringify(op), files: shown })
      while (previews.size > 4) previews.delete(previews.keys().next().value!)
      return out
    })
  )

  /** Замена только в подтверждённых диапазонах предпросмотра. */
  ipcMain.handle('search:replace', (_e, query: unknown, o: unknown, replacement: unknown, paths: unknown, id: unknown) =>
    guard(async (): Promise<ReplaceResponse> => {
      const { root, revision, identity } = openedProject()
      const shown = typeof id === 'string' ? previews.get(id) : undefined
      if (!shown || shown.revision !== revision || shown.query !== query || shown.options !== JSON.stringify(opts(o))) {
        throw new UserError("Результаты поиска устарели. Повторите поиск.")
      }
      if (typeof replacement !== 'string' || replacement.length > 2000) throw new UserError('Слишком длинный текст замены.')
      if (!Array.isArray(paths) || !paths.length) throw new UserError('Нет файлов для замены.')
      if (paths.length > MAX_REPLACE_FILES) throw new UserError('Слишком много файлов за один раз.')
      const op = opts(o)
      const m = buildMatcher(query as string, op)
      if (!m.ok) throw new UserError(m.error)
      const res: ReplaceResponse = { replaced: 0, files: 0, skipped: [] }
      const deadline = Date.now() + MAX_MS * 2
      const task = startSearchTask(searchWorker, deadline)
      try {
        const replaceFile = async (raw: unknown): Promise<void> => {
          let p: string
          try { p = await inside(raw) } catch { res.skipped.push(String(raw)); return }
          try {
            const expected = shown.files.get(p)
            const target = await checkedPath(root, p, identity)
            const bytes = await readText(target)
            if (!expected || !bytes || hash(bytes) !== expected.hash) { res.skipped.push(p); return }
            const text = decodeUtf8(bytes)
            const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
            const r = await task.run({ text: text.slice(bom.length), re: m.re, replacement, regex: op.regex, matches: expected.matches })
            if (!r) { res.skipped.push(p); return }
            if (r.count === 0) return
            await writeAtomic(target, bom + r.text, async () => {
              if (openedProject().revision !== revision || await checkedPath(root, p, identity) !== target ||
                  !(await readFile(target)).equals(bytes)) throw new UserError('Файл изменился. Повторите поиск.')
            })
            res.replaced += r.count
            res.files++
          } catch { res.skipped.push(p) }
        }
        // Сохраняем разные файлы параллельно небольшими группами. Проверка версии у каждого своя.
        const files = [...new Set(paths)]
        for (let i = 0; i < files.length; i += 4) {
          if (Date.now() > deadline) { res.skipped.push('Остановлено по времени'); break }
          await Promise.all(files.slice(i, i + 4).map(replaceFile))
        }
      } finally { task.close() }

      return res
    })
  )
}
