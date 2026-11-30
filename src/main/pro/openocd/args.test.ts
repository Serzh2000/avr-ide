import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenOcdProgrammer } from './programmer'
import type { Probe } from '../interfaces'
import test from 'node:test'
import assert from 'node:assert/strict'
import { knownTarget, baseArgs, eraseArgs, formatOf, gdbServerArgs, pickTarget, probeCheckArgs, programArgs, tclPath } from './args'
import { PRO_PRESETS, defaultProject, presetByChip } from '../project/presets'

const T = { target: 'target/stm32f1x.cfg' }

test('основа: интерфейс ST-Link, SWD, цель, скорость по умолчанию', () => {
  assert.deepEqual(baseArgs(T), ['-f', 'interface/stlink.cfg', '-c', 'transport select hla_swd', '-f', 'target/stm32f1x.cfg', '-c', 'adapter speed 1800'])
})

test('серийный номер, скорость, каталог скриптов и подключение при сбросе', () => {
  const a = baseArgs({ ...T, scripts: 'C:\\x\\scripts', serial: '066DFF485', speedKhz: 480, resetMode: 'under-reset' })
  assert.deepEqual(a.slice(0, 2), ['-s', 'C:/x/scripts'])
  assert.ok(a.includes('adapter serial 066DFF485'))
  assert.ok(a.includes('adapter speed 480'))
  assert.ok(a.includes('reset_config srst_only srst_nogate connect_assert_srst'))
  assert.ok(a.indexOf('adapter serial 066DFF485') < a.indexOf('target/stm32f1x.cfg'))
})

test('недопустимые значения отвергаются', () => {
  assert.throws(() => baseArgs({ ...T, serial: 'a b; exit' }), /серийный/)
  assert.throws(() => baseArgs({ ...T, speedKhz: 0 }), /Скорость/)
  assert.throws(() => tclPath('C:/a{b}.elf'), /недопустим/)
})

test('program: elf без адреса, bin с адресом, пути с пробелами', () => {
  assert.equal(programArgs({ ...T, file: 'C:\\My Proj\\build\\app.elf' }).at(-1), 'program {C:/My Proj/build/app.elf} verify reset exit')
  assert.equal(programArgs({ ...T, file: 'a.bin', address: '0x08000000', verify: false }).at(-1), 'program {a.bin} 0x08000000 reset exit')
  assert.equal(programArgs({ ...T, file: 'a.hex', reset: false }).at(-1), 'program {a.hex} verify exit')
  assert.throws(() => programArgs({ ...T, file: 'a.bin' }), /адрес/)
  assert.throws(() => programArgs({ ...T, file: 'a.txt' }), /формат/)
})

test('формат файла', () => {
  assert.deepEqual(['a.ELF', 'a.hex', 'a.bin', 'a.axf', 'a.c'].map(formatOf), ['elf', 'hex', 'bin', 'elf', null])
})

test('стирание, GDB-сервер, проверка подключения', () => {
  const erase = eraseArgs(T).slice(-6)
  assert.deepEqual([erase[1], erase[5]], ['reset halt', 'exit'])
  assert.match(erase[3], /foreach bank \[flash list\]/)
  assert.match(erase[3], /dict get \$bank target/)
  assert.match(erase[3], /foreach bank \$banks \{ flash erase_sector \$bank 0 last \}/)
  assert.match(erase[3], /echo AVRIDE_FLASH_ERASED/)
  assert.deepEqual(gdbServerArgs(T, 50123).slice(-6), ['-c', 'gdb_port 50123', '-c', 'telnet_port disabled', '-c', 'tcl_port disabled'])
  assert.deepEqual(probeCheckArgs(T).slice(-6), ['-c', 'init', '-c', 'targets', '-c', 'exit'])
})

