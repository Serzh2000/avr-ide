// Сборка «пакетов ядер» для офлайн-установки (см. scripts/README.md).
//
//   node scripts/build-core-packs.mjs              все пакеты (avr, esp8266, esp32)
//   node scripts/build-core-packs.mjs avr,esp8266  выбранные
//   node scripts/build-core-packs.mjs --no-zip     без итогового .zip для ESP32
//
// Для каждого пакета скачиваются архив платформы и архивы всех нужных инструментов (Windows x64) строго по индексу
// пакетов, проверяются размер и SHA-256, складываются в кэш build/cores-cache/ (повторный запуск ничего не качает заново,
// оборванная загрузка докачивается). Результат — папка с manifest.json, индексами и архивами:
//   AVR и ESP8266 → build/cores-bundle/<id>/            (electron-builder кладёт их в resources/cores/<id>/ установщика)
//   ESP32         → release/AVR-IDE-core-esp32-<версия>/ (отдельный «пакет ядра», ≈1,9 ГБ) и такой же .zip
// Файлы в пакет попадают жёсткими ссылками на кэш (на одном томе места не занимают), иначе копируются.
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync,
  lstatSync, realpathSync, statSync, writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { verifyIndexSignature } from '../src/shared/arduino-index-signature.mjs'
import '../src/renderer/src/uibuilder/tests/register.mjs'
const { parseManifest } = await import('../src/main/cores/core.ts')
export { verifyIndexSignature }

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = join(ROOT, 'build', 'cores-cache')
const BUNDLE = join(ROOT, 'build', 'cores-bundle')
const RELEASE = join(ROOT, 'release')
const ARDUINO_INDEX = 'https://downloads.arduino.cc/packages/package_index.json'
const LIBRARY_INDEX = 'https://downloads.arduino.cc/libraries/library_index.json'
// bsdtar из Windows (GNU tar из Git Bash zip не умеет).
const tarExe = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'

/**
 * version: точная версия или 'latest:3' — последняя стабильная версия с major 3.
 * bundle: true — пакет вкладывается в установщик, false — отдельный пакет в release/.
 * unpack: во сколько раз распакованное ядро больше архивов (замерено: AVR ≈ 3,6×, ESP32 ≈ 3,4× — 6,9 ГБ при 2,0 ГБ архивов).
 */
export const SPECS = [
  { id: 'avr', title: 'Arduino AVR', indexUrl: ARDUINO_INDEX, package: 'arduino', arch: 'avr', version: '1.8.8', bundle: true, unpack: 4 },
  { id: 'esp8266', title: 'ESP8266', indexUrl: 'https://arduino.esp8266.com/stable/package_esp8266com_index.json', package: 'esp8266', arch: 'esp8266', version: '3.1.2', bundle: true, unpack: 4 },
  { id: 'esp32', title: 'ESP32', indexUrl: 'https://espressif.github.io/arduino-esp32/package_esp32_index.json', package: 'esp32', arch: 'esp32', version: 'latest:3', bundle: false, unpack: 3.5 }
]

// Хосты Windows x64 в порядке предпочтения (так выбирает и arduino-cli)
const HOSTS = ['x86_64-mingw32', 'x86_64-w64-mingw32', 'i686-mingw32']

// ---------- Разбор индекса ----------

const cmp = (a, b) => {
  const pa = a.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

const stableVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v)

export function archiveName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_.+-]{0,199}$/i.test(name) ||
      name.endsWith('.') || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) {
    throw new Error('Недопустимое имя архива в индексе пакетов')
  }
  return name
}

/** Выбор версии платформы: точная или «latest:N» (последняя стабильная с major N). */
export function pickVersion(index, pkg, arch, want) {
  const p = index.packages.find((x) => x.name === pkg)
  const all = (p?.platforms ?? []).filter((x) => x.architecture === arch).map((x) => x.version)
  if (!all.length) throw new Error(`В индексе нет платформы ${pkg}:${arch}`)
  const m = /^latest(?::(\d+))?$/.exec(want)
  if (!m) {
    if (!stableVersion(want) || !all.includes(want)) throw new Error(`В индексе нет версии ${want} платформы ${pkg}:${arch}`)
    return want
  }
  const ok = all.filter((v) => stableVersion(v) && (!m[1] || v.split('.')[0] === m[1])).sort(cmp)
  if (!ok.length) throw new Error(`Нет стабильных версий ${pkg}:${arch}` + (m[1] ? ` с major ${m[1]}` : ''))
  return ok[ok.length - 1]
}

