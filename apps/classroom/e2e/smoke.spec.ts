import { expect, test } from '@playwright/test'
import { brand } from '../src/brand.ts'

/* Каркас відкривається на комп'ютері й телефоні: назва продукту, мова, без горизонтального скролу */
test('сторінка відкривається з назвою продукту', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle(brand.productName)
  await expect(page.locator('html')).toHaveAttribute('lang', 'uk')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})

test('будь-яка адреса віддає застосунок (SPA)', async ({ page }) => {
  const response = await page.goto('/room/any')
  expect(response?.status()).toBe(200)
  await expect(page).toHaveTitle(brand.productName)
})
