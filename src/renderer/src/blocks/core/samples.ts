// Программы-образцы из блоков: тесты генератора и проверка сборки (scripts/blocks-compile-check.mts).
// Покрывают все категории: пины, время, монитор, устройства, условия, циклы, математику, текст, переменные, функции.
import { BOARDS, type BlocksBoard } from './pins'
import { STARTER } from './starter'

type J = Record<string, unknown>
const n = (v: number): J => ({ shadow: { type: 'math_number', fields: { NUM: v } } })
const t = (v: string): J => ({ shadow: { type: 'text', fields: { TEXT: v } } })
const blk = (type: string, rest: J = {}): J => ({ block: { type, ...rest } })
const get = (id: string): J => blk('variables_get', { fields: { VAR: { id } } })
/** Цепочка блоков-команд: next каждого — следующий. */
function chain(...items: J[]): J {
  const list = items.map((x) => ({ ...(x.block as J) }))
  for (let i = list.length - 2; i >= 0; i--) list[i].next = { block: list[i + 1] }
  return { block: list[0] }
}
const program = (setup: J | null, loop: J | null, extra: J[] = [], variables: J[] = []): J => ({
  blocks: {
    languageVersion: 0,
    blocks: [
      { type: 'arduino_setup', x: 20, y: 20, ...(setup ? { inputs: { DO: setup } } : {}) },
      { type: 'arduino_loop', x: 20, y: 200, ...(loop ? { inputs: { DO: loop } } : {}) },
      ...extra
    ]
  },
  ...(variables.length ? { variables } : {})
})

function sonar(trig: string, echo: string): J {
  return program(null, chain(
    blk('variables_set', { fields: { VAR: { id: 'd' } }, inputs: { VALUE: blk('sonar_cm', { fields: { TRIG: trig, ECHO: echo } }) } }),
    blk('controls_if', { extraState: { elseIfCount: 1, hasElse: true }, inputs: {
      IF0: blk('logic_compare', { fields: { OP: 'LT' }, inputs: { A: get('d'), B: n(10) } }),
      DO0: blk('io_tone', { fields: { PIN: '4' }, inputs: { FREQ: n(1000), DUR: n(100) } }),
      IF1: blk('logic_operation', { fields: { OP: 'AND' }, inputs: {
        A: blk('logic_compare', { fields: { OP: 'GTE' }, inputs: { A: get('d'), B: n(10) } }),
        B: blk('logic_compare', { fields: { OP: 'LT' }, inputs: { A: get('d'), B: n(30) } })
      } }),
      DO1: blk('io_tone', { fields: { PIN: '4' }, inputs: { FREQ: n(500), DUR: n(100) } }),
      ELSE: blk('io_notone', { fields: { PIN: '4' } })
    } }),
    blk('time_delay', { inputs: { MS: n(200) } })
  ), [], [{ name: 'расстояние', id: 'd' }])
}

function servoSample(pin: string, analog: string, adcMax = 1023): J {
  return program(null, chain(
    blk('servo_write', { fields: { PIN: pin }, inputs: { ANGLE: blk('math_map_range', { inputs: {
      VALUE: blk('io_analog_read', { fields: { PIN: analog } }), FROM_LOW: n(0), FROM_HIGH: n(adcMax), TO_LOW: n(0), TO_HIGH: n(180)
    } }) } }),
    blk('time_delay', { inputs: { MS: n(20) } })
  ))
}

function serialSample(pin: string): J {
  return program(null, blk('controls_if', { inputs: {
    IF0: blk('serial_available'),
    DO0: chain(
      blk('variables_set', { fields: { VAR: { id: 'v' } }, inputs: { VALUE: blk('serial_read_number') } }),
      blk('io_analog_write', { fields: { PIN: pin }, inputs: { VALUE: blk('math_constrain', { inputs: { VALUE: get('v'), LOW: n(0), HIGH: n(255) } }) } }),
      blk('serial_println', { inputs: { TEXT: blk('text_join', { extraState: { itemCount: 2 }, inputs: { ADD0: t('Яркость: '), ADD1: get('v') } }) } })
    )
  } }), [], [{ name: 'яркость', id: 'v' }])
}