const sha = (s) => String(s).replace(/^SHA-256:/i, '').toLowerCase()

/**
 * План скачивания: платформа и все инструменты из toolsDependencies для Windows x64.
 * indexes — { url → json }: инструменты чужого пакета (например arduino:dfu-util в индексе ESP32) берутся из индекса Arduino.
 */
export function planFiles(spec, version, indexes) {
  const main = indexes.get(spec.indexUrl)
  const pkg = main.packages.find((x) => x.name === spec.package)
  const pl = pkg.platforms.find((x) => x.architecture === spec.arch && x.version === version)
  const files = [{
    kind: 'platform', packager: spec.package, name: spec.arch, version, archiveFileName: pl.archiveFileName, url: pl.url,
    size: Number(pl.size), sha256: sha(pl.checksum), index: spec.indexUrl
  }]
  for (const d of pl.toolsDependencies ?? []) {
    let found = null
    for (const [url, idx] of indexes) {
      const pk = idx.packages.find((x) => x.name === d.packager)
      const t = pk?.tools.find((x) => x.name === d.name && x.version === d.version)
      if (t) { found = { t, url }; break }
    }
    if (!found) throw new Error(`Инструмент ${d.packager}:${d.name}@${d.version} не найден ни в одном индексе`)
    const sys = HOSTS.map((h) => found.t.systems.find((s) => s.host === h)).find(Boolean)
    if (!sys) throw new Error(`У инструмента ${d.packager}:${d.name}@${d.version} нет сборки для Windows x64 (${HOSTS.join(', ')})`)
    files.push({
      kind: 'tool', packager: d.packager, name: d.name, version: d.version, host: sys.host, archiveFileName: sys.archiveFileName, url: sys.url,
      size: Number(sys.size), sha256: sha(sys.checksum), index: found.url
    })
  }
  // Встроенные инструменты arduino-cli (ctags, дискавери, монитор порта): без них arduino-cli при первом запуске
  // пытается скачать их из интернета и сообщает об ошибке инициализации. Берём последнюю версию каждого.
  const arduino = indexes.get(ARDUINO_INDEX)
  const builtin = arduino.packages.find((x) => x.name === 'builtin')
  const latest = new Map()
  for (const t of builtin?.tools ?? []) if (!latest.has(t.name) || cmp(t.version, latest.get(t.name).version) > 0) latest.set(t.name, t)
  for (const t of latest.values()) {
    const sys = HOSTS.map((h) => t.systems.find((s) => s.host === h)).find(Boolean)
    if (!sys) throw new Error(`У встроенного инструмента ${t.name}@${t.version} нет сборки для Windows x64`)
    files.push({
      kind: 'tool', packager: 'builtin', name: t.name, version: t.version, host: sys.host, archiveFileName: sys.archiveFileName, url: sys.url,
      size: Number(sys.size), sha256: sha(sys.checksum), index: ARDUINO_INDEX
    })
  }
  for (const f of files) archiveName(f.archiveFileName)
  return files
}

// ---------- Скачивание ----------

const fmt = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' ГБ' : (n / 1e6).toFixed(1) + ' МБ')

async function hashFile(path) {
  return new Promise((res, rej) => {
    const h = createHash('sha256')
    createReadStream(path).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej)
  })
}

async function fetchRange(url, from, dest) {
  const r = await fetch(url, { headers: from ? { Range: `bytes=${from}-` } : {}, redirect: 'follow' })
  if (!r.ok && r.status !== 206) throw new Error(`HTTP ${r.status} для ${url}`)
  const append = from > 0 && r.status === 206
  const out = createWriteStream(dest, { flags: append ? 'a' : 'w' })
  let got = append ? from : 0
  const total = Number(r.headers.get('content-length') ?? 0) + (append ? from : 0)
  let last = 0
  for await (const chunk of r.body) {
    if (!out.write(chunk)) await new Promise((res) => out.once('drain', res))
    got += chunk.length
    if (Date.now() - last > 3000 && total > 20e6) { last = Date.now(); process.stdout.write(`\r    ${fmt(got)} из ${fmt(total)}   `) }
  }
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())))
  if (total > 20e6) process.stdout.write('\r' + ' '.repeat(40) + '\r')
}

