// Генератор C++ для Arduino из блоков. Типы переменных выводятся по тому, что в них записывают
// (число, дробь, логическое, текст) — школьнику не нужно выбирать int или float.
import * as Blockly from 'blockly'
import { currentBoard } from './defs'

export const Order = {
  ATOMIC: 0,
  POSTFIX: 1,
  UNARY: 2,
  MULT: 3,
  ADD: 4,
  REL: 6,
  EQ: 7,
  AND: 11,
  OR: 12,
  COND: 13,
  ASSIGN: 14,
  NONE: 99
} as const

export type CType = 'bool' | 'int' | 'long' | 'unsigned long' | 'int64_t' | 'float' | 'String'
const RANK: Record<CType, number> = { bool: 0, int: 1, long: 2, 'unsigned long': 3, int64_t: 4, float: 5, String: 6 }
const merge = (a: CType | null, b: CType | null): CType | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b)

const RESERVED = new Set(('alignas alignof and asm auto bool break case catch char class const constexpr continue default delete do double else enum explicit ' +
  'export extern false float for friend goto if inline int long mutable namespace new noexcept not nullptr operator or private protected public ' +
  'register return short signed sizeof static struct switch template this throw true try typedef typeid typename union unsigned using virtual void ' +
  'volatile while xor setup loop delay millis micros pinMode digitalWrite digitalRead analogRead analogWrite tone noTone map min max abs round ' +
  'random randomSeed constrain sqrt pow sin cos tan log exp floor ceil Serial String HIGH LOW INPUT OUTPUT INPUT_PULLUP LED_BUILTIN PI byte word ' +
  'boolean main sonarCm A0 A1 A2 A3 A4 A5 B0 B1 D0 D1 i j k').split(/\s+/))

const TR: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' }

/** Имя для C++ из любого (в том числе русского) названия: «счётчик кругов» → schetchikKrugov. */
export function cName(raw: string, fallback = 'value'): string {
  const lat = raw.split('').map((c) => {
    const lo = c.toLowerCase()
    if (TR[lo] === undefined) return c
    const t = TR[lo]
    return c !== lo && t ? t[0].toUpperCase() + t.slice(1) : t
  }).join('')
  const parts = lat.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
  let id = parts.map((p, i) => (i ? p[0].toUpperCase() + p.slice(1) : p[0].toLowerCase() + p.slice(1))).join('')
  if (!id) id = fallback
  if (/^[0-9]/.test(id)) id = '_' + id
  if (RESERVED.has(id)) id += '_'
  return id.slice(0, 40)
}

const cString = (s: string): string => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"'
const pinId = (p: string): string => p.replace(/[^A-Za-z0-9]/g, '')

interface Ctx {
  includes: Set<string>
  defines: Map<string, string>
  globals: Map<string, string>
  helpers: Map<string, string>
  pinModes: Map<string, string>
  mixedPins: Set<string>
  types: Map<Blockly.Block, CType | null>
  setupFirst: Map<string, string>
  serial: boolean
  random: boolean
  varName: Map<string, string>
  varType: Map<string, CType>
  procName: Map<string, string>
  procDef: Map<string, Blockly.Block>
  procType: Map<string, CType | null>
  params: Map<Blockly.Block, string[]>
  allocName: (base: string) => string
  deviceNames: Map<string, string>
  loopVar: number
  libs: Set<string>
}

type Gen = ArduinoGenerator
type Fn = (b: Blockly.Block, g: Gen) => string | [string, number] | null

export class ArduinoGenerator extends Blockly.CodeGenerator {
  ctx!: Ctx
  constructor() {
    super('Arduino')
    this.INDENT = '  '
    Object.assign(this.forBlock, F)
    // a && b && c без лишних скобок; у + и * скобки остаются — там важен порядок для - и /
    this.ORDER_OVERRIDES = [[Order.UNARY, Order.UNARY], [Order.AND, Order.AND], [Order.OR, Order.OR]]
  }
  scrub_(block: Blockly.Block, code: string, thisOnly?: boolean): string {
    const next = block.nextConnection?.targetBlock()
    return code + (next && !thisOnly ? this.blockToCode(next) : '')
  }
  v(b: Blockly.Block, name: string, order: number, dflt = '0'): string {
    return this.valueToCode(b, name, order) || dflt
  }
  s(b: Blockly.Block, name: string): string {
    return this.statementToCode(b, name)
  }
  pin(pin: string, mode: string): void {
    if (!this.ctx.mixedPins.has(pin) && !this.ctx.pinModes.has(pin)) this.ctx.pinModes.set(pin, `pinMode(${pin}, ${mode});`)
  }
  input(pin: string, mode: string, read: string, setMode = true): string {
    if (setMode) this.pin(pin, mode)
    return this.ctx.mixedPins.has(pin) ? `(pinMode(${pin}, ${mode}), ${read}(${pin}))` : `${read}(${pin})`
  }
  output(pin: string, write: string, ...values: string[]): string {
    this.pin(pin, 'OUTPUT')
    if (!this.ctx.mixedPins.has(pin)) return `${write}(${pin}, ${values.join(', ')});\n`
    // Чтение того же пина во входном выражении может изменить режим. Считаем входы заранее.
    const prepared = values.map((value, i) => `  const auto avride_pin_value_${i} = ${value};\n`)
    const args = values.map((_, i) => `avride_pin_value_${i}`)
    return `{\n${prepared.join('')}  pinMode(${pin}, OUTPUT);\n  ${write}(${pin}, ${args.join(', ')});\n}\n`
  }
  deviceName(key: string): string {
    const existing = this.ctx.deviceNames.get(key)
    if (existing) return existing
    const name = this.ctx.allocName(key)
    this.ctx.deviceNames.set(key, name)
    return name
  }
  varOf(b: Blockly.Block, field = 'VAR'): string {
    const id = b.getFieldValue(field) as string
    return this.ctx.varName.get(id) ?? 'avride_user_' + cName(b.getField(field)?.getText() ?? 'x')
  }
}

