import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { Report } from '../lib/graph.ts'
const saved: Report = JSON.parse(
  readFileSync(new URL('../public/example.json', import.meta.url), 'utf8'),
)
const first = saved.people[0].login

test.beforeEach(async ({ page }) => {
  await page.route('https://avatars.githubusercontent.com/**', (route) => route.abort())
  await page.route('**/api/network?**', (route) =>
    route.fulfill({ status: 500, json: { error: 'Test network unavailable.' } }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: saved.profile.name })).toBeVisible()
})
test('map, zoom, movement, filters, list and accessible drill-down', async ({ page }) => {
  const vertices = page.locator('.vertex')
  await expect(vertices).toHaveCount(saved.people.length + 1)
  const graph = page.locator('.canvas svg > g').first()
  const original = await graph.getAttribute('transform')
  await page.getByLabel('Zoom in').click()
  await expect(graph).not.toHaveAttribute('transform', original!)
  await page.getByLabel('Reset map').click()
  await expect(graph).toHaveAttribute('transform', original!)
  const member = page.getByRole('button', { name: 'View @' + first, exact: true })
  const pos = (await member.boundingBox())!
  const x = pos.x + pos.width / 2,
    y = pos.y + 15
  const before = await member.getAttribute('transform')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 34, y + 30, { steps: 6 })
  await page.mouse.up()
  await expect(member).not.toHaveAttribute('transform', before!)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await member.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByText('@' + first, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Mutuals/ }).click()
  await expect(vertices).toHaveCount(saved.people.filter((p) => p.kind === 'mutual').length + 1)
  await page.getByLabel('List view').click()
  await expect(page.locator('.peopleList button')).toHaveCount(
    saved.people.filter((p) => p.kind === 'mutual').length,
  )
  await page.getByRole('button', { name: /Mutuals/ }).click()
  await expect(page.locator('.peopleList button')).toHaveCount(saved.people.length)
  await page.getByLabel('Map view').click()
  await page.getByLabel('Expand network').click()
  await expect(page.getByRole('dialog').locator('.vertex')).toHaveCount(saved.people.length + 1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
test('expanded map distinguishes organizations and reveals errors from a new search', async ({
  page,
}) => {
  const company = saved.people.find((p) => p.organization)
  const person = saved.people.find((p) => !p.organization)!
  await page.getByLabel('Expand network').click()
  const details = page.getByRole('dialog', { name: 'Account details' })
  if (company) {
    await page.getByRole('button', { name: 'View @' + company.login, exact: true }).press('Enter')
    await expect(details).toContainText('Organization')
    await expect(details.getByText('Explore this account')).toHaveCount(0)
    await page.keyboard.press('Escape')
  }
  await page.getByRole('button', { name: 'View @' + person.login, exact: true }).press('Enter')
  await details.getByText('Explore this account').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Test network unavailable')
  await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden')
})
test('insight evidence and repository links', async ({ page }) => {
  await page.getByRole('button', { name: 'Circles', exact: true }).click()
  await page.locator('.group').first().click()
  await expect(page.getByRole('dialog').locator('.members button')).toHaveCount(saved.circles[0].length)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Similar', exact: true }).click()
  await page.locator('.group').first().click()
  await expect(page.getByRole('dialog').locator('.projectLink').first()).toHaveAttribute(
    'href',
    'https://github.com/' + saved.matches[0].shared[0],
  )
  await page.keyboard.press('Escape')
  await expect(page.locator('.project').first()).toHaveAttribute(
    'href',
    'https://github.com/' + saved.projects[0].name,
  )
  await page.locator('.toggleMore').click()
  await expect(page.locator('.project')).toHaveCount(saved.projects.length)
  await page.getByRole('button', { name: 'Introductions' }).click()
  await page.locator('.evidence').first().click()
  await expect(page.getByRole('dialog').locator('.members button')).toHaveCount(
    saved.introductions[0].shared.length,
  )
  await page.keyboard.press('Escape')
  await page.locator('.intro button').first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
})
test('new search, errors, history, share and dark mode', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const name = page.getByLabel('GitHub username')
  await name.fill('bad input')
  await name.press('Enter')
  await expect(page.getByRole('alert')).toContainText('letters, numbers and single hyphens')
  await name.fill('missing')
  await name.press('Enter')
  await expect(page.getByRole('alert')).toContainText('network unavailable')
  await expect(page.getByRole('heading', { name: saved.profile.name })).toBeVisible()
  await page.route('**/api/network?user=demo', (r) =>
    r.fulfill({
      json: { ...saved, captured: '2025-01-01', profile: { ...saved.profile, name: 'Demo' } },
    }),
  )
  await name.fill(' @Demo ')
  await name.press('Enter')
  await expect(page).toHaveURL(/user=demo/)
  await expect(page.getByRole('heading', { name: 'Demo' })).toBeVisible()
  await page.getByLabel('Share this network').click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url())
  await page.goBack()
  await expect(page.getByRole('heading', { name: saved.profile.name })).toBeVisible()
  await page.getByLabel('Dark mode').click()
  await page.reload()
  await expect(page.getByLabel('Light mode')).toBeVisible()
  await page.getByRole('button', { name: 'How it works' }).click()
  await expect(page.getByRole('dialog')).toContainText('Circles')
})
test('cancel an in-flight request and handle an empty profile', async ({ page }) => {
  await page.route('**/api/network?user=slow', async (r) => {
    await new Promise((res) => setTimeout(res, 650))
    await r.fulfill({ status: 503, json: { error: 'too late' } })
  })
  const input = page.getByLabel('GitHub username')
  await input.fill('slow')
  await input.press('Enter')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.route('**/api/network?user=empty', async (r) =>
    r.fulfill({
      json: {
        ...saved,
        profile: { ...saved.profile, name: 'Empty' },
        captured: '2026-01-01',
        people: [],
        links: [],
        circles: [],
        introductions: [],
        matches: [],
        projects: [],
      },
    }),
  )
  await input.fill('empty')
  await input.press('Enter')
  await expect(page.getByRole('status')).toContainText('no public connections')
  await expect(page.locator('.vertex')).toHaveCount(1)
  await expect(page.getByText('too late')).toHaveCount(0)
})
test('no horizontal overflow on narrow screens and tablet', async ({ page }) => {
  for (const width of [320, 390, 720, 820, 1024, 1366]) {
    await page.setViewportSize({ width, height: 800 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('List view').click()
  await page.locator('.peopleList button').first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('500 connections have portraits on desktop, compact dots reveal portraits on zoom', async ({
  page,
}) => {
  const people = Array.from({ length: 500 }, (_, i) => ({
    login: 'person' + i,
    id: i + 5000,
    inbound: 0,
    outbound: 1,
    kind: 'follower',
  }))
  const fixture = {
    ...saved,
    people,
    profile: { ...saved.profile, name: 'Large', followers: 501, following: 0 },
    links: people.map((p) => [p.login, saved.profile.login]),
    coverage: { ...saved.coverage, limited: true, incompleteFollows: 0, outgoing: 500, stars: 501 },
    projects: [],
    introductions: [],
    matches: [],
    circles: [],
  }
  await page.route('https://avatars.githubusercontent.com/**', (r) =>
    r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="gray"/></svg>',
    }),
  )
  await page.route('**/api/network?user=large', (r) => r.fulfill({ json: fixture }))
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.goto('/?user=large')
  await expect(page.getByRole('status')).toContainText('500 unique connections')
  const photos = page.locator('.vertex image')
  await expect(photos).toHaveCount(501)
  await page.setViewportSize({ width: 390, height: 840 })
  await expect.poll(() => photos.count()).toBeLessThan(501)
  await expect(page.locator('.vertex')).toHaveCount(501)
  for (let i = 0; i < 3; i++) await page.getByLabel('Zoom in').click()
  await expect(photos).toHaveCount(501)
  await page.getByLabel('List view').click()
  await expect(page.locator('.peopleList button')).toHaveCount(500)
  await page.locator('.peopleList button').last().click()
  await expect(page.getByRole('dialog')).toContainText('person499')
})

test('shared example links use the saved report and survive a throttled refresh', async ({ page }) => {
  let requests = 0
  await page.route('**/api/network?**', (r) => {
    requests++
    return r.fulfill({ status: 429, json: { error: 'Rate limit' } })
  })
  await page.goto('/?user=' + saved.profile.login.toUpperCase())
  await expect(page.locator('.example')).toHaveText('Example')
  await expect(page.locator('.vertex')).toHaveCount(saved.people.length + 1)
  expect(requests).toBe(0)
  await page.getByRole('button', { name: 'Analyze' }).click()
  await expect(page.getByRole('button', { name: 'Analyze' })).toBeEnabled()
  expect(requests).toBe(1)
  await expect(page.locator('.example')).toHaveText('Example')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a stalled service, failed connection and partial response preserve a usable dashboard', async ({
  page,
}) => {
  const input = page.getByLabel('GitHub username')
  let calls = 0
  await page.route('**/api/network?user=fixture', async (route) => {
    calls++
    if (calls === 1)
      return route.fulfill({
        status: 503,
        headers: { 'Retry-After': '45' },
        json: { error: 'Temporarily unavailable.' },
      })
    if (calls === 2) return route.abort('connectionreset')
    const person = saved.people[0]
    return route.fulfill({
      json: {
        ...saved,
        profile: {
          ...saved.profile,
          name: 'Recovery fixture',
          login: 'fixture',
          followers: 1,
          following: 0,
        },
        people: [{ ...person, kind: 'follower', inbound: 0, outbound: 1 }],
        links: [[person.login, 'fixture']],
        coverage: {
          followers: 1,
          following: 0,
          partial: true,
          directIncomplete: true,
          stars: 0,
          outgoing: 0,
        },
        introductions: [],
        projects: [],
        circles: [],
        matches: [],
      },
    })
  })
  await input.fill('fixture')
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Retry in 45 s.')
  await expect(page.locator('.vertex')).toHaveCount(saved.people.length + 1)
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Could not load')
  await expect(page.locator('.vertex')).toHaveCount(saved.people.length + 1)
  await input.press('Enter')
  await expect(page.getByRole('status')).toContainText('Some direct connections were unavailable')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.vertex')).toHaveCount(2)
  await page.goBack()
  await expect(page.locator('.vertex')).toHaveCount(saved.people.length + 1)
  expect(calls).toBe(3)
})
