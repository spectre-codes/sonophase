import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { cpus, homedir, release, totalmem } from 'node:os'
import { resolve } from 'node:path'

const advanced = process.argv.includes('--advanced')
const hardening = process.argv.includes('--hardening')
const prefix = advanced ? 'advanced-' : hardening ? 'hardening-' : ''
const output = name => 'evidence/' + prefix + name
for (const file of [output('unit.json'), output('browser.json')]) {
  if (!existsSync(file)) continue
  const base = resolve('.')
  const report = JSON.parse(readFileSync(file, 'utf8'), (_, value) =>
    typeof value === 'string' ? value.replaceAll(base + '/', './').replaceAll(base, '.').replaceAll(homedir() + '/', '~/') : value)
  writeFileSync(file, JSON.stringify(report, null, 2) + '\n')

  if (file.includes('browser')) {
    function visit(suite) {
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests ?? []) {
          for (const result of test.results ?? []) for (const attachment of result.attachments ?? []) {
            if (attachment.name === 'processed-video' && attachment.body && attachment.contentType === 'video/webm') {
              writeFileSync(output('sonophase-amplified.webm'), Buffer.from(attachment.body, 'base64'))
              continue
            }
            if (!attachment.body || attachment.contentType !== 'application/json') continue
            const names = {
              'production-benchmark': 'production-benchmark',
              'workflow': 'browser-workflow',
              'transport-audit': 'browser-transport-audit',
              'hardening-media-long-vfr': 'browser-lifecycle',
              'history-integrity': 'browser-history-integrity',
              'integration-api': 'browser-integration-api',
              'evidence-export': 'sample-evidence',
              'mp4-export-capability': 'browser-export-avc',
              'decoded-metadata': 'browser-decoded-' + spec.title.split(' ').at(-1).replaceAll('.', '-')
            }
            const name = names[attachment.name]
            if (!name) continue
            const data = JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'))
            if (attachment.name === 'production-benchmark') {
              data.host = { osRelease: release(), cores: cpus().length, cpu: cpus()[0]?.model, memoryBytes: totalmem() }
            }
            writeFileSync(output(name + '.json'), JSON.stringify(data, null, 2) + '\n')
          }
        }
      }
      for (const child of suite.suites ?? []) visit(child)
    }
    for (const suite of report.suites ?? []) visit(suite)
  }
}
const paths = ['package-lock.json', 'src/contracts.v3.ts', 'src/contracts.product.ts']
if (advanced || hardening) {
  const walk = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = directory + '/' + entry.name
    return entry.isDirectory() ? walk(path) : [path]
  })
  const sourceFiles = ['src', 'scripts'].flatMap(walk).filter(path => !paths.includes(path))
  paths.push(...sourceFiles.sort(), 'package.json')
}
const hashes = paths.map(path => ({
  path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex')
}))
writeFileSync(output(advanced || hardening ? 'source-hashes.json' : 'contract-hashes.json'), JSON.stringify(hashes, null, 2) + '\n')
