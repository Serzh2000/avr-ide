// Чтение и аккуратная правка sketch.yaml (формат arduino-cli: default_fqbn, default_port).
// Чистые функции без Electron и файловой системы — тестируются напрямую.

import { isAbsolute, resolve } from 'node:path'
import { isAlias, isMap, isSeq, parseDocument, stringify, visit } from 'yaml'
import { isFqbn } from '../cli/fqbn'

export const SKETCH_YAML = 'sketch.yaml'

const PORT_RE = /^[A-Za-z0-9_./:+\\-]{1,192}$/

export { isFqbn }
export const isPortName = (s: unknown): s is string => typeof s === 'string' && PORT_RE.test(s)

export interface SketchConfig {
  fqbn: string | null
  port: string | null
}

function parse(text: string): ReturnType<typeof parseDocument> {
  const doc = parseDocument(text, { schema: 'failsafe', strict: true })
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) throw new Error('Не удалось разобрать sketch.yaml.')
  return doc
}

type YamlMap = Record<string, unknown>
const valueAt = (map: unknown, key: string): unknown =>
  map && typeof map === 'object' && Object.hasOwn(map, key) ? (map as YamlMap)[key] : undefined
const profileName = (map: unknown): string | undefined => {
  const name = valueAt(map, 'default_profile')
  return typeof name === 'string' && name.length ? name : undefined
}
function readConfig(text: string) {
  const map: unknown = parse(text).toJS({ maxAliasCount: 50 })
  const name = profileName(map)
  const profile = name ? valueAt(valueAt(map, 'profiles'), name) : undefined
  return { name, topFqbn: valueAt(map, 'default_fqbn'), topPort: valueAt(map, 'default_port'),
    profileFqbn: valueAt(profile, 'fqbn'), profilePort: valueAt(profile, 'port') }
}

export function parseSketchYaml(text: string): SketchConfig {
  const cfg = readConfig(text)
  const fqbn = cfg.profileFqbn || cfg.topFqbn
  const port = cfg.profilePort || cfg.topPort
  return { fqbn: isFqbn(fqbn) ? fqbn : null, port: isPortName(port) ? port : null }
}

/** Проверяем оба источника порта, который CLI может выбрать сам. */
export function hasUploadDefaults(text: string): boolean {
  const cfg = readConfig(text)
  return [cfg.topPort, cfg.profilePort].some((port) => typeof port === 'string' && port.trim() !== '')
}

/** При активном профиле плата меняется в нём. Остальные настройки профиля сохраняются. */
export function updateSketchYaml(text: string, patch: { fqbn?: string | null; port?: string | null }): string {
  if (patch.fqbn != null && !isFqbn(patch.fqbn)) throw new Error('Недопустимый идентификатор платы.')
  if (patch.port != null && !isPortName(patch.port)) throw new Error('Недопустимое имя порта.')
  const doc = parse(text)
  const resolved: unknown = doc.toJS({ maxAliasCount: 50 })
  const profile = profileName(resolved)
  if (profile && (patch.fqbn !== undefined || patch.port !== undefined)) {
    const key = ['profiles', profile]
    const node = doc.getIn(key, true)
    const value = valueAt(valueAt(resolved, 'profiles'), profile)
    if (isAlias(node) && isMap(node.resolve(doc))) doc.setIn(key, doc.createNode(value))
    else if (!isMap(node)) throw new Error('В sketch.yaml не найден профиль по умолчанию.')
    else if (node.anchor) {
      // Отвязанные профили сохраняют прежние значения.
      visit(doc, { Alias: (_key, alias) => alias.resolve(doc) === node ? doc.createNode(value) : undefined })
    }
  }
  const apply = (key: string[], value: string | null | undefined): void => {
    if (value === null) doc.deleteIn(key)
    else if (value !== undefined) doc.setIn(key, value)
  }
  apply(profile ? ['profiles', profile, 'fqbn'] : ['default_fqbn'], patch.fqbn)
  apply(profile ? ['profiles', profile, 'port'] : ['default_port'], patch.port)
  const body = doc.contents || doc.comment ? doc.toString() : ''
  const result = (text.startsWith('\uFEFF') ? '\uFEFF' : '') + (text.includes('\r\n') ? body.replace(/\n/g, '\r\n') : body)
  parse(result)
  return result
}

/** Содержимое нового sketch.yaml. */
export function buildSketchYaml(fqbn: string, port?: string | null): string {
  return updateSketchYaml('', { fqbn, port: port ?? undefined })
}

export function sketchBuildConfig(text: string): { profile?: string; fqbn: string | null; hasPort: boolean } {
  const cfg = readConfig(text)
  const fqbn = cfg.name ? cfg.profileFqbn : cfg.topFqbn
  return { profile: cfg.name, fqbn: isFqbn(fqbn) ? fqbn : null,
    hasPort: [cfg.topPort, cfg.profilePort].some((port) => typeof port === 'string' && port.trim() !== '') }
}

/** В копии скетча относительные библиотеки должны остаться теми же. */
export function snapshotYaml(text: string, root: string): string {
  const doc = parse(text)
  const map = doc.toJS({ maxAliasCount: 50 }) as YamlMap
  const name = profileName(map)
  const profiles = valueAt(map, 'profiles') as YamlMap | undefined
  const profile = name && valueAt(profiles, name) as YamlMap | undefined
  const libraries = valueAt(profile, 'libraries')
  if (!name || !profiles || !profile || !Array.isArray(libraries)) return text
  const key = ['profiles', name, 'libraries']
  const entries = doc.getIn(key, true)
  const paths = libraries.map((lib) => {
    const path = valueAt(lib, 'dir')
    return typeof path === 'string' && path && !isAbsolute(path) ? resolve(root, path) : null
  })
  if (!paths.some(Boolean)) return text
  if (isSeq(entries) && paths.every((path, i) => !path || isMap(entries.items[i]))) {
    paths.forEach((path, i) => { if (path) doc.setIn([...key, i, 'dir'], path) })
    return doc.toString()
  }
  // Материализуем активный профиль, чтобы правка не затронула источник якоря.
  return stringify({ ...map, profiles: { ...profiles, [name]: {
    ...profile, libraries: libraries.map((lib, i) => paths[i] ? { ...lib, dir: paths[i] } : lib)
  } } }, { schema: 'failsafe' })
}