/** Скачивает (докачивает) файл в кэш и проверяет размер и SHA-256. Возвращает путь. */
async function ensureCached(f) {
  mkdirSync(CACHE, { recursive: true })
  const dest = join(CACHE, archiveName(f.archiveFileName))
  const part = dest + '.part'
  const good = (size, hash) => size === f.size && hash === f.sha256
  if (existsSync(dest)) {
    if (statSync(dest).size === f.size && (await hashFile(dest)) === f.sha256) return { path: dest, downloaded: false }
    rmSync(dest)
  }
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      let have = existsSync(part) ? statSync(part).size : 0
      if (have > f.size) { rmSync(part); have = 0 }
      if (have < f.size) await fetchRange(f.url, have, part)
      const hash = await hashFile(part)
      if (good(statSync(part).size, hash)) { renameSync(part, dest); return { path: dest, downloaded: true } }
      rmSync(part)
      throw new Error(`Размер или SHA-256 не совпали с индексом (${f.archiveFileName})`)
    } catch (e) {
      console.log(`    попытка ${attempt}: ${e.message}${e.cause ? ' (' + (e.cause.code ?? e.cause.message) + ')' : ''}`)
      if (attempt === 8) throw e
      await new Promise((r) => setTimeout(r, Math.min(30000, attempt * 4000)))
    }
  }
}

async function cachedText(url, name) {
  const dest = join(CACHE, 'idx', name)
  mkdirSync(dirname(dest), { recursive: true })
  const r = await fetch(url, { redirect: 'follow' })
  if (!r.ok) throw new Error(`HTTP ${r.status} для ${url}`)
  const buf = Buffer.from(await r.arrayBuffer())
  const temp = dest + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, buf, { flag: 'wx' })
    renameSync(temp, dest)
  } finally {
    rmSync(temp, { force: true })
  }
  return { path: dest, buf }
}

/** Индекс: всегда свежая копия (маленький файл); при недоступности сети берётся копия из кэша. */
async function loadIndex(url) {
  if (url === ARDUINO_INDEX) return loadArduinoIndex()
  const name = url.split('/').pop()
  const dest = join(CACHE, 'idx', name)
  try {
    const { buf } = await cachedText(url, name)
    let sig = null
    try { sig = (await cachedText(url + '.sig', name + '.sig')).path } catch { /* подписи у большинства сторонних индексов нет */ }
    return { json: JSON.parse(buf.toString('utf8').replace(/^﻿/, '')), path: dest, sig, name }
  } catch (e) {
    if (!existsSync(dest)) throw e
    console.log(`  сеть недоступна, индекс ${name} берётся из кэша`)
    const sigPath = dest + '.sig'
    return { json: JSON.parse(readFileSync(dest, 'utf8').replace(/^﻿/, '')), path: dest, sig: existsSync(sigPath) ? sigPath : null, name }
  }
}

export function verifyLibraryIndex(compressed, signature, key) {
  verifyIndexSignature(gunzipSync(compressed, { maxOutputLength: 128 * 1024 * 1024 }), signature, key)
}

async function fetchIndexPair(indexUrl, timeout) {
  const name = basename(new URL(indexUrl).pathname)
  // Один официальный архив содержит индекс и его подпись из одного снимка.
  const response = await fetch(indexUrl.replace(/\.json$/, '.tar.bz2'), { signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw new Error(`HTTP ${response.status} для архива ${name}`)
  const folder = join(CACHE, 'idx')
  mkdirSync(folder, { recursive: true })
  const archive = join(folder, name + '.' + randomUUID() + '.tar.bz2')
  try {
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()), { flag: 'wx' })
    return [name, name + '.sig'].map((entry) => {
      const result = spawnSync(tarExe, ['-xOf', archive, entry], { maxBuffer: 128 * 1024 * 1024, windowsHide: true })
      if (result.error || result.status !== 0 || !result.stdout.length) {
        throw new Error(`Не удалось извлечь ${entry} из архива Arduino.`, { cause: result.error })
      }
      return result.stdout
    })
  } finally { rmSync(archive, { force: true }) }
}

