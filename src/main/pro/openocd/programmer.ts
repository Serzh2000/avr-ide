// ProgrammerProvider на OpenOCD (ST-Link V2 / V2-1 / V3, J-Link, CMSIS-DAP; SWD). Прошивка выполняется ТОЛЬКО по явной команде пользователя (кнопка «Прошить»).
import { createServer } from 'net'
import { existsSync } from 'fs'
import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { checkedPath } from '../../files/safe-file'
import { listChips } from '../../../shared/pro/chipdb'
import { isUnnumberedStLinkV2, PROGRAMMERS } from '../../../shared/pro/programmers'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import type { FlashOptions, GdbServerHandle, Probe, ProgrammerProvider, ProjectContext, RunOptions } from '../interfaces'
import { CHIP_MATCH, ERASE_COMPLETE, chipIdentityFor, eraseArgs, gdbServerArgs, pickTarget, programArgs, projectProgrammer } from './args'
import type { OpenOcdBase } from './args'
import { ERR, FlashFailure, explainOpenOcdLog, noDriverError, noProbeError, phaseOf, summarizeFlash } from './logParse'
import type { FlashError, FlashSummary } from './logParse'
import { listUsbProbes, selectProbe } from './probes'
import type { ProgrammerKind } from '../../../shared/pro/programmers'
import { lineReader, runTool, scriptsDirFor, spawnTool } from './runner'

export type OpenocdLocator = () => string | null

export function wrongChipError(log: string, ctx: ProjectContext): FlashError {
  const found = /^AVRIDE_CHIP_FOUND ([0-9a-f]{3}) (\d+)\s*$/im.exec(log)
  if (!found) return ERR.wrongTarget
  const [, id, bytesInKB] = found
  const flashKB = Number(bytesInKB)
  const candidates = listChips().filter((c) => c.dieId.toLowerCase() === 'die' + id.toLowerCase() && c.flashKB === flashKB)
  const lines = new Set(candidates.map((c) => c.line))
  const line = lines.size === 1 ? candidates[0].line : undefined
  const actual = `${line ? line + ', ' : ''}${flashKB} КБ Flash, DEV_ID 0x${id}`
  const expected = `${ctx.project.target.chip}, ${ctx.project.target.memory.flash.size / 1024} КБ Flash в проекте`
  const suggestedChip = candidates.length === 1 && candidates[0].name !== ctx.project.target.chip ? candidates[0].name : undefined
  const suggestedQuery = candidates.length > 1 && line ? `${line} ${flashKB}` : undefined
  return {
    ...ERR.wrongTarget,
    title: 'Настройки проекта не подходят подключённому МК',
    hint: `Обнаружен ${actual}. Выбрано: ${expected}. ` + (candidates.length
      ? `Модели в каталоге с таким ID и объёмом Flash: ${candidates.map((c) => c.name).join(', ')}. Выберите модель по маркировке на корпусе и пересоберите проект.`
      : 'Сверьте маркировку на корпусе и карту памяти проекта перед сборкой.'),
    suggestedChip, suggestedQuery
  }
}

export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer()
    s.once('error', rej)
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)) })
  })
}

export class OpenOcdProgrammer implements ProgrammerProvider {
  readonly id = 'openocd'
  readonly implemented = true
  /** Итог последней успешной прошивки (для интерфейса) */
  lastSummary: FlashSummary | null = null

  private readonly locate: OpenocdLocator
  private readonly probes: () => Promise<Probe[]>

  constructor(locate: OpenocdLocator, probes: () => Promise<Probe[]> = listUsbProbes) {
    this.locate = locate
    this.probes = probes
  }

  listProbes(): Promise<Probe[]> { return this.probes() }

  /** Журнал OpenOCD → понятная ошибка для типа программатора. J-Link, видимый в системе, но «не найденный» OpenOCD, почти всегда означает не тот драйвер. */
  explain(log: string, kind: ProgrammerKind, probe: Probe | null): FlashError {
    const e = explainOpenOcdLog(log, kind)
    if (e.kind === 'no-probe' && probe && kind !== 'stlink' && probe.driver !== 'ok') return noDriverError(kind)
    return e
  }

