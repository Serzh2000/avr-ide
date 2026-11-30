// Разбор файлов SVD (CMSIS-SVD): периферия → регистры → поля. Свой небольшой XML-разборщик (без зависимостей), чистый код.
// Поддержано: derivedFrom для периферии и регистров, dim/dimIncrement/dimIndex, bitOffset+bitWidth / bitRange / lsb+msb, enumeratedValues, cluster (плоско).

export interface SvdEnum { name: string; value: number; description?: string }
export interface SvdField { name: string; bitOffset: number; bitWidth: number; description?: string; access?: string; modifiedWriteValues?: string; readAction?: string; enums: SvdEnum[] }
export interface SvdRegister { name: string; offset: number; size: number; access?: string; modifiedWriteValues?: string; readAction?: string; resetValue?: number; description?: string; fields: SvdField[] }
export interface SvdPeripheral { name: string; base: number; description?: string; group?: string; registers: SvdRegister[] }
export interface SvdDevice { name: string; peripherals: SvdPeripheral[] }

// ---------- минимальный XML ----------
interface XNode { tag: string; attrs: Record<string, string>; kids: XNode[]; text: string }

const ENT: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" }
const unent = (s: string): string => s.replace(/&(lt|gt|amp|quot|apos);|&#(\d+);|&#x([0-9a-f]+);/gi, (m, _n, d, h) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ENT[m] ?? m))

export function parseXml(src: string): XNode {
  const root: XNode = { tag: '#root', attrs: {}, kids: [], text: '' }
  const stack: XNode[] = [root]
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[2]) { if (stack.length > 1) stack.pop() }
    else if (m[3]) {
      const n: XNode = { tag: m[3], attrs: {}, kids: [], text: '' }
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) n.attrs[a[1]] = unent(a[2] ?? a[3] ?? '')
      top.kids.push(n)
      if (!m[5]) stack.push(n)
    } else if (m[6] !== undefined) top.text += unent(m[6])
  }
  return root.kids[0] ?? root
}

const child = (n: XNode, tag: string): XNode | undefined => n.kids.find((k) => k.tag === tag)
const text = (n: XNode, tag: string): string | undefined => { const c = child(n, tag); return c ? c.text.trim().replace(/\s+/g, ' ') : undefined }

