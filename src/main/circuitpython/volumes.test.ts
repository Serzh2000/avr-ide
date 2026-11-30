import test from 'node:test'
import assert from 'node:assert/strict'
import { isOpenBoardProgram, parseBoardVolumes, requireSameVolume } from './volumes'

test('обнаруженный том должен иметь букву диска и устойчивый идентификатор', () => {
  const volume = { letter: 'e:', serial: 'ABCD0012', usb: 'USBSTOR\\DISK\\ID' }
  assert.deepEqual(parseBoardVolumes(JSON.stringify([
    { ...volume, letter: 'C:\\backup' }, { ...volume, serial: '' }, { ...volume, usb: '' }, volume
  ])), [{ root: 'E:\\', identity: JSON.stringify(['ABCD0012', 'USBSTOR\\DISK\\ID']) }])
})

test('одинаковая буква диска и одинаковый код не разрешают сохранить на другой том', () => {
  const volume = (serial: string, usb: string) => parseBoardVolumes(JSON.stringify({ letter: 'E:', serial, usb }))[0].identity
  const expected = volume('ABCD0012', 'USB-1')
  assert.doesNotThrow(() => requireSameVolume(expected, volume('ABCD0012', 'USB-1')))
  assert.throws(() => requireSameVolume(expected, volume('ABCD0012', 'USB-2')), /Плата.*сменилась/)
  assert.throws(() => requireSameVolume(expected, undefined), /Плата.*сменилась/)
})

test('запись обновляет открытый code.py только на том же диске платы', () => {
  const program = { path: 'E:\\CODE.py', volume: 'first-board' }
  assert.equal(isOpenBoardProgram(program, 'e:/code.py', 'first-board'), true)
  assert.equal(isOpenBoardProgram(program, 'e:/code.py', 'second-board'), false)
  assert.equal(isOpenBoardProgram(program, 'e:/other.py', 'first-board'), false)
})