export const SAMPLES: Record<string, { title: string; json: J; libs?: string[] }> = {
  blink: { title: 'Мигание', json: STARTER as J },
  button: {
    title: 'Кнопка включает светодиод',
    json: program(null, blk('controls_if', {
      extraState: { hasElse: true },
      inputs: {
        IF0: blk('io_button', { fields: { PIN: '2' } }),
        DO0: blk('io_digital_write', { fields: { STATE: 'HIGH', PIN: '13' } }),
        ELSE: blk('io_digital_write', { fields: { STATE: 'LOW', PIN: '13' } })
      }
    }))
  },
  counter: {
    title: 'Счётчик в мониторе порта',
    json: program(
      blk('variables_set', { fields: { VAR: { id: 'c' } }, inputs: { VALUE: n(0) } }),
      chain(
        blk('math_change', { fields: { VAR: { id: 'c' } }, inputs: { DELTA: n(1) } }),
        blk('serial_println', { inputs: { TEXT: blk('text_join', { extraState: { itemCount: 2 }, inputs: { ADD0: t('Счёт: '), ADD1: get('c') } }) } }),
        blk('controls_if', { inputs: {
          IF0: blk('logic_compare', { fields: { OP: 'GT' }, inputs: { A: get('c'), B: n(10) } }),
          DO0: blk('variables_set', { fields: { VAR: { id: 'c' } }, inputs: { VALUE: n(0) } })
        } }),
        blk('time_delay_sec', { inputs: { SEC: n(1) } })
      ),
      [],
      [{ name: 'счётчик', id: 'c' }]
    )
  },
  servo: {
    title: 'Потенциометр крутит сервопривод',
    json: servoSample('9', 'A0')
  },
  sonar: {
    title: 'Парктроник',
    json: sonar('7', '8')
  },
  functions: {
    title: 'Функции и деление',
    json: program(
      chain(
        blk('serial_println', { inputs: { TEXT: blk('procedures_callreturn', { extraState: { name: 'удвоить', params: ['число'] }, inputs: { ARG0: n(21) } }) } }),
        blk('variables_set', { fields: { VAR: { id: 'h' } }, inputs: { VALUE: blk('math_arithmetic', { fields: { OP: 'DIVIDE' }, inputs: { A: n(7), B: n(2) } }) } }),
        blk('serial_println', { inputs: { TEXT: get('h') } }),
        blk('procedures_callnoreturn', { extraState: { name: 'мигнуть', params: ['раз'] }, inputs: { ARG0: n(3) } })
      ),
      null,
      [
        { type: 'procedures_defreturn', x: 400, y: 20, fields: { NAME: 'удвоить' }, extraState: { params: [{ name: 'число', id: 'p' }] },
          inputs: { RETURN: blk('math_arithmetic', { fields: { OP: 'MULTIPLY' }, inputs: { A: get('p'), B: n(2) } }) } },
        { type: 'procedures_defnoreturn', x: 400, y: 200, fields: { NAME: 'мигнуть' }, extraState: { params: [{ name: 'раз', id: 'r' }] },
          inputs: { STACK: blk('controls_repeat_ext', { inputs: { TIMES: get('r'), DO: chain(
            blk('io_led_builtin', { fields: { STATE: 'HIGH' } }), blk('time_delay', { inputs: { MS: n(100) } }),
            blk('io_led_builtin', { fields: { STATE: 'LOW' } }), blk('time_delay', { inputs: { MS: n(100) } })
          ) } }) } }
      ],
      [{ name: 'число', id: 'p' }, { name: 'раз', id: 'r' }, { name: 'половина', id: 'h' }]
    )
  },
  dice: {
    title: 'Кубик и цикл «для»',
    json: program(null, chain(
      blk('serial_println', { inputs: { TEXT: blk('math_random_int', { inputs: { FROM: n(1), TO: n(6) } }) } }),
      blk('controls_for', { fields: { VAR: { id: 'i' } }, inputs: { FROM: n(5), TO: n(1), BY: n(1), DO: blk('serial_println', { inputs: { TEXT: get('i') } }) } }),
      blk('controls_whileUntil', { fields: { MODE: 'UNTIL' }, inputs: { BOOL: blk('io_digital_read', { fields: { PIN: '3' } }), DO: blk('time_delay', { inputs: { MS: n(10) } }) } }),
      blk('time_delay', { inputs: { MS: blk('time_millis') } })
    ), [], [{ name: 'i', id: 'i' }])
  },
  serial: {
    title: 'Яркость из монитора порта',
    json: serialSample('9')
  },
  dht: {
    title: 'Метеостанция на DHT11',
    libs: ['DHT sensor library'],
    json: program(null, chain(
      blk('serial_print', { inputs: { TEXT: t('Температура: ') } }),
      blk('serial_println', { inputs: { TEXT: blk('dht_read', { fields: { WHAT: 'T', MODEL: 'DHT11', PIN: '2' } }) } }),
      blk('serial_print', { inputs: { TEXT: t('Влажность: ') } }),
      blk('serial_println', { inputs: { TEXT: blk('dht_read', { fields: { WHAT: 'H', MODEL: 'DHT11', PIN: '2' } }) } }),
      blk('time_delay_sec', { inputs: { SEC: n(2) } })
    ))
  }
}

/** Выводы для нового примера. Пины уже сохранённых блоков не меняются. */
export function sampleJson(id: string, board: BlocksBoard): J {
  if (id === 'sonar' && board === 'esp8266') return sonar('12', '14')
  if (id === 'sonar' && board === 'esp32') return sonar('25', '26')
  if (id === 'servo' || id === 'serial') {
    const pwm = BOARDS[board].pwm
    const pin = pwm.includes('9') ? '9' : pwm[0]
    return id === 'servo' ? servoSample(pin, BOARDS[board].analog[0], board.startsWith('esp32') ? 4095 : 1023) : serialSample(pin)
  }
  return SAMPLES[id].json
}
