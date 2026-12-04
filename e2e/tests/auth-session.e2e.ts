import { loginAs } from '../fixtures/login.ts'
import { expect, req, test } from '../fixtures/test.ts'

// Login, logout and error pages. These tests log in on their own: each login costs 2 requests of the /auth limit.
test.describe('Sesión y acceso', { tag: '@auth' }, () => {
  test.describe('sin sesión', () => {
    test.use({ persona: null })

    test('una pantalla protegida lleva al login con returnTo', { annotation: req('SEG-02') }, async ({ page }) => {
      await page.goto('/app/tower/alerts')
      await page.waitForURL(url => url.pathname === '/login')
      expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/app/tower/alerts')
      await expect(page.getByTestId('login-button')).toBeVisible()
    })

    test('el login muestra el motivo de un intento fallido', async ({ page }) => {
      await page.goto('/login?error=expired')
      await expect(page.getByRole('alert')).toHaveText('La solicitud de inicio de sesión expiró. Intenta de nuevo.')
    })

    test('el login con el IdP vuelve a la pantalla pedida', { annotation: req('SEG-02') }, async ({ page }) => {
      await loginAs(page, 'analyst', '/app/tower/alerts')
      await expect(page).toHaveURL(/\/app\/tower\/alerts/)
      await expect(page.getByRole('navigation', { name: 'Ruta' })).toContainText('Alertas')
    })

    test('cerrar sesión borra la sesión y protege otra vez las pantallas', async ({ page }) => {
      await loginAs(page, 'viewer')
      await page.getByTestId('user-menu').click()
      await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click()
      await page.waitForURL(url => !url.pathname.startsWith('/app'))
      await page.goto('/app/tower')
      await expect(page).toHaveURL(/\/login/)
    })
  })

  test('el menú de usuario muestra el nombre y el rol', async ({ page }) => {
    await page.goto('/app/tower')
    await page.getByTestId('user-menu').click()
    await expect(page.getByRole('menu')).toContainText('Administrador')
    await expect(page.getByTestId('user-menu')).toContainText('Ana Admin')
  })

  test('el tema oscuro cambia la clase del documento', async ({ page }) => {
    await page.goto('/app/tower')
    const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
    await page.getByTestId('user-menu').click()
    await page.getByRole('menuitem', { name: dark ? 'Tema claro' : 'Tema oscuro' }).click()
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!dark)
  })

  test('una ruta que no existe muestra la página 404 sin detalles internos', async ({ page }) => {
    await page.goto('/app/tower/no-existe')
    await expect(page.getByTestId('error-page')).toContainText('Esta página no existe')
  })
})
