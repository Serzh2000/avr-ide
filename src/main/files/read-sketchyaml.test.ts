import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSketchYaml } from './read-sketchyaml'
import { planProjectDependencies } from '../libs/project-dependencies'

test('общий читатель sketch.yaml ограничивает байты до разбора', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'avride-yaml-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'sketch.yaml')
  assert.equal(await readSketchYaml(root), null)
  const yaml = '# ' + 'а'.repeat(63_999)
  await writeFile(file, yaml)
  assert.equal(await readSketchYaml(root), yaml)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(readSketchYaml(root, controller.signal), { name: 'AbortError' })
  await writeFile(file, yaml + 'x')
  await assert.rejects(readSketchYaml(root), /sketch.yaml слишком большой/)
  await assert.rejects(planProjectDependencies(root, 'arduino:avr:uno', root, root), /sketch.yaml слишком большой/)
})

test('невалидные байты sketch.yaml не заменяются символами UTF-8', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'avride-encoding-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bytes = Buffer.concat([Buffer.from('# '), Buffer.from([0xcf, 0xf0]), Buffer.from('\ndefault_fqbn: arduino:avr:uno\n')])
  await writeFile(join(root, 'sketch.yaml'), bytes)
  await assert.rejects(readSketchYaml(root), /другой кодировке/)
})