test('цель: из проекта, иначе из базы чипов', () => {
  const p = defaultProject('X', PRO_PRESETS.find((x) => x.chip === 'STM32F103C8T6')!)
  const q = { ...p, programmer: { ...p.programmer, openocdTarget: undefined } }
  assert.equal(pickTarget(q), 'target/stm32f1x.cfg')
  assert.equal(pickTarget({ ...q, target: { ...q.target, chip: 'STM32F411CEU6' } }), 'target/stm32f4x.cfg')
  assert.equal(pickTarget({ ...q, target: { ...q.target, chip: 'NOPE123' } }), null)
  assert.equal(pickTarget({ ...p, programmer: { ...p.programmer, openocdTarget: 'stm32g4x.cfg' } }), 'target/stm32g4x.cfg')
  assert.equal(pickTarget({ ...p, programmer: { ...p.programmer, openocdTarget: 'target/stm32l4x.cfg' } }), 'target/stm32l4x.cfg')
})

test('основа для J-Link и CMSIS-DAP: интерфейс и SWD по типу, серийный номер до цели', () => {
  assert.deepEqual(baseArgs({ ...T, programmer: 'jlink' }).slice(0, 4), ['-f', 'interface/jlink.cfg', '-c', 'transport select swd'])
  assert.deepEqual(baseArgs({ ...T, programmer: 'cmsis-dap' }).slice(0, 4), ['-f', 'interface/cmsis-dap.cfg', '-c', 'transport select swd'])
  const a = baseArgs({ ...T, programmer: 'jlink', serial: '000601003266' })
  assert.ok(a.indexOf('adapter serial 000601003266') > a.indexOf('transport select swd') && a.indexOf('adapter serial 000601003266') < a.indexOf('target/stm32f1x.cfg'))
  assert.ok(!baseArgs({ ...T, programmer: 'cmsis-dap' }).some((x) => /vid_pid/.test(x)), 'VID/PID не нужен: OpenOCD ищет по строке «CMSIS-DAP»')
  // по умолчанию, как раньше, ST-Link
  assert.equal(baseArgs(T)[1], 'interface/stlink.cfg')
  assert.equal(programArgs({ ...T, programmer: 'jlink', file: 'a.elf' }).at(-1), 'program {a.elf} verify reset exit')
})

test('допускаются только штатные цели STM32', () => {
  assert.equal(knownTarget('stm32f1x.cfg'), 'target/stm32f1x.cfg')
  assert.equal(knownTarget('target/../stm32f1x.cfg'), null)
  assert.equal(knownTarget('target/other.cfg'), null)
})