let arduinoIndex
function loadArduinoIndex() {
  return arduinoIndex ??= (async () => {
    const name = 'package_index.json'
    const folder = join(CACHE, 'idx')
    const pairFile = join(folder, 'package-index-pair.json')
    const verified = (buf, sig) => {
      verifyIndexSignature(buf, sig)
      return { name, json: JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')), buf, sig }
    }
    try {
      const pair = verified(...await fetchIndexPair(ARDUINO_INDEX, 30_000))
      const temp = pairFile + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(temp, JSON.stringify([pair.buf.toString('base64'), pair.sig.toString('base64')]), { flag: 'wx' })
        renameSync(temp, pairFile)
      } finally { rmSync(temp, { force: true }) }
      return pair
    } catch (error) {
      try {
        const pair = existsSync(pairFile) ? JSON.parse(readFileSync(pairFile, 'utf8')).map((item) => Buffer.from(item, 'base64'))
          : ['', '.sig'].map((ext) => readFileSync(join(folder, name + ext)))
        if (pair.length !== 2) throw new Error('Кэш индекса ядер повреждён.')
        const result = verified(...pair)
        console.log('  Используется проверенная пара индекса ядер из кэша.')
        return result
      } catch { throw error }
    }
  })()
}

let libraryPair
export async function loadLibraryIndex() {
  if (libraryPair) return libraryPair
  const path = join(CACHE, 'idx', 'library-index-pair.json')
  try {
    const [index, sig] = await fetchIndexPair(LIBRARY_INDEX, 60_000)
    verifyIndexSignature(index, sig)
    const gz = gzipSync(index)
    const temp = path + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify([gz.toString('base64'), sig.toString('base64')]), { flag: 'wx' })
      renameSync(temp, path)
    } finally { rmSync(temp, { force: true }) }
    libraryPair = [gz, sig]
  } catch (e) {
    try {
      const pair = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).map((item) => Buffer.from(item, 'base64'))
        : ['.gz', '.sig'].map((extension) => readFileSync(join(dirname(path), 'library_index.json' + extension)))
      if (pair.length !== 2) throw new Error('Кэш индекса библиотек повреждён.')
      verifyLibraryIndex(pair[0], pair[1])
      libraryPair = pair
      console.log('  Используется проверенная пара индекса библиотек из кэша.')
    } catch { throw e }
  }
  return libraryPair
}

// ---------- Сборка пакета ----------

function put(src, dst) {
  mkdirSync(dirname(dst), { recursive: true })
  if (existsSync(dst)) rmSync(dst)
  try { linkSync(src, dst) } catch { copyFileSync(src, dst) }
}

