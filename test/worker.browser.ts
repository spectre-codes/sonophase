import { expect, test } from '@playwright/test'
import type * as Engine from '../src'

test('reuses successful analysis workers and releases cancelled sessions in a real browser', async ({ page }) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const NativeWorker = globalThis.Worker
    const counts = { created: 0, terminated: 0 }
    class TrackedWorker extends NativeWorker {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, options)
        counts.created++
      }
      override terminate() {
        counts.terminated++
        super.terminate()
      }
    }
    globalThis.Worker = TrackedWorker
    const path = '/src/index.ts'
    const { SonophaseEngine }: typeof Engine = await import(/* @vite-ignore */ path)
    const engine = new SonophaseEngine()
    const fixture = await (await fetch('/test/fixtures/engine/before.webm')).blob()
    const settings: Engine.AnalysisSettings = {
      window: { startIndex: 0, endIndex: 119 },
      regions: [{ id: 'probe', role: 'probe', rect: { x: .15, y: .12, width: .5, height: .28 } }]
    }
    try {
      await engine.load('before', fixture)
      const first = await engine.analyze('before', settings)
      const second = await engine.analyze('before', settings)
      const afterWarmWork = { ...counts }
      const unsubscribe = engine.subscribe(event => {
        if (event.type === 'progress' && event.stage === 'tracking') engine.cancelActiveJob()
      })
      let aborted = false
      try { await engine.analyze('before', settings) }
      catch (error) { aborted = error instanceof DOMException && error.name === 'AbortError' }
      finally { unsubscribe() }
      const afterCancellation = { ...counts }
      const afterRestart = await engine.analyze('before', settings)
      engine.dispose()
      return { afterWarmWork, afterCancellation, afterDispose: counts, aborted,
        revisions: [first.revision, second.revision, afterRestart.revision],
        measured: afterRestart.metrics[0]?.value }
    } finally {
      engine.dispose()
      globalThis.Worker = NativeWorker
    }
  })
  expect(result.afterWarmWork).toEqual({ created: 1, terminated: 0 })
  expect(result.afterCancellation).toEqual({ created: 1, terminated: 1 })
  expect(result.afterDispose).toEqual({ created: 2, terminated: 2 })
  expect(result.aborted).toBe(true)
  expect(result.revisions).toEqual([1, 2, 4])
  expect(result.measured).toBeCloseTo(8.27, 1)
})
