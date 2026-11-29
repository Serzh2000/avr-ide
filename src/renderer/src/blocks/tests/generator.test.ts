import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SAMPLES, STARTER, cName, sketchFromJson, boardForFqbn } from '../core/index'

const prog = (loop: object, variables: object[] = []): object => ({
  blocks: { languageVersion: 0, blocks: [{ type: 'arduino_setup', x: 0, y: 0 }, { type: 'arduino_loop', x: 0, y: 100, inputs: { DO: loop } }] },
  ...(variables.length ? { variables } : {})
})
const num = (n: number): object => ({ block: { type: 'math_number', fields: { NUM: n } } })
const get = (id: string): object => ({ block: { type: 'variables_get', fields: { VAR: { id } } } })

test('блоки: двойная смена знака оставляет значение переменной прежним', () => {
  const neg = (input: object): object => ({ block: { type: 'math_single', fields: { OP: 'NEG' }, inputs: { NUM: input } } })
  const json = prog({ block: { type: 'serial_println', inputs: { TEXT: neg(neg(get('x'))) } } }, [{ id: 'x', name: 'x' }])
  const { code } = sketchFromJson(json, 'uno')
  const expr = /Serial\.println\((.+)\);/.exec(code)?.[1]
  assert.equal(expr, '-(-x)')
  assert.deepEqual(Function('x', `const result = ${expr}; return [result, x]`)(5), [5, 5])
})

test('блоки: цикл с выражениями вычисляет границы и шаг один раз и идёт в нужную сторону', () => {
  const json = prog({ block: { type: 'controls_for', fields: { VAR: { id: 'counter' } }, inputs: {
    FROM: get('start'), TO: get('end'), BY: get('step'),
    DO: { block: { type: 'serial_println', inputs: { TEXT: get('counter') } } }
  } } }, ['counter', 'start', 'end', 'step'].map((id) => ({ id, name: id })))
  const { code } = sketchFromJson(json, 'uno')
  assert.match(code, /const auto _avride_for_start_0 = start;/)
  assert.match(code, /const auto _avride_for_end_0 = end;/)
  assert.match(code, /auto _avride_for_step_0 = step;/)
  const loop = code.split('void loop() {\n')[1].replace(/\bconst (?:auto|bool)\b/g, 'const').replace(/\bauto\b/g, 'let')
  const run = Function('start', 'end', 'step', 'Serial', `let counter; ${loop.slice(0, loop.lastIndexOf('}'))}`)
  for (const [start, end, step, expected] of [[5, 1, 2, [5, 3, 1]], [1, 5, -2, [1, 3, 5]], [3, 1, 0, [3, 2, 1]]] as const) {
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

test('блоки: русские имена переводятся в латиницу и не совпадают со словами C++', () => {
  assert.equal(cName('счётчик кругов'), 'schetchikKrugov')
  assert.equal(cName('Яркость'), 'yarkost')
  assert.equal(cName('delay'), 'delay_')
  assert.equal(cName('1 место'), '_1Mesto')
  assert.equal(cName('!!!'), 'value')
})

test('блоки: типы переменных выводятся сами', () => {
  assert.match(sketchFromJson(SAMPLES.counter.json, 'uno').code, /^int schetchik = 0;$/m)
  const f = sketchFromJson(SAMPLES.functions.json, 'uno').code
  assert.match(f, /^float polovina = 0\.0;$/m, 'деление даёт дробь')
  assert.match(f, /polovina = \(float\)7 \/ 2;/)
  assert.match(f, /^int udvoit\(int chislo\) \{\n  return chislo \* 2;\n\}/m)
  assert.match(f, /Serial\.println\(udvoit\(21\)\);/)
  assert.match(f, /mignut\(3\);/)
  assert.doesNotMatch(f, /^int chislo/m, 'параметр функции не становится глобальной переменной')
  assert.match(sketchFromJson(SAMPLES.sonar.json, 'uno').code, /^float rasstoyanie = 0\.0;$/m)
  assert.match(sketchFromJson(SAMPLES.serial.json, 'uno').code, /^long yarkost = 0;$/m)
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
  assert.match(sketchFromJson(minus, 'uno').code, /Serial\.println\(10 - \(3 - 2\)\);/)
  const d = sketchFromJson(SAMPLES.dice.json, 'uno').code
  assert.match(d, /while \(!\(digitalRead\(3\) == HIGH\)\) \{/)
  assert.match(d, /for \(i_ = 5; i_ >= 1; i_ -= 1\) \{/)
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
  assert.equal(boardForFqbn('esp32:esp32:esp32s3'), 'esp32')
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
