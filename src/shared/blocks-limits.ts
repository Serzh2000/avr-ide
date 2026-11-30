// Старый редактор мог записать до 8 МиБ символов UTF-16 (до 24 МиБ в UTF-8).
export const BLOCKS_MAX_BYTES = 8 * 1024 * 1024
export const BLOCKS_LEGACY_MAX_BYTES = 3 * BLOCKS_MAX_BYTES + 3
export const BLOCKS_FILE = 'blocks.json'
