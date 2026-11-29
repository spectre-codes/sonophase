import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import type { exchangePromptSandbox } from '../src/ai/local'

test('opaque local prompt sandbox blocks transports before a receiving server', async ({ page }, info) => {
  const received: { method: string; path: string }[] = []
  const server = createServer((request, response) => {
    received.push({ method: request.method ?? '', path: request.url ?? '' })
    response.writeHead(200, { 'access-control-allow-origin': '*' }).end('reachable')
  })
  server.on('upgrade', request => received.push({ method: 'UPGRADE', path: request.url ?? '' }))
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('canary server address unavailable')
    const origin = 'http://127.0.0.1:' + address.port
    await page.goto('/harness/')
    await page.evaluate(origin => fetch(origin + '/control').then(response => response.text()), origin)
    const reply = await page.evaluate(async origin => {
      const url = '/src/ai/local.ts'
      const core: { exchangePromptSandbox: typeof exchangePromptSandbox } = await import(/* @vite-ignore */ url)
      // Run a transport canary through the exact production iframe builder, CSP and message handshake.
      function canaryAdapter() {
        window.addEventListener('message', async event => {
          const port = event.ports[0]
          if (!port || event.source !== parent) return
          try {
            const { evidence: receiver, frame: canary } = event.data
            if (!(canary instanceof Blob) || await canary.text() !== 'private synthetic audio-image canary') throw new Error('fixture missing')
            const attempts: string[] = []
            const attempt = (name: string, action: () => unknown) => {
              try { action() } catch { /* blocked synchronously */ }
              attempts.push(name)
            }
            attempt('fetch', () => fetch(receiver + '/fetch', { method: 'POST', body: canary }).catch(() => {}))
            attempt('empty-fetch', () => fetch(receiver + '/empty').catch(() => {}))
            attempt('xhr', () => { const xhr = new XMLHttpRequest(); xhr.open('POST', receiver + '/xhr'); xhr.send(canary) })
            attempt('beacon', () => navigator.sendBeacon(receiver + '/beacon', canary))
            attempt('websocket', () => new WebSocket(receiver.replace('http', 'ws') + '/socket'))
            attempt('worker', () => new Worker(receiver + '/worker.js'))
            attempt('service-worker', () => navigator.serviceWorker.register(receiver + '/sw.js').catch(() => {}))
            attempt('image', () => { new Image().src = receiver + '/image' })
            attempt('form', () => {
              const form = document.createElement('form')
              form.action = receiver + '/form'
              document.documentElement.append(form)
              form.submit()
            })
            setTimeout(() => port.postMessage({ source: 'canary-test', response: attempts }), 100)
          } catch (error) {
            port.postMessage({ source: 'canary-test', response: error instanceof Error ? error.message : 'canary failed' })
          }
        }, { once: true })
      }
      return core.exchangePromptSandbox(canaryAdapter, {
        evidence: origin, frame: new Blob(['private synthetic audio-image canary'], { type: 'image/png' })
      })
    }, origin)
    expect(reply?.source).toBe('canary-test')
    expect(reply?.response).toEqual(['fetch', 'empty-fetch', 'xhr', 'beacon', 'websocket', 'worker', 'service-worker', 'image', 'form'])
    const state = { receiverPaths: received, attemptedTransports: reply?.response, mockOnly: true }
    await info.attach('transport-audit', { body: JSON.stringify(state), contentType: 'application/json' })
    expect(received).toEqual([{ method: 'GET', path: '/control' }])
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()) })
  }
})
