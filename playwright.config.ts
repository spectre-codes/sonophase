import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'test',
  testMatch: '**/*.browser.ts',
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: process.env.SONOPHASE_CHROMIUM
      ? { executablePath: process.env.SONOPHASE_CHROMIUM }
      : {}
  },
  webServer: {
    command: 'npm run dev -- --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173/harness/',
    reuseExistingServer: false
  }
})
