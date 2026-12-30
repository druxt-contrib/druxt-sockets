const { test, expect } = require('@playwright/test')

/**
 * End-to-end checks against the example application.
 *
 * Unit tests establish that the Nuxt module registers its components
 * directory. They cannot establish that the module loads inside a real Nuxt
 * application against a real Drupal backend, which is the only thing a
 * consumer of the module actually cares about.
 *
 * These are deliberately thin. A template's tests are read as an example of
 * what to write, so they should show the shape rather than exhaustively cover
 * a component that every consumer is going to replace.
 */

test.describe('the example application', () => {
  test('serves the page the module contributes to', async ({ page }) => {
    const response = await page.goto('/')
    expect(response.status()).toBe(200)
  })

  test('opens the socket and lists who is here', async ({ page }) => {
    const socket = page.waitForEvent('websocket', (ws) =>
      ws.url().endsWith('/_sockets')
    )
    await page.goto('/')
    await socket
    // By class: an <output> is a status too.
    const presence = page.locator('.druxt-presence[role="status"]')
    // At least this visitor: parallel projects share the page's channel.
    await expect(presence.locator('li').first()).toBeVisible()
  })

  test('a component and a directive share an echo channel', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(
      page.locator('.echo-directive[data-druxt-sockets-connected]')
    ).toBeAttached()

    // The echo handler asks for presence; parallel projects share it.
    await expect(page.locator('.echo-people')).not.toHaveText('0')

    await page.getByRole('button', { name: 'Shout' }).click()
    await expect(page.locator('.echo-component')).toHaveText('hello')

    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.locator('.echo-directive output')).toHaveText('hi')
    // The form was sent over the socket, not submitted.
    await expect(page).toHaveURL(/\/$/)
  })

  test('matches the committed baseline @visual', async ({ page }) => {
    await page.goto('/')
    // Fonts and images settle after load; without this the first render is
    // captured mid-layout and every run differs from every other.
    await page.waitForLoadState('networkidle')
    await expect(page).toHaveScreenshot('home.png', { fullPage: true })
  })
})