// ---------- вывод типов ----------
const paramKey = (def: Blockly.Block, position: number): string => def.id + ':' + position
function varKey(b: Blockly.Block, ctx: Ctx): string {
  const id = b.getFieldValue('VAR') as string
  const root = b.getRootBlock()
  const position = ctx.params.get(root)?.indexOf(id) ?? -1
  return position < 0 ? id : paramKey(root, position)
}
const signedType = (type: CType | null): CType => type === 'unsigned long' || type === 'long' || type === 'int64_t' ? 'int64_t' : type === 'float' ? 'float' : 'long'

function constrainType(types: (CType | null)[]): CType {
  const type = types.reduce(merge, null)
  return type === 'unsigned long' && types.some((t) => t !== 'unsigned long') ? 'int64_t' : type ?? 'int'
}

const moduloType = (a: CType | null, b: CType | null): CType =>
  a === 'float' || b === 'float' ? 'float' : a === 'unsigned long' && b === 'unsigned long' ? 'unsigned long'
    : a === 'unsigned long' || b === 'unsigned long' || a === 'int64_t' || b === 'int64_t' ? 'int64_t' : 'long'

function valueType(b: Blockly.Block | null | undefined, ctx: Ctx): CType | null {
  if (!b?.isEnabled() || b.getInheritedDisabled()) return null
  if (ctx.types.has(b)) return ctx.types.get(b)!
  const type = inferValueType(b, ctx)
  ctx.types.set(b, type)
  return type
}
function inferValueType(b: Blockly.Block, ctx: Ctx): CType | null {
  const sub = (name: string): CType | null => valueType(b.getInputTargetBlock(name), ctx)
  switch (b.type) {
    case 'math_number': {
      const n = Number(b.getFieldValue('NUM'))
      return Number.isInteger(n) && n >= -2147483648 && n <= 2147483647 ? (n < -32768 || n > 32767 ? 'long' : 'int') : 'float'
    }
    case 'math_arithmetic': {
      const op = b.getFieldValue('OP')
      if (op === 'DIVIDE' || op === 'POWER') return 'float'
      const type = merge(sub('A'), sub('B'))
      if (type === 'unsigned long' && (op === 'MINUS' || sub('A') !== sub('B'))) return 'int64_t'
      return !type || RANK[type] < RANK.long ? 'long' : type
    }
    case 'math_single':
      return b.getFieldValue('OP') === 'NEG' ? signedType(sub('NUM')) : 'float'
    case 'math_trig': case 'math_constant': case 'math_random_float': case 'math_atan2': case 'sonar_cm': case 'dht_read':
      return 'float'
    case 'math_round': case 'math_random_int': case 'math_map_range': case 'serial_read_number':
      return 'long'
    case 'math_modulo': return moduloType(sub('DIVIDEND'), sub('DIVISOR'))
    case 'io_analog_read': return 'int'
    case 'text_length': return 'unsigned long'
    case 'math_constrain':
      return constrainType(['VALUE', 'LOW', 'HIGH'].map((input) => sub(input) ?? 'int'))
    case 'time_millis':
      return 'unsigned long'
    case 'logic_boolean': case 'logic_compare': case 'logic_operation': case 'logic_negate': case 'io_button': case 'io_digital_read': case 'serial_available': case 'text_isEmpty':
      return 'bool'
    case 'text': case 'text_join': case 'serial_read_text':
      return 'String'
    case 'logic_ternary':
      return merge(sub('THEN'), sub('ELSE'))
    case 'variables_get': return ctx.varType.get(varKey(b, ctx)) ?? null
    case 'procedures_callreturn':
      return ctx.procType.get(b.getFieldValue('NAME') as string) ?? null
  }
  return null
}

/** Типы переменных и функций: проходим, пока типы меняются (переменная из переменной). */
function inferTypes(ws: Blockly.Workspace, ctx: Ctx, all: Blockly.Block[]): void {
  for (;;) {
    ctx.types.clear()
    let changed = false
    const put = (id: string, t: CType | null): void => {
      if (!t) return
      const m = merge(ctx.varType.get(id) ?? null, t)!
      if (m !== ctx.varType.get(id)) {
        ctx.varType.set(id, m)
        changed = true
      }
    }
    for (const b of all) {
      if (b.type === 'variables_set') put(varKey(b, ctx), valueType(b.getInputTargetBlock('VALUE'), ctx))
      else if (b.type === 'math_change') {
        const id = varKey(b, ctx)
        const delta = valueType(b.getInputTargetBlock('DELTA'), ctx)
        put(id, merge(delta === 'unsigned long' || ctx.varType.get(id) === 'unsigned long' ? 'int64_t' : 'long', delta))
      }
      else if (b.type === 'controls_for') {
        const t = ['FROM', 'TO', 'BY'].map((n) => valueType(b.getInputTargetBlock(n), ctx)).reduce(merge, null)
        put(varKey(b, ctx), t === 'bool' || !t ? 'int' : t)
      } else if (b.type === 'procedures_callnoreturn' || b.type === 'procedures_callreturn') {
        const def = Blockly.Procedures.getDefinition(b.getFieldValue('NAME'), ws)
        if (def) ctx.params.get(def)?.forEach((_id, i) => put(paramKey(def, i), valueType(b.getInputTargetBlock('ARG' + i), ctx)))
      } else if (b.type === 'procedures_defreturn' || b.type === 'procedures_ifreturn') {
        const def = b.getRootBlock()
        if (def.type !== 'procedures_defreturn') continue
        const name = def.getFieldValue('NAME') as string
        const t = merge(ctx.procType.get(name) ?? null, valueType(b.getInputTargetBlock(b === def ? 'RETURN' : 'VALUE'), ctx))
        if (t !== (ctx.procType.get(name) ?? null)) {
          ctx.procType.set(name, t)
          changed = true
        }
      }
    }
    if (!changed) break
  }
}