test('проверяем наличие штатных скриптов и однозначный выбор адаптера до запуска', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avride-openocd-'))
  try {
    const scripts = join(root, 'scripts')
    const bin = join(root, 'bin')
    await mkdir(bin)
    const exe = join(bin, 'OpenOCD.exe')
    const a: Probe = { id: 'a', name: 'ST-Link A', kind: 'stlink', driver: 'ok' }
    const b: Probe = { ...a, id: 'b', name: 'ST-Link B' }
    let probes = [a, b]
    const programmer = new OpenOcdProgrammer(() => exe, async () => probes)
    const ctx = { root, project: defaultProject('Test', PRO_PRESETS[0]), configuration: 'Debug' }
    await assert.rejects(programmer.prepare(ctx, a, {}), /несколько программаторов/)
    probes = [a]
    await assert.rejects(programmer.prepare(ctx, a, {}), /файлов настроек/)
    await mkdir(join(scripts, 'interface'), { recursive: true })
    await mkdir(join(scripts, 'target'))
    const iface = join(scripts, 'interface', 'stlink.cfg')
    const target = join(scripts, 'target', 'stm32f1x.cfg')
    await writeFile(iface, '# интерфейс')
    await writeFile(target, '# цель')
    const { base } = await programmer.prepare(ctx, a, {})
    assert.equal(base.interfaceFile, await realpath(iface))
    assert.equal(base.target, await realpath(target))
    const hla = join(scripts, 'interface', 'stlink-hla.cfg')
    await writeFile(hla, '# интерфейс HLA из новой сборки')
    assert.equal((await programmer.prepare(ctx, a, {})).base.interfaceFile, await realpath(hla))
    probes = [b]
    await assert.rejects(programmer.prepare(ctx, a, {}), /не найден/)
    probes = [a]
    const file = join(root, 'app.elf')
    await writeFile(file, 'прошивка')
    await assert.rejects(programmer.flash(ctx, a, { file }), /серийного номера/)
    await assert.rejects(programmer.erase(ctx, a, { mass: true }), /серийного номера/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('запись и стирание проверяют DEV_ID и Flash в том же сеансе', async () => {
  const { chipIdentityFor, CHIP_MATCH } = await import('./args')
  const { defaultProject, presetByChip } = await import('../project/presets')
  const f411 = chipIdentityFor(defaultProject('F411', presetByChip('STM32F411RET6')!))
  const f401 = chipIdentityFor(defaultProject('F401', presetByChip('STM32F401RET6')!))
  assert.equal(f411.devId, 0x431)
  assert.equal(f401.devId, 0x433)
  assert.equal(f411.flashKB, 512)
  const base = { target: 'target/stm32f4x.cfg' }
  const flash = programArgs({ ...base, file: 'test.elf', chipIdentity: f411 }).find((arg) => arg.includes('program test') || arg.includes('program {test'))!
  const erase = eraseArgs(base, f411).find((arg) => arg.includes('flash erase_sector'))!
  for (const command of [flash, erase]) assert.match(command, /read_memory 0xe0042000 32 1[\s\S]+read_memory 0x1fff7a22 16 1[\s\S]+!= 0x431/)
  assert.ok(flash.indexOf(CHIP_MATCH) < flash.indexOf('program {test'))
  assert.ok(erase.indexOf(CHIP_MATCH) < erase.indexOf('flash erase_sector'))
})

test('F4 RCT6: профиль на 256 КБ, совместимость при большей Flash и подсказка для другой линейки', async () => {
  const { chipIdentityFor } = await import('./args')
  const { wrongChipError } = await import('./programmer')
  const { searchChips } = await import('../../../shared/pro/chipdb')
  const f401 = defaultProject('F401', presetByChip('STM32F401RCT6')!)
  const f411 = defaultProject('F411', presetByChip('STM32F411RCT6')!)
  assert.deepEqual(searchChips('STM32f4rct6').map((c) => c.name), ['STM32F401RCT6', 'STM32F411RCT6', 'STM32F446RCT6'])
  assert.equal(f401.target.memory.ram.size, 64 * 1024)
  assert.equal(f411.target.memory.ram.size, 128 * 1024)
  assert.equal(chipIdentityFor(f401).devId, 0x423)
  assert.deepEqual(chipIdentityFor(f401).programFlashKB, [256])
  assert.deepEqual(new Set(chipIdentityFor(f411).programFlashKB), new Set([256, 512]))
  f411.target.chip = 'stm32f411rc'
  f411.target.memory.flash.size = 512 * 1024
  assert.deepEqual(chipIdentityFor(f411).programFlashKB, [512], 'вся область проекта должна помещаться')
  const mismatch = wrongChipError('AVRIDE_CHIP_FOUND 423 256\nError: AVRIDE_WRONG_CHIP', { root: '.', project: f411, configuration: 'Debug' })
  assert.equal(mismatch.suggestedChip, undefined)
  assert.equal(mismatch.suggestedQuery, 'STM32F401 256')
  assert.match(mismatch.hint, /STM32F401RCT6.*STM32F401CCU6/)
  assert.match(mismatch.hint, /STM32F401, 256 КБ Flash, DEV_ID 0x423/)
})

test('серийный номер ищется только у программаторов указанного типа', async () => {
  const { selectProbe } = await import('./probes')
  const stlink = { kind: 'stlink' as const, id: 'SAME', serial: 'SAME', name: 'ST-Link', driver: 'ok' as const }
  const cmsis = { ...stlink, kind: 'cmsis-dap' as const, name: 'CMSIS-DAP' }
  assert.equal(selectProbe([stlink, cmsis], 'cmsis-dap', 'SAME'), cmsis)
  assert.equal(selectProbe([stlink], 'cmsis-dap', 'SAME'), null)
  assert.equal(selectProbe([cmsis, cmsis], 'cmsis-dap', 'SAME'), null)
})
