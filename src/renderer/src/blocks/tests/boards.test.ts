import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardForFqbn, sampleJson, sketchFromJson } from '../core/index'

const targets = [
  { name: 'Arduino Uno', fqbn: 'arduino:avr:uno', pwm: 9, adc: 'A0', adcMax: 1023, baud: 9600, servo: 'Servo' },
  { name: 'Arduino Nano', fqbn: 'arduino:avr:nano:cpu=atmega328old', pwm: 9, adc: 'A0', adcMax: 1023, baud: 9600, servo: 'Servo' },
  { name: 'Arduino Mega', fqbn: 'arduino:avr:mega', pwm: 9, adc: 'A0', adcMax: 1023, baud: 9600, servo: 'Servo' },
  { name: 'ESP32', fqbn: 'esp32:esp32:esp32', pwm: 4, adc: '32', adcMax: 4095, baud: 115200, servo: 'ESP32Servo' },
  { name: 'ESP32-C3', fqbn: 'esp32:esp32:esp32c3', pwm: 3, adc: '0', adcMax: 4095, baud: 115200, servo: 'ESP32Servo' },
  { name: 'ESP32-S3', fqbn: 'esp32:esp32:esp32s3', pwm: 9, adc: '1', adcMax: 4095, baud: 115200, servo: 'ESP32Servo' },
  { name: 'NodeMCU ESP8266', fqbn: 'esp8266:esp8266:nodemcuv2', pwm: 4, adc: 'A0', adcMax: 1023, baud: 115200, servo: 'Servo' },
  { name: 'Pico', fqbn: 'rp2040:rp2040:rpipico', pwm: 9, adc: '26', adcMax: 1023, baud: 115200, servo: 'Servo' },
  { name: 'Pico W', fqbn: 'rp2040:rp2040:rpipicow', pwm: 9, adc: '26', adcMax: 1023, baud: 115200, servo: 'Servo' },
  { name: 'Pico 2 W', fqbn: 'rp2040:rp2040:rpipico2w', pwm: 9, adc: '26', adcMax: 1023, baud: 115200, servo: 'Servo' }
]

for (const { name, fqbn, pwm, adc, adcMax, baud, servo } of targets) {
  test(`Блоки, ${name}: АЦП и библиотека сервопривода`, () => {
    const board = boardForFqbn(fqbn)
    const sketch = sketchFromJson(sampleJson('servo', board), board)

    assert.deepEqual(sketch.libraries, [servo])
    assert.ok(sketch.code.includes(`#include <${servo}.h>`))
    assert.ok(sketch.code.includes(`servo${pwm}.attach(${pwm});`))
    assert.match(sketch.code, new RegExp(`servo${pwm}\\.write\\([^\\n]*analogRead\\(${adc}\\)[^\\n]*\\b${adcMax}\\b[^\\n]*\\b180\\b`))
    assert.equal(sketch.loose, 0)
  })

  test(`Блоки, ${name}: яркость из монитора порта`, () => {
    const board = boardForFqbn(fqbn)
    const sketch = sketchFromJson(sampleJson('serial', board), board)

    assert.ok(sketch.code.includes(`Serial.begin(${baud});`))
    assert.ok(sketch.code.includes(`pinMode(${pwm}, OUTPUT);`))
    assert.match(sketch.code, /if \(Serial\.available\(\) > 0\) \{\n\s+\w+ = Serial\.parseInt\(\);/)
    assert.match(sketch.code, new RegExp(`analogWrite\\(${pwm}, [^\\n]*\\b0\\b[^\\n]*\\b255\\b`))
    assert.deepEqual(sketch.libraries, [])
    assert.equal(sketch.loose, 0)
  })
}
