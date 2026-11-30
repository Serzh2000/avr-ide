// Пины для выпадающих списков блоков — под выбранную плату. Чистые данные, без Blockly.

export type BlocksBoard = 'uno' | 'nano' | 'mega' | 'esp32' | 'esp32c3' | 'esp32s3' | 'esp8266' | 'rp2040' | 'generic'

export interface BoardPins {
  id: BlocksBoard
  title: string
  digital: string[]
  analog: string[]
  pwm: string[]
  /** Скорость монитора порта по умолчанию. */
  baud: number
  /** Библиотека сервопривода. */
  servo: { header: string; lib: string }
}

const range = (a: number, b: number): string[] => Array.from({ length: b - a + 1 }, (_, i) => String(a + i))
const AVR_SERVO = { header: 'Servo.h', lib: 'Servo' }

const ESP_SERVO = { header: 'ESP32Servo.h', lib: 'ESP32Servo' }
const C3_DIGITAL = ['3', '4', '5', '6', '7', '10', '0', '1']
const S3_DIGITAL = range(4, 18).concat(['1', '2', '21', '38', '39', '40', '41', '42', '47', '48'])

export const BOARDS: Record<BlocksBoard, BoardPins> = {
  uno: { id: 'uno', title: 'Arduino Uno', digital: range(2, 13).concat(['0', '1']), analog: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'], pwm: ['3', '5', '6', '9', '10', '11'], baud: 9600, servo: AVR_SERVO },
  nano: { id: 'nano', title: 'Arduino Nano', digital: range(2, 13).concat(['0', '1']), analog: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], pwm: ['3', '5', '6', '9', '10', '11'], baud: 9600, servo: AVR_SERVO },
  mega: { id: 'mega', title: 'Arduino Mega', digital: range(2, 53).concat(['0', '1']), analog: range(0, 15).map((i) => 'A' + i), pwm: range(2, 13).concat(['44', '45', '46']), baud: 9600, servo: AVR_SERVO },
  // ESP32: без загрузочных 0/2/12/15, TX/RX и flash; 34–39 — только входы
  esp32: { id: 'esp32', title: 'ESP32', digital: ['4', '5', '13', '14', '16', '17', '18', '19', '21', '22', '23', '25', '26', '27', '32', '33', '2', '15'], analog: ['32', '33', '34', '35', '36', '39'], pwm: ['4', '5', '13', '14', '16', '17', '18', '19', '21', '22', '23', '25', '26', '27', '32', '33', '2'], baud: 115200, servo: ESP_SERVO },
  esp32c3: { id: 'esp32c3', title: 'ESP32-C3', digital: C3_DIGITAL, analog: ['0', '1', '3', '4'], pwm: C3_DIGITAL, baud: 115200, servo: ESP_SERVO },
  esp32s3: { id: 'esp32s3', title: 'ESP32-S3', digital: S3_DIGITAL, analog: range(1, 10).filter((pin) => pin !== '3'), pwm: S3_DIGITAL, baud: 115200, servo: ESP_SERVO },
  esp8266: { id: 'esp8266', title: 'ESP8266', digital: ['4', '5', '12', '13', '14', '16', '2', '0', '15'], analog: ['A0'], pwm: ['4', '5', '12', '13', '14', '2', '15'], baud: 115200, servo: AVR_SERVO },
  rp2040: { id: 'rp2040', title: 'Raspberry Pi Pico', digital: range(2, 22).concat(['0', '1']), analog: ['26', '27', '28'], pwm: range(2, 22), baud: 115200, servo: AVR_SERVO },
  generic: { id: 'generic', title: 'Arduino', digital: range(2, 13).concat(['0', '1']), analog: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'], pwm: ['3', '5', '6', '9', '10', '11'], baud: 9600, servo: AVR_SERVO }
}

/** Плата для блоков по FQBN. */
export function boardForFqbn(fqbn: string | null | undefined): BlocksBoard {
  const f = (fqbn ?? '').toLowerCase()
  if (f.startsWith('esp32:')) {
    const model = f.split(':')[2] ?? ''
    if (model.includes('esp32c3') || model.includes('esp32_c3')) return 'esp32c3'
    if (model.includes('esp32s3') || model.includes('esp32_s3')) return 'esp32s3'
    return 'esp32'
  }
  if (f.startsWith('esp8266:')) return 'esp8266'
  if (f.startsWith('rp2040:') || f.includes(':mbed_rp2040')) return 'rp2040'
  if (f.includes(':mega')) return 'mega'
  if (f.includes(':nano')) return 'nano'
  if (f.startsWith('arduino:avr:')) return 'uno'
  return f ? 'generic' : 'uno'
}

/** Пины всех плат — чтобы блоки из файла открывались и на другой плате. */
export const ALL_PINS: string[] = [...new Set(Object.values(BOARDS).flatMap((b) => [...b.digital, ...b.analog]))]