// ---------- блоки ----------
const F: Record<string, Fn> = {}

F.io_led_builtin = (b, g) => {
  g.ctx.defines.set('LED_BUILTIN', '#ifndef LED_BUILTIN\n#define LED_BUILTIN 2\n#endif')
  return g.output('LED_BUILTIN', 'digitalWrite', b.getFieldValue('STATE'))
}
F.io_digital_write = (b, g) => {
  const p = b.getFieldValue('PIN')
  return g.output(p, 'digitalWrite', b.getFieldValue('STATE'))
}
F.io_digital_write_value = (b, g) => {
  const p = b.getFieldValue('PIN')
  return g.output(p, 'digitalWrite', `${g.v(b, 'VALUE', Order.COND, 'false')} ? HIGH : LOW`)
}
F.io_button = (b, g) => {
  const p = b.getFieldValue('PIN')
  return [`${g.input(p, 'INPUT_PULLUP', 'digitalRead')} == LOW`, Order.EQ]
}
F.io_digital_read = (b, g) => {
  const p = b.getFieldValue('PIN')
  return [`${g.input(p, 'INPUT', 'digitalRead')} == HIGH`, Order.EQ]
}
F.io_analog_read = (b, g) => [g.input(b.getFieldValue('PIN'), 'INPUT', 'analogRead', false), Order.POSTFIX]
F.io_analog_write = (b, g) => {
  const p = b.getFieldValue('PIN')
  return g.output(p, 'analogWrite', g.v(b, 'VALUE', Order.NONE))
}
F.io_tone = (b, g) => {
  const p = b.getFieldValue('PIN')
  const freq = g.v(b, 'FREQ', Order.NONE, '440')
  const duration = g.v(b, 'DUR', Order.NONE, '200')
  if (!g.ctx.mixedPins.has(p) && hasEffect(b, 'FREQ') && hasEffect(b, 'DUR')) {
    g.pin(p, 'OUTPUT')
    return orderedCall('tone', [p, freq, duration], 'void') + ';\n'
  }
  return g.output(p, 'tone', freq, duration)
}
F.io_notone = (b) => `noTone(${b.getFieldValue('PIN')});\n`

function delayCode(g: Gen, value: string): string {
  const name = g.deviceName('avrideDelay')
  g.ctx.includes.add('#include <limits.h>')
  // Препроцессор .ino строит прототипы функций. Перегрузки сохраняют точность целых на AVR.
  const types = ['int', 'unsigned int', 'long', 'unsigned long', 'long long', 'unsigned long long', 'double']
  g.ctx.helpers.set(name, types.map((type) => {
    const overflow = type === 'double' ? 'ms >= (double)ULONG_MAX + 1.0' : '(uint64_t)ms > ULONG_MAX'
    return `static inline void ${name}(${type} ms) {
  if (!(ms > 0)) return;
  delay(${overflow} ? ULONG_MAX : (unsigned long)ms);
}`
  }).join('\n\n'))
  return `${name}(${value});\n`
}
F.time_delay = (b, g) => {
  const ms = g.v(b, 'MS', Order.NONE, '1000')
  return /^\d+$/.test(ms) ? `delay(${ms});\n` : delayCode(g, ms)
}
F.time_delay_sec = (b, g) => {
  const sec = g.v(b, 'SEC', Order.NONE, '1')
  const ms = /^\d+(\.\d+)?$/.test(sec) ? Math.round(Number(sec) * 1000) : NaN
  return ms <= 4294967295 ? `delay(${ms});\n` : delayCode(g, `(double)(${sec}) * 1000.0`)
}
F.time_millis = () => ['millis()', Order.POSTFIX]

function serialValue(b: Blockly.Block, g: Gen, input: string, dflt: string): string {
  const code = g.v(b, input, Order.NONE, dflt)
  if (valueType(b.getInputTargetBlock(input), g.ctx) !== 'int64_t') return code
  const name = g.deviceName('avrideWideText')
  // Print и String в AVR не принимают 64-битное число. Преобразуем все цифры без сужения.
  g.ctx.helpers.set(name, `static String ${name}(int64_t value) {
  char text[21];
  char *end = text + sizeof(text);
  *--end = 0;
  uint64_t left = value < 0 ? (uint64_t)(-(value + 1)) + 1 : (uint64_t)value;
  do {
    *--end = '0' + left % 10;
    left /= 10;
  } while (left);
  if (value < 0) *--end = '-';
  return String(end);
}`)
  return `${name}(${code})`
}

const serial = (g: Gen): void => { g.ctx.serial = true }
F.serial_println = (b, g) => { serial(g); return `Serial.println(${serialValue(b, g, 'TEXT', '""')});\n` }
F.serial_print = (b, g) => { serial(g); return `Serial.print(${serialValue(b, g, 'TEXT', '""')});\n` }
F.serial_available = (_b, g) => { serial(g); return ['Serial.available() > 0', Order.REL] }
F.serial_read_number = (_b, g) => { serial(g); return ['Serial.parseInt()', Order.POSTFIX] }
F.serial_read_text = (_b, g) => { serial(g); return ["Serial.readStringUntil('\\n')", Order.POSTFIX] }

