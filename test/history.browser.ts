import { expect, test } from '@playwright/test'
import type { IndexedDbHistory as HistoryClass } from '../src/history'
import type { SonophaseEngine as EngineClass } from '../src/engine'

test('IndexedDB listing and saves isolate malformed persisted evidence', async ({ page }, info) => {
  await page.goto('/harness/')
  const result = await page.evaluate(async () => {
    const base = '/src'
    const { SonophaseEngine }: { SonophaseEngine: typeof EngineClass } = await import(/* @vite-ignore */ base + '/engine/index.ts')
    const { IndexedDbHistory }: { IndexedDbHistory: typeof HistoryClass } = await import(/* @vite-ignore */ base + '/history/index.ts')
    const engine = new SonophaseEngine()
    try {
      const fixture = await (await fetch('/test/fixtures/engine/before.webm')).blob()
      await engine.load('before', fixture)
      const summary = await engine.analyze('before', { window: { startIndex: 0, endIndex: 119 },
        regions: [{ id: 'north', role: 'probe', rect: { x: 0.15, y: 0.12, width: 0.5, height: 0.28 } }] })
      const history = new IndexedDbHistory()
      const saved = await history.save(summary)
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('sonophase-private-history', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => resolve(request.result)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = database.transaction('analyses', 'readwrite')
          const store = tx.objectStore('analyses')
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
          store.put({ id: crypto.randomUUID(), savedAt: null, analysis: summary })
          store.put({ id: crypto.randomUUID(), savedAt: saved.savedAt, analysis: { ...summary, timing: 'bogus' },
            schema: 'sonophase.history.v2' })
          store.put({ id: crypto.randomUUID(), savedAt: saved.savedAt, analysis: summary,
            schema: 'sonophase.history.unknown' })
          store.put({ id: crypto.randomUUID(), savedAt: saved.savedAt, analysis: { ...summary, limitations: ['x'.repeat(200_000)] },
            schema: 'sonophase.history.v2' })
        })
      } finally { database.close() }
      const first = await history.list()
      const second = await history.save(summary)
      const afterSave = await history.list()
      return { invalidSkipped: first.length === 1 && first[0].id === saved.id, validWriteSucceeded: afterSave.length === 2 &&
        afterSave.some(item => item.id === saved.id) && afterSave.some(item => item.id === second.id),
        analyticalVersion: summary.version }
    } finally { engine.dispose() }
  })
  expect(result).toEqual({ invalidSkipped: true, validWriteSucceeded: true, analyticalVersion: '0.3.0' })
  await info.attach('history-integrity', { body: JSON.stringify(result), contentType: 'application/json' })
})