async function build(spec, opts) {
  console.log(`\n=== ${spec.title} (${spec.id}) ===`)
  const indexes = new Map()
  const loaded = new Map()
  for (const url of new Set([spec.indexUrl, ARDUINO_INDEX])) {
    const li = await loadIndex(url)
    indexes.set(url, li.json)
    loaded.set(url, li)
  }
  const version = pickVersion(indexes.get(spec.indexUrl), spec.package, spec.arch, spec.version)
  const files = planFiles(spec, version, indexes)
  const total = files.reduce((s, f) => s + f.size, 0)
  console.log(`  версия ${version}, файлов ${files.length}, ${fmt(total)}`)

  const [lib, libSig] = await loadLibraryIndex()
  const target = spec.bundle ? join(BUNDLE, spec.id) : join(RELEASE, `AVR-IDE-core-${spec.id}-${version}`)
  const outputRoot = spec.bundle ? BUNDLE : RELEASE
  if (dirname(resolve(target)) !== outputRoot) throw new Error('Папка пакета находится вне каталога сборки')
  mkdirSync(outputRoot, { recursive: true })
  if (realpathSync(outputRoot) !== join(realpathSync(ROOT), ...(spec.bundle ? ['build', 'cores-bundle'] : ['release'])) ||
      lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('Папка сборки перенаправлена')
  }
  const stage = mkdtempSync(join(outputRoot, '.avride-pack-'))
  const folder = join(stage, basename(target))
  let keepStage = false
  try {
    mkdirSync(join(folder, 'packages'), { recursive: true })
    mkdirSync(join(folder, 'index'), { recursive: true })

    let i = 0
    for (const f of files) {
      i++
      const t0 = Date.now()
      const r = await ensureCached(f)
      console.log(`  [${i}/${files.length}] ${f.archiveFileName}  ${fmt(f.size)}  ${r.downloaded ? 'скачано за ' + Math.round((Date.now() - t0) / 1000) + ' с' : 'из кэша'}`)
      put(r.path, join(folder, 'packages', f.archiveFileName))
    }

    // Индексы кладём целиком: подпись официального индекса Arduino привязана к содержимому, а в индексе
    // остаётся полный список версий, поэтому «Обновить» и установка других версий работают как обычно.
    const need = new Set(files.map((f) => f.index))
    need.add(ARDUINO_INDEX) // arduino-cli всегда читает свой основной индекс
    const idxList = []
    for (const url of need) {
      const li = loaded.get(url)
      if (url === ARDUINO_INDEX) {
        const store = (file, bytes) => {
          writeFileSync(join(folder, file), bytes)
          return { file, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
        }
        idxList.push({ url, ...store(`index/${li.name}`, li.buf), sig: store(`index/${li.name}.sig`, li.sig) })
        continue
      }
      put(li.path, join(folder, 'index', li.name))
      const e = { url, file: `index/${li.name}`, size: statSync(li.path).size, sha256: await hashFile(li.path) }
      if (li.sig) { put(li.sig, join(folder, 'index', li.name + '.sig')); e.sig = { file: `index/${li.name}.sig`, size: statSync(li.sig).size, sha256: await hashFile(li.sig) } }
      idxList.push(e)
    }

    // Индекс библиотек: arduino-cli при первом запуске скачивает его (gz ≈ 5 МБ; распакованный ≈ 60 МБ — распаковывает IDE при установке)
    writeFileSync(join(folder, 'index', 'library_index.json.gz'), lib)
    writeFileSync(join(folder, 'index', 'library_index.json.sig'), libSig)
    const libraryIndex = {
      file: 'index/library_index.json.gz', size: lib.length, sha256: createHash('sha256').update(lib).digest('hex'),
      sig: { file: 'index/library_index.json.sig', size: libSig.length, sha256: createHash('sha256').update(libSig).digest('hex') }
    }

    const manifest = {
      format: 1,
      id: spec.id,
      title: spec.title,
      package: spec.package,
      arch: spec.arch,
      coreId: `${spec.package}:${spec.arch}`,
      version,
      host: 'windows-x64',
      createdAt: new Date().toISOString(),
      indexUrl: spec.indexUrl,
      indexes: idxList,
      libraryIndex,
      archivesBytes: total,
      unpackFactor: spec.unpack,
      diskNeedBytes: total * (1 + spec.unpack),
      files: files.map((f) => ({
        path: `packages/${f.archiveFileName}`, size: f.size, sha256: f.sha256, kind: f.kind, packager: f.packager, name: f.name,
        version: f.version, host: f.host ?? null, index: f.index
      }))
    }
    await verifyPack(folder, manifest, spec)
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2))
    const zip = !spec.bundle && !opts.noZip ? zipFolder(folder) : null
    const results = [[folder, target], ...(zip ? [[zip, target + '.zip']] : [])]
    const backups = []
    const published = []
    try {
      for (const [source, destination] of results) {
        const previous = lstatSync(destination, { throwIfNoEntry: false })
        if (previous?.isSymbolicLink()) throw new Error('Путь готового комплекта перенаправлен: ' + destination)
        if (previous) {
          const backup = source + '.previous'
          renameSync(destination, backup)
          backups.push([destination, backup])
        }
        renameSync(source, destination)
        published.push([source, destination])
      }
    } catch (error) {
      try {
        for (const [source, destination] of published.reverse()) renameSync(destination, source)
        for (const [destination, backup] of backups.reverse()) renameSync(backup, destination)
      } catch (rollback) {
        keepStage = true
        throw new Error('Не удалось вернуть готовый комплект. Копия сохранена в ' + stage, { cause: rollback })
      }
      throw error
    }
    console.log('  готово: ' + target)
    return { spec, version, folder: target, total, zip: zip ? target + '.zip' : null }
  } finally {
    if (!keepStage && dirname(resolve(stage)) === outputRoot) rmSync(stage, { recursive: true, force: true })
  }
}

