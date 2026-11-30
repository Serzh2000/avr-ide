import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_EDITOR_BYTES, checkedPath, decodeUtf8, editorTextForSave, identifyRoot, lockMachineTag, moveNoReplace, readPrefix, writeAtomic } from './safe-file'

test('с заменой обычного файла атомарно исчезает старый хвост', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'avride-file-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'sketch.ino')
  await writeFile(path, 'старый длинный код')
  await writeAtomic(path, 'код')
  assert.equal(await readFile(path, 'utf8'), 'код')
  assert.deepEqual(await readdir(dir), ['sketch.ino'])
})

test('путь к новому файлу допустим, оборванная ссылка и junction наружу — нет', async () => {
  const base = await mkdtemp(join(tmpdir(), 'avride-path-'))
  try {
    const root = join(base, 'project')
    const other = join(base, 'other')
    await mkdir(root)
    await mkdir(other)
    const linked = join(root, 'linked')
    await symlink(other, linked, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(await checkedPath(root, join(root, 'new', 'file')), join(await realpath(root), 'new', 'file'))
    await assert.rejects(checkedPath(root, join(linked, 'file')), /за пределы/)
    await rmdir(other)
    await assert.rejects(checkedPath(root, join(linked, 'file')), /символической ссылке/)
  } finally { await rm(base, { recursive: true, force: true }) }
})

test('атомарная запись сохраняет последнюю версию при конфликте и очищает временный файл', async () => {
  const base = await mkdtemp(join(tmpdir(), 'avride-write-'))
  try {
    const path = join(base, 'sketch.ino')
    await writeFile(path, 'сохранено')
    await assert.rejects(writeAtomic(path, 'новый текст', async () => {
      assert.equal(await readFile(path, 'utf8'), 'сохранено')
      throw new Error('версия изменилась')
    }), /версия/)
    await assert.rejects(writeAtomic(path, 'новый файл', undefined, true), { code: 'EEXIST' })
    assert.equal(await readFile(path, 'utf8'), 'сохранено')
    assert.deepEqual(await readdir(base), ['sketch.ino'])
    await writeAtomic(path, 'новый текст')
    assert.equal(await readFile(path, 'utf8'), 'новый текст')
  } finally { await rm(base, { recursive: true, force: true }) }
})

test('UTF-8 проверяется строго и сохраняет BOM', () => {
  assert.equal(decodeUtf8(Buffer.from('\uFEFFПривет')), '\uFEFFПривет')
  assert.throws(() => decodeUtf8(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])), /другой кодировке/)
})

test('правка на диске между подготовкой временного файла и заменой сохраняется', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'avride-check-write-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'Скетч.ino')
  await writeFile(path, 'исходник')
  let checks = 0
  await assert.rejects(writeAtomic(path, 'новый код', async () => {
    if (++checks === 2) await writeFile(path, 'чужая правка')
    if (await readFile(path, 'utf8') !== 'исходник') throw new Error('изменён')
  }), /изменён/)
  assert.equal(checks, 2)
  assert.equal(await readFile(path, 'utf8'), 'чужая правка')
  assert.deepEqual(await readdir(dir), ['Скетч.ino'])
})

test('после замены корневой ссылки надо открыть проект заново', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'avride-root-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const first = join(base, 'first'), second = join(base, 'second'), root = join(base, 'project')
  await mkdir(first)
  await mkdir(second)
  const kind = process.platform === 'win32' ? 'junction' : 'dir'
  await symlink(first, root, kind)
  const opened = await identifyRoot(root)
  await unlink(root)
  await symlink(second, root, kind)
  await assert.rejects(checkedPath(root, join(root, 'test.ino'), opened), /откройте проект заново/i)
})

test('два сохранения из одной версии не публикуют обе правки', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'avride-conflict-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const path = join(base, 'test.ino')
  await writeFile(path, 'исходник')
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>((resolve) => { enter = resolve })
  const released = new Promise<void>((resolve) => { release = resolve })
  const check = async () => {
    assert.equal(await readFile(path, 'utf8'), 'исходник')
    enter()
    await released
  }
  const first = writeAtomic(path, 'первая правка', check)
  try {
    await Promise.race([entered, first])
    await assert.rejects(writeAtomic(path, 'вторая правка', check), /уже сохраняется/)
  } finally { release(); await first }
  assert.equal(await readFile(path, 'utf8'), 'первая правка')
})