export function parseSvdNumber(s: string | undefined): number | undefined {
  if (s === undefined) return undefined
  const t = s.trim()
  if (/^0x[0-9a-f]+$/i.test(t)) return Number(t)
  if (/^#[01]+$/.test(t)) return parseInt(t.slice(1), 2)
  if (/^[0-9]+$/.test(t)) return Number(t)
  return undefined
}

type Expansion = { left: number }
const MAX_DIM = 4096
const MAX_EXPANSION = 60_000

function spend(budget: Expansion, count: number): void {
  budget.left -= count
  if (budget.left < 0) throw new Error('В SVD слишком много регистров или кластеров.')
}

function dimNames(n: XNode, name: string, budget: Expansion): { name: string; add: number }[] {
  const dimText = text(n, 'dim')
  if (!dimText || !name.includes('%s')) { spend(budget, 1); return [{ name, add: 0 }] }
  const dim = parseSvdNumber(dimText)
  const inc = parseSvdNumber(text(n, 'dimIncrement')) ?? 0
  if (dim === undefined || !Number.isSafeInteger(dim) || dim < 1 || dim > MAX_DIM || !Number.isSafeInteger(inc * (dim - 1))) {
    throw new Error('Неверный размер массива в SVD.')
  }
  spend(budget, dim)
  const raw = text(n, 'dimIndex')
  const range = raw && /^(\d+)-(\d+)$/.exec(raw)
  const letters = raw && /^([A-Za-z])-([A-Za-z])$/.exec(raw)
  let index: (i: number) => string = String
  if (range) {
    const start = Number(range[1])
    const end = Number(range[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start < dim - 1) throw new Error('Неверный диапазон индексов в SVD.')
    index = (i) => String(start + i)
  } else if (letters) {
    const start = letters[1].charCodeAt(0)
    const end = letters[2].charCodeAt(0)
    const sameCase = (letters[1] === letters[1].toUpperCase()) === (letters[2] === letters[2].toUpperCase())
    if (!sameCase || end - start < dim - 1) {
      throw new Error('Неверный диапазон индексов в SVD.')
    }
    index = (i) => String.fromCharCode(start + i)
  } else if (raw) {
    const list = raw.split(',', dim).map((item) => item.trim())
    if (list.length !== dim || list.some((item) => !item)) throw new Error('Не хватает индексов в SVD.')
    index = (i) => list[i]
  }
  return Array.from({ length: dim }, (_, i) => {
    const item = index(i)
    return { name: name.replace('[%s]', () => item).replace('%s', () => item), add: i * inc }
  })
}

function fieldOf(f: XNode, from?: SvdField): SvdField | null {
  const name = text(f, 'name')
  if (!name) return null
  let off = parseSvdNumber(text(f, 'bitOffset'))
  let width = parseSvdNumber(text(f, 'bitWidth'))
  const range = text(f, 'bitRange')
  if (range) { const m = /^\[(\d+):(\d+)\]$/.exec(range); if (m) { off = Number(m[2]); width = Number(m[1]) - Number(m[2]) + 1 } }
  const lsb = parseSvdNumber(text(f, 'lsb')); const msb = parseSvdNumber(text(f, 'msb'))
  if (lsb !== undefined && msb !== undefined) { off = lsb; width = msb - lsb + 1 }
  off ??= from?.bitOffset
  width ??= from?.bitWidth
  if (off === undefined) return null
  const enums: SvdEnum[] = []
  const ev = child(f, 'enumeratedValues')
  if (ev) for (const e of ev.kids.filter((k) => k.tag === 'enumeratedValue')) {
    const en = text(e, 'name'); const v = parseSvdNumber(text(e, 'value'))
    if (en && v !== undefined) enums.push({ name: en, value: v, description: text(e, 'description') })
  }
  return { name, bitOffset: off, bitWidth: width ?? 1, description: text(f, 'description'), access: text(f, 'access'), modifiedWriteValues: text(f, 'modifiedWriteValues') ?? from?.modifiedWriteValues,
    readAction: text(f, 'readAction') ?? from?.readAction, enums: ev ? enums : from?.enums ?? [] }
}

function registersOf(parent: XNode, defaults: { size: number; access?: string }, budget: Expansion,
  known: ReadonlyMap<string, SvdRegister>, inherited: readonly SvdRegister[] = [], prefix = '', baseOff = 0, depth = 0): SvdRegister[] {
  if (depth > 32) throw new Error('В SVD слишком глубокая вложенность кластеров.')
  const out: SvdRegister[] = []
  const container = child(parent, 'registers') ?? parent
  const regs = container.kids.filter((k) => k.tag === 'register')
  const byName = new Map(inherited.map((r) => [r.name, r]))
  const build = (r: XNode): SvdRegister[] => {
    const nameRaw = text(r, 'name')
    if (!nameRaw) return []
    const ref = r.attrs['derivedFrom']
    const from = ref ? byName.get(ref) ?? known.get(ref) : byName.get(nameRaw)
    const offs = parseSvdNumber(text(r, 'addressOffset')) ?? (from ? from.offset - baseOff : 0)
    const size = parseSvdNumber(text(r, 'size')) ?? from?.size ?? defaults.size
    const derived = !!r.attrs['derivedFrom']
    let unknownRead = derived && !from
    const fieldsByName = new Map((from?.fields ?? []).map((f) => [f.name, f]))
    for (const node of child(r, 'fields')?.kids ?? []) {
      if (node.tag !== 'field') continue
      const name = text(node, 'name')
      const ref = node.attrs['derivedFrom']?.split('.')
      const register = ref?.slice(0, -1).join('.') ?? ''
      const origin = ref && ref.length > 1 ? (byName.get(register) ?? known.get(register))?.fields.find((f) => f.name === ref.at(-1))
        : fieldsByName.get(ref?.[0] ?? name ?? '')
      const field = fieldOf(node, origin)
      if (field) fieldsByName.set(field.name, field)
      if ((!field && text(node, 'readAction')) || (ref && !origin)) unknownRead = true
    }
    const fields = [...fieldsByName.values()]
    return dimNames(r, nameRaw, budget).map((d) => ({
      name: prefix + d.name, offset: baseOff + offs + d.add, size,
      access: text(r, 'access') ?? from?.access ?? defaults.access,
      modifiedWriteValues: text(r, 'modifiedWriteValues') ?? from?.modifiedWriteValues,
      readAction: text(r, 'readAction') ?? from?.readAction ?? (unknownRead ? 'unknown' : undefined),
      resetValue: parseSvdNumber(text(r, 'resetValue')) ?? from?.resetValue,
      description: text(r, 'description') ?? from?.description, fields
    }))
  }
  for (const r of regs) for (const x of build(r)) { out.push(x); byName.set(x.name.slice(prefix.length), x) }
  for (const c of container.kids.filter((k) => k.tag === 'cluster')) {
    const cn = text(c, 'name') ?? ''
    const co = parseSvdNumber(text(c, 'addressOffset')) ?? 0
    const clusterDefaults = { size: parseSvdNumber(text(c, 'size')) ?? defaults.size, access: text(c, 'access') ?? defaults.access }
    for (const d of dimNames(c, cn, budget)) {
      for (const reg of registersOf(c, clusterDefaults, budget, known, [], prefix + d.name + '_', baseOff + co + d.add, depth + 1)) out.push(reg)
    }
  }
  const overridden = new Set(out.map((reg) => reg.name))
  const unchanged = inherited.filter((reg) => !overridden.has(reg.name))
  spend(budget, unchanged.length)
  return [...unchanged, ...out]
}

export function parseSvd(xml: string): SvdDevice {
  if (xml.length > 16 * 1024 * 1024) throw new Error('Файл SVD слишком большой.')
  const budget = { left: MAX_EXPANSION }
  const dev = parseXml(xml)
  if (dev.tag !== 'device') throw new Error('Это не файл SVD: нет элемента <device>.')
  const nameOfDevice = text(dev, 'name') ?? ''
  const defaults = { size: parseSvdNumber(text(dev, 'size')) ?? 32, access: text(dev, 'access') }
  const pnodes = child(dev, 'peripherals')?.kids.filter((k) => k.tag === 'peripheral') ?? []
  const done = new Map<string, SvdPeripheral>()
  const list: SvdPeripheral[] = []
  const known = new Map<string, SvdRegister>()
  // сначала те, что без derivedFrom: база нужна раньше производных
  const order = [...pnodes.filter((p) => !p.attrs['derivedFrom']), ...pnodes.filter((p) => p.attrs['derivedFrom'])]
  for (const p of order) {
    const name = text(p, 'name')
    const base = parseSvdNumber(text(p, 'baseAddress'))
    if (!name || base === undefined) continue
    const from = p.attrs['derivedFrom'] ? done.get(p.attrs['derivedFrom']) : undefined
    const dflt = { size: parseSvdNumber(text(p, 'size')) ?? defaults.size, access: text(p, 'access') ?? defaults.access }
    const hasRegisters = !!child(p, 'registers')
    let regs = hasRegisters ? registersOf(p, dflt, budget, known, from?.registers) : from?.registers ?? []
    if (p.attrs['derivedFrom'] && !from) regs = regs.map((r) => ({ ...r, readAction: r.readAction ?? 'unknown' }))
    // В SVD STM32F103 свойство пропущено. Регистр EXTI_PR очищает флаги записью единицы (RM0008).
    if (/^STM32F10[13]/i.test(nameOfDevice) && name === 'EXTI' && base === 0x40010400) {
      regs = regs.map((reg) => reg.name === 'PR' && reg.offset === 0x14 && !reg.modifiedWriteValues
        ? { ...reg, modifiedWriteValues: 'oneToClear' } : reg)
    }
    const expanded = dimNames(p, name, budget)
    spend(budget, (expanded.length - Number(hasRegisters)) * regs.length)
    for (const d of expanded) {
      const per: SvdPeripheral = { name: d.name, base: base + d.add, description: text(p, 'description') ?? from?.description, group: text(p, 'groupName') ?? from?.group, registers: regs }
      done.set(d.name, per)
      for (const reg of regs) known.set(d.name + '.' + reg.name, reg)
      list.push(per)
    }
  }
  list.sort((a, b) => a.base - b.base || a.name.localeCompare(b.name))
  return { name: nameOfDevice, peripherals: list }
}

/** Значение поля из значения регистра. */
/** Чтение может сбросить флаг или извлечь данные из очереди. */
export function hasReadSideEffect(reg: SvdRegister): boolean {
  return !!reg.readAction || reg.fields.some((f) => !!f.readAction) || /^(DR|RDR|RXDR|TDR|JDR\d|FIFO|RXFIFO|CLRFR)$/i.test(reg.name)
}

export function fieldValue(reg: number, f: Pick<SvdField, 'bitOffset' | 'bitWidth'>): number {
  const mask = f.bitWidth >= 32 ? 0xffffffff : (2 ** f.bitWidth) - 1
  return Math.floor(reg / 2 ** f.bitOffset) % (mask + 1)
}

/** Значение регистра с новым значением поля. */
export function withField(reg: number, f: Pick<SvdField, 'bitOffset' | 'bitWidth'>, v: number): number {
  const width = Math.min(f.bitWidth, 32)
  const mask = (2 ** width) - 1
  const cur = fieldValue(reg, f)
  return (reg + (Math.min(v, mask) - cur) * 2 ** f.bitOffset) >>> 0
}

/** Формирует одно значение для записи поля с безопасными битами для соседних полей. */
export function fieldWriteValue(reg: SvdRegister, field: SvdField, value: number, current?: number): number | null {
  const valid = (f: SvdField): boolean => Number.isInteger(f.bitOffset) && Number.isInteger(f.bitWidth)
    && f.bitOffset >= 0 && f.bitWidth > 0 && f.bitOffset + f.bitWidth <= reg.size
  if (!registerBytes(reg.size) || !valid(field) || !isWritable(reg.access) || !isWritable(field.access) ||
      !Number.isInteger(value) || value < 0 || value >= 2 ** field.bitWidth) return null
  const readOnly = (access?: string): boolean => access === 'read-only'
  const ordinary = (mode?: string): boolean => !mode || mode === 'modify'
  const neutral = (mode?: string): number | null => {
    if (mode === 'oneToClear' || mode === 'oneToSet' || mode === 'oneToToggle') return 0
    if (mode === 'zeroToClear' || mode === 'zeroToSet' || mode === 'zeroToToggle') return 1
    return null
  }
  let result = 0
  for (let bit = 0; bit < reg.size; bit++) {
    const inField = (f: SvdField): boolean => f.bitOffset <= bit && bit < f.bitOffset + f.bitWidth
    const owners = reg.fields.filter(inField)
    if (owners.length > 1) return null
    const owner = owners[0]
    const mode = owner?.modifiedWriteValues ?? reg.modifiedWriteValues
    let write: number | null
    if (inField(field)) {
      if (!ordinary(mode) && neutral(mode) === null) return null
      write = (value >>> (bit - field.bitOffset)) & 1
    } else if (readOnly(owner?.access)) write = 0
    else if (!ordinary(mode)) write = neutral(mode)
    else write = current === undefined || /write-only|writeOnce/i.test(owner?.access ?? reg.access ?? '') ? null : (current >>> bit) & 1
    if (write === null) return null
    result += write * 2 ** bit
  }
  return result
}

export const isWritable = (access?: string): boolean => !access || /write|read-write/i.test(access) && !/^read-only$/i.test(access)

/** STM32 использует порядок байтов от младшего к старшему. */
export function registerBytes(size: number): number {
  return size === 8 || size === 16 || size === 32 ? size / 8 : 0
}

export function decodeRegister(bytes: number[], size: number): number | undefined {
  if (!registerBytes(size) || bytes.length !== registerBytes(size)) return undefined
  return bytes.reduce((value, byte, i) => value + byte * 256 ** i, 0)
}

export function encodeRegister(value: number, size: number): number[] | null {
  const count = registerBytes(size)
  if (!count || !Number.isInteger(value) || value < 0 || value >= 2 ** size) return null
  return Array.from({ length: count }, (_, i) => Math.floor(value / 256 ** i) & 255)
}
