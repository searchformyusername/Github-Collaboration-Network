import { chromium } from '@playwright/test'
import { preview } from 'vite'
import { mkdir } from 'node:fs/promises'
const server = await preview({ preview: { host: '127.0.0.1', port: 4199, strictPort: true } })
try {
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
  try {
    await mkdir('docs', { recursive: true })
    const page = await browser.newPage({
      viewport: { width: 1440, height: 950 },
      reducedMotion: 'reduce',
    })
    await page.goto('http://127.0.0.1:4199/', { waitUntil: 'networkidle' })
    await page.locator('.vertex').first().waitFor()
    await page.evaluate(() => document.fonts.ready)
    if ((await page.locator('.vertex image').count()) === 0)
      throw new Error('Avatar service unavailable')
    await page.screenshot({ path: 'test-results/network.png', fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'docs/mobile.png' })
    await page.setViewportSize({ width: 1320, height: 860 })
    await page.getByLabel('Dark mode').click()
    await page.getByRole('button', { name: 'Circles', exact: true }).click()
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'docs/circles.png', fullPage: true })
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
