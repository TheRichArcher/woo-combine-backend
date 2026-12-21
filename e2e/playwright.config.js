import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './proof',
  timeout: 180000,
  expect: { timeout: 20000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: '../.harness/playwright-results.json' }]],
  outputDir: './test-results',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    headless: true,
    viewport: { width: 1280, height: 800 },
    screenshot: 'off',
    trace: 'off',
  },
});
