import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'

// Navigation and access per role (apps/web/shared/auth/permissions.ts) and point scope (05_roles_permisos.md §3).
const ALL_SCREENS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9']
const navItems = (page: Page) => page.getByRole('link', { name: /^P\d · / })

test.describe('Roles y alcance por punto', { tag: '@roles' }, () => {
  for (const [persona, screens] of [['admin', ALL_SCREENS], ['analyst', ALL_SCREENS.slice(0, 8)], ['viewer', ALL_SCREENS.slice(0, 8)]] as const) {
    test.describe(`rol ${persona}`, () => {
      test.use({ persona })

      test(`el menú lateral muestra ${screens.length} pantallas`, { annotation: req('SEG-02', 'VIS-14') }, async ({ page }) => {
        await page.goto('/app/tower')
        await expect(navItems(page)).toHaveCount(screens.length)
        const labels = await navItems(page).allTextContents()
        expect(labels.map(l => l.trim().slice(0, 2))).toEqual([...screens])
      })
    })
  }

  test('el administrador abre cada pantalla del menú', async ({ page }) => {
    await page.goto('/app/tower')
    for (const [index, name] of ['Resumen', 'Alertas', 'Vista espacial', 'Flota', 'Punto P-01', 'Cumplimiento EPP', 'Desempeño', 'Reportes', 'Configuración'].entries()) {
      await navItems(page).nth(index).click()
      await expect(page.getByRole('navigation', { name: 'Ruta' })).toContainText(name)
    }
  })

  for (const persona of ['analyst', 'viewer'] as const) {
    test.describe(`rol ${persona} en P9`, () => {
      test.use({ persona })

      test('la configuración responde con la página 403', { annotation: req('SEG-02') }, async ({ page }) => {
        await page.goto('/app/tower/config/zones')
        await expect(page.getByTestId('error-page')).toContainText('No tienes permiso para ver esta página')
      })
    })
  }

  test.describe('analista con alcance P-01 y P-02', () => {
    test.use({ persona: 'scoped' })

    test('la flota muestra solo sus puntos', { annotation: req('VIS-14') }, async ({ page }) => {
      await page.goto('/app/tower/points')
      const rows = page.getByTestId('fleet-table').getByRole('row').filter({ hasText: /P-\d{2}/ })
      await expect(rows.first()).toBeVisible()
      const ids = (await rows.allTextContents()).map(row => row.match(/P-\d{2}/)?.[0])
      expect(new Set(ids)).toEqual(new Set(['P-01', 'P-02']))
    })

    test('un punto fuera del alcance se muestra como si no existiera', { annotation: req('VIS-14') }, async ({ page }) => {
      const detail = page.waitForResponse(res => res.url().endsWith('/api/tower/points/P-05'))
      await page.goto('/app/tower/points/P-05')
      expect((await detail).status()).toBe(404)
      await expect(page.getByText('El punto no existe, no está activado o no está en tu alcance.')).toBeVisible()
    })
  })
})
