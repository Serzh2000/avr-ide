// Стартовая программа: мигание встроенным светодиодом — первое, что делает каждый.
export const STARTER = {
  blocks: {
    languageVersion: 0,
    blocks: [
      { type: 'arduino_setup', id: 'setup', x: 40, y: 40, inputs: { DO: { block: { type: 'serial_println', inputs: { TEXT: { shadow: { type: 'text', fields: { TEXT: 'Привет!' } } } } } } } },
      {
        type: 'arduino_loop', id: 'loop', x: 40, y: 200,
        inputs: { DO: { block: { type: 'io_led_builtin', fields: { STATE: 'HIGH' }, next: { block: { type: 'time_delay', inputs: { MS: { shadow: { type: 'math_number', fields: { NUM: 500 } } } },
          next: { block: { type: 'io_led_builtin', fields: { STATE: 'LOW' }, next: { block: { type: 'time_delay', inputs: { MS: { shadow: { type: 'math_number', fields: { NUM: 500 } } } } } } } } } } } } }
      }
    ]
  }
}

/** Файл блоков в папке скетча. */
export { BLOCKS_FILE } from '../../../../shared/blocks-limits'
export interface BlocksFile {
  version: 1
  workspace: unknown
}
