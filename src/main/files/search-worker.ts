import { parentPort } from 'node:worker_threads'
import { findInText, replaceInText } from './searchcore'
import type { LineMatch } from './searchcore'

type FindInput = { text: string; re: RegExp; regex: boolean; limit: number; deadline: number }
type ReplaceInput = { text: string; re: RegExp; regex: boolean; replacement: string; matches: LineMatch[] }

export type SearchJob = FindInput | ReplaceInput

parentPort!.on('message', ({ id, input }: { id: number; input: SearchJob }) => {
  const result = 'limit' in input
    ? findInText(input.text, input.re, input.limit, input.deadline, input.regex)
    : replaceInText(input.text, input.re, input.replacement, input.regex, input.matches)
  parentPort!.postMessage({ id, result })
})
