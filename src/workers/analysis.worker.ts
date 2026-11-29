import { solveAnalysis } from '../engine/analyze'
import { buffers, type WorkerEvent, type WorkerRequest, type WorkerResponse } from './transfer'

const scope = self as unknown as DedicatedWorkerGlobalScope

scope.onmessage = ({ data: { id, input } }: MessageEvent<WorkerRequest>) => {
  const post = (event: WorkerEvent, transfer: Transferable[] = []) => {
    const response: WorkerResponse = { id, event }
    scope.postMessage(response, transfer)
  }
  try {
    const result = solveAnalysis(input, (stage, fraction) => post({ type: 'progress', stage, fraction }))
    post({ type: 'result', result }, buffers(result))
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : 'ANALYSIS_FAILED' })
  } finally {
    // Release worker-owned transferred input buffers immediately instead of waiting for idle worker GC.
    const release = (buffer: ArrayBufferLike) => {
      const transferable = buffer as ArrayBuffer & { transfer?: (size: number) => ArrayBuffer }
      if (transferable.byteLength) transferable.transfer?.(0)
    }
    release(input.batch.lumaPixels.buffer)
    if (input.audio) {
      for (const block of input.audio.blocks) {
        for (const channel of block.channels) release(channel.buffer)
      }
    }
  }
}
