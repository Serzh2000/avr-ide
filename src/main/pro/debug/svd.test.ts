import test from 'node:test'
import assert from 'node:assert/strict'
import { fieldWriteValue, decodeRegister, encodeRegister, fieldValue, registerBytes, parseSvd, parseSvdNumber, withField } from './svd'

const SVD = `<?xml version="1.0" encoding="utf-8"?>
<!-- пример -->
<device schemaVersion="1.1"><name>STM32F103</name><size>0x20</size><access>read-write</access>
<peripherals>
 <peripheral derivedFrom="GPIOA"><name>GPIOB</name><baseAddress>0x40010C00</baseAddress></peripheral>
 <peripheral><name>GPIOA</name><description>General purpose I/O</description><groupName>GPIO</groupName><baseAddress>0x40010800</baseAddress>
  <registers>
   <register><name>CRL</name><description>Port configuration register low</description><addressOffset>0x0</addressOffset><resetValue>0x44444444</resetValue>
    <fields>
      <field><name>MODE0</name><description>Port n mode bits</description><bitOffset>0</bitOffset><bitWidth>2</bitWidth>
        <enumeratedValues><enumeratedValue><name>Input</name><value>0</value></enumeratedValue><enumeratedValue><name>Output50</name><value>3</value></enumeratedValue></enumeratedValues></field>
      <field><name>CNF0</name><bitRange>[3:2]</bitRange></field>
    </fields></register>
   <register><name>ODR</name><addressOffset>0xC</addressOffset><access>read-only</access></register>
   <register><name>BUF%s</name><addressOffset>0x20</addressOffset><dim>2</dim><dimIncrement>4</dimIncrement><dimIndex>A,B</dimIndex></register>
  </registers></peripheral>
 <peripheral><name>TIM%s</name><baseAddress>0x40000000</baseAddress><dim>2</dim><dimIncrement>0x400</dimIncrement><dimIndex>2-3</dimIndex></peripheral>
</peripherals></device>`

test('кластер передаёт размер и доступ своим регистрам и вложенным кластерам', () => {
  const d = parseSvd(`<device><name>Test</name><size>32</size><access>read-write</access>
    <peripherals><peripheral><name>UART</name><baseAddress>0x1000</baseAddress><registers>
      <cluster><name>RX</name><addressOffset>0x10</addressOffset><size>8</size><access>read-only</access>
        <register><name>DATA</name><addressOffset>0</addressOffset></register>
        <cluster><name>NEXT</name><addressOffset>1</addressOffset><size>16</size>
          <register><name>DATA</name><addressOffset>0</addressOffset></register>
        </cluster>
      </cluster>
    </registers></peripheral></peripherals></device>`)
  assert.deepEqual(d.peripherals[0].registers.map((r) => [r.name, registerBytes(r.size), r.access]), [
    ['RX_DATA', 1, 'read-only'], ['RX_NEXT_DATA', 2, 'read-only']
  ])
})

test('периферия, регистры, поля, перечисления', () => {
  const d = parseSvd(SVD)
  assert.equal(d.name, 'STM32F103')
  const a = d.peripherals.find((p) => p.name === 'GPIOA')!
  assert.equal(a.base, 0x40010800)
  assert.equal(a.group, 'GPIO')
  const crl = a.registers.find((r) => r.name === 'CRL')!
  assert.equal(crl.size, 32)
  assert.equal(crl.resetValue, 0x44444444)
  assert.deepEqual(crl.fields.map((f) => [f.name, f.bitOffset, f.bitWidth]), [['MODE0', 0, 2], ['CNF0', 2, 2]])
  assert.equal(crl.fields[0].enums[1].name, 'Output50')
  assert.equal(a.registers.find((r) => r.name === 'ODR')!.access, 'read-only')
})

test('derivedFrom копирует регистры и берёт свой адрес', () => {
  const b = parseSvd(SVD).peripherals.find((p) => p.name === 'GPIOB')!
  assert.equal(b.base, 0x40010c00)
  assert.ok(b.registers.some((r) => r.name === 'CRL'))
})

test('dim: массивы регистров и периферии', () => {
  const d = parseSvd(SVD)
  const a = d.peripherals.find((p) => p.name === 'GPIOA')!
  assert.deepEqual(a.registers.filter((r) => r.name.startsWith('BUF')).map((r) => [r.name, r.offset]), [['BUFA', 0x20], ['BUFB', 0x24]])
  assert.deepEqual(d.peripherals.filter((p) => p.name.startsWith('TIM')).map((p) => [p.name, p.base]), [['TIM2', 0x40000000], ['TIM3', 0x40000400]])
})

