import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveMainSketch } from './sketch'

test('сборка Arduino принимает только главный скетч открытой папки', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'avride-sketch-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'Open')
  const other = join(temp, 'Other')
  await Promise.all([mkdir(root), mkdir(other)])
  const primary = join(root, 'Open.ino')
  const secondary = join(root, 'Secondary.ino')
  const foreign = join(other, 'Other.ino')
  await Promise.all([primary, secondary, foreign].map((p) => writeFile(p, '')))
  assert.equal((await resolveMainSketch(root, primary)).file, await realpath(primary))
  await assert.rejects(resolveMainSketch(root, secondary), /открытого проекта/)
  await assert.rejects(resolveMainSketch(root, foreign), /открытого проекта/)
})
