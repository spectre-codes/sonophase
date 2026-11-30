import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from '@playwright/test'

const outputDirectory = process.env.SONOPHASE_VISUAL_DIR ?? '/tmp/sonophase-visual-review'
const views = [
  { name: 'Media Import', file: '01-media-import' },
  { name: 'Precision Inspection', file: '02-precision-inspection' },
  { name: 'Motion Reveal', file: '03-motion-reveal' },
  { name: 'Scientific Analysis', file: '04-scientific-analysis' },
  { name: 'Acoustic Intelligence', file: '05-acoustic-intelligence' },
  { name: 'Comparison', file: '06-comparison' },
  { name: 'AI Intelligence & Evidence', file: '07-ai-evidence' }
]

test('workstation navigation and layouts render at the review sizes', async ({ page }, info) => {
  test.setTimeout(180_000)
  await mkdir(outputDirectory, { recursive: true })
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/')
  const sample = page.getByRole('button', { name: 'Load sample session' })
  await expect(sample).toBeVisible()
  await sample.click()
  await expect(page.getByText(/Simulated demonstration loaded/)).toBeVisible({ timeout: 90_000 })
  await expect(page.locator('.monitor-stage[data-frame]:not([data-frame=""])').first()).toBeVisible({ timeout: 30_000 })

  const waitForFilmstrip = (label: string) => expect.poll(() => page.locator('.film-frame').evaluateAll(images =>
    images.length > 0 && images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)
  ), { timeout: 30_000, message: label + ' timeline thumbnails' }).toBe(true)
  await waitForFilmstrip('Shell')
  await expect(page.getByText('640 × 360', { exact: true }).first()).toBeVisible()

  const measurements = []
  const viewportSizes = [
    { width: 1600, height: 900 }, { width: 1280, height: 720 },
    { width: 1440, height: 900 }, { width: 1920, height: 1080 }
  ]
  await page.screenshot({ path: path.join(outputDirectory, '00-shell-1600x900.png') })
  for (const size of viewportSizes) {
    await page.setViewportSize(size)
    for (const view of views) {
      await page.getByRole('button', { name: view.name, exact: true }).click()
      if (view.name === 'Scientific Analysis') {
        const reference = page.getByRole('button', { name: 'Reference frame', exact: true })
        if (await reference.isVisible()) {
          await reference.click()
          await expect(page.locator('.sn-science-field:not([hidden])')).toBeVisible()
        }
      }
      if (view.name === 'Motion Reveal') {
        await expect(page.locator('.monitor[data-kind="amplified"] .monitor-stage[data-frame]:not([data-frame=""])')).toBeVisible()
      }
      if (view.name === 'Comparison') {
        const ruler = page.locator('.time-ruler')
        await ruler.click({ position: { x: (await ruler.boundingBox())!.width * .37, y: 8 } })
        await expect(page.locator('.monitor[data-kind="difference"] .monitor-stage[data-frame]:not([data-frame=""]):not([data-frame="0"])')).toBeVisible()
      }
      await waitForFilmstrip(view.name)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const bounds = await page.evaluate(() => ({
        bodyWidth: document.documentElement.scrollWidth,
        bodyHeight: document.documentElement.scrollHeight,
        regions: Object.fromEntries(['.sidebar', '.central', '.inspector', '.dock'].map(selector => {
          const rectangle = document.querySelector(selector)!.getBoundingClientRect()
          return [selector.slice(1), {
            x: Math.round(rectangle.x), y: Math.round(rectangle.y),
            width: Math.round(rectangle.width), height: Math.round(rectangle.height)
          }]
        })),
        tracksFit: [...document.querySelectorAll('.track-row, .track-label')].every(row => {
          const track = row.closest('.track-surface')?.getBoundingClientRect()
          const bounds = row.getBoundingClientRect()
          return Boolean(track && bounds.height > 0 && bounds.top >= track.top - 1 && bounds.bottom <= track.bottom + 1)
        })
      }))
      measurements.push({ ...size, view: view.name, ...bounds })
      expect(bounds.bodyWidth, `${view.name} at ${size.width}×${size.height}`).toBeLessThanOrEqual(size.width)
      expect(bounds.bodyHeight, `${view.name} at ${size.width}×${size.height}`).toBeLessThanOrEqual(size.height)
      expect(bounds.tracksFit, `${view.name} timeline rows at ${size.width}×${size.height}`).toBe(true)
      await page.screenshot({ path: path.join(outputDirectory, `${view.file}-${size.width}x${size.height}.png`) })
    }
  }
  const layout = JSON.stringify(measurements, null, 2)
  await writeFile(path.join(outputDirectory, 'layout-checks.json'), layout + '\n')
  await info.attach('layout-sizes', { body: layout, contentType: 'application/json' })
})

