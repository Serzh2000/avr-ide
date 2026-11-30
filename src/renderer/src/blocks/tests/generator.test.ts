import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BOARDS, SAMPLES, sampleJson, STARTER, cName, sketchFromJson, boardForFqbn } from '../core/index'

const prog = (loop: object, variables: object[] = []): object => ({
  blocks: { languageVersion: 0, blocks: [{ type: 'arduino_setup', x: 0, y: 0 }, { type: 'arduino_loop', x: 0, y: 100, inputs: { DO: loop } }] },
  ...(variables.length ? { variables } : {})
})
const loopAsJs = (code: string): string => {
  const loop = code.split('void loop() {\n')[1]
  return loop.slice(0, loop.lastIndexOf('}')).replace(/\bconst (?:long long|bool)\b/g, 'const').replace(/\b(?:long long|bool)\b/g, 'let').replace(/\(long\)/g, '')
}
const num = (n: number): object => ({ block: { type: 'math_number', fields: { NUM: n } } })
const get = (id: string): object => ({ block: { type: 'variables_get', fields: { VAR: { id } } } })

test('в схеме с двумя loop генератор сообщает об ошибке', () => {
  const json = { blocks: { languageVersion: 0, blocks: [{ type: 'arduino_loop' }, { type: 'arduino_loop' }] } }
  assert.throws(() => sketchFromJson(json, 'uno'), /по одному блоку/)
})

test('блоки: двойная смена знака оставляет значение переменной прежним', () => {
  const neg = (input: object): object => ({ block: { type: 'math_single', fields: { OP: 'NEG' }, inputs: { NUM: input } } })
  const json = prog({ block: { type: 'serial_println', inputs: { TEXT: neg(neg(get('x'))) } } }, [{ id: 'x', name: 'x' }])
  const { code } = sketchFromJson(json, 'uno')
  const expr = /Serial\.println\((.+)\);/.exec(code)?.[1]
  assert.match(expr!, /^avrideWideText\(-\(\(int64_t\)-\(\(long\)avride_user_x\)\)\)$/)
  const arithmetic = expr!.slice('avrideWideText('.length, -1).replace(/\((?:int64_t|long)\)/g, '')
  assert.deepEqual(Function('avride_user_x', `const result = ${arithmetic}; return [result, avride_user_x]`)(5), [5, 5])
})

test('блоки: цикл с выражениями вычисляет границы и шаг один раз и идёт в нужную сторону', () => {
  const json = prog({ block: { type: 'controls_for', fields: { VAR: { id: 'counter' } }, inputs: {
    FROM: get('start'), TO: get('end'), BY: get('step'),
    DO: { block: { type: 'serial_println', inputs: { TEXT: get('counter') } } }
  } } }, ['counter', 'start', 'end', 'step'].map((id) => ({ id, name: id })))
  const { code } = sketchFromJson(json, 'uno')
  assert.match(code, /const long long _avride_for_start_0 = avride_user_start;/)
  assert.match(code, /const long long _avride_for_end_0 = avride_user_end;/)
  assert.match(code, /long long _avride_for_step_0 = avride_user_step;/)
  const run = Function('avride_user_start', 'avride_user_end', 'avride_user_step', 'Serial', `let avride_user_counter; ${loopAsJs(code)}`)
  for (const [start, end, step, expected] of [[5, 1, 2, [5, 3, 1]], [1, 5, -2, [1, 3, 5]], [3, 1, 0, [3, 2, 1]], [3, 0, 2, [3, 1]], [3, 0, 1, [3, 2, 1, 0]]] as const) {
    const actual: number[] = []
    run(start, end, step, { println: (n: number) => {
      assert.ok(actual.length < 10, 'цикл должен завершиться')
      actual.push(n)
    } })
    assert.deepEqual(actual, expected)
  }
})

