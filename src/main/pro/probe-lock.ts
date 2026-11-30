export type ProbeOperation = 'flash' | 'erase' | 'debug' | 'swo'

interface Reservation {
  kind: ProbeOperation
  controller: AbortController
  release(): void
}

export class ProbeLock {
  current: Reservation | null = null

  acquire(kind: ProbeOperation): Reservation | null {
    if (this.current) return null
    const reservation = {
      kind,
      controller: new AbortController(),
      release: (): void => { if (this.current === reservation) this.current = null }
    }
    this.current = reservation
    return reservation
  }
}