export async function verifyPack(folder, manifest, spec) {
  parseManifest(JSON.stringify(manifest))
  if (manifest.id !== spec.id || manifest.package !== spec.package || manifest.arch !== spec.arch ||
      manifest.coreId !== `${spec.package}:${spec.arch}` || manifest.indexUrl !== spec.indexUrl || manifest.host !== 'windows-x64') {
    throw new Error(`Комплект в ${folder} не соответствует ${spec.id}.`)
  }
  const official = manifest.indexes.find((index) => index.url === ARDUINO_INDEX)
  if (new Set(manifest.indexes.map((index) => index.url)).size !== manifest.indexes.length) throw new Error('Индексы в комплекте повторяются.')
  if (!official?.sig || official.file !== 'index/package_index.json' || official.sig.file !== 'index/package_index.json.sig') {
    throw new Error('В комплекте нет подписанного индекса ядер Arduino.')
  }
  const items = [
    ...manifest.files,
    ...manifest.indexes.flatMap((ix) => [ix, ix.sig].filter(Boolean)),
    ...[manifest.libraryIndex, manifest.libraryIndex?.sig].filter(Boolean)
  ]
  for (const item of items) {
    const name = item.path ?? item.file
    const path = join(folder, name)
    if (statSync(path).size !== item.size || await hashFile(path) !== item.sha256) {
      throw new Error(`Комплект повреждён: ${name} в ${folder}. Соберите его заново.`)
    }
  }
  verifyIndexSignature(readFileSync(join(folder, official.file)), readFileSync(join(folder, official.sig.file)))
  if (manifest.libraryIndex?.file !== 'index/library_index.json.gz' || manifest.libraryIndex.sig?.file !== 'index/library_index.json.sig') {
    throw new Error('В комплекте нет подписанного индекса библиотек Arduino.')
  }
  verifyLibraryIndex(readFileSync(join(folder, manifest.libraryIndex.file)), readFileSync(join(folder, manifest.libraryIndex.sig.file)))
  const indexes = new Map(manifest.indexes.map((item) => [item.url, JSON.parse(readFileSync(join(folder, item.file), 'utf8'))]))
  const index = indexes.get(spec.indexUrl)
  if (!index) throw new Error(`Нет индекса для комплекта ${spec.id}.`)
  const version = pickVersion(index, spec.package, spec.arch, spec.version)
  const expected = planFiles(spec, version, indexes)
  const files = new Map(manifest.files.map((file) => [file.path, file]))
  if (manifest.version !== version || manifest.files.length !== expected.length || expected.some((file) => {
    const got = files.get(`packages/${file.archiveFileName}`)
    return !got || got.kind !== file.kind || got.packager !== file.packager || got.name !== file.name ||
      got.version !== file.version || got.host !== (file.host ?? null) || got.index !== file.index ||
      got.size !== file.size || got.sha256 !== file.sha256
  })) throw new Error(`Версия или состав пакета ${spec.id} не совпадает с индексами.`)
  const ctags = expected.find((file) => file.kind === 'tool' && file.packager === 'builtin' && file.name === 'ctags')
  if (ctags?.version !== '5.8-arduino12') throw new Error('Подготовьте исходники версии ctags из комплекта и обновите уведомление выпуска.')
  if (spec.id === 'esp32' && expected.find((file) => file.kind === 'tool' && file.name === 'dfu-util')?.version !== '0.11.0-arduino5') {
    throw new Error('Версия dfu-util изменилась. Проверьте исходники и лицензию этой сборки перед выпуском.')
  }
}

function zipFolder(folder) {
  const zip = folder + '.zip'
  console.log(`  архив ${zip} (bsdtar, без сжатия: архивы уже сжаты)…`)
  const r = spawnSync(tarExe, ['-a', '-c', '-f', zip, '--options', 'zip:compression=store', '-C', dirname(folder), folder.split(/[\\/]/).pop()], { stdio: 'inherit' })
  if (r.error || r.status !== 0) throw new Error('Не удалось создать ZIP комплекта.', { cause: r.error })
  const check = spawnSync(tarExe, ['-xOf', zip, basename(folder) + '/manifest.json'], { encoding: 'utf8' })
  if (check.error || check.status !== 0 || check.stdout !== readFileSync(join(folder, 'manifest.json'), 'utf8')) {
    throw new Error('Не удалось проверить ZIP комплекта.', { cause: check.error })
  }
  console.log(`  .zip: ${fmt(statSync(zip).size)}`)
  return zip
}

// ---------- Запуск ----------

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const names = (args.find((a) => !a.startsWith('--')) ?? 'all').split(',')
  const chosen = names.includes('all') ? SPECS : SPECS.filter((s) => names.includes(s.id))
  if (!chosen.length) { console.error('Неизвестный пакет. Доступны: ' + SPECS.map((s) => s.id).join(', ')); process.exit(2) }
  const done = []
  for (const s of chosen) {
    const r = await build(s, { noZip: args.includes('--no-zip') })
    done.push(r)
  }
  console.log('\nИтого:')
  for (const d of done) console.log(`  ${d.spec.id} ${d.version}: ${fmt(d.total)} -> ${d.folder}${d.zip ? ' (+ ' + d.zip + ')' : ''}`)
}
