import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { join } from 'node:path'

const [label, reportPath, tree = '.'] = process.argv.slice(2)
if (!['baseline', 'current', 'warm-worker', 'release-latency', 'bounded-worker'].includes(label) || !reportPath) {
  throw new Error('Usage: node scripts/extract-advanced-memory-evidence.mjs LABEL PLAYWRIGHT_JSON [SOURCE_TREE]')
}
const report = JSON.parse(readFileSync(reportPath, 'utf8'))
const attachments = new Map()
function visit(suite) {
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
  for (const child of suite.suites ?? []) visit(child)
}
for (const suite of report.suites) visit(suite)
const benchmark = attachments.get('production-benchmark')
if (!benchmark?.memory?.pssSampleCount) throw new Error('A passing benchmark with browser-process PSS is required')
const sourcePaths = [
  'test/benchmark.browser.ts', 'test/lifecycle.browser.ts', 'src/engine/index.ts', 'src/engine/analyze.ts',
  'src/media/index.ts', 'src/media/video.ts', 'src/export/video/index.ts', 'src/dsp/spectral/index.ts',
  'src/dsp/statistics/index.ts', 'src/dsp/tracking/index.ts', 'src/dsp/field/index.ts', 'src/render/warp.ts',
  'src/workers/transport.ts', 'src/workers/analysis.worker.ts', 'package-lock.json'
]
const fixturePaths = ['test/fixtures/engine/baseline.webm', 'test/fixtures/engine/detail.webm',
  'test/fixtures/engine/after.webm', 'test/fixtures/media/long-vfr-1080p.webm']
const digests = files => Object.fromEntries(files.map(path =>
  [path, createHash('sha256').update(readFileSync(join(tree, path))).digest('hex')]))
const host = { osRelease: release(), cores: cpus().length, cpu: cpus()[0]?.model, memoryBytes: totalmem() }
const context = { baselineCheckpoint: '02f3e41', workload: label, host,
  sourceHashes: digests(sourcePaths), fixtureHashes: digests(fixturePaths) }
function output(name, data) {
  writeFileSync('evidence/advanced-memory-' + name + '.json', JSON.stringify({ ...context, ...data }, null, 2) + '\n')
}
output(label, { ...benchmark,
  incrementalPssMiB: (benchmark.memory.peakPssKiB - benchmark.memory.baselinePssKiB) / 1024 })
const long = attachments.get('hardening-media-long-vfr')
if (long) output(label + '-long-vfr', long)
const encoder = attachments.get('mp4-export-capability')
if (encoder) output(label + '-encoder-probe', encoder)
