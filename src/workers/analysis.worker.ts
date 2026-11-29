import { solveAnalysis, type SolveInput } from '../engine/analyze'
import { buffers, type WorkerEvent } from './transfer'

const scope = self as unknown as DedicatedWorkerGlobalScope
scope.onmessage = (event: MessageEvent<SolveInput>) => {
  const post = (message: WorkerEvent, transfer: Transferable[] = []) => scope.postMessage(message, transfer)
  try {
    const result = solveAnalysis(event.data, (stage, fraction) => post({ type: 'progress', stage, fraction }))
    post({ type: 'result', result }, buffers(result))
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : 'ANALYSIS_FAILED' })
  }
}