test('Windows: замена сохраняет индивидуальный DACL файла', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'avride-acl-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const path = join(base, 'общий.h')
  await writeFile(path, 'старый текст')
  const powershell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const readAcl = '([IO.File]::GetAccessControl($env:AVRIDE_ACL_TEST, [Security.AccessControl.AccessControlSections]::Access)).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)'
  const run = (command: string): string => execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; " + command], { env: { ...process.env, AVRIDE_ACL_TEST: path }, encoding: 'utf8', windowsHide: true }).trim()
  const before = run([
    '$acl = [IO.File]::GetAccessControl($env:AVRIDE_ACL_TEST)',
    '$acl.SetAccessRuleProtection($true, $false)',
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, "FullControl", "Allow"))',
    '[IO.File]::SetAccessControl($env:AVRIDE_ACL_TEST, $acl)',
    readAcl
  ].join('; '))
  assert.match(before, /^D:P/)
  await writeAtomic(path, 'новый текст')
  assert.equal(run(readAcl), before)
  assert.equal(await readFile(path, 'utf8'), 'новый текст')
})

test('лимит записи редактора считает байты UTF-8 вместе с BOM', () => {
  const full = 'я'.repeat(MAX_EDITOR_BYTES / 2)
  assert.equal(editorTextForSave(full, false), full)
  assert.throws(() => editorTextForSave(full, true), /слишком большой/)
  assert.throws(() => editorTextForSave(full + '!', false), /слишком большой/)
  assert.equal(Buffer.byteLength(editorTextForSave(full.slice(2) + '!', true)), MAX_EDITOR_BYTES)
})

test('замок аварийно завершённого процесса снимается при следующем сохранении', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'avride-stale-lock-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const name = 'file.ino'
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 24)
  const old = '.avride-' + hash + '.lock'
  const ending = '-2147483647-1-3b5c24e4-2b79-4c29-a38e-53edc1a4b558'
  const foreign = old + '-' + '0'.repeat(24) + ending
  await writeFile(join(dir, foreign), '')
  await assert.rejects(writeAtomic(join(dir, name), 'сохранено'), { code: 'AVRIDE_BUSY' })
  assert.equal(await readFile(join(dir, foreign), 'utf8'), '')
  await unlink(join(dir, foreign))
  const tag = lockMachineTag()
  const crashed = old + '-' + tag + ending
  await mkdir(join(dir, old))
  await writeFile(join(dir, crashed), '{"pid":2147483647,"time":1}')
  await writeAtomic(join(dir, name), 'сохранено')
  assert.deepEqual((await readdir(dir)).sort(), [old, name])
})

test('два переименования в одно имя сохраняют оба исходника', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'avride-move-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const a = join(dir, 'a.h'), b = join(dir, 'b.h'), target = join(dir, 'common.h')
  await writeFile(a, 'первый')
  await writeFile(b, 'второй')
  const results = await Promise.allSettled([moveNoReplace(a, target), moveNoReplace(b, target)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const remaining = results[0].status === 'fulfilled' ? b : a
  assert.deepEqual(new Set(await Promise.all([readFile(target, 'utf8'), readFile(remaining, 'utf8')])), new Set(['первый', 'второй']))
  const staged = join(dir, 'staged'), claimed = join(dir, 'claimed')
  await mkdir(staged)
  await mkdir(claimed)
  await writeFile(join(staged, 'sketch.ino'), 'код')
  await assert.rejects(moveNoReplace(staged, claimed))
  assert.deepEqual(await readdir(claimed), [])
  assert.deepEqual(await readdir(staged), ['sketch.ino'])
})

test('Windows: можно изменить регистр имени файла с сохранением содержимого', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'avride-move-case-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'Sensor.h'), 'код')
  await moveNoReplace(join(dir, 'Sensor.h'), join(dir, 'sensor.h'), true)
  assert.deepEqual(await readdir(dir), ['sensor.h'])
  assert.equal(await readFile(join(dir, 'sensor.h'), 'utf8'), 'код')
})

test('предпросмотр считывает только лимит и один байт большого файла', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'avride-prefix-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'sample.json')
  await writeFile(path, Buffer.alloc(1_000_000, 'x'))
  assert.equal((await readPrefix(path, 120_001))?.length, 120_001)
  assert.equal(await readPrefix(dir, 120_001), null)
})
