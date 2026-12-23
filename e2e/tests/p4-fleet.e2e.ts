import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'

// P4 · Flota de puntos (docs/dashboards/tower/03_pantallas.md, P4). The data come from the live simulated world: the
// tests check structure and behavior, not totals.
const rows = (page: Page) => page.getByTestId('fleet-table').getByRole('row').filter({ has: page.getByRole('cell') })

async function choose(page: Page, select: string, option: string) {
  await page.getByRole('combobox', { name: select }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

async function openFleet(page: Page, query = '') {
  await page.goto(`/app/tower/points${query}`)
  await expect(rows(page).first()).toBeVisible()
}

test.describe('P4 Flota', { tag: '@p4' }, () => {
  test('los 6 indicadores de flota y las 10 filas de puntos se muestran', { annotation: req('KPI-04', 'KPI-11', 'ALC-03') }, async ({ page }) => {
    await openFleet(page)
    await expect(page.getByRole('region', { name: 'Indicadores de flota' }).locator('[data-testid^="kpi-"]')).toHaveCount(6)
    await expect(rows(page)).toHaveCount(10)
    await expect(rows(page).first()).toContainText('P-01')
    await expect(rows(page).last()).toContainText('P-10')
  })

  test('el filtro de estado deja solo ese estado y queda en la URL', { annotation: req('OPS-02', 'ALC-03') }, async ({ page }) => {
    await openFleet(page)
    await choose(page, 'Estado', 'No activado')
    await expect(page).toHaveURL(/status=not_activated/)
    await expect(rows(page).first()).toBeVisible()
    for (const text of await rows(page).allTextContents()) expect(text).toContain('No activado')

    // An unactivated point does not open P5.
    await rows(page).first().click()
    await expect(page).toHaveURL(/\/app\/tower\/points\?status=not_activated$/)

    await choose(page, 'Estado', 'Todos')
    await expect(page).not.toHaveURL(/status=/)
    await expect(rows(page)).toHaveCount(10)

    await openFleet(page, '?status=attention')
    for (const text of await rows(page).allTextContents()) expect(text).toContain('Atención')
  })

  test('el orden por batería deja los valores de menor a mayor', { annotation: req('OPS-02', 'OPS-03') }, async ({ page }) => {
    await openFleet(page)
    await choose(page, 'Orden', 'Batería')
    await expect(page.getByRole('combobox', { name: 'Orden' })).toContainText('Batería')
    await expect.poll(async () => {
      const values: number[] = []
      // Active points have 9 cells; unactivated points have a cell that spans the rest and come last.
      for (const row of await rows(page).all()) {
        const cells = row.getByRole('cell')
        if (await cells.count() < 9) continue
        // The battery can have decimals ("99.8 %").
        const match = (await cells.nth(4).textContent())?.match(/(\d+(?:[.,]\d+)?) %/)
        if (match) values.push(Number(match[1]!.replace(',', '.')))
      }
      return values.length > 1 && values.every((v, i) => i === 0 || v >= values[i - 1]!)
    }).toBe(true)

    await choose(page, 'Orden', 'Punto')
    await expect(rows(page).first()).toContainText('P-01')
  })

  test('Exportar CSV descarga la tabla de flota', { annotation: req('DAT-12', 'DAT-11') }, async ({ page }) => {
    await openFleet(page)
    const exported = page.waitForResponse(res => res.url().endsWith('/api/tower/points/export') && res.request().method() === 'POST')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Exportar CSV' }).click()
    expect((await exported).ok()).toBe(true)
    const file = await download
    expect(file.suggestedFilename()).toBe('tower-flota.csv')
    const csv = await readFile((await file.path()), 'utf8')
    expect(csv).toContain('P-01')
    expect(csv.split('\n').filter(Boolean).length).toBeGreaterThan(1)
    await expect(page.getByText('Tabla exportada. La exportación queda en la auditoría.')).toBeVisible()
  })

  test('un clic en la fila de un punto activo abre su pantalla P5', { annotation: req('OPS-02') }, async ({ page }) => {
    await openFleet(page)
    await rows(page).filter({ hasText: 'P-02' }).first().click()
    await expect(page).toHaveURL(/\/app\/tower\/points\/P-02$/)
    await expect(page.getByRole('heading', { name: /^P-02 · / })).toBeVisible()
  })

  test('la última imagen de cada punto activo enlaza con su pantalla P5', { annotation: req('VIS-03', 'VIS-02') }, async ({ page }) => {
    await openFleet(page)
    const card = page.locator('[data-slot="card"]').filter({ has: page.getByText('Última imagen de cada punto') })
    const links = card.getByRole('link')
    await expect(links).toHaveCount(4)
    for (const link of await links.all()) {
      await expect(link).toHaveAttribute('href', /^\/app\/tower\/points\/P-0[1-4]$/)
      // Each tile has a snapshot or the text "Sin imagen".
      await expect(link.getByRole('img').or(link.getByText('Sin imagen'))).toBeVisible()
    }
    await links.nth(2).click()
    await expect(page).toHaveURL(/\/app\/tower\/points\/P-03$/)
  })

  test('los incidentes abiertos y las mantenciones se despliegan con su detalle', { annotation: req('OPS-11', 'OPS-13', 'OPS-14') }, async ({ page }) => {
    await openFleet(page)
    const open = page.locator('details').filter({ hasText: /INC-\d+/ }).first()
    await expect(open).toBeVisible()
    await open.locator('summary').click()
    await expect(open).toContainText('Responsable')
    await expect(open).toContainText('SLA')

    const maintenance = page.locator('details').filter({ has: page.getByText(/^P-\d{2}$/) }).filter({ hasNotText: /INC-\d+/ }).first()
    await expect(maintenance).toBeVisible()
    await maintenance.locator('summary').click()
    await expect(maintenance.locator('p')).toBeVisible()
  })

  test('Registrar incidente exige una descripción de 10 caracteres', { annotation: req('OPS-11') }, async ({ page }) => {
    await openFleet(page)
    await page.getByRole('button', { name: 'Registrar incidente' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Registrar incidente técnico')
    const submit = dialog.getByRole('button', { name: 'Registrar incidente' })
    await expect(submit).toBeDisabled()
    await dialog.getByRole('textbox', { name: 'Descripción' }).fill('corto')
    await expect(submit).toBeDisabled()
    await dialog.getByRole('textbox', { name: 'Descripción' }).fill('         corto  ')
    await expect(submit).toBeDisabled()
    await dialog.getByRole('textbox', { name: 'Descripción' }).fill('Texto de diez o más caracteres')
    await expect(submit).toBeEnabled()
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    await expect(dialog).toHaveCount(0)
  })

  test('un incidente nuevo queda abierto en la lista con su SLA', { tag: '@mutates', annotation: req('OPS-11', 'OPS-04', 'OPS-14') }, async ({ page }) => {
    const text = `e2e-${Date.now()} falla del enlace en la mañana`
    await openFleet(page)
    await page.getByRole('button', { name: 'Registrar incidente' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Punto' }).click()
    await page.getByRole('option', { name: /^P-03 · / }).click()
    await dialog.getByRole('combobox', { name: 'Componente' }).click()
    await page.getByRole('option', { name: 'Cámara', exact: true }).click()
    await dialog.getByRole('textbox', { name: 'Descripción' }).fill(text)
    const created = page.waitForResponse(res => res.url().endsWith('/api/tower/incidents') && res.request().method() === 'POST')
    await dialog.getByRole('button', { name: 'Registrar incidente' }).click()
    const response = await created
    expect(response.status()).toBe(201)
    const incident = await response.json() as { id: string, pointId: string, component: string, status: string }
    expect(incident).toMatchObject({ pointId: 'P-03', component: 'camera', status: 'open' })
    await expect(page.getByText(`Incidente ${incident.id} registrado`)).toBeVisible()
    await expect(dialog).toHaveCount(0)

    const entry = page.locator('details').filter({ hasText: incident.id })
    await expect(entry).toContainText(text.split('.')[0]!)
    await expect(entry).toContainText('P-03 · Cámara')
    await entry.locator('summary').click()
    await expect(entry).toContainText('Sin asignar')
    await expect(entry).toContainText('propuesta (TBD-18)')
  })

  test.describe('rol viewer', () => {
    test.use({ persona: 'viewer' })

    test('no ve el botón Registrar incidente', { annotation: req('SEG-02') }, async ({ page }) => {
      await openFleet(page)
      await expect(page.getByRole('heading', { name: 'Incidentes técnicos abiertos' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Registrar incidente' })).toHaveCount(0)
    })
  })
})
