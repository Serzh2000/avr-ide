import type { KeyObject } from 'node:crypto'
export function verifyIndexSignature(index: Buffer, signature: Buffer, key?: KeyObject): void
