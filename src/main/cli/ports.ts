import type { CliResult, PortInfo } from './types'

export const addressKey = (address: string): string => /^com\d+$/i.test(address) ? address.toUpperCase() : address
type Scan = () => Promise<CliResult<PortInfo[]>>

/** Ручной запрос и проверка перед прошивкой используют тот же опрос, что и таймер. */
export function createPortDiscovery(localScan: Scan, networkScan: Scan) {
  const inFlight = new Map<boolean, ReturnType<Scan>>()
  return (network: boolean): ReturnType<Scan> => {
    const pending = inFlight.get(network)
    if (pending) return pending
    const next = (async (): ReturnType<Scan> => {
      const [local, detected] = await Promise.all([localScan(), network ? networkScan() : null])
      if (!local.ok && !detected?.ok) return detected ?? local
      const ports = new Map<string, PortInfo>()
      if (local.ok) for (const port of local.data) ports.set(addressKey(port.address), {
        ...port, boards: [], identification: network ? 'unavailable' : 'not-requested'
      })
      if (detected?.ok) for (const port of detected.data) {
        const key = addressKey(port.address)
        const aliases = ports.get(key)?.aliases
        ports.set(key, { ...(aliases?.length ? { aliases } : {}), ...port, identification: 'fresh' })
      }
      return { ok: true, data: [...ports.values()] }
    })().finally(() => inFlight.delete(network))
    inFlight.set(network, next)
    return next
  }
}
