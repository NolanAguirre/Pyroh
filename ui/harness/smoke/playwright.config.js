import { defineConfig } from '@playwright/test'

const HARNESS_UI_URL = process.env.HARNESS_UI_URL || 'http://localhost:6001/harness/'

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.smoke.js',
  outputDir: './test-results.local',
  use: {
    browserName: 'chromium',
    headless: true,
    baseURL: HARNESS_UI_URL.replace(/\/*$/, '/'),
  },
})
