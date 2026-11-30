import { isAbsolute } from 'node:path'
import { capture } from './process'

interface ArduinoDirectories { user?: string; data?: string }
let lookup: { bin: string; at: number; result: Promise<ArduinoDirectories> } | undefined

export async function readDirectories(bin: string, run = capture, env = process.env): Promise<ArduinoDirectories> {
  const absolute = (path: unknown): string | undefined => typeof path === 'string' && isAbsolute(path) ? path : undefined
  let user = absolute(env['ARDUINO_DIRECTORIES_USER'])
  let data = absolute(env['ARDUINO_DIRECTORIES_DATA'])
  if (user && data) return { user, data }
  const r = await run(bin, ['config', 'dump', '--format', 'json'], undefined, 8000)
  if (r.code === 0) {
    try {
      const config = JSON.parse(r.stdout) as { directories?: ArduinoDirectories; config?: { directories?: ArduinoDirectories } }
      user ??= absolute(config.config?.directories?.user) ?? absolute(config.directories?.user)
      data ??= absolute(config.config?.directories?.data) ?? absolute(config.directories?.data)
    } catch { /* Старый CLI может вернуть результат в другом формате. */ }
  }
  const get = async (key: string): Promise<string | undefined> => {
    const result = await run(bin, ['config', 'get', key], undefined, 8000)
    return result.code === 0 ? absolute(result.stdout.trim().split(/\r?\n/)[0]?.trim()) : undefined
  }
  const [userDir, dataDir] = await Promise.all([user ?? get('directories.user'), data ?? get('directories.data')])
  return { user: userDir, data: dataDir }
}

/** Проверка зависимостей и сборка используют одни каталоги Arduino CLI. */
export function arduinoDirectories(bin: string, fresh = false): Promise<ArduinoDirectories> {
  if (fresh || !lookup || lookup.bin !== bin || Date.now() - lookup.at > 5 * 60_000) {
    const next = { bin, at: Date.now(), result: readDirectories(bin) }
    lookup = next
    void next.result.then((dirs) => { if (lookup === next && (!dirs.user || !dirs.data)) lookup = undefined })
  }
  return lookup.result
}
