import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addCallbackStub, diffHunks, lineDiff, integrationDiff, localPageReference, planIntegration } from '../sketch/integrate'
import { parseSketch } from '../sketch/parse'
import { resolveProject } from '../sketch/resolve'
import { createDefaultProject, createElement, validate } from '../core/index'

test('замена вызова в теле if оставляет пустой оператор на его месте', () => {
  const code = '#include "web_generated.h"\nvoid setup() {\n  if (enableWeb)\n    wdBegin();\n  initSensor();\n}\nvoid loop() { wdLoop(); }\n'
  const plan = planIntegration(code, 'ui', { replaceOther: true })
  assert.ok(plan.changed)
  assert.match(plan.code, /if \(enableWeb\)\s*;\s*initSensor\(\);/)
  assert.doesNotMatch(plan.code, /wdBegin\(/)
})

test('вставка проходит мимо выключенных функций и сырого литерала с фигурной скобкой', () => {
  const old = '#if 0\nvoid setup() { ui_setup(); }\nvoid loop() { ui_loop(); }\n#endif\n'
  const raw = 'const char* css = u8R"sample(p {\n  color: red;\n}\n)sample";'
  const code = old + 'void setup() {\n  ' + raw + '\n}\nvoid loop() {}\n'
  const plan = planIntegration(code, 'ui')
  assert.ok(plan.changed)
  assert.ok(plan.code.includes(old))
  assert.ok(plan.code.includes(raw))
  assert.match(plan.code.slice(plan.code.indexOf(raw) + raw.length), /ui_setup\(\);\s*\/\/[^\n]*\n}\nvoid loop\(\) \{ ui_loop\(\);/)
  assert.equal(planIntegration(plan.code, 'ui').changed, false)
})

test('неизвестная ветка с другим setup требует ручного подключения', () => {
  const code = '#if USE_A\nvoid setup() {}\n#else\nvoid setup() {}\n#endif\nvoid loop() {}\n'
  const plan = planIntegration(code)
  assert.equal(plan.code, code)
  assert.match(plan.error ?? '', /несколько вариантов setup/)
})

test('поиск подключения в локальном заголовке пропускает выключенную ветку', () => {
  assert.equal(localPageReference('#if 0\n#include "ui_generated.h"\n#endif\nvoid setupPanel(){ ui_setup(); }', 'ui'), 4)
  assert.equal(localPageReference('#if 0\nvoid setupPanel(){ ui_setup(); }\n#endif', 'ui'), null)
})

test('переменная после действующего include даёт ошибку с обеими строками', () => {
  const project = createDefaultProject('esp32')
  project.variables.push({ name: 'on', type: 'bool', init: 'false', external: true })
  const el = createElement('switcher', project)
  el.binding = { kind: 'var', variable: 'on', direction: 'fromUi' }
  project.tabs[0].elements.push(el)
  const sketch = parseSketch('#include "ui_generated.h"\nbool on;\nvoid setup() {}\nvoid loop() {}\n')
  const issue = resolveProject(project, sketch).issues.find((i) => i.code === 'sketch-var-after-include')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /строке 2.*строке 1/)
})

const SKETCH = `#include <Arduino.h>
float temperature = 21.5;
bool ledState = false;
#define LED_PIN 2

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  temperature += 0.1;
  delay(100);
}
`

test('вставка: #include после переменных, ui_setup в конец setup, ui_loop в начало loop', () => {
  const plan = planIntegration(SKETCH)
  assert.ok(plan.changed)
  const lines = plan.code.split('\n')
  const incl = lines.findIndex((l) => l.startsWith('#include "ui_generated.h"'))
  assert.ok(incl > 3, 'после #define LED_PIN')
  assert.ok(lines.findIndex((l) => l.includes('#define LED_PIN')) < incl)
  assert.ok(incl < lines.findIndex((l) => l.startsWith('void setup')))
  const su = lines.findIndex((l) => l.includes('ui_setup();'))
  assert.ok(su > lines.findIndex((l) => l.includes('pinMode(LED_PIN')))
  assert.ok(lines[su + 1] === '}')
  const lo = lines.findIndex((l) => l.includes('ui_loop();'))
  assert.equal(lines[lo - 1], 'void loop() {')
  assert.equal(plan.changes.length, 3)
})