F.servo_write = (b, g) => {
  const p = b.getFieldValue('PIN')
  const sv = currentBoard().servo
  const name = g.deviceName('servo' + pinId(p))
  g.ctx.includes.add(`#include <${sv.header}>`)
  g.ctx.libs.add(sv.lib)
  g.ctx.globals.set(name, `Servo ${name};`)
  g.ctx.setupFirst.set(name, `${name}.attach(${p});`)
  return `${name}.write(${g.v(b, 'ANGLE', Order.NONE, '90')});\n`
}
F.sonar_cm = (b, g) => {
  g.ctx.helpers.set('sonarCm', [
    '// Расстояние ультразвуковым датчиком HC-SR04, см (999 — ничего не найдено)',
    'float sonarCm(int trig, int echo) {',
    '  pinMode(trig, OUTPUT);',
    '  pinMode(echo, INPUT);',
    '  digitalWrite(trig, LOW);',
    '  delayMicroseconds(2);',
    '  digitalWrite(trig, HIGH);',
    '  delayMicroseconds(10);',
    '  digitalWrite(trig, LOW);',
    '  unsigned long t = pulseIn(echo, HIGH, 30000UL);',
    '  return t == 0 ? 999 : t / 58.0;',
    '}'
  ].join('\n'))
  return [`sonarCm(${b.getFieldValue('TRIG')}, ${b.getFieldValue('ECHO')})`, Order.POSTFIX]
}
F.dht_read = (b, g) => {
  const p = b.getFieldValue('PIN')
  const name = g.deviceName('dht' + pinId(p))
  g.ctx.includes.add('#include <DHT.h>')
  g.ctx.libs.add('DHT sensor library')
  if (!g.ctx.globals.has(name)) g.ctx.globals.set(name, `DHT ${name}(${p}, ${b.getFieldValue('MODEL')});`)
  g.ctx.setupFirst.set(name, `${name}.begin();`)
  return [`${name}.${b.getFieldValue('WHAT') === 'H' ? 'readHumidity' : 'readTemperature'}()`, Order.POSTFIX]
}

