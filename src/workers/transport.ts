import type { SolveInput, SolvedAnalysis } from '../engine/analyze'
import { buffers, type WorkerRequest, type WorkerResponse } from './transfer'

type WorkerPort = Pick<Worker, 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'> & {
  postMessage(request: WorkerRequest, transfer: Transferable[]): void
}

interface RequestHandlers {
  readonly id: number
  readonly stop: (error: unknown) => void
}

/** One lazily-created worker per engine, retired immediately on cancellation or transport failure. */
export class AnalysisWorker {
  #worker: WorkerPort | null = null
  #pending: RequestHandlers | null = null
  #jobId = 0
  #disposed = false

  constructor(private readonly start: () => WorkerPort = () =>
    new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'sonophase-analysis' })) {}

  async compute(
    input: SolveInput, progress: (stage: string, fraction: number) => void, signal: AbortSignal,
  ): Promise<SolvedAnalysis> {
    signal.throwIfAborted()
    if (this.#disposed) throw new Error('ANALYSIS_WORKER_DISPOSED')
    if (this.#pending) throw new Error('ANALYSIS_WORKER_BUSY')
    const worker = this.#worker ??= this.start()
    const id = ++this.#jobId
    return new Promise((resolve, reject) => {
      const finish = () => {
        if (this.#pending?.id !== id) return false
        this.#pending = null
        signal.removeEventListener('abort', cancel)
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        return true
      }
      const stop = (error: unknown) => {
        if (!finish()) return
        this.#retire()
        reject(error)
      }
      const cancel = () => stop(signal.reason)
      this.#pending = { id, stop }
      signal.addEventListener('abort', cancel, { once: true })
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const { id: responseId, event: response } = event.data
        if (responseId !== id || this.#pending?.id !== id) return
        if (response.type === 'progress') {
          try { progress(response.stage, response.fraction) } catch (error) { stop(error) }
        } else if (response.type === 'result') {
          if (finish()) resolve(response.result)
        } else {
          stop(new Error(response.message))
        }
      }
      worker.onerror = () => stop(new Error('ANALYSIS_WORKER_FAILED'))
      worker.onmessageerror = () => stop(new Error('ANALYSIS_WORKER_MESSAGE_FAILED'))
      try {
        signal.throwIfAborted()
        const request: WorkerRequest = { id, input }
        worker.postMessage(request, buffers(input))
      } catch (error) {
        stop(error)
      }
    })
  }

  #retire(): void {
    const worker = this.#worker
    this.#worker = null
    worker?.terminate()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#pending?.stop(new DOMException('Analysis worker disposed.', 'AbortError'))
    this.#retire()
  }
}
