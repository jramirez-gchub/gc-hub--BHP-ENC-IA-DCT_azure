import { expect, req, test } from '../fixtures/test.ts'

// Global filters of the top bar (docs/dashboards/tower/03_pantallas.md, "Global"). They live in the URL query.
test.describe('Barra superior y filtros globales', { tag: '@global' }, () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/app/tower')
    await expect(page.getByTestId('simulated-badge')).toBeVisible()
  })

  test('muestra la marca de datos simulados y la hora del último cálculo', { annotation: req('VIS-07') }, async ({ page }) => {
    await expect(page.getByTestId('simulated-badge')).toHaveText(/Datos simulados/)
    await expect(page.getByTestId('data-as-of')).toContainText('Último cálculo')
  })

  test('el período queda en la URL y sobrevive a una recarga', async ({ page }) => {
    const period = page.getByRole('group', { name: 'Período' })
    await period.getByRole('button', { name: '7 días' }).click()
    await expect(page).toHaveURL(/period=7d/)
    await page.reload()
    await expect(period.getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('el turno queda en la URL', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Turno' }).click()
    await page.getByRole('option', { name: 'Noche' }).click()
    await expect(page).toHaveURL(/shift=night/)
  })

  test('el filtro de puntos queda en la URL y se puede limpiar', async ({ page }) => {
    await page.getByRole('button', { name: 'Puntos' }).click()
    await page.getByRole('checkbox').first().check()
    await expect(page).toHaveURL(/pointIds=P-\d{2}/)
    await page.getByRole('button', { name: 'Todos los puntos' }).click()
    await expect(page).not.toHaveURL(/pointIds=/)
  })

  test('el período personalizado rechaza más de 60 días y acepta un rango válido', { annotation: req('DAT-04') }, async ({ page }) => {
    await page.getByRole('group', { name: 'Período' }).getByRole('button', { name: 'Personalizado' }).click()
    await page.getByLabel('Inicio').fill('2026-08-01T00:00')
    await page.getByLabel('Fin').fill('2026-11-01T00:00')
    await page.getByRole('button', { name: 'Aplicar período' }).click()
    await expect(page.getByText('El rango máximo es 60 días (retención).')).toBeVisible()
    await page.getByLabel('Inicio').fill('2026-11-01T00:00')
    await page.getByLabel('Fin').fill('2026-11-02T00:00')
    await page.getByRole('button', { name: 'Aplicar período' }).click()
    await expect(page).toHaveURL(/period=custom/)
    await expect(page).toHaveURL(/from=/)
  })

  test('Actualizar vuelve a pedir los datos', async ({ page }) => {
    const reload = page.waitForResponse(res => res.url().includes('/api/tower/summary') && res.ok())
    await page.getByRole('button', { name: 'Actualizar' }).click()
    await reload
  })

  test('la franja de privacidad aparece en la pantalla', { annotation: req('PRI-05') }, async ({ page }) => {
    await expect(page.getByRole('note', { name: 'Reglas de uso' })).toBeVisible()
  })
})
