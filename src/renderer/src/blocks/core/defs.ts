// Блоки Arduino для школьников: подписи по-русски, пины — из списка выбранной платы.
// Стандартные блоки Blockly (логика, циклы, математика, текст, переменные, функции) берутся как есть.
import * as Blockly from 'blockly'
import * as Ru from 'blockly/msg/ru'
import { ALL_PINS, BOARDS } from './pins'
import type { BlocksBoard, BoardPins } from './pins'

let board: BoardPins = BOARDS.uno
export const currentBoard = (): BoardPins => board
export function setBlocksBoard(id: BlocksBoard): void {
  board = BOARDS[id]
}

/** Цвета категорий (в духе Scratch: у каждой темы свой цвет). */
export const COLORS = {
  base: '#e8912d',
  io: '#3a7bd5',
  time: '#8a55d7',
  serial: '#2b9e8f',
  devices: '#d1495b',
  logic: '#5b80a5',
  loops: '#5ba55b',
  math: '#5b67a5',
  text: '#5ba58c',
  vars: '#a55b80',
  funcs: '#995ba5'
}

type PinKind = 'digital' | 'analog' | 'pwm'

/**
 * Список пинов платы. Пин из файла, которого нет у текущей платы (блоки с Uno открыты на ESP32), не подменяется
 * первым из списка молча: он остаётся и показывается в списке — школьник сам решит, что выбрать.
 */
class PinDropdown extends Blockly.FieldDropdown {
  protected override doClassValidation_(v?: string): string | null {
    return typeof v === 'string' && (ALL_PINS.includes(v) || /^A?\d{1,2}$/.test(v)) ? v : null
  }
}

function pinField(kind: PinKind): Blockly.FieldDropdown {
  let field: Blockly.FieldDropdown | null = null
  const gen = (): Blockly.MenuOption[] => {
    const list = board[kind]
    const cur = field?.getValue() as string | null | undefined
    const all = cur && !list.includes(cur) ? [...list, cur] : list
    return all.map((p) => [p, p])
  }
  field = new PinDropdown(gen)
  return field
}

type Init = (this: Blockly.Block) => void
const def = (type: string, init: Init): void => {
  Blockly.Blocks[type] = { init }
}

