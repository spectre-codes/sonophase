import type { SolveInput, SolvedAnalysis } from '../engine/analyze'

export type WorkerEvent =
  | { type: 'progress'; stage: string; fraction: number }
  | { type: 'result'; result: SolvedAnalysis }
  | { type: 'error'; message: string }

export interface WorkerRequest {
  readonly id: number
  readonly input: SolveInput
}

export interface WorkerResponse {
  readonly id: number
  readonly event: WorkerEvent
}

export function buffers(value: object): ArrayBuffer[] {
  const visited = new Set<object>()
  const output = new Set<ArrayBuffer>()
  const walk = (item: object) => {
    if (visited.has(item)) return
    visited.add(item)
    if (ArrayBuffer.isView(item)) {
      if (item.buffer instanceof ArrayBuffer) output.add(item.buffer)
      return
    }
    for (const nested of Object.values(item)) if (nested && typeof nested === 'object') walk(nested)
  }
  walk(value)
  return [...output]
}
