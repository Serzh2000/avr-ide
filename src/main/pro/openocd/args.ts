// Формирование командной строки OpenOCD для ST-Link. Только проверенные команды (OpenOCD User's Guide, openocd.org/doc):
//   -f / -s / -c, `transport select hla_swd`, `adapter serial`, `adapter speed`, `reset_config`, `gdb_port`, `tcl_port`, `telnet_port`,
//   `program <file> [address] [verify] [reset] [exit]`, `flash erase_sector <bank> <first> <last>`, `init`, `reset halt`.
// Чистые функции без Electron — покрыты юнит-тестами.
import { getChip, listChips } from '../../../shared/pro/chipdb'
import type { ProProject } from '../project/types'
import { DEFAULT_PROGRAMMER, PROGRAMMERS, normalizeProgrammerKind } from '../../../shared/pro/programmers'
import type { ProgrammerKind } from '../../../shared/pro/programmers'

export type ResetMode = 'normal' | 'under-reset'

export interface OpenOcdBase {
  /** Проверенный каталог скриптов OpenOCD (-s) */
  scripts?: string
  /** Целевой файл, например «target/stm32f1x.cfg» */
  target: string
  /** Тип программатора (по умолчанию ST-Link) */
  interfaceFile?: string
  programmer?: ProgrammerKind
  /** Серийный номер программатора (если подключено несколько) */
  serial?: string
  /** Ограничить поиск VID/PID ST-Link V2 при записи через единственный адаптер без номера. */
  stlinkV2Only?: boolean
  /** Скорость SWD, кГц */
  speedKhz?: number
  resetMode?: ResetMode
}

export const DEFAULT_SPEED_KHZ = 1800

/** Строка для Tcl в фигурных скобках: пути с пробелами работают, обратные косые заменяются, скобки запрещены. */
export function tclPath(p: string): string {
  if (/[{}\r\n]/.test(p)) throw new Error('Путь к файлу содержит недопустимые символы ({ } или перевод строки): ' + p)
  return '{' + p.replace(/\\/g, '/') + '}'
}

const knownTargets = new Set(listChips().map((chip) => 'target/' + chip.files.openocd))

export function knownTarget(value: string): string | null {
  const target = value.startsWith('target/') ? value : 'target/' + value
  return knownTargets.has(target) ? target : null
}

/** Цель OpenOCD: поле проекта, иначе из базы чипов (stm32f103c8 → stm32f1x.cfg). */
export function pickTarget(project: ProProject): string | null {
  const t = project.programmer.openocdTarget
  if (t) return knownTarget(t)
  const name = project.target.chip.toLowerCase()
  const chip = listChips().filter((c) => name.startsWith(c.id)).sort((a, b) => b.id.length - a.id.length)[0] ?? getChip(name)
  return chip ? 'target/' + chip.files.openocd : null
}

/** Общая часть: интерфейс программатора (ST-Link, J-Link, CMSIS-DAP), SWD, серийный номер, цель, скорость, режим сброса. */
export function baseArgs(o: OpenOcdBase): string[] {
  const a: string[] = []
  if (o.scripts) a.push('-s', o.scripts.replace(/\\/g, '/'))
  const spec = PROGRAMMERS[o.programmer ?? DEFAULT_PROGRAMMER]
  a.push('-f', (o.interfaceFile ?? spec.interfaceFile).replace(/\\/g, '/'), '-c', spec.transportCmd)
  if (o.serial) {
    if (!/^[0-9A-Za-z_-]{1,64}$/.test(o.serial)) throw new Error('Недопустимый серийный номер программатора.')
    a.push('-c', `adapter serial ${o.serial}`)
  }
  if (o.stlinkV2Only) a.push('-c', 'hla vid_pid 0x0483 0x3748')
  a.push('-f', o.target.replace(/\\/g, '/'))
  const speed = o.speedKhz ?? DEFAULT_SPEED_KHZ
  if (!Number.isInteger(speed) || speed < 1 || speed > 24000) throw new Error('Скорость SWD должна быть от 1 до 24000 кГц.')
  a.push('-c', `adapter speed ${speed}`)
  if (o.resetMode === 'under-reset') a.push('-c', 'reset_config srst_only srst_nogate connect_assert_srst')
  return a
}