test('блоки: стартовая программа — мигание и приветствие', () => {
  const { code, libraries, loose } = sketchFromJson(STARTER, 'uno')
  assert.match(code, /Serial\.begin\(9600\);/)
  assert.equal(code.match(/pinMode\(LED_BUILTIN, OUTPUT\);/g)?.length, 1, 'pinMode один раз')
  assert.match(code, /void loop\(\) \{\n  digitalWrite\(LED_BUILTIN, HIGH\);\n  delay\(500\);/)
  assert.deepEqual(libraries, [])
  assert.equal(loose, 0)
})

test('блоки: скетчи всех образцов обходятся без шаблонов C++', () => {
  for (const { id: board } of Object.values(BOARDS)) {
    for (const name of Object.keys(SAMPLES)) {
      const { code } = sketchFromJson(sampleJson(name, board), board)
      assert.doesNotMatch(code, /\btemplate\b/, `${board}: ${name}`)
    }
  }
})

test('блоки: русские имена переводятся в латиницу и не совпадают со словами C++', () => {
  assert.equal(cName('счётчик кругов'), 'schetchikKrugov')
  assert.equal(cName('Яркость'), 'yarkost')
  assert.equal(cName('delay'), 'delay_')
  assert.equal(cName('1 место'), '_1Mesto')
  assert.equal(cName('!!!'), 'value')
})

test('блоки: типы переменных выводятся сами', () => {
  assert.match(sketchFromJson(SAMPLES.counter.json, 'uno').code, /^long avride_user_schetchik = 0;$/m)
  const f = sketchFromJson(SAMPLES.functions.json, 'uno').code
  assert.match(f, /^float avride_user_polovina = 0\.0;$/m, 'деление даёт дробь')
  assert.match(f, /avride_user_polovina = \(float\)7 \/ 2;/)
  assert.match(f, /^long avride_user_udvoit\(int avride_user_chislo\) \{\n  return \(long\)avride_user_chislo \* 2;\n\}/m)
  assert.match(f, /Serial\.println\(avride_user_udvoit\(21\)\);/)
  assert.match(f, /avride_user_mignut\(3\);/)
  assert.doesNotMatch(f, /^int avride_user_chislo/m, 'параметр функции не становится глобальной переменной')
  assert.match(sketchFromJson(SAMPLES.sonar.json, 'uno').code, /^float avride_user_rasstoyanie = 0\.0;$/m)
  assert.match(sketchFromJson(SAMPLES.serial.json, 'uno').code, /^long avride_user_yarkost = 0;$/m)
})

test('блоки: плата влияет на скорость порта и библиотеку сервопривода', () => {
  const uno = sketchFromJson(SAMPLES.servo.json, 'uno')
  assert.match(uno.code, /#include <Servo\.h>/)
  assert.match(uno.code, /servo9\.attach\(9\);/)
  assert.deepEqual(uno.libraries, ['Servo'])
  const esp = sketchFromJson(SAMPLES.servo.json, 'esp32')
  assert.match(esp.code, /#include <ESP32Servo\.h>/)
  assert.deepEqual(esp.libraries, ['ESP32Servo'])
  assert.match(sketchFromJson(STARTER, 'esp32').code, /Serial\.begin\(115200\);/)
  assert.deepEqual(sketchFromJson(SAMPLES.dht.json, 'uno').libraries, ['DHT sensor library'])
})

test('блоки: скобки только где нужны, условие «пока не» и кнопка', () => {
  const minus = prog({ block: { type: 'serial_println', inputs: { TEXT: { block: { type: 'math_arithmetic', fields: { OP: 'MINUS' }, inputs: {
    A: num(10), B: { block: { type: 'math_arithmetic', fields: { OP: 'MINUS' }, inputs: { A: num(3), B: num(2) } } }
  } } } } } })
  assert.match(sketchFromJson(minus, 'uno').code, /Serial\.println\(\(long\)10 - \(\(long\)3 - 2\)\);/)
  const d = sketchFromJson(SAMPLES.dice.json, 'uno').code
  assert.match(d, /while \(!\(digitalRead\(3\) == HIGH\)\) \{/)
  assert.match(d, /avride_user_i_ = _avride_for_counter_0;/)
  assert.match(d, /randomSeed\(analogRead\(A0\)\);/)
  const b = sketchFromJson(SAMPLES.button.json, 'uno').code
  assert.match(b, /pinMode\(2, INPUT_PULLUP\);/)
  assert.match(b, /if \(digitalRead\(2\) == LOW\) \{\n    digitalWrite\(13, HIGH\);\n  \} else \{/)
})

test('блоки: блок вне программы не попадает в код и считается', () => {
  const json = { blocks: { languageVersion: 0, blocks: [
    { type: 'arduino_setup', x: 0, y: 0 }, { type: 'arduino_loop', x: 0, y: 100 },
    { type: 'time_delay', x: 300, y: 0, inputs: { MS: num(5) } }
  ] } }
  const r = sketchFromJson(json, 'uno')
  assert.equal(r.loose, 2)
  assert.doesNotMatch(r.code, /delay\(5\)/)
})

test('блоки: плата по FQBN', () => {
  assert.equal(boardForFqbn('arduino:avr:uno'), 'uno')
  assert.equal(boardForFqbn('arduino:avr:nano:cpu=atmega328old'), 'nano')
  assert.equal(boardForFqbn('arduino:avr:mega:cpu=atmega2560'), 'mega')
  assert.equal(boardForFqbn('esp32:esp32:esp32s3'), 'esp32s3')
  assert.equal(boardForFqbn('esp8266:esp8266:nodemcuv2'), 'esp8266')
  assert.equal(boardForFqbn('rp2040:rp2040:rpipicow'), 'rp2040')
  assert.equal(boardForFqbn(''), 'uno')
})

test('блоки: пины из файла сохраняются на другой плате (не подменяются молча)', () => {
  const esp = sketchFromJson(SAMPLES.servo.json, 'esp32').code
  assert.match(esp, /servo9\.attach\(9\);/)
  assert.match(esp, /analogRead\(A0\)/)
  assert.match(sketchFromJson(SAMPLES.sonar.json, 'esp8266').code, /sonarCm\(7, 8\)/)
})

test('секунды расширяются до умножения, повтор вычисляет предел один раз', () => {
  const repeat = { type: 'controls_repeat_ext', inputs: {
    TIMES: get('x'),
    DO: { block: { type: 'time_delay_sec', inputs: { SEC: get('x') } } }
  } }
  const json = prog({ block: repeat }, [{ id: 'x', name: 'x' }])
  const { code } = sketchFromJson(json, 'uno')
  assert.match(code, /for \(long avride_i0 = 0, avride_i0_limit = \(long\)\(avride_user_x\); avride_i0 < avride_i0_limit;/)
  assert.match(code, /\(double\)\(avride_user_x\) \* 1000\.0/)
})

test('отсоединённое присваивание не меняет тип переменной активной программы', () => {
  const assign = (value: object): object => ({ type: 'variables_set', fields: { VAR: { id: 'x' } }, inputs: { VALUE: value } })
  const json = prog({ block: assign(num(100)) }, [{ id: 'x', name: 'x' }]) as { blocks: { blocks: object[] } }
  json.blocks.blocks.push(assign({ block: { type: 'text', fields: { TEXT: 'текст' } } }))
  const { code } = sketchFromJson(json, 'uno')
  assert.match(code, /int avride_user_x = 0;/)
  assert.match(code, /avride_user_x = 100;/)
  assert.doesNotMatch(code, /String avride_user_x/)
})

const value = (type: string, inputs: object = {}, fields: object = {}) => ({ block: { type, inputs, fields } })
const calc = (op: string, a: object, b: object) => value('math_arithmetic', { A: a, B: b }, { OP: op })
const call = (type: string, name: string, arg: object) => ({
  block: { type, extraState: { name, params: ['x'] }, inputs: { ARG0: arg } }
})

test('новые примеры сервопривода и яркости на NodeMCU используют PWM платы', () => {
  const servo = sketchFromJson(sampleJson('servo', 'esp8266'), 'esp8266').code
  const pwm = sketchFromJson(sampleJson('serial', 'esp8266'), 'esp8266').code
  assert.match(servo, /servo4\.attach\(4\);/)
  assert.match(pwm, /pinMode\(4, OUTPUT\);/)
  assert.match(pwm, /analogWrite\(4,/)
})

test('сумма и разность расширяются до вычисления и сохраняют тип результата', () => {
  const delay = value('time_delay', { MS: calc('ADD', num(30000), num(10000)) })
  Object.assign(delay.block, { next: value('variables_set', { VALUE: calc('MINUS', num(-30000), num(10000)) }, { VAR: { id: 'r' } }) })
  const { code } = sketchFromJson(prog(delay, [{ id: 'r', name: 'r' }]), 'uno')
  assert.match(code, /avrideDelay\(\(long\)30000 \+ 10000\)/)
  assert.match(code, /long avride_user_r = 0;/)
  assert.match(code, /avride_user_r = \(long\)-30000 - 10000;/)
})

test('знаковое ограничение millis и отрицание 64-битного остатка печатаются через String', () => {
  const modulo = value('math_modulo', { DIVIDEND: value('time_millis'), DIVISOR: num(3) })
  const clamp = value('math_constrain', { VALUE: value('time_millis'), LOW: num(-1), HIGH: num(100) })
  const negate = (x: object) => value('math_single', { NUM: x }, { OP: 'NEG' })
  const first = value('serial_println', { TEXT: negate(modulo) })
  const second = value('serial_println', { TEXT: clamp })
  Object.assign(first.block, { next: second })
  Object.assign(second.block, { next: value('serial_println', { TEXT: negate(value('time_millis')) }) })
  const { code } = sketchFromJson(prog(first), 'uno')
  assert.match(code, /int64_t avrideConstrainInt64_t\(int64_t value, int64_t low, int64_t high\)/)
  assert.match(code, /Serial\.println\(avrideWideText\(-\(\(int64_t\).*return avrideWideRemainder/)
  assert.match(code, /Serial\.println\(avrideWideText\(.*avride_arg_1 = -1; .*return avrideConstrainInt64_t/)
  assert.match(code, /Serial\.println\(avrideWideText\(-\(\(int64_t\)millis\(\)\)\)\)/)
})

test('числа в строковых параметрах преобразуются, входы читаются слева направо', () => {
  const textArg = call('procedures_callnoreturn', 'show', value('text', {}, { TEXT: 'старт' }))
  const numberArg = call('procedures_callnoreturn', 'show', num(7))
  const rem = value('math_modulo', { DIVIDEND: value('serial_read_number'), DIVISOR: value('serial_read_number') })
  const wideArg = call('procedures_callnoreturn', 'show', value('math_modulo', { DIVIDEND: value('time_millis'), DIVISOR: num(3) }))
  const both = { block: { type: 'procedures_callnoreturn', extraState: { name: 'two', params: ['x', 'y'] },
    inputs: { ARG0: value('serial_read_number'), ARG1: value('serial_read_number') } } }
  const print = value('serial_println', { TEXT: rem })
  Object.assign(textArg.block, { next: numberArg })
  Object.assign(numberArg.block, { next: wideArg })
  Object.assign(wideArg.block, { next: both })
  Object.assign(both.block, { next: print })
  const json = prog(textArg, [{ id: 'x', name: 'x' }, { id: 'y', name: 'y' }]) as { blocks: { blocks: object[] } }
  json.blocks.blocks.push(
    { type: 'procedures_defnoreturn', fields: { NAME: 'show' }, extraState: { params: [{ name: 'x', id: 'x' }] } },
    { type: 'procedures_defnoreturn', fields: { NAME: 'two' }, extraState: { params: [{ name: 'x', id: 'x' }, { name: 'y', id: 'y' }] } }
  )
  const { code } = sketchFromJson(json, 'uno')
  assert.match(code, /void avride_user_show\(String /)
  assert.match(code, /avride_user_show\(String\(7\)\)/)
  assert.match(code, /avride_user_show\(String\(avrideWideText\(/)
  const sequential = /avride_arg_0 = Serial\.parseInt\(\); const auto avride_arg_1 = Serial\.parseInt\(\); return (avride\w+)\(avride_arg_0, avride_arg_1\);/g
  assert.deepEqual([...code.matchAll(sequential)].map((match) => match[1]), ['avride_user_two', 'avrideRemainder'])
})

test('длина строки считает латиницу, кириллицу и символ за пределами BMP', () => {
  const text = 'Hi Привет 😃'
  const { code } = sketchFromJson(prog(value('serial_println', { TEXT: value('text_length', { VALUE: value('text', {}, { TEXT: text }) }) })), 'uno')
  assert.ok(code.includes(`avrideTextLength(String("${text}"))`))
  const helper = /static unsigned long avrideTextLength\(const String& text\) \{([\s\S]*?)\n\}/.exec(code)?.[1]
  assert.ok(helper)
  const count = Function('text', helper.replace('unsigned long count', 'let count').replace('unsigned int i', 'let i')
    .replace('text.length()', 'text.length').replace('static_cast<unsigned char>(text[i])', 'text[i]'))
  for (const [value, expected] of [['Hi', 2], ['Привет', 6], ['😃', 1], [text, 11]] as const) {
    assert.equal(count(new TextEncoder().encode(value)), expected)
  }
})

test('ESP32 меняет режим при чтении GPIO2 после встроенного светодиода', () => {
  const led = value('io_led_builtin', {}, { STATE: 'HIGH' })
  const read = value('serial_println', { TEXT: value('io_digital_read', {}, { PIN: '2' }) })
  Object.assign(led.block, { next: read })
  const { code } = sketchFromJson(prog(led), 'esp32')
  assert.doesNotMatch(code.split('void loop()')[0], /pinMode/)
  assert.match(code, /pinMode\(LED_BUILTIN, OUTPUT\);[\s\S]*?digitalWrite\(LED_BUILTIN, .*\);[\s\S]*?pinMode\(2, INPUT\), digitalRead\(2\)/)
})

test('парктроник берёт безопасную пару выводов для нового примера', () => {
  assert.match(sketchFromJson(sampleJson('sonar', 'esp8266'), 'esp8266').code, /sonarCm\(12, 14\)/)
  assert.match(sketchFromJson(sampleJson('sonar', 'esp32'), 'esp32').code, /sonarCm\(25, 26\)/)
  assert.match(sketchFromJson(sampleJson('sonar', 'uno'), 'uno').code, /sonarCm\(7, 8\)/)
})

test('счётчик millis доходит до нуля с буквальным и вычисляемым шагом', () => {
  for (const by of [num(1), calc('ADD', num(0), num(1))]) {
    const loop = value('controls_for', { FROM: num(3), TO: num(0), BY: by, DO: value('serial_println', { TEXT: get('t') }) }, { VAR: { id: 't' } })
    const start = { block: { ...value('variables_set', { VALUE: value('time_millis') }, { VAR: { id: 't' } }).block, next: loop } }
    const code = sketchFromJson(prog(start, [{ name: 't', id: 't' }]), 'uno').code
    assert.match(code, /^unsigned long avride_user_t = 0;/m)
    const js = loopAsJs(code).replace('avride_user_t = _avride_for_counter_0;', 'avride_user_t = _avride_for_counter_0 >>> 0;')
    const actual: number[] = []
    Function('millis', 'Serial', 'let avride_user_t; ' + js)(() => 25, { println: (n: number) => {
      assert.ok(actual.length < 5, 'цикл завершается у нуля')
      actual.push(n)
    } })
    assert.deepEqual(actual, [3, 2, 1, 0])
  }
})

test('AVR: произведение расширено до умножения, остаток принимает дроби и проверяет ноль', () => {
  const product = calc('MULTIPLY', value('io_analog_read', {}, { PIN: 'A0' }), num(100))
  const divide = calc('DIVIDE', product, num(1023))
  const code = sketchFromJson(prog(value('serial_println', { TEXT: divide })), 'uno').code
  assert.match(code, /\(float\)\(\(long\)analogRead\(A0\) \* 100\) \/ 1023/)
  const remainder = (a: number, b: number) => sketchFromJson(prog(value('variables_set', {
    VALUE: value('math_modulo', { DIVIDEND: num(a), DIVISOR: num(b) })
  }, { VAR: { id: 'result' } }), [{ id: 'result', name: 'result' }]), 'uno').code
  assert.match(remainder(5.5, 0.5), /^float avride_user_result = 0\.0;$/m)
  assert.match(remainder(5.5, 0.5), /return b == 0 \? 0 : fmod\(a, b\);/)
  assert.match(remainder(5.5, 0), /avride_user_result = .*avride_arg_0 = 5\.5; .*avride_arg_1 = 0; return avrideFloatRemainder\(avride_arg_0, avride_arg_1\)/)
  assert.match(remainder(5, 0), /return b == 0 \|\| b == -1 \? 0 : a % b;/)
})

test('сервопривод использует одно выделенное имя при совпадении с именем переменной', () => {
  const code = sketchFromJson(prog(value('servo_write', { ANGLE: num(15) }, { PIN: '9' }), [{ id: 'servo', name: 'servo9' }]), 'uno').code
  assert.match(code, /^int avride_user_servo9 = 0;$/m)
  assert.match(code, /^Servo servo9;$/m)
  assert.match(code, /servo9\.attach\(9\)/)
  assert.match(code, /servo9\.write\(15\)/)
})

test('одноимённые параметры разных функций выводят типы отдельно', () => {
  const print = call('procedures_callnoreturn', 'показать', value('text', {}, { TEXT: 'текст' }))
  const run = value('serial_println', { TEXT: call('procedures_callreturn', 'квадрат', num(3)) })
  Object.assign(run.block, { next: print })
  const json = prog(run, [{ name: 'x', id: 'x' }]) as { blocks: { blocks: object[] } }
  const param = { params: [{ name: 'x', id: 'x' }] }
  json.blocks.blocks.push(
    { type: 'procedures_defreturn', fields: { NAME: 'квадрат' }, extraState: param, inputs: { RETURN: calc('MULTIPLY', get('x'), get('x')) } },
    { type: 'procedures_defnoreturn', fields: { NAME: 'показать' }, extraState: param, inputs: { STACK: value('serial_println', { TEXT: get('x') }) } }
  )
  const code = sketchFromJson(json, 'uno').code
  assert.match(code, /long avride_user_kvadrat\(int avride_user_x\)/)
  assert.match(code, /void avride_user_pokazat\(String avride_user_x\)/)
})

test('ранний возврат задаёт тип рекурсии, ограничение вычисляет аргумент один раз', () => {
  const f = call('procedures_callreturn', 'fraction', num(3))
  const json = prog(value('serial_println', { TEXT: value('math_constrain', { VALUE: f, LOW: num(0), HIGH: num(100) }) }),
    [{ name: 'x', id: 'x' }]) as { blocks: { blocks: object[] } }
  json.blocks.blocks.push({ type: 'procedures_defreturn', fields: { NAME: 'fraction' }, extraState: { params: [{ name: 'x', id: 'x' }] },
    inputs: { STACK: value('procedures_ifreturn', { CONDITION: value('logic_compare', { A: get('x'), B: num(0) }, { OP: 'EQ' }), VALUE: num(0.5) }),
      RETURN: call('procedures_callreturn', 'fraction', calc('MINUS', get('x'), num(1))) } })
  const code = sketchFromJson(json, 'uno').code
  assert.match(code, /float avride_user_fraction\(long avride_user_x\)/)
  assert.match(code, /return 0\.5;/)
  assert.match(code, /return avride_user_fraction\(\(long\)avride_user_x - 1\);/)
  assert.match(code, /avride_arg_0 = avride_user_fraction\(3\); .*avride_arg_1 = 0; .*avride_arg_2 = 100; return avrideConstrainFloat\(avride_arg_0, avride_arg_1, avride_arg_2\)/)
  assert.match(code, /return value < low \? low : value > high \? high : value;/)
})

test('глубокая арифметика печатает исходное чтение один раз', () => {
  let expr = value('serial_read_number')
  for (let i = 0; i < 26; i++) expr = calc(i % 2 ? 'MULTIPLY' : 'DIVIDE', expr, num(2))
  const code = sketchFromJson(prog(value('serial_println', { TEXT: expr })), 'uno').code
  assert.equal(code.match(/Serial\.parseInt\(\)/g)?.length, 1)
  assert.ok(code.length < 2000)
})

test('длинный счётчик AVR и модель пинов ESP32-C3', () => {
  const increment = value('math_change', { DELTA: num(1) }, { VAR: { id: 'n' } })
  const code = sketchFromJson(prog(increment, [{ name: 'n', id: 'n' }]), 'uno').code
  assert.match(code, /^long avride_user_n =/m)
  assert.match(code, /avrideChangeLong\(avride_user_n, 1\)/)
  assert.match(code, /value > LONG_MAX - change/)
  const board = boardForFqbn('esp32:esp32:esp32c3')
  assert.equal(board, 'esp32c3')
  const c3 = sketchFromJson(prog(value('serial_println', { TEXT: value('io_analog_read') })), board).code
  assert.match(c3, /analogRead\([0134]\)/)
})

test('вход и выход на одном пине переключают режим в месте операции', () => {
  const read = value('io_digital_read', {}, { PIN: '7' })
  const write = value('io_digital_write_value', { VALUE: read }, { PIN: '7' })
  const code = sketchFromJson(prog(write), 'uno').code
  assert.match(code, /const auto avride_pin_value_0 = \(pinMode\(7, INPUT\), digitalRead\(7\)\) == HIGH/)
  assert.match(code, /pinMode\(7, OUTPUT\);\s+digitalWrite\(7, avride_pin_value_0\)/)
  assert.doesNotMatch(code.split('void loop()')[0], /pinMode/)
})

test('имя Arduino, ранний выход void, округление и 64-битный остаток', () => {
  const remainder = value('math_modulo', { DIVIDEND: value('time_millis'), DIVISOR: num(3) })
  const print = value('serial_println', { TEXT: remainder })
  const round = value('math_round', { NUM: value('serial_read_number') }, { OP: 'ROUND' })
  Object.assign(print.block, { next: value('serial_println', { TEXT: round }) })
  const json = prog(print, [{ name: 'pulseIn', id: 'p' }]) as { blocks: { blocks: object[] } }
  json.blocks.blocks.push({ type: 'procedures_defnoreturn', fields: { NAME: 'pulseIn' },
    inputs: { STACK: value('procedures_ifreturn', { CONDITION: value('logic_boolean', {}, { BOOL: 'TRUE' }) }) } })
  const code = sketchFromJson(json, 'uno').code
  assert.match(code, /int avride_user_pulseIn2 = 0;/)
  assert.match(code, /void avride_user_pulseIn\(\) \{[\s\S]*?return;/)
  assert.match(code, /lround\(Serial\.parseInt\(\)\)/)
  assert.match(code, /int64_t avrideWideRemainder\(int64_t a, int64_t b\)/)
  assert.match(code, /Serial\.println\(avrideWideText\(.*avride_arg_0 = millis\(\); .*avride_arg_1 = 3; return avrideWideRemainder\(avride_arg_0, avride_arg_1\)/)
})

test('Blockly загружает text_print, а генератор Arduino сообщает тип блока', () => {
  const workspace = {
    blocks: { languageVersion: 0, blocks: [{ type: 'arduino_loop', inputs: { DO: { block: { type: 'text_print' } } } }] }
  }
  assert.throws(() => sketchFromJson(workspace, 'uno'), /text_print/)
})

test('функции без команд и ранний строковый возврат', () => {
  const json = prog(value('time_delay', { MS: num(100) })) as { blocks: { blocks: object[] } }
  json.blocks.blocks.push({
    type: 'procedures_defreturn', fields: { NAME: 'answer' }, extraState: { hasStatements: false },
    inputs: { RETURN: num(42) }
  }, {
    type: 'procedures_defreturn', fields: { NAME: 'reading' }, inputs: {
      STACK: value('procedures_ifreturn', { CONDITION: value('logic_boolean', {}, { BOOL: 'TRUE' }), VALUE: num(1.5) }),
      RETURN: value('text', {}, { TEXT: 'нет измерения' })
    }
  })
  const { code } = sketchFromJson(json, 'uno')
  assert.match(code, /int avride_user_answer\(\) \{\n  return 42;/)
  assert.match(code, /String avride_user_reading\(\)[\s\S]*return String\(1\.5\);[\s\S]*return String\("нет измерения"\);/)
})

test('знаковые операнды, порядок чтения порта и границы Arduino', () => {
  const print = (text: object) => value('serial_println', { TEXT: text })
  const nodes = [
    value('time_delay', { MS: calc('MINUS', num(1000), value('io_analog_read')) }),
    print(value('logic_compare', { A: num(-1), B: value('time_millis') }, { OP: 'LT' })),
    print(calc('MINUS', value('serial_read_number'), value('serial_read_number'))),
    print(value('math_random_int', { FROM: num(1), TO: num(32767) })),
    print(value('math_map_range', { VALUE: num(65535), FROM_LOW: num(0), FROM_HIGH: num(65535), TO_LOW: num(0), TO_HIGH: num(65535) }))
  ]
  for (let i = 0; i < nodes.length - 1; i++) Object.assign(nodes[i].block, { next: nodes[i + 1] })
  const { code } = sketchFromJson(prog(nodes[0]), 'uno')
  assert.match(code, /if \(!\(ms > 0\)\) return;/)
  assert.match(code, /avrideDelay\(\(long\)1000 - analogRead/)
  assert.match(code, /\(int64_t\)\(-1\) < \(int64_t\)\(millis\(\)\)/)
  assert.match(code, /avride_left = Serial\.parseInt\(\); const auto avride_right = Serial\.parseInt\(\); return \(long\)avride_left - avride_right/)
  assert.match(code, /random\(low, high \+ 1L\)/)
  assert.match(code, /const uint64_t magnitude =/)
  assert.match(sketchFromJson(sampleJson('servo', 'esp32'), 'esp32').code, /avride_arg_2 = 4095;/)
})