test('workstation controls inspect and export a loaded recording', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Load calibration fixtures', exact: true }).click()
  await expect(page.getByText(/Synthetic calibration loaded/)).toBeVisible({ timeout: 90_000 })
  await page.getByRole('button', { name: 'Precision Inspection', exact: true }).click()
  const stage = page.locator('.monitor-stage').first()
  const originalIndex = Number(await stage.getAttribute('data-frame'))
  await page.getByRole('button', { name: 'Next frame', exact: true }).click()
  await expect(stage).toHaveAttribute('data-frame', String(originalIndex + 1))
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => Number(await stage.getAttribute('data-frame'))).toBeGreaterThan(originalIndex + 1)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.getByRole('button', { name: 'Draw probe', exact: true }).click()
  const bounds = await stage.boundingBox()
  expect(bounds).not.toBeNull()
  if (!bounds) return
  await page.mouse.move(bounds.x + bounds.width * 0.42, bounds.y + bounds.height * 0.45)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * 0.55, bounds.y + bounds.height * 0.55, { steps: 4 })
  await page.mouse.up()
  await expect(page.getByRole('combobox', { name: 'Selected region' })).toHaveValue('C')

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export evidence', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('sonophase-evidence.json')
  const exported = JSON.parse((await (await download.createReadStream()).toArray()).map(chunk => chunk.toString()).join(''))
  expect(exported.analyses.length).toBe(2)

  await page.getByRole('button', { name: 'Motion Reveal', exact: true }).click()
  await page.getByRole('button', { name: 'Export clip and timing sidecar' }).click()
  const formats = page.getByRole('combobox', { name: 'Export format' })
  await expect(formats).toBeVisible()
  const preserve = formats.locator('option', { hasText: 'preserve audio' }).first()
  if (await preserve.count()) await formats.selectOption(await preserve.getAttribute('value') ?? '0')
  await page.getByRole('button', { name: 'Encode clip', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Encoded clip' })).toBeVisible({ timeout: 35_000 })
  const sidecarPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download sidecar', exact: true }).click()
  const sidecar = await sidecarPromise
  expect(sidecar.suggestedFilename()).toBe('sonophase-before.sidecar.json')
  const timing = JSON.parse((await (await sidecar.createReadStream()).toArray()).map(chunk => chunk.toString()).join(''))
  expect(timing.timestampsUs).toHaveLength(120)
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  await page.getByRole('button', { name: 'Comparison', exact: true }).click()
  const offset = page.getByRole('spinbutton', { name: 'After offset in milliseconds' })
  await offset.fill('50')
  await offset.blur()
  await expect(page.getByText('Source alignment  50 ms')).toBeVisible()
  const beforeStage = page.locator('.monitor[data-kind="source"][data-slot="before"] .monitor-stage')
  const afterStage = page.locator('.monitor[data-kind="source"][data-slot="after"] .monitor-stage')
  await expect.poll(async () => Number(await afterStage.getAttribute('data-frame')) -
    Number(await beforeStage.getAttribute('data-frame'))).toBeGreaterThan(0)

  await page.getByLabel('Local recording files').setInputFiles(path.resolve('test/fixtures/engine/before.webm'))
  await expect(page.getByText('before.webm').first()).toBeVisible({ timeout: 30_000 })
})
