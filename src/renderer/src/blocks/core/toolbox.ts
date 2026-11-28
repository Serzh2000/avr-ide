// Панель блоков: категории как в Scratch и ArduinoBlocks — от простого к сложному.
import { COLORS } from './defs'

const num = (n: number): object => ({ shadow: { type: 'math_number', fields: { NUM: n } } })
const txt = (t: string): object => ({ shadow: { type: 'text', fields: { TEXT: t } } })
const b = (type: string, inputs?: Record<string, object>, fields?: Record<string, unknown>): object => ({ kind: 'block', type, ...(inputs ? { inputs } : {}), ...(fields ? { fields } : {}) })

export const TOOLBOX = {
  kind: 'categoryToolbox',
  contents: [
    { kind: 'category', name: 'Пины', colour: COLORS.io, contents: [
      b('io_led_builtin'),
      b('io_digital_write'),
      b('io_button'),
      b('io_digital_read'),
      b('io_analog_read'),
      b('io_analog_write', { VALUE: num(128) }),
      b('io_tone', { FREQ: num(440), DUR: num(200) }),
      b('io_notone')
    ] },
    { kind: 'category', name: 'Время', colour: COLORS.time, contents: [
      b('time_delay', { MS: num(1000) }),
      b('time_delay_sec', { SEC: num(1) }),
      b('time_millis')
    ] },
    { kind: 'category', name: 'Монитор порта', colour: COLORS.serial, contents: [
      b('serial_println', { TEXT: txt('Привет!') }),
      b('serial_print', { TEXT: txt('Значение: ') }),
      b('serial_available'),
      b('serial_read_number'),
      b('serial_read_text')
    ] },
    { kind: 'category', name: 'Устройства', colour: COLORS.devices, contents: [
      b('servo_write', { ANGLE: num(90) }),
      b('sonar_cm'),
      b('dht_read')
    ] },
    { kind: 'sep' },
    { kind: 'category', name: 'Условия', colour: COLORS.logic, contents: [
      b('controls_if'),
      { kind: 'block', type: 'controls_if', extraState: { hasElse: true } },
      b('logic_compare'),
      b('logic_operation'),
      b('logic_negate'),
      b('logic_boolean')
    ] },
    { kind: 'category', name: 'Циклы', colour: COLORS.loops, contents: [
      b('controls_repeat_ext', { TIMES: num(10) }),
      b('controls_whileUntil'),
      b('controls_for', { FROM: num(1), TO: num(10), BY: num(1) }),
      b('controls_flow_statements')
    ] },
    { kind: 'category', name: 'Математика', colour: COLORS.math, contents: [
      b('math_number'),
      b('math_arithmetic', { A: num(1), B: num(1) }),
      b('math_random_int', { FROM: num(1), TO: num(6) }),
      b('math_map_range', { VALUE: num(512), FROM_LOW: num(0), FROM_HIGH: num(1023), TO_LOW: num(0), TO_HIGH: num(180) }),
      b('math_constrain', { VALUE: num(50), LOW: num(0), HIGH: num(100) }),
      b('math_modulo', { DIVIDEND: num(10), DIVISOR: num(3) }),
      b('math_round', { NUM: num(3.6) }),
      b('math_single', { NUM: num(9) })
    ] },
    { kind: 'category', name: 'Текст', colour: COLORS.text, contents: [
      b('text'),
      b('text_join'),
      b('text_length', { VALUE: txt('abc') })
    ] },
    { kind: 'sep' },
    { kind: 'category', name: 'Переменные', colour: COLORS.vars, custom: 'VARIABLE' },
    { kind: 'category', name: 'Функции', colour: COLORS.funcs, custom: 'PROCEDURE' }
  ]
}