export type FileFormat = 'elf' | 'hex' | 'bin'
export function formatOf(file: string): FileFormat | null {
  const m = /\.(elf|axf|hex|ihx|bin)$/i.exec(file)
  if (!m) return null
  const e = m[1].toLowerCase()
  return e === 'bin' ? 'bin' : e === 'hex' || e === 'ihx' ? 'hex' : 'elf'
}

export interface ProgramOptions extends OpenOcdBase {
  file: string
  /** Только для .bin: адрес, hex-строка */
  address?: string
  verify?: boolean
  reset?: boolean
  chipIdentity?: ChipIdentity
}

export function programArgs(o: ProgramOptions): string[] {
  const fmt = formatOf(o.file)
  if (!fmt) throw new Error('Неизвестный формат файла прошивки: нужен .elf, .hex или .bin.')
  let addr = ''
  if (fmt === 'bin') {
    if (!o.address || !/^0x[0-9a-fA-F]{1,8}$/.test(o.address)) throw new Error('Для .bin нужен адрес записи (например, 0x08000000).')
    addr = ' ' + o.address
  }
  const cmd = `program ${tclPath(o.file)}${addr}${o.verify === false ? '' : ' verify'}${o.reset === false ? '' : ' reset'} exit`
  const ports = ['-c', 'tcl_port disabled', '-c', 'telnet_port disabled', '-c', 'gdb_port disabled']
  return [...baseArgs(o), ...(o.chipIdentity ? ports : []), '-c', o.chipIdentity ? ['init', 'reset halt', chipCheck(o.chipIdentity, o.chipIdentity.programFlashKB), cmd].join('\n') : cmd]
}

/** Стираем все банки внутренней Flash текущей цели в одном сеансе OpenOCD. */
export const ERASE_COMPLETE = 'AVRIDE_FLASH_ERASED'
export function eraseArgs(o: OpenOcdBase, chipIdentity?: ChipIdentity): string[] {
  const erase = [
    ...(chipIdentity ? [chipCheck(chipIdentity)] : []),
    'set banks {}',
    'set cpu [target current]',
    'foreach bank [flash list] {',
    '  set address [dict get $bank base]',
    '  set driver [dict get $bank driver]',
    '  if {[dict get $bank target] eq $cpu && $address >= 0x08000000 && $address < 0x09000000 && [string match stm32* $driver]} {',
    '    lappend banks [dict get $bank name]',
    '  }',
    '}',
    'if {[llength $banks] == 0} { error {Internal STM32 flash banks not found} }',
    'foreach bank $banks { flash erase_sector $bank 0 last }',
    `echo ${ERASE_COMPLETE}`
  ].join('\n')
  return [...baseArgs(o), '-c', 'tcl_port disabled', '-c', 'telnet_port disabled', '-c', 'gdb_port disabled',
    '-c', 'init', '-c', 'reset halt', '-c', erase, '-c', 'exit']
}

/** GDB-сервер: порт выбирает вызывающий; telnet и tcl отключены (лишние порты не нужны). */
export function gdbServerArgs(o: OpenOcdBase, port: number): string[] {
  return [...baseArgs(o), '-c', `gdb_port ${port}`, '-c', 'telnet_port disabled', '-c', 'tcl_port disabled']
}

/** Только проверка подключения: чтение без изменения прошивки (init; targets; exit). Используется для диагностики. */
export function probeCheckArgs(o: OpenOcdBase): string[] {
  return [...baseArgs(o), '-c', 'init', '-c', 'targets', '-c', 'exit']
}

/** Тип программатора проекта (старые файлы без поля — ST-Link). */
export const projectProgrammer = (project: ProProject): ProgrammerKind => normalizeProgrammerKind(project.programmer.kind)

export interface SwoOptions { port: number; /** Частота ядра (TRACECLKIN), Гц */ traceClockHz: number; /** Скорость вывода SWO, Гц */ swoHz: number }

export function checkSwo(s: SwoOptions): void {
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) throw new Error('Недопустимый порт SWO.')
  if (!Number.isInteger(s.traceClockHz) || s.traceClockHz < 1000 || s.traceClockHz > 1_000_000_000) throw new Error('Частота ядра для SWO должна быть от 1 кГц до 1 ГГц.')
  if (!Number.isInteger(s.swoHz) || s.swoHz < 1000 || s.swoHz > 100_000_000) throw new Error('Скорость SWO должна быть от 1 кГц до 100 МГц.')
}

