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

export type CType = 'bool' | 'int' | 'long' | 'unsigned long' | 'float' | 'String'
const RANK: Record<CType, number> = { bool: 0, int: 1, long: 2, 'unsigned long': 3, float: 4, String: 5 }
const merge = (a: CType | null, b: CType | null): CType | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b)
const isInt = (t: CType | null): boolean => t === 'bool' || t === 'int' || t === 'long' || t === 'unsigned long'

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
  setupFirst: Map<string, string>
  serial: boolean
  random: boolean
  varName: Map<string, string>
  varType: Map<string, CType>
  procName: Map<string, string>
  procType: Map<string, CType | null>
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
    if (!this.ctx.pinModes.has(pin)) this.ctx.pinModes.set(pin, `pinMode(${pin}, ${mode});`)
  }
  varOf(b: Blockly.Block, field = 'VAR'): string {
    const id = b.getFieldValue(field) as string
    return this.ctx.varName.get(id) ?? cName(b.getField(field)?.getText() ?? 'x')
  }
}

// ---------- вывод типов ----------
function valueType(b: Blockly.Block | null | undefined, ctx: Ctx, seen = new Set<string>()): CType | null {
  if (!b) return null
  const sub = (name: string): CType | null => valueType(b.getInputTargetBlock(name), ctx, seen)
  switch (b.type) {
    case 'math_number': {
      const n = Number(b.getFieldValue('NUM'))
      return Number.isInteger(n) ? (Math.abs(n) > 32767 ? 'long' : 'int') : 'float'
    }
    case 'math_arithmetic': {
      const op = b.getFieldValue('OP')
      if (op === 'DIVIDE' || op === 'POWER') return 'float'
      return merge(sub('A'), sub('B')) ?? 'int'
    }
    case 'math_single': case 'math_trig': case 'math_constant': case 'math_random_float': case 'math_atan2': case 'sonar_cm': case 'dht_read':
      return 'float'
    case 'math_round': case 'math_random_int': case 'math_map_range': case 'serial_read_number':
      return 'long'
    case 'math_modulo': case 'io_analog_read': case 'text_length':
      return 'int'
    case 'math_constrain':
      return sub('VALUE') ?? 'int'
    case 'time_millis':
      return 'unsigned long'
    case 'logic_boolean': case 'logic_compare': case 'logic_operation': case 'logic_negate': case 'io_button': case 'io_digital_read': case 'serial_available': case 'text_isEmpty':
      return 'bool'
    case 'text': case 'text_join': case 'serial_read_text':
      return 'String'
    case 'logic_ternary':
      return merge(sub('THEN'), sub('ELSE'))
    case 'variables_get': {
      const id = b.getFieldValue('VAR') as string
      if (seen.has(id)) return null
      seen.add(id)
      return ctx.varType.get(id) ?? null
    }
    case 'procedures_callreturn':
      return ctx.procType.get(b.getFieldValue('NAME') as string) ?? null
  }
  return null
}