let done = false
/** Зарегистрировать блоки и русский язык (один раз). */
export function registerBlocks(): void {
  if (done) return
  done = true
  Blockly.setLocale(Ru as unknown as Record<string, string>)

  // ---- основа программы ----
  def('arduino_setup', function () {
    this.appendDummyInput().appendField('при запуске')
    this.appendStatementInput('DO')
    this.setColour(COLORS.base)
    this.setTooltip('Выполняется один раз, когда плата включается')
    this.setDeletable(false)
  })
  def('arduino_loop', function () {
    this.appendDummyInput().appendField('повторять всегда')
    this.appendStatementInput('DO')
    this.setColour(COLORS.base)
    this.setTooltip('Выполняется снова и снова, пока плата включена')
    this.setDeletable(false)
  })

  const stmt = (b: Blockly.Block, color: string, tip: string): void => {
    b.setPreviousStatement(true)
    b.setNextStatement(true)
    b.setColour(color)
    b.setTooltip(tip)
  }
  const value = (b: Blockly.Block, color: string, tip: string, check: string | null = 'Number'): void => {
    b.setOutput(true, check)
    b.setColour(color)
    b.setTooltip(tip)
  }
  const onOff = (): Blockly.FieldDropdown => new Blockly.FieldDropdown([['включить', 'HIGH'], ['выключить', 'LOW']])

  // ---- пины ----
  def('io_led_builtin', function () {
    this.appendDummyInput().appendField(onOff(), 'STATE').appendField('встроенный светодиод')
    stmt(this, COLORS.io, 'Светодиод на самой плате (LED_BUILTIN)')
  })
  def('io_digital_write', function () {
    this.appendDummyInput().appendField(onOff(), 'STATE').appendField('пин').appendField(pinField('digital'), 'PIN')
    stmt(this, COLORS.io, 'Подать на пин 5 В (включить) или 0 В (выключить): светодиод, реле, пищалка')
  })
  def('io_digital_write_value', function () {
    this.appendValueInput('VALUE').setCheck(['Boolean', 'Number']).appendField('на пин').appendField(pinField('digital'), 'PIN').appendField('подать')
    this.setInputsInline(true)
    stmt(this, COLORS.io, 'Включить пин, если значение «истина» (или не 0)')
  })
  def('io_button', function () {
    this.appendDummyInput().appendField('кнопка на пине').appendField(pinField('digital'), 'PIN').appendField('нажата')
    value(this, COLORS.io, 'Кнопка между пином и GND: подтяжка включается сама', 'Boolean')
  })
  def('io_digital_read', function () {
    this.appendDummyInput().appendField('на пине').appendField(pinField('digital'), 'PIN').appendField('есть сигнал')
    value(this, COLORS.io, 'Истина, если на пине 5 В (HIGH): датчик движения, концевик', 'Boolean')
  })
  def('io_analog_read', function () {
    this.appendDummyInput().appendField('значение аналогового пина').appendField(pinField('analog'), 'PIN')
    value(this, COLORS.io, 'Число от 0 до 1023 (на ESP32 до 4095): потенциометр, фоторезистор')
  })
  def('io_analog_write', function () {
    this.appendValueInput('VALUE').setCheck('Number').appendField('яркость на пине').appendField(pinField('pwm'), 'PIN').appendField('=')
    this.appendDummyInput().appendField('(0–255)')
    this.setInputsInline(true)
    stmt(this, COLORS.io, 'ШИМ: 0 — выключено, 255 — полная яркость или скорость')
  })
  def('io_tone', function () {
    this.appendValueInput('FREQ').setCheck('Number').appendField('звук на пине').appendField(pinField('digital'), 'PIN').appendField('частота')
    this.appendValueInput('DUR').setCheck('Number').appendField('Гц, длительность')
    this.appendDummyInput().appendField('мс')
    this.setInputsInline(true)
    stmt(this, COLORS.io, 'Пищалка (зуммер): 440 Гц — нота ля')
  })
  def('io_notone', function () {
    this.appendDummyInput().appendField('выключить звук на пине').appendField(pinField('digital'), 'PIN')
    stmt(this, COLORS.io, 'Остановить звук')
  })

  // ---- время ----
  def('time_delay', function () {
    this.appendValueInput('MS').setCheck('Number').appendField('ждать')
    this.appendDummyInput().appendField('мс')
    this.setInputsInline(true)
    stmt(this, COLORS.time, '1000 мс = 1 секунда')
  })
  def('time_delay_sec', function () {
    this.appendValueInput('SEC').setCheck('Number').appendField('ждать')
    this.appendDummyInput().appendField('секунд')
    this.setInputsInline(true)
    stmt(this, COLORS.time, 'Пауза в секундах')
  })
  def('time_millis', function () {
    this.appendDummyInput().appendField('миллисекунд с запуска')
    value(this, COLORS.time, 'Сколько прошло времени с включения платы (millis)')
  })

  // ---- монитор порта ----
  def('serial_println', function () {
    this.appendValueInput('TEXT').appendField('написать в монитор порта')
    stmt(this, COLORS.serial, 'Текст или число — с новой строки. Откройте «Монитор порта», чтобы увидеть')
  })
  def('serial_print', function () {
    this.appendValueInput('TEXT').appendField('написать в монитор порта без перевода строки')
    stmt(this, COLORS.serial, 'Следующий текст продолжит ту же строку')
  })
  def('serial_available', function () {
    this.appendDummyInput().appendField('в монитор порта что-то прислали')
    value(this, COLORS.serial, 'Истина, если пришли данные', 'Boolean')
  })
  def('serial_read_number', function () {
    this.appendDummyInput().appendField('число из монитора порта')
    value(this, COLORS.serial, 'Прочитать число, которое ввели в мониторе порта')
  })
  def('serial_read_text', function () {
    this.appendDummyInput().appendField('строка из монитора порта')
    value(this, COLORS.serial, 'Прочитать строку до Enter', 'String')
  })

  // ---- устройства ----
  def('servo_write', function () {
    this.appendValueInput('ANGLE').setCheck('Number').appendField('сервопривод на пине').appendField(pinField('pwm'), 'PIN').appendField('повернуть на')
    this.appendDummyInput().appendField('°')
    this.setInputsInline(true)
    stmt(this, COLORS.devices, 'Угол от 0 до 180 градусов')
  })
  def('sonar_cm', function () {
    this.appendDummyInput().appendField('расстояние HC‑SR04 (см): Trig').appendField(pinField('digital'), 'TRIG').appendField('Echo').appendField(pinField('digital'), 'ECHO')
    value(this, COLORS.devices, 'Ультразвуковой дальномер: расстояние до препятствия в сантиметрах')
  })
  def('dht_read', function () {
    this.appendDummyInput().appendField(new Blockly.FieldDropdown([['температура', 'T'], ['влажность', 'H']]), 'WHAT')
      .appendField('датчика').appendField(new Blockly.FieldDropdown([['DHT11', 'DHT11'], ['DHT22', 'DHT22']]), 'MODEL')
      .appendField('на пине').appendField(pinField('digital'), 'PIN')
    value(this, COLORS.devices, 'Температура (°C) или влажность (%) с датчика DHT. Нужна библиотека «DHT sensor library»')
  })

  // ---- математика (дополнение) ----
  def('math_map_range', function () {
    this.appendValueInput('VALUE').setCheck('Number').appendField('перевести')
    this.appendValueInput('FROM_LOW').setCheck('Number').appendField('из')
    this.appendValueInput('FROM_HIGH').setCheck('Number').appendField('…')
    this.appendValueInput('TO_LOW').setCheck('Number').appendField('в')
    this.appendValueInput('TO_HIGH').setCheck('Number').appendField('…')
    this.setInputsInline(true)
    value(this, COLORS.math, 'Пересчитать число в другой диапазон (map): 0…1023 → 0…180')
  })
}
