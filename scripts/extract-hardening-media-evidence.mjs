import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { join } from 'node:path'

const [mode, reportPath, tree = '.'] = process.argv.slice(2)
if (!['baseline', 'current'].includes(mode) || !reportPath) {
  throw new Error('Usage: node scripts/extract-hardening-media-evidence.mjs baseline|current PLAYWRIGHT_JSON [SOURCE_TREE]')
}
const report = JSON.parse(readFileSync(reportPath, 'utf8'))
const attachments = new Map()
function collect(suite) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      for (const run of test.results ?? []) {
        if (run.status !== 'passed') continue
        for (const attachment of run.attachments ?? []) {
          if (attachment.body && attachment.contentType === 'application/json') {
            attachments.set(attachment.name, JSON.parse(Buffer.from(attachment.body, 'base64').toString()))
          }
        }
      }
    }
  }
  for (const child of suite.suites ?? []) collect(child)
}
for (const suite of report.suites) collect(suite)
const benchmark = attachments.get('production-benchmark')
if (!benchmark) throw new Error('No passing benchmark attachment')
const hashInputs = [
  'test/benchmark.browser.ts', 'src/engine/index.ts', 'src/engine/analyze.ts', 'src/media/index.ts', 'src/media/video.ts',
  'src/export/video/index.ts', 'src/dsp/spectral/index.ts', 'src/dsp/tracking/index.ts',
  'src/dsp/field/index.ts', 'src/render/warp.ts', 'src/workers/transport.ts', 'package-lock.json'
]
const sourceHashes = Object.fromEntries(hashInputs.map(path =>
  [path, createHash('sha256').update(readFileSync(join(tree, path))).digest('hex')]))
const host = { osRelease: release(), cores: cpus().length, cpu: cpus()[0]?.model, memoryBytes: totalmem() }
const output = (name, data) => writeFileSync('evidence/hardening-media-' + name + '.json', JSON.stringify(data, null, 2) + '\n')
output(mode, { checkpoint: mode === 'baseline' ? '422b578' : 'hardening', host, ...benchmark, sourceHashes })
if (mode === 'current') {
  for (const [attachment, file] of [['hardening-media-long-vfr', 'long-vfr'], ['mp4-export-capability', 'encoder-probe']]) {
    if (attachments.has(attachment)) output(file, { ...attachments.get(attachment), host, sourceHashes })
  }
}
