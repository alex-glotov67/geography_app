import { defineConfig, devices } from '@playwright/test'

/**
 * e2e «Відкритого класу»: комп'ютер 1440 і телефон 390×844 (Pixel 7 з дотиком, екран як у брифі #32).
 * PLAYWRIGHT_BASE_URL — прогін проти preview-URL (qa-manual, demo); інакше — локальна збірка.
 * PW_VIDEO=on — відео кожного тесту (демо-прохід, docs/process.md).
 */
const external = process.env.PLAYWRIGHT_BASE_URL
const local = 'http://127.0.0.1:4174'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: external ?? local,
    locale: 'uk-UA',
    trace: 'on-first-retry',
    video: process.env.PW_VIDEO === 'on' ? 'on' : 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: external
    ? undefined
    : { command: 'npx vite build && npx vite preview', url: local, reuseExistingServer: !process.env.CI, timeout: 60_000 },
})