// логика
F.logic_boolean = (b) => [b.getFieldValue('BOOL') === 'TRUE' ? 'true' : 'false', Order.ATOMIC]
F.logic_compare = (b, g) => {
  const op = ({ EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>=' } as Record<string, string>)[b.getFieldValue('OP')]
  const order = op === '==' || op === '!=' ? Order.EQ : Order.REL
  const [a, c] = ['A', 'B'].map((input) => valueType(b.getInputTargetBlock(input), g.ctx))
  const signed = (type: CType | null): boolean => type === 'int' || type === 'long' || type === 'int64_t'
  const wide = (a === 'unsigned long' && signed(c)) || (c === 'unsigned long' && signed(a))
  const format = (left: string, right: string): string => wide ? `(int64_t)(${left}) ${op} (int64_t)(${right})` : `${left} ${op} ${right}`
  if (orderedOperands(b)) return orderedBinary(g.v(b, 'A', Order.NONE), g.v(b, 'B', Order.NONE), format, 'bool')
  return [format(g.v(b, 'A', wide ? Order.NONE : order), g.v(b, 'B', wide ? Order.NONE : order)), order]
}
F.logic_operation = (b, g) => {
  const and = b.getFieldValue('OP') === 'AND'
  const order = and ? Order.AND : Order.OR
  return [`${g.v(b, 'A', order, 'false')} ${and ? '&&' : '||'} ${g.v(b, 'B', order, 'false')}`, order]
}
F.logic_negate = (b, g) => [`!${g.v(b, 'BOOL', Order.UNARY, 'true')}`, Order.UNARY]
F.logic_ternary = (b, g) => [`${g.v(b, 'IF', Order.COND, 'false')} ? ${g.v(b, 'THEN', Order.COND)} : ${g.v(b, 'ELSE', Order.COND)}`, Order.COND]
F.controls_if = (b, g) => {
  let code = ''
  let n = 0
  while (b.getInput('IF' + n)) {
    code += (n ? ' else if (' : 'if (') + g.v(b, 'IF' + n, Order.NONE, 'false') + ') {\n' + g.s(b, 'DO' + n) + '}'
    n++
  }
  if (b.getInput('ELSE')) code += ' else {\n' + g.s(b, 'ELSE') + '}'
  return code + '\n'
}
F.controls_ifelse = F.controls_if

// циклы
F.controls_repeat_ext = (b, g) => {
  const i = 'avride_i' + g.ctx.loopVar++
  const times = g.v(b, 'TIMES', Order.NONE, '10')
  return `for (long ${i} = 0, ${i}_limit = (long)(${times}); ${i} < ${i}_limit; ${i}++) {\n${g.s(b, 'DO')}}\n`
}
F.controls_repeat = (b, g) => {
  const i = 'avride_i' + g.ctx.loopVar++
  return `for (long ${i} = 0; ${i} < ${Number(b.getFieldValue('TIMES')) || 0}; ${i}++) {\n${g.s(b, 'DO')}}\n`
}
F.controls_whileUntil = (b, g) => {
  const until = b.getFieldValue('MODE') === 'UNTIL'
  const cond = g.v(b, 'BOOL', until ? Order.UNARY : Order.NONE, 'false')
  return `while (${until ? '!' + cond : cond}) {\n${g.s(b, 'DO')}}\n`
}
F.controls_for = (b, g) => {
  const v = g.varOf(b)
  const id = g.ctx.loopVar++
  const start = `_avride_for_start_${id}`
  const end = `_avride_for_end_${id}`
  const step = `_avride_for_step_${id}`
  const down = `_avride_for_down_${id}`
  const counter = `_avride_for_counter_${id}`
  const next = `_avride_for_next_${id}`
  const more = `_avride_for_more_${id}`
  const type = g.ctx.varType.get(varKey(b, g.ctx)) === 'float' ? 'double' : 'long long'
  // Широкий счётчик не переполняется при проходе через границу типа переменной.
  return `{
  const ${type} ${start} = ${g.v(b, 'FROM', Order.NONE, '1')};
  const ${type} ${end} = ${g.v(b, 'TO', Order.NONE, '10')};
  ${type} ${step} = ${g.v(b, 'BY', Order.NONE, '1')};
`
    + `  if (${step} < 0) ${step} = -${step};
  if (${step} == 0) ${step} = 1;
`
    + `  const bool ${down} = ${start} > ${end};
  ${type} ${counter} = ${start}, ${next} = ${start};
`
    + `  for (bool ${more} = ${down} ? ${start} >= ${end} : ${start} <= ${end}; ${more};
`
    + `       ${next} = ${counter} + (${down} ? -${step} : ${step}),
`
    + `       ${more} = ${down} ? ${next} < ${counter} && ${next} >= ${end} : ${next} > ${counter} && ${next} <= ${end},
`
    + `       ${counter} = ${next}) {
    ${v} = ${counter};
`
    + `${g.prefixLines(g.s(b, 'DO'), g.INDENT)}  }
}
`
}
F.controls_flow_statements = (b) => (b.getFieldValue('FLOW') === 'BREAK' ? 'break;\n' : 'continue;\n')

// математика
F.math_number = (b) => {
  const n = Number(b.getFieldValue('NUM'))
  const text = Number.isInteger(n) && (n < -2147483648 || n > 2147483647) && !/[eE]/.test(String(n)) ? n.toFixed(1) : String(n)
  return [text, n < 0 ? Order.UNARY : Order.ATOMIC]
}
function hasEffect(block: Blockly.Block, input: string): boolean {
  return block.getInputTargetBlock(input)?.getDescendants(false).some((value) =>
    value.isEnabled() && /^(?:serial_|procedures_call|math_random|io_|sonar_|dht_)/.test(value.type)) ?? false
}

function orderedOperands(block: Blockly.Block): boolean {
  return hasEffect(block, 'A') && hasEffect(block, 'B')
}

function orderedBinary(a: string, b: string, format: (a: string, b: string) => string, type: CType): [string, number] {
  return [`([&]() -> ${type} { const auto avride_left = ${a}; const auto avride_right = ${b}; return ${format('avride_left', 'avride_right')}; }())`, Order.POSTFIX]
}

F.math_arithmetic = (b, g) => {
  const op = b.getFieldValue('OP') as string
  const ordered = orderedOperands(b)
  if (op === 'POWER' && ordered) return orderedBinary(g.v(b, 'A', Order.NONE), g.v(b, 'B', Order.NONE), (a, c) => `pow(${a}, ${c})`, 'float')
  if (op === 'POWER') return [`pow(${g.v(b, 'A', Order.NONE)}, ${g.v(b, 'B', Order.NONE)})`, Order.POSTFIX]
  const [sym, order] = ({ ADD: ['+', Order.ADD], MINUS: ['-', Order.ADD], MULTIPLY: ['*', Order.MULT], DIVIDE: ['/', Order.MULT] } as Record<string, [string, number]>)[op]
  // При делении нужен дробный результат. Левое выражение строим один раз.
  const type = valueType(b, g.ctx)
  const cast = type === 'long' || type === 'float' || type === 'int64_t' ? `(${type})` : ''
  if (ordered) return orderedBinary(g.v(b, 'A', Order.NONE), g.v(b, 'B', Order.NONE, op === 'DIVIDE' ? '1' : '0'),
    (a, c) => `${cast}${a} ${sym} ${c}`, type ?? 'long')
  const a = cast + g.v(b, 'A', cast ? Order.UNARY : order)
  return [`${a} ${sym} ${g.v(b, 'B', order, op === 'DIVIDE' ? '1' : '0')}`, order]
}
F.math_single = (b, g) => {
  const op = b.getFieldValue('OP') as string
  if (op === 'NEG') {
    const num = g.v(b, 'NUM', Order.UNARY)
    const type = valueType(b, g.ctx)
    return [`-(${type === 'float' ? '' : `(${type})`}${num})`, Order.UNARY]
  }
  const x = g.v(b, 'NUM', Order.NONE)
  const fn: Record<string, string> = { ROOT: `sqrt(${x})`, ABS: `fabs(${x})`, LN: `log(${x})`, LOG10: `log10(${x})`, EXP: `exp(${x})`, POW10: `pow(10, ${x})` }
  return [fn[op] ?? x, Order.POSTFIX]
}
F.math_trig = (b, g) => {
  const op = (b.getFieldValue('OP') as string).toLowerCase()
  if (op.startsWith('a')) return [`${op}(${g.v(b, 'NUM', Order.NONE)}) / PI * 180`, Order.MULT]
  return [`${op}(${g.v(b, 'NUM', Order.MULT)} / 180.0 * PI)`, Order.POSTFIX]
}
F.math_constant = (b) => [({ PI: 'PI', E: 'M_E', GOLDEN_RATIO: '1.61803398875', SQRT2: 'SQRT2', SQRT1_2: 'SQRT1_2', INFINITY: 'INFINITY' } as Record<string, string>)[b.getFieldValue('CONSTANT')] ?? 'PI', Order.ATOMIC]
F.math_round = (b, g) => {
  const fn = ({ ROUND: 'lround', ROUNDUP: 'ceil', ROUNDDOWN: 'floor' } as Record<string, string>)[b.getFieldValue('OP')]
  g.ctx.includes.add('#include <math.h>')
  return [`(long)${fn}(${g.v(b, 'NUM', Order.NONE)})`, Order.UNARY]
}
// Инициализаторы выполняются по очереди, даже если входы читают из одного порта.
function orderedCall(name: string, values: string[], type: CType | 'void'): string {
  if (values.length < 2) return `${name}(${values.join(', ')})`
  const args = values.map((_, i) => `avride_arg_${i}`)
  const prepare = values.map((value, i) => `const auto ${args[i]} = ${value};`).join(' ')
  return `([&]() -> ${type} { ${prepare} return ${name}(${args.join(', ')}); }())`
}

F.math_modulo = (b, g) => {
  const type = valueType(b, g.ctx) ?? 'long'
  const name = g.deviceName(type === 'float' ? 'avrideFloatRemainder' : type === 'unsigned long' ? 'avrideUnsignedRemainder' : type === 'int64_t' ? 'avrideWideRemainder' : 'avrideRemainder')
  const remainder = type === 'float' ? 'fmod(a, b)' : 'a % b'
  const zero = type === 'long' || type === 'int64_t' ? 'b == 0 || b == -1' : 'b == 0'
  if (type === 'float') g.ctx.includes.add('#include <math.h>')
  g.ctx.helpers.set(name, `static ${type} ${name}(${type} a, ${type} b) {
  return ${zero} ? 0 : ${remainder};
}`)
  return [orderedCall(name, [g.v(b, 'DIVIDEND', Order.NONE), g.v(b, 'DIVISOR', Order.NONE, '1')], type), Order.POSTFIX]
}
F.math_constrain = (b, g) => {
  const type = valueType(b, g.ctx) ?? 'int'
  const name = g.deviceName('avrideConstrain' + type.split(' ').map((word) => word[0].toUpperCase() + word.slice(1)).join(''))
  g.ctx.helpers.set(name, `static ${type} ${name}(${type} value, ${type} low, ${type} high) {
  return value < low ? low : value > high ? high : value;
}`)
  return [orderedCall(name, [g.v(b, 'VALUE', Order.NONE), g.v(b, 'LOW', Order.NONE), g.v(b, 'HIGH', Order.NONE, '100')], type), Order.POSTFIX]
}
F.math_random_int = (b, g) => {
  g.ctx.random = true
  const name = g.deviceName('avrideRandomInt')
  g.ctx.helpers.set(name, `static long ${name}(long low, long high) {
  if (low >= high) return low;
  const uint64_t span = (int64_t)high - low + 1;
  if (span <= 2147483647LL && high < 2147483647L) return random(low, high + 1L);
  const uint64_t limit = (4294967296ULL / span) * span;
  uint64_t value;
  do {
    const uint32_t upper = random(65536L);
    value = (upper << 16) | (uint32_t)random(65536L);
  } while (value >= limit);
  return (int64_t)low + (int64_t)(value % span);
}`)
  return [orderedCall(name, [g.v(b, 'FROM', Order.NONE, '1'), g.v(b, 'TO', Order.NONE, '100')], 'long'), Order.POSTFIX]
}
F.math_random_float = (_b, g) => {
  g.ctx.random = true
  return ['(random(10000) / 10000.0)', Order.ATOMIC]
}
F.math_map_range = (b, g) => {
  const name = g.deviceName('avrideMap')
  g.ctx.includes.add('#include <limits.h>')
  // Разности 32-битных входов и их произведение помещаются в uint64_t по модулю.
  g.ctx.helpers.set(name, `static long ${name}(long value, long fromLow, long fromHigh, long toLow, long toHigh) {
  const int64_t a = (int64_t)value - fromLow;
  const int64_t b = (int64_t)toHigh - toLow;
  const int64_t d = (int64_t)fromHigh - fromLow;
  if (!d) return toLow;
  const bool negative = ((a < 0) != (b < 0)) != (d < 0);
  const uint64_t magnitude = (uint64_t)(a < 0 ? -a : a) * (uint64_t)(b < 0 ? -b : b) / (uint64_t)(d < 0 ? -d : d);
  const uint64_t room = negative ? (int64_t)toLow - LONG_MIN : (int64_t)LONG_MAX - toLow;
  if (magnitude > room) return negative ? LONG_MIN : LONG_MAX;
  return (int64_t)toLow + (negative ? -(int64_t)magnitude : (int64_t)magnitude);
}`)
  return [orderedCall(name, ['VALUE', 'FROM_LOW', 'FROM_HIGH', 'TO_LOW', 'TO_HIGH'].map((n) => g.v(b, n, Order.NONE)), 'long'), Order.POSTFIX]
}
F.math_change = (b, g) => {
  const type = g.ctx.varType.get(varKey(b, g.ctx))
  const name = g.varOf(b)
  const step = g.v(b, 'DELTA', Order.NONE, '1')
  if (type !== 'long' && type !== 'int64_t') return `${name} += ${step};\n`
  const fn = g.deviceName(type === 'long' ? 'avrideChangeLong' : 'avrideChangeWide')
  const cap = type === 'long' ? 'LONG' : 'INT64'
  const header = type === 'long' ? 'limits.h' : 'stdint.h'
  g.ctx.includes.add(`#include <${header}>`)
  g.ctx.helpers.set(fn, `static ${type} ${fn}(${type} value, ${type} change) {
  if (change > 0 && value > ${cap}_MAX - change) return ${cap}_MAX;
  if (change < 0 && value < ${cap}_MIN - change) return ${cap}_MIN;
  return value + change;
}`)
  return `${name} = ${fn}(${name}, ${step});\n`
}

// текст
F.text = (b) => [cString(b.getFieldValue('TEXT') ?? ''), Order.ATOMIC]
F.text_join = (b, g) => {
  const n = (b as unknown as { itemCount_: number }).itemCount_ ?? 0
  if (n === 0) return ['String("")', Order.POSTFIX]
  const inputs = Array.from({ length: n }, (_, i) => 'ADD' + i)
  const parts = inputs.map((input) => `String(${serialValue(b, g, input, '""')})`)
  if (inputs.filter((input) => hasEffect(b, input)).length > 1) {
    const locals = parts.map((_part, i) => `avride_text_${i}`)
    const prepare = parts.map((part, i) => `const String ${locals[i]} = ${part};`).join(' ')
    return [`([&]() -> String { ${prepare} return ${locals.join(' + ')}; }())`, Order.POSTFIX]
  }
  return [parts.join(' + '), Order.ADD]
}
F.text_length = (b, g) => {
  const name = g.deviceName('avrideTextLength')
  g.ctx.helpers.set(name, `static unsigned long ${name}(const String& text) {
  unsigned long count = 0;
  for (unsigned int i = 0; i < text.length(); ++i) {
    if ((static_cast<unsigned char>(text[i]) & 0xC0) != 0x80) ++count;
  }
  return count;
}`)
  return [`${name}(String(${serialValue(b, g, 'VALUE', '""')}))`, Order.POSTFIX]
}
F.text_isEmpty = (b, g) => [`(String(${serialValue(b, g, 'VALUE', '""')}).length() == 0)`, Order.ATOMIC]

// переменные
F.variables_get = (b, g) => [g.varOf(b), Order.ATOMIC]
F.variables_set = (b, g) => {
  const t = g.ctx.varType.get(varKey(b, g.ctx))
  const val = g.v(b, 'VALUE', Order.ASSIGN, t === 'String' ? '""' : t === 'bool' ? 'false' : '0')
  return `${g.varOf(b)} = ${val};\n`
}

// функции
F.procedures_callnoreturn = (b, g) => {
  const name = g.ctx.procName.get(b.getFieldValue('NAME')) ?? 'avride_user_' + cName(b.getFieldValue('NAME'), 'doIt')
  const args: string[] = []
  const def = g.ctx.procDef.get(b.getFieldValue('NAME'))
  for (let i = 0; b.getInput('ARG' + i); i++) {
    const input = 'ARG' + i
    const type = def && g.ctx.varType.get(paramKey(def, i))
    args.push(type === 'String' ? typedValue(b, g, input, 'String') : g.v(b, input, Order.NONE))
  }
  const resultType = b.type === 'procedures_callreturn' ? g.ctx.procType.get(b.getFieldValue('NAME')) ?? 'int' : 'void'
  return orderedCall(name, args, resultType) + ';\n'
}
F.procedures_callreturn = (b, g) => {
  const code = (F.procedures_callnoreturn(b, g) as string).replace(/;\n$/, '')
  return [code, Order.POSTFIX]
}
F.procedures_ifreturn = (b, g) => {
  const def = b.getRootBlock()
  const type = g.ctx.procType.get(def.getFieldValue('NAME')) ?? 'int'
  const ret = def.type === 'procedures_defreturn' ? ' ' + typedValue(b, g, 'VALUE', type) : ''
  return `if (${g.v(b, 'CONDITION', Order.NONE, 'false')}) {\n${g.INDENT}return${ret};\n}\n`
}


function typedValue(b: Blockly.Block, g: Gen, input: string, type: CType): string {
  return type === 'String' ? `String(${serialValue(b, g, input, ZERO[type])})` : g.v(b, input, Order.NONE, ZERO[type])
}

const ZERO: Record<CType, string> = { bool: 'false', int: '0', long: '0', 'unsigned long': '0', int64_t: '0', float: '0.0', String: '""' }

export interface GenResult {
  code: string
  /** Библиотеки, которые нужно установить (для подсказки «Установить»). */
  libraries: string[]
  /** Сколько блоков не прикреплены к «при запуске», «повторять всегда» или функции (они не попадут в код). */
  loose: number
}

export const ROOT_BLOCK_LIMITS = { arduino_setup: 1, arduino_loop: 1 }

export function duplicateBlocksRoots(ws: Blockly.Workspace): boolean {
  const blocks = ws.getAllBlocks(false)
  return Object.keys(ROOT_BLOCK_LIMITS).some((type) => blocks.filter((block) => block.type === type).length > 1)
}

/** Собрать скетч из рабочей области. */
export function generateSketch(ws: Blockly.Workspace): GenResult {
  if (duplicateBlocksRoots(ws)) throw new Error('В схеме должно быть по одному блоку запуска и повторения.')
  const g = new ArduinoGenerator()
  g.init(ws)
  const ctx: Ctx = {
    includes: new Set(), defines: new Map(), globals: new Map(), helpers: new Map(), pinModes: new Map(), mixedPins: new Set(), types: new Map(), setupFirst: new Map(),
    serial: false, random: false, varName: new Map(), varType: new Map(), procName: new Map(), procDef: new Map(), procType: new Map(), params: new Map(), allocName: (name) => uniq(name), deviceNames: new Map(), loopVar: 0, libs: new Set()
  }
  g.ctx = ctx
  // Имена: переменные и функции на латинице, без повторов
  const taken = new Set<string>()
  const uniq = (base: string): string => {
    const safe = /^avride_i\d+(?:_limit)?$/.test(base) ? base + "_var" : base
    let n = safe
    for (let i = 2; taken.has(n); i++) n = safe + i
    taken.add(n)
    return n
  }
  const top = ws.getTopBlocks(true).filter((b) => b.isEnabled())
  const procs = top.filter((b) => b.type === 'procedures_defnoreturn' || b.type === 'procedures_defreturn')
  for (const p of procs) {
    ctx.procDef.set(p.getFieldValue('NAME'), p)
    ctx.procName.set(p.getFieldValue('NAME'), uniq('avride_user_' + cName(p.getFieldValue('NAME'), 'doIt')))
    const params = (p as unknown as { getVarModels: () => Array<{ getId(): string }> }).getVarModels()
    ctx.params.set(p, params.map((param) => param.getId()))
  }
  const vars = ws.getVariableMap().getAllVariables()
  for (const v of vars) ctx.varName.set(v.getId(), uniq('avride_user_' + cName(v.getName(), 'x')))
  const activeRoots = [top.find((b) => b.type === 'arduino_setup'), top.find((b) => b.type === 'arduino_loop'), ...procs]
  const active = activeRoots.flatMap((b) => b?.getDescendants(false).filter((child) => child.isEnabled() && !child.getInheritedDisabled()) ?? [])
  inferTypes(ws, ctx, active)
  const board = currentBoard()
  const led = /^(uno|nano|mega)$/.test(board.id) ? '13' : null
  const modes = new Map<string, string>()
  const register = (pin: string, mode: string): void => {
    if (modes.has(pin) && modes.get(pin) !== mode) ctx.mixedPins.add(pin)
    modes.set(pin, mode)
  }
  const pinModeByBlock: Record<string, string> = {
    io_digital_write: 'OUTPUT', io_digital_write_value: 'OUTPUT', io_analog_write: 'OUTPUT', io_tone: 'OUTPUT',
    io_button: 'INPUT_PULLUP', io_digital_read: 'INPUT', io_analog_read: 'INPUT'
  }
  for (const b of active) {
    const mode = pinModeByBlock[b.type]
    if (mode) register(b.getFieldValue('PIN'), mode)
    if (b.type === 'io_led_builtin') {
      register('LED_BUILTIN', 'OUTPUT')
      if (led) register(led, 'OUTPUT')
    }
    if (b.type === 'dht_read' || b.type === 'servo_write') register(b.getFieldValue('PIN'), 'peripheral')
    if (b.type === 'sonar_cm') {
      register(b.getFieldValue('TRIG'), 'OUTPUT')
      register(b.getFieldValue('ECHO'), 'INPUT')
    }
  }

  if (led && ctx.mixedPins.has(led)) ctx.mixedPins.add('LED_BUILTIN')
  // У разных вариантов одной платы LED_BUILTIN может указывать на разные выводы.
  if (!led && modes.has('LED_BUILTIN')) {
    for (const [pin, mode] of modes) {
      if (mode === 'OUTPUT') continue
      ctx.mixedPins.add(pin)
      ctx.mixedPins.add('LED_BUILTIN')
    }
  }

  const body = (type: string): string => {
    const b = top.find((x) => x.type === type)
    return b ? g.statementToCode(b, 'DO') : ''
  }
  const setupUser = body('arduino_setup')
  const loopUser = body('arduino_loop')

  // Параметры функций — локальные; глобальной переменная становится, только если её используют и вне функций
  const paramIds = new Set<string>()
  const funcs: string[] = []
  for (const p of procs) {
    const params = ctx.params.get(p) ?? []
    params.forEach((id) => paramIds.add(id))
    const args = params.map((id, i) => `${ctx.varType.get(paramKey(p, i)) ?? 'int'} ${ctx.varName.get(id)}`)
    let stack = p.getInput('STACK') ? g.statementToCode(p, 'STACK') : ''
    let rt: CType | 'void' = 'void'
    if (p.type === 'procedures_defreturn') {
      rt = ctx.procType.get(p.getFieldValue('NAME')) ?? 'int'
      stack += g.INDENT + 'return ' + typedValue(p, g, 'RETURN', rt) + ';\n'
    }
    funcs.push(`${rt} ${ctx.procName.get(p.getFieldValue('NAME'))}(${args.join(', ')}) {\n${stack}}`)
  }
  const usedOutside = new Set<string>()
  for (const b of active) {
    if (!['variables_get', 'variables_set', 'math_change', 'controls_for'].includes(b.type)) continue
    const id = b.getFieldValue('VAR') as string
    if (varKey(b, ctx) === id) usedOutside.add(id)
  }
  const globals: string[] = []
  for (const v of vars) {
    const id = v.getId()
    if (paramIds.has(id) && !usedOutside.has(id)) continue
    const t = ctx.varType.get(id) ?? 'int'
    globals.push(`${t} ${ctx.varName.get(id)} = ${ZERO[t]};`)
  }
  globals.push(...ctx.globals.values())

  const brd = currentBoard()
  const setup: string[] = []
  if (ctx.serial) setup.push(`Serial.begin(${brd.baud});`)
  setup.push(...ctx.pinModes.values(), ...ctx.setupFirst.values())
  if (ctx.random) setup.push(`randomSeed(analogRead(${brd.analog[0]}));`)
  const loose = ws.getTopBlocks(false).filter((b) => !['arduino_setup', 'arduino_loop', 'procedures_defnoreturn', 'procedures_defreturn'].includes(b.type))
    .reduce((n, b) => n + b.getDescendants(false).length, 0)

  const out: string[] = [
    '// Этот скетч собран из блоков (вкладка «Блоки», файл blocks.json).',
    '// Правки кода вручную заменятся при следующем изменении блоков.',
    ''
  ]
  const section = (lines: string[]): void => {
    if (lines.length) out.push(...lines, '')
  }
  section([...ctx.includes])
  section([...ctx.defines.values()])
  section(globals)
  section([...ctx.helpers.values()].flatMap((h) => [h, '']).slice(0, -1))
  section(funcs.flatMap((f) => [f, '']).slice(0, -1))
  const block = (head: string, lines: string): string => `${head} {\n${lines}}`
  out.push(block('void setup()', setup.map((l) => g.INDENT + l + '\n').join('') + setupUser), '', block('void loop()', loopUser), '')
  const code = out.join('\n')
  return { code, libraries: [...ctx.libs], loose }
}