  /** Всё, что нужно для запуска OpenOCD: программа, тип и серийный номер программатора, цель, скрипты. Бросает FlashFailure с понятным объяснением. */
  async prepare(ctx: ProjectContext, probe: Probe | null, o: { speedKhz?: number; resetMode?: 'normal' | 'under-reset' }): Promise<{ exe: string; base: OpenOcdBase; kind: ProgrammerKind; probe: Probe }> {
    const exe = this.locate()
    if (!exe) throw new FlashFailure(ERR.noOpenocd)
    const target = pickTarget(ctx.project)
    if (!target) throw new FlashFailure({ ...ERR.noScripts, title: 'Для этого чипа не известна цель OpenOCD', hint: 'Укажите «programmer.openocdTarget» в avride.project.json, например target/stm32f1x.cfg.' })
    const all = await this.probes()
    const want = projectProgrammer(ctx.project)
    const candidates = all.filter((item) => item.kind === want)
    const p = !probe || probe.kind === want ? selectProbe(all, want, probe?.id) : null
    if (!p || (probe && p.serial !== probe.serial)) throw new FlashFailure(noProbeError(want))
    if ((!p.serial && candidates.length !== 1) || (!probe && candidates.length !== 1) ||
        (p.serial && candidates.filter((item) => item.serial === p.serial).length !== 1)) {
      throw new FlashFailure({ ...ERR.unknown, title: 'Подключено несколько программаторов одного типа', hint: 'Отключите остальные программаторы или выберите устройство с уникальным серийным номером.' })
    }
    const kind = p.kind
    if (p.driver === 'missing') throw new FlashFailure(noDriverError(kind))
    try {
      const dir = scriptsDirFor(exe)
      if (!dir) throw new Error('Нет папки scripts.')
      const scripts = await realpath(dir)
      const targetPath = await checkedPath(scripts, join(scripts, target))
      const hlaConfig = join(scripts, 'interface/stlink-hla.cfg')
      // Новые сборки OpenOCD перенесли драйвер HLA в отдельный скрипт.
      const interfacePath = kind === 'stlink' && existsSync(hlaConfig) ? hlaConfig : join(scripts, PROGRAMMERS[kind].interfaceFile)
      const interfaceFile = await checkedPath(scripts, interfacePath)
      if (targetPath !== join(scripts, target) || interfaceFile !== interfacePath ||
          !(await stat(targetPath)).isFile() || !(await stat(interfaceFile)).isFile()) throw new Error('Нет штатных файлов OpenOCD.')
      return { exe, kind, probe: p, base: { programmer: kind, scripts, target: targetPath, interfaceFile, serial: p.serial, speedKhz: o.speedKhz, resetMode: o.resetMode } }
    } catch {
      throw new FlashFailure({ ...ERR.noScripts, title: 'У OpenOCD нет нужных файлов настроек', hint: 'Переустановите OpenOCD или проверьте цель проекта.' })
    }
  }

  async flash(ctx: ProjectContext, probe: Probe | null, opts: FlashOptions & RunOptions): Promise<void> {
    if (!existsSync(opts.file)) throw new FlashFailure({ ...ERR.unknown, title: 'Нет файла прошивки', hint: 'Сначала соберите проект (кнопка «Собрать»).' })
    const { exe, base, kind, probe: pr } = await this.prepare(ctx, probe, opts)
    const stlinkV2Only = isUnnumberedStLinkV2(pr)
    if (!pr.serial && !stlinkV2Only) throw new FlashFailure({ ...ERR.unknown, title: 'У программатора нет серийного номера',
      hint: 'Для этого типа программатора нужен уникальный серийный номер.' })
    const chipIdentity = chipIdentityFor(ctx.project)
    const address = opts.address ?? ctx.project.target.memory.flash.origin
    const args = programArgs({ ...base, stlinkV2Only, chipIdentity, file: opts.file, address, verify: opts.verify, reset: opts.reset })
    opts.onLog?.(`> openocd ${args.join(' ')}`)
    opts.onPhase?.('connect', 'Подключение к плате', 0.05)
    const r = await runTool(exe, args, {
      signal: opts.signal, timeoutMs: 120000,
      onLine: (l) => { opts.onLog?.(l); const ph = phaseOf(l); if (ph) opts.onPhase?.(ph.phase, ph.label, ph.fraction) }
    })
    if (r.cancelled) throw new FlashFailure(ERR.cancelled)
    if (r.timedOut) throw new FlashFailure(ERR.timeout)
    if (r.log.includes('AVRIDE_WRONG_CHIP')) throw new FlashFailure(wrongChipError(r.log, ctx))
    if (r.code !== 0) throw new FlashFailure(this.explain(r.log, kind, pr))
    if (!r.log.split(/\r?\n/).some((line) => line.trim() === CHIP_MATCH)) throw new FlashFailure({ ...ERR.unknown, title: 'Контроллер не подтверждён', hint: 'Проверьте модель платы и журнал OpenOCD.' })
    this.lastSummary = summarizeFlash(r.log)
    opts.onPhase?.('done', 'Готово', 1)
  }

