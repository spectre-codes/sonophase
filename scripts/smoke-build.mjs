import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, sep, extname } from 'node:path'

const root = resolve('dist')
const types = { '.html': 'text/html', '.js': 'text/javascript' }
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  const path = resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''))
  if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return }
  try { response.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(await readFile(path)) }
  catch { response.end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.SONOPHASE_CHROMIUM })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port + '/harness/')
  const result = await page.evaluate(async () => {
    const { SonophaseEngine, PRODUCT_CONTRACT } = await import('/engine.js')
    const engine = new SonophaseEngine()
    try {
      const canvas = new OffscreenCanvas(8, 8)
      canvas.getContext('2d').fillRect(0, 0, 8, 8)
      const source = await canvas.convertToBlob()
      const metadata = await engine.load('before', source)
      const frame = await engine.frame('before', 0)
      const analysis = await engine.analyze('before', { window: { startIndex: 0, endIndex: 0 }, regions: [] })
      return { contract: PRODUCT_CONTRACT, kind: metadata.kind, rgbaBytes: frame.rgba.length, status: analysis.status }
    } finally { engine.dispose() }
  })
  if (JSON.stringify(result) !== JSON.stringify({
    contract: 'sonophase.product.v1', kind: 'image', rgbaBytes: 256, status: 'STATIC_ONLY'
  })) throw new Error('Built engine produced an unexpected result')
  await writeFile(process.argv[2] ?? 'evidence/build-smoke.json', JSON.stringify(result, null, 2) + '\n')
  console.log(result)
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
