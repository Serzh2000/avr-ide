import assert from 'node:assert/strict'
import test from 'node:test'
import { createPortDiscovery } from './ports'
import { isArduinoSnapshotEntry } from './sketch'
import type { CliResult, PortInfo } from './types'

test('снимок скетча исключает архивы и кэши, оставляет исходники и заголовки', () => {
  for (const dir of ['.git', 'node_modules', 'build', '.cache']) assert.equal(isArduinoSnapshotEntry(dir, true), false)
  for (const file of ['backup.zip', 'sketch.yaml', 'target.elf']) assert.equal(isArduinoSnapshotEntry(file, false), false)
  for (const file of ['Sketch.ino', 'sensor.cpp', 'pin.h', 'startup.S', 'data.inc']) assert.equal(isArduinoSnapshotEntry(file, false), true)
  assert.equal(isArduinoSnapshotEntry('src', true), true)
})

test('повторный запрос ждёт уже начатого обнаружения, локальный опрос не знает модель', async () => {
  const port = { address: 'COM5', label: 'COM5', protocol: 'serial', boards: [{ name: 'Uno', fqbn: 'arduino:avr:uno' }] }
  const remote = { address: '192.168.0.10', label: 'ESP', protocol: 'network', boards: [] }
  let resolve!: (value: CliResult<PortInfo[]>) => void
  const promise = new Promise<CliResult<PortInfo[]>>((finish) => { resolve = finish })
  let scans = 0
  const detect = createPortDiscovery(async () => ({ ok: true, data: [port] }), () => { scans++; return promise })
  const first = detect(true)
  const update = detect(true)
  assert.equal(first, update)
  assert.deepEqual(await detect(false), { ok: true, data: [{ ...port, boards: [], identification: 'not-requested' }] })
  resolve({ ok: true, data: [port, remote] })
  assert.deepEqual(await update, { ok: true, data: [
    { ...port, identification: 'fresh' }, { ...remote, identification: 'fresh' }
  ] })
  assert.equal(scans, 1)
  await detect(true)
  assert.equal(scans, 2)
})