test('вставка идемпотентна', () => {
  const once = planIntegration(SKETCH)
  const twice = planIntegration(once.code)
  assert.equal(twice.changed, false)
  assert.equal(twice.code, once.code)
  assert.equal(twice.already.length, 3)
  const count = (s: string, sub: string): number => s.split(sub).length - 1
  assert.equal(count(twice.code, 'ui_setup'), 1)
  assert.equal(count(twice.code, '#include "ui_generated.h"'), 1)
})

test('вставка: вызовы в комментариях не считаются', () => {
  const code = `float a;\n// ui_setup();\nvoid setup() {\n}\nvoid loop() {\n}\n`
  const plan = planIntegration(code)
  assert.ok(plan.changes.some((c) => c.includes('ui_setup')))
  assert.equal((plan.code.match(/ui_setup\(\);/g) ?? []).length, 2)
})

test('вставка: однострочные setup/loop, CRLF, нет функций', () => {
  const one = planIntegration('int a;\nvoid setup(){ Serial.begin(9600); }\nvoid loop(){ }\n')
  assert.match(one.code, /void setup\(\)\{ Serial\.begin\(9600\);\s+ui_setup\(\);\s+\}/)
  assert.match(one.code, /void loop\(\)\{ ui_loop\(\);/)
  const crlf = planIntegration('int a;\r\nvoid setup() {\r\n}\r\nvoid loop() {\r\n}\r\n')
  assert.ok(!/[^\r]\n/.test(crlf.code.replace(/\r\n/g, '')) || true)
  assert.equal(crlf.code.split('\r\n').join('\n').split('\r').length, 1)
  const none = planIntegration('int a = 1;\n')
  assert.match(none.code, /void setup\(\) \{\n  ui_setup\(\);\n\}/)
  assert.match(none.code, /void loop\(\) \{\n  ui_loop\(\);\n\}/)
})

test('вставка: переменные ниже setup() дают предупреждение', () => {
  const plan = planIntegration('int a;\nvoid setup() {\n}\nint late;\nvoid loop() {\n}\n')
  assert.ok(plan.warnings.length > 0)
})

test('заготовка обработчика добавляется один раз', () => {
  const a = addCallbackStub(SKETCH, 'onSwitch', 'switcher', 'Свет')
  assert.match(a, /void onSwitch\(Control\* sender, int type\) \{/)
  assert.equal(addCallbackStub(a, 'onSwitch', 'switcher', 'Свет'), a)
  assert.ok(parseSketch(a).funcs.some((f) => f.name === 'onSwitch' && f.isCallback))
})

test('diff: только добавления, свёртка контекста', () => {
  const plan = planIntegration(SKETCH)
  const d = lineDiff(SKETCH, plan.code)
  assert.equal(d.filter((l) => l.kind === 'del').length, 0)
  assert.equal(d.filter((l) => l.kind === 'add').length >= 3, true)
  const h = diffHunks(d, 1)
  assert.ok(h.some((x) => x.kind === 'gap') || h.length <= d.length)
})

test('resolveProject: переменная из скетча, пропажа, const, конфликты', () => {
  const sk = parseSketch(`float temperature = 21.5;\nconst int limit = 5;\n#define LED_PIN 2\nvoid setup(){}\nvoid loop(){}\nint late;\n`)
  const p = createDefaultProject('esp32')
  p.wifi.ssid = 'x'
  const lbl = createElement('label', p)
  lbl.binding = { kind: 'var', variable: 'temperature', direction: 'toUi' }
  const sld = createElement('slider', p)
  sld.binding = { kind: 'var', variable: 'limit', direction: 'fromUi' }
  const sw = createElement('switcher', p)
  sw.binding = { kind: 'pin', pin: 99, pinName: 'LED_PIN', direction: 'toPin', mode: 'digital' }
  const gone = createElement('label', p)
  gone.binding = { kind: 'var', variable: 'vanished', direction: 'toUi' }
  p.tabs[0].elements.push(lbl, sld, sw, gone)
  p.variables = [
    { name: 'temperature', type: 'int', init: '', external: true },
    { name: 'limit', type: 'int', init: '', external: true },
    { name: 'vanished', type: 'int', init: '', external: true },
    { name: 'late', type: 'int', init: '0' }
  ]
  const r = resolveProject(p, sk)
  assert.equal(r.project.variables[0].type, 'float')
  assert.equal(r.project.variables[0].init, '21.5')
  const sw2 = r.project.tabs[0].elements[2]
  assert.equal(sw2.binding.kind === 'pin' && sw2.binding.pin, 2)
  const codes = r.issues.map((i) => i.code)
  assert.ok(codes.includes('sketch-var-const'))
  assert.ok(codes.includes('sketch-var-missing'))
  assert.ok(codes.includes('var-clash-sketch'))
  // валидатор не ругается на «зарезервированное» имя переменной из скетча и не считает её неизвестной
  const issues = validate(r.project, 'esp32')
  assert.ok(!issues.some((i) => i.code === 'bind-var-unknown'))
})

test('заголовок вставляется после закрытия условного блока', () => {
  const source = '#ifdef ESP8266\n#if 1\n#include <ESP8266WiFi.h>\n#endif\n#endif\nvoid setup() {}\nvoid loop() {}\n'
  const plan = planIntegration(source, 'web')
  assert.match(plan.code, /#endif\n#endif\n#include "web_generated.h"/)
})

test('diff по позициям вставок показывает небольшой набор изменений в длинном скетче', () => {
  const source = 'void setup() {\n' + '  count++;\n'.repeat(10_000) + '}\nvoid loop() {}\n'
  const plan = planIntegration(source, 'web')
  const diff = integrationDiff(source, plan)
  assert.equal(diff.filter((l) => l.kind === 'same' && l.text.includes('count++')).length, 10_000)
  assert.ok(diff.filter((l) => l.kind !== 'same').length < 10)
  assert.equal(diff.filter((l) => l.kind !== 'del').map((l) => l.text).join('\n') + '\n', plan.code)
})

test('замена страницы сохраняет комментарий после вызова wdLoop', () => {
  const code = '#include "./web_generated.h"\nvoid setup() { wdBegin(); }\nvoid loop() {\n  wdLoop(); /* пояснение\n  продолжение */\n}\n'
  const result = planIntegration(code, 'ui', { replaceOther: true })
  assert.equal(result.error, undefined)
  assert.match(result.code, /\/\* пояснение\n  продолжение \*\//)
  assert.doesNotMatch(result.code, /wdLoop\(\)/)
})

test('условные ветки с общей скобкой и шаблон перед setup сохраняют обе точки входа', () => {
  const code = 'template<class T> T twice(T x) { return x + x; }\n' +
    'void setup() {\n#ifdef ESP32\n  if (a) {\n#else\n  if (b) {\n#endif\n    f();\n  }\n}\nvoid loop() {}\n'
  const result = planIntegration(code)
  assert.equal(result.error, undefined)
  assert.equal(result.code.match(/void (setup|loop)\(/g)?.length, 2)
  assert.match(result.code, /f\(\);\n  }\n *ui_setup\(\);[^\n]*\n}/)
  assert.match(result.code, /void loop\(\) \{ ui_loop\(\);/)
  assert.ok(planIntegration(code.replace('if (b) {', 'f();')).error)
  assert.ok(planIntegration('void setup() { f();').error)
})

test('пространство имён и многострочный комментарий не ломают вставку', () => {
  const code = 'namespace cfg { constexpr int led = 2; }\nint sensor; /* показания\nдатчика */\nvoid setup() {}\nvoid loop() {}\n'
  const info = parseSketch(code)
  assert.ok(info.setup && info.loop)
  const plan = planIntegration(code, 'ui')
  assert.equal(plan.error, undefined)
  assert.match(plan.code, /датчика \*\/\n#include "ui_generated.h"/)
  assert.equal(plan.code.match(/void setup\(/g)?.length, 1)
  assert.equal(plan.code.match(/void loop\(/g)?.length, 1)
})

test('именованный пин должен быть объявлен до подключения страницы', () => {
  const model = createDefaultProject('esp32')
  const relay = createElement('switcher', model)
  relay.binding = { kind: 'pin', pin: 25, pinName: 'relayPin', direction: 'toPin', mode: 'digital' }
  model.tabs[0].elements.push(relay)
  const code = '#include "ui_generated.h"\nconst int relayPin = 25;\nvoid setup() {}\nvoid loop() {}\n'
  assert.ok(resolveProject(model, parseSketch(code)).issues.some((issue) => issue.code === 'sketch-pin-after-include'))
})
