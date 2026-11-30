// Сборка пакета встроенных библиотек для офлайн-установки (см. scripts/README.md).
//
//   node scripts/build-lib-pack.mjs
//
// Берёт закреплённые библиотеки из официального индекса Arduino (library_index.json), скачивает архивы, проверяет размер
// и SHA-256 и кладёт их в build/libs-bundle/ вместе с manifest.json. electron-builder переносит папку в resources/libs/
// установщика; IDE ставит оттуда библиотеки скетча раньше, чем обращается в сеть.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { loadLibraryIndex } from './build-core-packs.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'build', 'libs-bundle')
const CACHE = join(ROOT, 'build', 'cores-cache')

/** Библиотеки, без которых не собираются страницы конструкторов. version: точная версия (сборка воспроизводима) или 'latest'. Обновлять осознанно. */
export const LIBRARIES = [
  { name: 'ESPUI', version: '2.3.0' },
  { name: 'ESP Async WebServer', version: '3.12.1' },
  { name: 'Async TCP', version: '3.6.1' },
  { name: 'ESP Async TCP', version: '2.0.0' },
  { name: 'RPAsyncTCP', version: '1.3.2' },
  { name: 'ArduinoJson', version: '7.4.3' }
]

const cmp = (a, b) => {
  const pa = a.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

export function pickLibrary(index, name, want) {
  const all = index.libraries.filter((l) => l.name === name)
  if (!all.length) throw new Error(`В индексе нет библиотеки ${name}`)
  if (want !== 'latest') {
    const hit = all.find((l) => l.version === want)
    if (!hit) throw new Error(`В индексе нет версии ${want} библиотеки ${name}`)
    return hit
  }
  const stable = all.filter((l) => !/[-+]/.test(l.version)).sort((a, b) => cmp(a.version, b.version))
  if (!stable.length) throw new Error(`Нет стабильных версий ${name}`)
  return stable[stable.length - 1]
}

const sha = (s) => String(s).replace(/^SHA-256:/i, '').toLowerCase()
const hashBuf = (buf) => createHash('sha256').update(buf).digest('hex')

export function verifyLibraryBundle(folder) {
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
  if (manifest.version !== 1 || !Array.isArray(manifest.libraries) || manifest.libraries.length !== LIBRARIES.length) {
    throw new Error('Неверный состав пакета встроенных библиотек. Соберите его через npm run build:libs.')
  }
  for (const { name, version } of LIBRARIES) {
    const file = `${name.replace(/[^A-Za-z0-9._-]+/g, '_')}-${version}.zip`
    const entry = manifest.libraries.find((item) => item.name === name && item.version === version && item.file === file)
    const path = join(folder, file)
    if (!entry || !Number.isSafeInteger(entry.size) || entry.size <= 0 || !/^[0-9a-f]{64}$/.test(entry.sha256) ||
        !existsSync(path) || statSync(path).size !== entry.size || hashBuf(readFileSync(path)) !== entry.sha256) {
      throw new Error(`Архив ${file} отсутствует или повреждён. Соберите пакет через npm run build:libs.`)
    }
  }
}

async function download(url, to, size, checksum) {
  if (existsSync(to) && statSync(to).size === size && hashBuf(readFileSync(to)) === checksum) return
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length !== size) throw new Error(`${url}: размер ${buf.length}, ожидался ${size}`)
  if (hashBuf(buf) !== checksum) throw new Error(`${url}: SHA-256 не совпал`)
  writeFileSync(to + '.part', buf)
  renameSync(to + '.part', to)
}

/** Кладёт файлы лицензий из архива библиотеки в build/libs-bundle/licenses/<имя>/ (условие LGPL/MIT: текст лицензии сопровождает копию). */
function extractLicenses(zip, name, bundleDir) {
  const tmp = join(tmpdir(), 'avride-lib-' + process.pid + '-' + Math.random().toString(36).slice(2))
  mkdirSync(tmp, { recursive: true })
  try {
    // системный bsdtar из Windows (умеет zip); Expand-Archive в CI ломается, если powershell запущен из pwsh 7
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
    const r = spawnSync(tar, ['-xf', zip, '-C', tmp], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`Не удалось распаковать ${zip}: ${r.error?.message || r.stderr}`)
    const found = []
    const walk = (dir, depth) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) { if (depth < 2) walk(p, depth + 1) } else if (/^(licen[cs]e|copying|notice)/i.test(e.name)) found.push(p)
      }
    }
    walk(tmp, 0)
    if (!found.length) throw new Error(`В архиве ${name} нет файла лицензии (распаковано: ${readdirSync(tmp).join(', ') || 'ничего'})`)
    const to = join(bundleDir, 'licenses', name.replace(/[^A-Za-z0-9._-]+/g, '_'))
    mkdirSync(to, { recursive: true })
    for (const f of found) copyFileSync(f, join(to, basename(f)))
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

export function publishLibraryBundle(staging, to) {
  const backupDir = mkdtempSync(join(dirname(to), '.libs-bundle-backup-'))
  const backup = join(backupDir, basename(to))
  let published = false
  try {
    if (existsSync(to)) renameSync(to, backup)
    renameSync(staging, to)
    published = true
  } catch (error) {
    if (existsSync(backup)) renameSync(backup, to)
    throw error
  } finally {
    if (published || !existsSync(backup)) rmSync(backupDir, { recursive: true, force: true })
  }
}

async function main() {
  console.log('Проверяем подпись индекса библиотек Arduino…')
  const [compressed] = await loadLibraryIndex()
  const index = JSON.parse(gunzipSync(compressed, { maxOutputLength: 128 * 1024 * 1024 }).toString('utf8'))
  mkdirSync(CACHE, { recursive: true })
  const staging = mkdtempSync(join(dirname(OUT), '.libs-bundle-'))
  try {
    const libraries = []
    for (const want of LIBRARIES) {
      const lib = pickLibrary(index, want.name, want.version)
      const file = `${lib.name.replace(/[^A-Za-z0-9._-]+/g, '_')}-${lib.version}.zip`
      const checksum = sha(lib.checksum)
      console.log(`  ${lib.name} ${lib.version} (${(Number(lib.size) / 1e3).toFixed(0)} КБ)`)
      const zip = join(staging, file)
      const prior = join(OUT, file)
      if (existsSync(prior)) copyFileSync(prior, zip)
      await download(lib.url, zip, Number(lib.size), checksum)
      extractLicenses(zip, lib.name, staging)
      libraries.push({
        name: lib.name, version: lib.version, architectures: lib.architectures ?? ['*'],
        providesIncludes: lib.providesIncludes ?? [], depends: (lib.dependencies ?? []).map((d) => d.name + (d.version ? ` (${d.version})` : '')),
        license: lib.license ?? '', file, sha256: checksum, size: Number(lib.size)
      })
    }
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify({ version: 1, libraries }, null, 2) + '\n')
    verifyLibraryBundle(staging)
    publishLibraryBundle(staging, OUT)
    console.log(`Готово: ${libraries.length} библиотек в ${OUT}`)
  } finally { rmSync(staging, { recursive: true, force: true }) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(String(e.message ?? e)); process.exit(1) })
}
