// Блочное программирование Arduino: блоки, генератор C++, панель блоков.
import * as Blockly from 'blockly'
import { registerBlocks, setBlocksBoard } from './defs'
import { generateSketch } from './generator'
import type { GenResult } from './generator'
import type { BlocksBoard } from './pins'

export * from './pins'
export * from './defs'
export * from './generator'
export * from './toolbox'
export * from './starter'

/** Скетч из сохранённых блоков без экрана (тесты, сборка, «Обновить код»). */
export function sketchFromJson(json: unknown, board: BlocksBoard): GenResult {
  registerBlocks()
  setBlocksBoard(board)
  const ws = new Blockly.Workspace()
  try {
    Blockly.serialization.workspaces.load(json as Record<string, unknown>, ws)
    return generateSketch(ws)
  } finally {
    ws.dispose()
  }
}
export * from './samples'