/** Типы переменных и функций: проходим, пока типы меняются (переменная из переменной). */
function inferTypes(ws: Blockly.Workspace, ctx: Ctx): void {
  const all = ws.getAllBlocks(false)
  for (let pass = 0; pass < 4; pass++) {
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
      if (b.type === 'variables_set') put(b.getFieldValue('VAR'), valueType(b.getInputTargetBlock('VALUE'), ctx))
      else if (b.type === 'math_change') put(b.getFieldValue('VAR'), isInt(valueType(b.getInputTargetBlock('DELTA'), ctx)) ? 'int' : 'float')
      else if (b.type === 'controls_for') {
        const t = ['FROM', 'TO', 'BY'].map((n) => valueType(b.getInputTargetBlock(n), ctx)).reduce(merge, null)
        put(b.getFieldValue('VAR'), t === 'float' || t === 'long' ? t : 'int')
      } else if (b.type === 'procedures_callnoreturn' || b.type === 'procedures_callreturn') {
        const def = Blockly.Procedures.getDefinition(b.getFieldValue('NAME'), ws)
        const params = (def as unknown as { getVarModels?: () => Blockly.IVariableModel<Blockly.IVariableState>[] })?.getVarModels?.() ?? []
        params.forEach((v, i) => put(v.getId(), valueType(b.getInputTargetBlock('ARG' + i), ctx)))
      } else if (b.type === 'procedures_defreturn') {
        const name = b.getFieldValue('NAME') as string
        const t = merge(ctx.procType.get(name) ?? null, valueType(b.getInputTargetBlock('RETURN'), ctx))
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
  g.pin('LED_BUILTIN', 'OUTPUT')
  return `digitalWrite(LED_BUILTIN, ${b.getFieldValue('STATE')});\n`
}
F.io_digital_write = (b, g) => {
  const p = b.getFieldValue('PIN')
  g.pin(p, 'OUTPUT')
  return `digitalWrite(${p}, ${b.getFieldValue('STATE')});\n`
}
F.io_digital_write_value = (b, g) => {
  const p = b.getFieldValue('PIN')
  g.pin(p, 'OUTPUT')
  return `digitalWrite(${p}, ${g.v(b, 'VALUE', Order.COND, 'false')} ? HIGH : LOW);\n`
}
F.io_button = (b, g) => {
  const p = b.getFieldValue('PIN')
  g.pin(p, 'INPUT_PULLUP')
  return [`digitalRead(${p}) == LOW`, Order.EQ]
}
F.io_digital_read = (b, g) => {
  const p = b.getFieldValue('PIN')
  g.pin(p, 'INPUT')
  return [`digitalRead(${p}) == HIGH`, Order.EQ]
}
F.io_analog_read = (b) => [`analogRead(${b.getFieldValue('PIN')})`, Order.POSTFIX]
F.io_analog_write = (b, g) => {
  const p = b.getFieldValue('PIN')
  g.pin(p, 'OUTPUT')
  return `analogWrite(${p}, ${g.v(b, 'VALUE', Order.NONE)});\n`
}
F.io_tone = (b, g) => {
  const p = b.getFieldValue('PIN')
  g.pin(p, 'OUTPUT')
  return `tone(${p}, ${g.v(b, 'FREQ', Order.NONE, '440')}, ${g.v(b, 'DUR', Order.NONE, '200')});\n`
}
F.io_notone = (b) => `noTone(${b.getFieldValue('PIN')});\n`

F.time_delay = (b, g) => `delay(${g.v(b, 'MS', Order.NONE, '1000')});\n`
F.time_delay_sec = (b, g) => {
  const sec = g.v(b, 'SEC', Order.MULT, '1')
  return /^\d+(\.\d+)?$/.test(sec) ? `delay(${Math.round(Number(sec) * 1000)});\n` : `delay((unsigned long)(${sec} * 1000));\n`
}
F.time_millis = () => ['millis()', Order.POSTFIX]

const serial = (g: Gen): void => { g.ctx.serial = true }
F.serial_println = (b, g) => { serial(g); return `Serial.println(${g.v(b, 'TEXT', Order.NONE, '""')});\n` }
F.serial_print = (b, g) => { serial(g); return `Serial.print(${g.v(b, 'TEXT', Order.NONE, '""')});\n` }
F.serial_available = (_b, g) => { serial(g); return ['Serial.available() > 0', Order.REL] }
F.serial_read_number = (_b, g) => { serial(g); return ['Serial.parseInt()', Order.POSTFIX] }
F.serial_read_text = (_b, g) => { serial(g); return ["Serial.readStringUntil('\\n')", Order.POSTFIX] }

F.servo_write = (b, g) => {
  const p = b.getFieldValue('PIN')
  const sv = currentBoard().servo
  const name = 'servo' + pinId(p)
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
  const name = 'dht' + pinId(p)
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
  return [`${g.v(b, 'A', order)} ${op} ${g.v(b, 'B', order)}`, order]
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
  const i = 'i' + (g.ctx.loopVar++ || '')
  return `for (int ${i} = 0; ${i} < ${g.v(b, 'TIMES', Order.REL, '10')}; ${i}++) {\n${g.s(b, 'DO')}}\n`
}
F.controls_repeat = (b, g) => {
  const i = 'i' + (g.ctx.loopVar++ || '')
  return `for (int ${i} = 0; ${i} < ${Number(b.getFieldValue('TIMES')) || 0}; ${i}++) {\n${g.s(b, 'DO')}}\n`
}
F.controls_whileUntil = (b, g) => {
  const until = b.getFieldValue('MODE') === 'UNTIL'
  const cond = g.v(b, 'BOOL', until ? Order.UNARY : Order.NONE, 'false')
  return `while (${until ? '!' + cond : cond}) {\n${g.s(b, 'DO')}}\n`
}
F.controls_for = (b, g) => {
  const v = g.varOf(b)
  const from = g.v(b, 'FROM', Order.ASSIGN, '1')
  const to = g.v(b, 'TO', Order.REL, '10')
  const by = g.v(b, 'BY', Order.ASSIGN, '1')
  const lit = (s: string): boolean => /^-?\d+(\.\d+)?$/.test(s)
  if (lit(by) && lit(from) && lit(to)) {
    const down = Number(from) > Number(to)
    const step = Math.abs(Number(by)) || 1
    return `for (${v} = ${from}; ${v} ${down ? '>=' : '<='} ${to}; ${v} ${down ? '-=' : '+='} ${step}) {\n${g.s(b, 'DO')}}\n`
  }
  const id = g.ctx.loopVar++
  const start = `_avride_for_start_${id}`
  const end = `_avride_for_end_${id}`
  const step = `_avride_for_step_${id}`
  const down = `_avride_for_down_${id}`
  return `{\n  const auto ${start} = ${from};\n  const auto ${end} = ${to};\n  auto ${step} = ${by};\n`
    + `  if (${step} < 0) ${step} = -${step};\n  if (${step} == 0) ${step} = 1;\n`
    + `  const bool ${down} = ${start} > ${end};\n`
    + `  for (${v} = ${start}; ${down} ? ${v} >= ${end} : ${v} <= ${end}; ${down} ? ${v} -= ${step} : ${v} += ${step}) {\n`
    + `${g.prefixLines(g.s(b, 'DO'), g.INDENT)}  }\n}\n`
}
F.controls_flow_statements = (b) => (b.getFieldValue('FLOW') === 'BREAK' ? 'break;\n' : 'continue;\n')

// математика
F.math_number = (b) => {
  const n = Number(b.getFieldValue('NUM'))
  return [String(n), n < 0 ? Order.UNARY : Order.ATOMIC]
}
F.math_arithmetic = (b, g) => {
  const op = b.getFieldValue('OP') as string
  if (op === 'POWER') return [`pow(${g.v(b, 'A', Order.NONE)}, ${g.v(b, 'B', Order.NONE)})`, Order.POSTFIX]
  const [sym, order] = ({ ADD: ['+', Order.ADD], MINUS: ['-', Order.ADD], MULTIPLY: ['*', Order.MULT], DIVIDE: ['/', Order.MULT] } as Record<string, [string, number]>)[op]
  let a = g.v(b, 'A', order)
  // 7 / 2 = 3.5, а не 3: деление всегда дробное
  if (op === 'DIVIDE' && isInt(valueType(b.getInputTargetBlock('A'), g.ctx)) && isInt(valueType(b.getInputTargetBlock('B'), g.ctx))) a = `(float)${g.v(b, 'A', Order.UNARY)}`
  return [`${a} ${sym} ${g.v(b, 'B', order, op === 'DIVIDE' ? '1' : '0')}`, order]
}
F.math_single = (b, g) => {
  const op = b.getFieldValue('OP') as string
  if (op === 'NEG') {
    const num = g.v(b, 'NUM', Order.UNARY)
    return [num.startsWith('-') ? `-(${num})` : `-${num}`, Order.UNARY]
  }
  const x = g.v(b, 'NUM', Order.NONE)
  const fn: Record<string, string> = { ROOT: `sqrt(${x})`, ABS: `fabs(${x})`, LN: `log(${x})`, LOG10: `log10(${x})`, EXP: `exp(${x})`, POW10: `pow(10, ${x})` }
  return [fn[op] ?? x, Order.POSTFIX]
}
F.math_trig = (b, g) => {
  const op = (b.getFieldValue('OP') as string).toLowerCase()
  const x = g.v(b, 'NUM', Order.MULT)
  if (op.startsWith('a')) return [`${op}(${g.v(b, 'NUM', Order.NONE)}) / PI * 180`, Order.MULT]
  return [`${op}(${x} / 180.0 * PI)`, Order.POSTFIX]
}
F.math_constant = (b) => [({ PI: 'PI', E: 'M_E', GOLDEN_RATIO: '1.61803398875', SQRT2: 'SQRT2', SQRT1_2: 'SQRT1_2', INFINITY: 'INFINITY' } as Record<string, string>)[b.getFieldValue('CONSTANT')] ?? 'PI', Order.ATOMIC]
F.math_round = (b, g) => {
  const fn = ({ ROUND: 'round', ROUNDUP: 'ceil', ROUNDDOWN: 'floor' } as Record<string, string>)[b.getFieldValue('OP')]
  return [`(long)${fn}(${g.v(b, 'NUM', Order.NONE)})`, Order.UNARY]
}
F.math_modulo = (b, g) => [`(long)${g.v(b, 'DIVIDEND', Order.UNARY)} % (long)${g.v(b, 'DIVISOR', Order.UNARY, '1')}`, Order.MULT]
F.math_constrain = (b, g) => [`constrain(${g.v(b, 'VALUE', Order.NONE)}, ${g.v(b, 'LOW', Order.NONE)}, ${g.v(b, 'HIGH', Order.NONE, '100')})`, Order.POSTFIX]
F.math_random_int = (b, g) => {
  g.ctx.random = true
  return [`random(${g.v(b, 'FROM', Order.NONE, '1')}, ${g.v(b, 'TO', Order.ADD, '100')} + 1)`, Order.POSTFIX]
}
F.math_random_float = (_b, g) => {
  g.ctx.random = true
  return ['(random(10000) / 10000.0)', Order.ATOMIC]
}
F.math_map_range = (b, g) => [`map(${['VALUE', 'FROM_LOW', 'FROM_HIGH', 'TO_LOW', 'TO_HIGH'].map((n) => g.v(b, n, Order.NONE)).join(', ')})`, Order.POSTFIX]
F.math_change = (b, g) => `${g.varOf(b)} += ${g.v(b, 'DELTA', Order.ASSIGN, '1')};\n`

// текст
F.text = (b) => [cString(b.getFieldValue('TEXT') ?? ''), Order.ATOMIC]
F.text_join = (b, g) => {
  const n = (b as unknown as { itemCount_: number }).itemCount_ ?? 0
  if (n === 0) return ['String("")', Order.POSTFIX]
  const parts = Array.from({ length: n }, (_, i) => `String(${g.v(b, 'ADD' + i, Order.NONE, '""')})`)
  return [parts.join(' + '), Order.ADD]
}
F.text_length = (b, g) => [`String(${g.v(b, 'VALUE', Order.NONE, '""')}).length()`, Order.POSTFIX]
F.text_isEmpty = (b, g) => [`(String(${g.v(b, 'VALUE', Order.NONE, '""')}).length() == 0)`, Order.ATOMIC]

// переменные
F.variables_get = (b, g) => [g.varOf(b), Order.ATOMIC]
F.variables_set = (b, g) => {
  const t = g.ctx.varType.get(b.getFieldValue('VAR'))
  const val = g.v(b, 'VALUE', Order.ASSIGN, t === 'String' ? '""' : t === 'bool' ? 'false' : '0')
  return `${g.varOf(b)} = ${val};\n`
}

// функции
F.procedures_callnoreturn = (b, g) => {
  const name = g.ctx.procName.get(b.getFieldValue('NAME')) ?? cName(b.getFieldValue('NAME'), 'doIt')
  const args: string[] = []
  for (let i = 0; b.getInput('ARG' + i); i++) args.push(g.v(b, 'ARG' + i, Order.NONE))
  return `${name}(${args.join(', ')});\n`
}
F.procedures_callreturn = (b, g) => {
  const code = (F.procedures_callnoreturn(b, g) as string).replace(/;\n$/, '')
  return [code, Order.POSTFIX]
}
F.procedures_ifreturn = (b, g) => {
  const ret = b.getInput('VALUE') ? ' ' + g.v(b, 'VALUE', Order.NONE) : ''
  return `if (${g.v(b, 'CONDITION', Order.NONE, 'false')}) {\n${g.INDENT}return${ret};\n}\n`
}


const ZERO: Record<CType, string> = { bool: 'false', int: '0', long: '0', 'unsigned long': '0', float: '0.0', String: '""' }

export interface GenResult {
  code: string
  /** Библиотеки, которые нужно установить (для подсказки «Установить»). */
  libraries: string[]
  /** Сколько блоков не прикреплены к «при запуске», «повторять всегда» или функции (они не попадут в код). */
  loose: number
}

/** Собрать скетч из рабочей области. */
export function generateSketch(ws: Blockly.Workspace): GenResult {
  const g = new ArduinoGenerator()
  g.init(ws)
  const ctx: Ctx = {
    includes: new Set(), defines: new Map(), globals: new Map(), helpers: new Map(), pinModes: new Map(), setupFirst: new Map(),
    serial: false, random: false, varName: new Map(), varType: new Map(), procName: new Map(), procType: new Map(), loopVar: 0, libs: new Set()
  }
  g.ctx = ctx
  // Имена: переменные и функции на латинице, без повторов
  const taken = new Set<string>()
  const uniq = (base: string): string => {
    let n = base
    for (let i = 2; taken.has(n); i++) n = base + i
    taken.add(n)
    return n
  }
  const procs = ws.getTopBlocks(true).filter((b) => b.type === 'procedures_defnoreturn' || b.type === 'procedures_defreturn')
  for (const p of procs) ctx.procName.set(p.getFieldValue('NAME'), uniq(cName(p.getFieldValue('NAME'), 'doIt')))
  const vars = ws.getVariableMap().getAllVariables()
  for (const v of vars) ctx.varName.set(v.getId(), uniq(cName(v.getName(), 'x')))
  inferTypes(ws, ctx)

  const body = (type: string): string => {
    const b = ws.getTopBlocks(true).find((x) => x.type === type)
    return b ? g.statementToCode(b, 'DO') : ''
  }
  const setupUser = body('arduino_setup')
  const loopUser = body('arduino_loop')

  // Параметры функций — локальные; глобальной переменная становится, только если её используют и вне функций
  const paramIds = new Set<string>()
  const funcs: string[] = []
  for (const p of procs) {
    const params = (p as unknown as { getVarModels: () => Blockly.IVariableModel<Blockly.IVariableState>[] }).getVarModels()
    params.forEach((m) => paramIds.add(m.getId()))
    const args = params.map((m) => `${ctx.varType.get(m.getId()) ?? 'int'} ${ctx.varName.get(m.getId())}`)
    let stack = g.statementToCode(p, 'STACK')
    let rt = 'void'
    if (p.type === 'procedures_defreturn') {
      rt = ctx.procType.get(p.getFieldValue('NAME')) ?? 'int'
      stack += g.INDENT + 'return ' + (g.valueToCode(p, 'RETURN', Order.NONE) || ZERO[rt as CType]) + ';\n'
    }
    funcs.push(`${rt} ${ctx.procName.get(p.getFieldValue('NAME'))}(${args.join(', ')}) {\n${stack}}`)
  }
  const usedOutside = new Set<string>()
  for (const b of ws.getAllBlocks(false)) {
    if (!['variables_get', 'variables_set', 'math_change', 'controls_for'].includes(b.type)) continue
    const root = b.getRootBlock()
    const inProc = root.type.startsWith('procedures_def')
    const id = b.getFieldValue('VAR') as string
    if (!inProc || !paramIds.has(id) || !(root as unknown as { getVarModels: () => Array<{ getId(): string }> }).getVarModels().some((m) => m.getId() === id)) usedOutside.add(id)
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
  if (ctx.random) setup.push('randomSeed(analogRead(A0));')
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
