import { describe, expect, it, vi } from 'vitest'
import { solveAnalysis, type SolveInput } from '../src/engine/analyze'
import { AnalysisWorker } from '../src/workers/transport'
import type { WorkerEvent, WorkerRequest, WorkerResponse } from '../src/workers/transfer'

function sample(revision: number): SolveInput {
  const size = { width: 2, height: 2 }
  return {
    media: { id: 'fixture', kind: 'image', audio: { state: 'absent' }, sourceSize: size },
    revision, timing: 'static', settings: { window: { startIndex: 0, endIndex: 0 }, regions: [] },
    batch: { ...size, timestampsUs: Float64Array.of(123), lumaPixels: Uint8Array.of(1, 2, 3, 4) },
    audio: null, audioError: null
  }
}

class MockPort {
  onmessage: Worker['onmessage'] = null
  onerror: Worker['onerror'] = null
  onmessageerror: Worker['onmessageerror'] = null
  readonly terminate = vi.fn()
  request?: WorkerRequest
  postMessage(request: WorkerRequest, transfer: Transferable[] = []) {
    this.request = structuredClone(request, { transfer })
  }

  emit(event: WorkerEvent, id = this.request!.id) {
    const message = new MessageEvent<WorkerResponse>('message', { data: { id, event } })
    this.onmessage?.call({} as Worker, message)
  }
}

describe('owned analysis worker', () => {
  it('transfers data once, reuses a warm worker and suppresses stale messages', async () => {
    const port = new MockPort()
    const start = vi.fn(() => port)
    const runner = new AnalysisWorker(start)
    const progress = vi.fn()
    const signal = new AbortController().signal

    const first = sample(1)
    let work = runner.compute(first, progress, signal)
    expect(first.batch.lumaPixels.byteLength).toBe(0)
    expect(first.batch.timestampsUs.byteLength).toBe(0)
    expect(port.request!.input.batch.lumaPixels).toEqual(Uint8Array.of(1, 2, 3, 4))
    port.emit({ type: 'progress', stage: 'solving', fraction: 0.5 })
    expect(progress).toHaveBeenCalledWith('solving', 0.5)
    const firstResult = solveAnalysis(port.request!.input)
    const firstId = port.request!.id
    port.emit({ type: 'result', result: firstResult })
    await expect(work).resolves.toMatchObject({ summary: { revision: 1 } })

    work = runner.compute(sample(2), progress, signal)
    port.emit({ type: 'progress', stage: 'obsolete', fraction: 0.8 }, firstId)
    port.emit({ type: 'result', result: firstResult }, firstId)
    port.emit({ type: 'result', result: solveAnalysis(port.request!.input) })
    await expect(work).resolves.toMatchObject({ summary: { revision: 2 } })
    expect(progress).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(1)
    expect(port.terminate).not.toHaveBeenCalled()
    runner.dispose()
    runner.dispose()
    expect(port.terminate).toHaveBeenCalledTimes(1)
    await expect(runner.compute(sample(3), progress, signal)).rejects.toThrow('ANALYSIS_WORKER_DISPOSED')
  })

  it('retires a cancelled worker, rejects concurrent work and restarts after failure', async () => {
    const workers: MockPort[] = []
    const start = vi.fn(() => { const port = new MockPort(); workers.push(port); return port })
    const runner = new AnalysisWorker(start)
    const progress = vi.fn()
    const cancelled = new AbortController()
    const active = runner.compute(sample(1), progress, cancelled.signal)
    const rejected = expect(active).rejects.toMatchObject({ name: 'AbortError' })
    await expect(runner.compute(sample(2), progress, new AbortController().signal)).rejects.toThrow('ANALYSIS_WORKER_BUSY')
    cancelled.abort()
    await rejected
    expect(workers[0].terminate).toHaveBeenCalledOnce()
    expect(workers[0].onmessage).toBeNull()

    const second = runner.compute(sample(2), progress, new AbortController().signal)
    workers[1].emit({ type: 'error', message: 'controlled failure' })
    await expect(second).rejects.toThrow('controlled failure')
    expect(workers[1].terminate).toHaveBeenCalledOnce()

    const third = runner.compute(sample(3), progress, new AbortController().signal)
    workers[2].emit({ type: 'result', result: solveAnalysis(workers[2].request!.input) })
    await expect(third).resolves.toMatchObject({ summary: { revision: 3 } })
    expect(start).toHaveBeenCalledTimes(3)
    runner.dispose()
  })
})
