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

export function loadBlocksWorkspace(json: unknown, ws: Blockly.Workspace): void {
  const undo = Blockly.Events.getRecordUndo()
  const group = Blockly.Events.getGroup()
  try { Blockly.serialization.workspaces.load(json as Record<string, unknown>, ws) }
  finally {
    Blockly.Events.setRecordUndo(undo)
    Blockly.Events.setGroup(group)
  }
}

/** Скетч из сохранённых блоков без экрана (тесты, сборка, «Обновить код»). */
export function sketchFromJson(json: unknown, board: BlocksBoard): GenResult {
  registerBlocks()
  setBlocksBoard(board)
  const ws = new Blockly.Workspace()
  try {
    loadBlocksWorkspace(json, ws)
    return generateSketch(ws)
  } finally {
    ws.dispose()
  }
}
export * from './samples'
