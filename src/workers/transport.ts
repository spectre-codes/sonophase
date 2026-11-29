import type { SolveInput, SolvedAnalysis } from '../engine/analyze'

import { buffers, type WorkerEvent } from './transfer'

export function computeInWorker(input: SolveInput, progress: (stage: string, fraction: number) => void, signal: AbortSignal): Promise<SolvedAnalysis> {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'sonophase-analysis' })
  return new Promise((resolve, reject) => {
    const close = () => {
      signal.removeEventListener('abort', cancel)
      worker.terminate()
    }
    const cancel = () => { close(); reject(signal.reason) }
    signal.addEventListener('abort', cancel, { once: true })
    worker.onmessage = (event: MessageEvent<WorkerEvent>) => {
      const response = event.data
      if (response.type === 'progress') return progress(response.stage, response.fraction)
      close()
      if (response.type === 'result') resolve(response.result)
      else reject(new Error(response.message))
    }
    worker.onerror = () => { close(); reject(new Error('ANALYSIS_WORKER_FAILED')) }
    worker.onmessageerror = () => { close(); reject(new Error('ANALYSIS_WORKER_MESSAGE_FAILED')) }
    try { worker.postMessage(input, buffers(input)) }
    catch (error) { close(); reject(error) }
  })
}