/**
 * Приём SWO/ITM: отдельный запуск OpenOCD, который подключается к работающей плате (не пишет во Flash, не сбрасывает и не останавливает ядро; настраивает только блоки трассировки) и отдаёт
 * поток ITM по TCP. Команды OpenOCD 0.12 (User's Guide, «Architecture and Core Commands»): объект `tpiu` создаёт скрипт цели (`tpiu create <чип>.tpiu`),
 * `<объект> configure -protocol uart -output :<порт> -traceclk <Гц> -pin-freq <Гц>`, `<объект> enable` (применяется при init), `itm port 0 on`.
 */
export function swoArgs(o: OpenOcdBase, s: SwoOptions): string[] {
  checkSwo(s)
  const cfg = `foreach t [tpiu names] { $t configure -protocol uart -output :${s.port} -traceclk ${s.traceClockHz} -pin-freq ${s.swoHz}; $t enable }`
  return [
    ...baseArgs(o),
    '-c', 'gdb_port disabled', '-c', 'telnet_port disabled', '-c', 'tcl_port disabled',
    '-c', 'if {![llength [tpiu names]]} { return -code error "SWO: в целевом файле нет блока TPIU" }',
    '-c', cfg,
    '-c', 'init', '-c', 'itm port 0 on'
  ]
}

export interface ChipIdentity { idAddress: number; sizeAddress: number; devId: number; flashKB: number; programFlashKB: number[] }
export const CHIP_MATCH = 'AVRIDE_CHIP_MATCH'

// Адреса регистров DBGMCU и FLASHSIZE из драйверов внутренней Flash OpenOCD.
const chipRegisters: Record<string, readonly [number, number]> = {
  STM32F0: [0x40015800, 0x1ffff7cc],
  STM32F1: [0xe0042000, 0x1ffff7e0],
  STM32F3: [0xe0042000, 0x1ffff7cc],
  STM32F4: [0xe0042000, 0x1fff7a22],
  STM32G4: [0xe0042000, 0x1fff75e0],
  STM32H7: [0x5c001000, 0x1ff1e880],
  STM32L0: [0x40015800, 0x1ff8007c],
  STM32L1: [0xe0042000, 0x1ff800cc],
  STM32L4: [0xe0042000, 0x1fff75e0]
}

export function chipIdentityFor(project: ProProject): ChipIdentity {
  const name = project.target.chip.toLowerCase()
  const chip = getChip(name) ?? getChip(name.replace(/[a-z]\d(?:tr)?$/, ''))
  const registers = chip && chipRegisters[chip.family]
  if (!chip || !registers || !/^DIE[0-9a-f]{3}$/i.test(chip.dieId)) {
    throw new Error('IDE не умеет проверить этот контроллер. Запись Flash остановлена.')
  }
  const flashBase = Math.min(...chip.regions.filter((r) => r[3] === 'flash').map((r) => r[1]))
  const flash = project.target.memory.flash
  const flashStart = Number(flash.origin)
  const requiredKB = Math.max(chip.flashKB, Math.ceil((flashStart + flash.size - flashBase) / 1024))
  const programFlashKB = [...new Set(listChips().filter((c) => flashStart >= flashBase && c.family === chip.family && c.line === chip.line &&
    c.dieId === chip.dieId && c.files.define === chip.files.define && c.ramKB >= chip.ramKB && c.flashKB >= requiredKB).map((c) => c.flashKB))]
  return { idAddress: registers[0], sizeAddress: registers[1], devId: parseInt(chip.dieId.slice(3), 16), flashKB: chip.flashKB, programFlashKB }
}

function chipCheck(chip: ChipIdentity, flashSizes = [chip.flashKB]): string {
  const invalidSize = flashSizes.map((kb) => `$avride_size != ${kb}`).join(' && ') || '1'
  return [
    `set avride_id [lindex [read_memory 0x${chip.idAddress.toString(16)} 32 1] 0]`,
    `set avride_size [lindex [read_memory 0x${chip.sizeAddress.toString(16)} 16 1] 0]`,
    'echo [format "AVRIDE_CHIP_FOUND %03x %d" [expr {$avride_id & 0xfff}] $avride_size]',
    `if {($avride_id & 0xfff) != 0x${chip.devId.toString(16)} || (${invalidSize})} { error AVRIDE_WRONG_CHIP }`,
    `echo ${CHIP_MATCH}`
  ].join('\n')
}