  async erase(ctx: ProjectContext, probe: Probe | null, opts: { mass?: boolean; speedKhz?: number; resetMode?: FlashOptions['resetMode'] } & RunOptions): Promise<void> {
    if (!opts.mass) throw new FlashFailure({ ...ERR.unknown, title: 'Постраничное стирание выполняется при прошивке', hint: 'Отдельно можно стереть только всю память целиком.' })
    const { exe, base, kind, probe: pr } = await this.prepare(ctx, probe, opts)
    if (!pr.serial) throw new FlashFailure({ ...ERR.unknown, title: 'У программатора нет серийного номера',
      hint: 'Для стирания подключите программатор с уникальным серийным номером.' })
    const args = eraseArgs(base, chipIdentityFor(ctx.project))
    opts.onLog?.(`> openocd ${args.join(' ')}`)
    const r = await runTool(exe, args, { signal: opts.signal, timeoutMs: 120000, onLine: (l) => opts.onLog?.(l) })
    if (r.cancelled) throw new FlashFailure(ERR.cancelled)
    if (r.timedOut) throw new FlashFailure(ERR.timeout)
    if (r.log.includes('AVRIDE_WRONG_CHIP')) throw new FlashFailure(wrongChipError(r.log, ctx))
    if (r.code !== 0) throw new FlashFailure(this.explain(r.log, kind, pr))
    if (!r.log.split(/\r?\n/).some((line) => line.trim() === CHIP_MATCH)) throw new FlashFailure({ ...ERR.unknown, title: 'Контроллер не подтверждён', hint: 'Проверьте модель платы и журнал OpenOCD.' })
    if (!r.log.split(/\r?\n/).some((line) => line.trim() === ERASE_COMPLETE)) {
      throw new FlashFailure({ ...ERR.unknown, title: 'Стирание Flash не подтверждено', hint: 'Проверьте журнал OpenOCD.' })
    }
  }

  async startGdbServer(ctx: ProjectContext, probe: Probe | null, opts: RunOptions & { speedKhz?: number; resetMode?: 'normal' | 'under-reset' } = {}): Promise<GdbServerHandle> {
    const { exe, base, kind, probe: pr } = await this.prepare(ctx, probe, opts)
    const port = await freePort()
    if (opts.signal?.aborted) throw new FlashFailure(ERR.cancelled)
    const args = gdbServerArgs(base, port)
    opts.onLog?.(`> openocd ${args.join(' ')}`)
    const child: ChildProcessWithoutNullStreams = spawnTool(exe, args)
    let log = ''
    return new Promise<GdbServerHandle>((resolve, reject) => {
      let settled = false
      let stopping: Promise<void> | undefined
      const stop = (): Promise<void> => stopping ??= new Promise((resolve) => {
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) { resolve(); return }
        const kill = setTimeout(() => child.kill('SIGKILL'), 3000)
        child.once('exit', () => { clearTimeout(kill); resolve() })
        child.kill()
      })
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        void stop().then(() => reject(error))
      }
      const onAbort = (): void => {
        if (settled) void stop()
        else fail(new FlashFailure(ERR.cancelled))
      }
      const rd = lineReader((l) => {
        log += l + '\n'
        opts.onLog?.(l)
        if (!settled && /Listening on port \d+ for gdb connections/i.test(l)) {
          settled = true
          clearTimeout(timer)
          resolve({ port, stop })
        }
      })
      child.stdout.on('data', (d) => rd.push(d))
      child.stderr.on('data', (d) => rd.push(d))
      child.on('error', fail)
      child.on('close', () => {
        rd.flush()
        fail(new FlashFailure(this.explain(log, kind, pr)))
      })
      const timer = setTimeout(() => fail(new FlashFailure(ERR.timeout)), 20000)
      opts.signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}