test('числа и работа с полями', () => {
  assert.equal(parseSvdNumber('0x10'), 16)
  assert.equal(parseSvdNumber('#101'), 5)
  assert.equal(parseSvdNumber('abc'), undefined)
  assert.equal(fieldValue(0x44444443, { bitOffset: 0, bitWidth: 2 }), 3)
  assert.equal(fieldValue(0xf0000000, { bitOffset: 28, bitWidth: 4 }), 15)
  assert.equal(withField(0x44444444, { bitOffset: 0, bitWidth: 2 }, 3), 0x44444447)
  assert.equal(withField(0xffffffff, { bitOffset: 31, bitWidth: 1 }, 0), 0x7fffffff)
})

test('не SVD — понятная ошибка', () => {
  assert.throws(() => parseSvd('<html></html>'), /не файл SVD/)
})

test('раскрываем только dim элементов и проверяем бюджет до выделения памяти', () => {
  const text = SVD.replace('<dimIndex>A,B</dimIndex>', '<dimIndex>30-1000000000</dimIndex>')
  const registers = parseSvd(text).peripherals.find((p) => p.name === 'GPIOA')!.registers
  assert.deepEqual(registers.slice(-2).map((r) => r.name), ['BUF30', 'BUF31'])
  assert.throws(() => parseSvd(text.replace('<dim>2</dim>', '<dim>999999999</dim>')), /размер массива/)
  assert.throws(() => parseSvd(text.replace('30-1000000000', '30-28')), /диапазон/)
})

test('запись 8-, 16- и 32-битных регистров ограничена шириной регистра', () => {
  assert.deepEqual(encodeRegister(0xff, 8), [255])
  assert.deepEqual(encodeRegister(0xabcd, 16), [205, 171])
  assert.equal(decodeRegister([205, 171], 16), 0xabcd)
  assert.equal(decodeRegister([0, 0, 0, 128], 32), 0x80000000)
  assert.equal(decodeRegister([255, 0], 8), undefined)
  assert.equal(encodeRegister(256, 8), null)
  assert.equal(encodeRegister(1.5, 32), null)
  assert.equal(registerBytes(64), 0)
})

test('запись поля oneToClear не сбрасывает соседний флаг', () => {
  const xml = '<device><name>X</name><size>8</size><peripherals><peripheral><name>EXTI</name><baseAddress>0</baseAddress><registers>' +
    '<register><name>PR</name><addressOffset>0</addressOffset><modifiedWriteValues>oneToClear</modifiedWriteValues><fields>' +
    '<field><name>PR0</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth></field>' +
    '<field><name>PR1</name><bitOffset>1</bitOffset><bitWidth>1</bitWidth></field>' +
    '</fields></register></registers></peripheral></peripherals></device>'
  const reg = parseSvd(xml).peripherals[0].registers[0]
  assert.equal(fieldWriteValue(reg, reg.fields[0], 1, 0b11), 0b01)
  assert.equal(fieldWriteValue(reg, reg.fields[0], 1), 0b01)
  const known = parseSvd(xml.replace('<name>X</name>', '<name>STM32F103</name>').replace('<baseAddress>0</baseAddress>', '<baseAddress>0x40010400</baseAddress>')
    .replace('<addressOffset>0</addressOffset>', '<addressOffset>0x14</addressOffset>').replace('<modifiedWriteValues>oneToClear</modifiedWriteValues>', ''))
    .peripherals[0].registers[0]
  assert.equal(fieldWriteValue(known, known.fields[0], 1, 0b11), 0b01)
  reg.fields[1].modifiedWriteValues = 'zeroToClear'
  assert.equal(fieldWriteValue(reg, reg.fields[0], 1, 0), 0b11)
  reg.fields[1].modifiedWriteValues = 'clear'
  assert.equal(fieldWriteValue(reg, reg.fields[0], 1, 0b11), null)
})

test('readAction регистра, поля и унаследованных полей запрещает автоматическое чтение', async () => {
  const { hasReadSideEffect, parseSvd } = await import('./svd')
  const device = parseSvd(`<device><peripherals><peripheral><name>P</name><baseAddress>0</baseAddress><registers>
    <register><name>A</name><addressOffset>0</addressOffset><readAction>clear</readAction></register>
    <register><name>B</name><addressOffset>4</addressOffset><fields>
      <field><name>FLAG</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth><readAction>modify</readAction></field>
    </fields></register>
    <register derivedFrom="B"><name>C</name><addressOffset>8</addressOffset><fields>
      <field derivedFrom="FLAG"><name>OTHER</name><bitOffset>1</bitOffset></field>
    </fields></register>
    <register><name>D</name><addressOffset>12</addressOffset></register>
  </registers></peripheral></peripherals></device>`)
  const registers = device.peripherals[0].registers
  assert.equal(registers[2].fields.find((field) => field.name === 'OTHER')?.readAction, 'modify')
  assert.deepEqual(registers.map(hasReadSideEffect), [true, true, true, false])
})
