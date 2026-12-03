import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'

// P6 · Cumplimiento EPP (docs/dashboards/tower/03_pantallas.md, P6). The data come from the live simulated world: the
// tests check structure and behavior, not totals. The filters live in the URL.
const complianceResponse = (page: Page, check: (url: URL) => boolean) =>
  page.waitForResponse(res => res.url().includes('/api/tower/analytics/compliance?') && res.ok() && check(new URL(res.url())))

async function choose(page: Page, select: string, option: string | RegExp) {
  await page.getByRole('combobox', { name: select }).click()
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click()
}

async function openCompliance(page: Page, query = '?period=7d') {
  await page.goto(`/app/tower/compliance${query}`)
  await expect(page.getByTestId('compliance-export')).toBeEnabled()
  await expect(page.getByRole('table', { name: 'Incumplimiento por zona y hora' })).toBeVisible()
}

test.describe('P6 Cumplimiento', { tag: '@p6' }, () => {
  test('la pantalla muestra 6 indicadores, el mapa de calor, 3 listas y la tabla de zonas', { annotation: req('VIS-08', 'DET-14') }, async ({ page }) => {
    await openCompliance(page)
    await expect(page.getByRole('region', { name: 'Indicadores del período' }).locator('[data-testid^="kpi-"]')).toHaveCount(6)
    await expect(page.locator('[data-testid^="heat-Z-"], [data-testid^="heat-P-"]').first()).toBeVisible()
    await expect(page.locator('[data-testid^="type-"]').first()).toBeVisible()
    await expect(page.locator('[data-testid^="condition-"]').first()).toBeVisible()
    await expect(page.locator('[data-testid^="zone-"]').first()).toBeVisible()
    await expect(page.getByText('Esta pantalla no tiene datos por persona.')).toBeVisible()
  })

  test('los filtros de zona, tipo y condición cambian la consulta y Limpiar filtros los quita', { annotation: req('VIS-08', 'DET-14') }, async ({ page }) => {
    await openCompliance(page)
    const typed = complianceResponse(page, url => url.searchParams.get('typeIds') === 'no_helmet')
    await choose(page, 'Tipo de EPP o conducta', 'Sin casco')
    await typed
    await expect(page).toHaveURL(/typeIds=no_helmet/)

    const conditioned = complianceResponse(page, url => url.searchParams.get('condition') === 'backlight')
    await choose(page, 'Condición de captura', 'Contraluz')
    await conditioned
    await expect(page).toHaveURL(/condition=backlight/)

    await page.getByRole('combobox', { name: 'Zona' }).click()
    const zone = page.getByRole('option').nth(1)
    const zoneLabel = (await zone.textContent())!.trim()
    await zone.click()
    await expect(page).toHaveURL(/zoneIds=/)
    await expect(page.getByRole('combobox', { name: 'Zona' })).toContainText(zoneLabel)

    await page.getByRole('button', { name: 'Limpiar filtros' }).click()
    await expect(page).not.toHaveURL(/zoneIds=|typeIds=|condition=/)
    await expect(page.getByRole('combobox', { name: 'Zona' })).toContainText('Todas')
    await expect(page.getByRole('combobox', { name: 'Tipo de EPP o conducta' })).toContainText('Todos')
    await expect(page.getByRole('combobox', { name: 'Condición de captura' })).toContainText('Todas')
    await expect(page.getByRole('button', { name: 'Limpiar filtros' })).toHaveCount(0)
  })

  test('Exportar CSV descarga los datos agregados', { annotation: req('DAT-12', 'DAT-11') }, async ({ page }) => {
    await openCompliance(page)
    const exported = page.waitForResponse(res => res.url().includes('/api/tower/analytics/compliance/export') && res.request().method() === 'POST')
    const download = page.waitForEvent('download')
    await page.getByTestId('compliance-export').click()
    expect((await exported).ok()).toBe(true)
    const file = await download
    expect(file.suggestedFilename()).toBe('tower-cumplimiento.csv')
    const csv = await readFile(await file.path(), 'utf8')
    expect(csv.split('\n').filter(Boolean).length).toBeGreaterThan(1)
    // The screen has no data per person (principle of the Torre de Control HSS).
    expect(csv.toLowerCase()).not.toMatch(/persona|nombre|rut/)
    await expect(page.getByText('Datos agregados exportados. La exportación queda en la auditoría.')).toBeVisible()
  })

  // Bug: TowerKpiTile renders `<nuxtlink>` (resolveComponent('NuxtLink') in the template), not a link: a click on a tile
  // does not navigate.
  test.fixme('los indicadores IND-05 e IND-06 filtran la pantalla por su tipo de conducta', { annotation: req('VIS-08', 'DET-14') }, async ({ page }) => {
    await openCompliance(page)
    await page.getByTestId('kpi-IND-05').click()
    await expect(page).toHaveURL(/typeIds=restricted_zone_entry/)
    await expect(page.getByTestId('type-restricted_zone_entry')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('kpi-IND-06').click()
    await expect(page).toHaveURL(/typeIds=person_vehicle_proximity/)
  })

  test('una celda del mapa de calor abre Alertas con la zona y la hora', { annotation: req('VIS-08', 'DET-14') }, async ({ page }) => {
    await openCompliance(page)
    const cell = page.locator('[data-testid^="heat-"][data-low="false"]').first()
    await expect(cell).toBeVisible()
    const [, zoneId, hour] = (await cell.getAttribute('data-testid'))!.match(/^heat-(.+)-(\d+)$/)!
    await cell.click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\?/)
    await expect(page).toHaveURL(new RegExp(`zoneIds=${zoneId}`))
    await expect(page).toHaveURL(new RegExp(`hour=${hour}(&|$)`))
    await expect(page.getByRole('list', { name: 'Filtros que vienen de otra pantalla' })).toContainText('Hora')
    await expect(page.getByTestId('finding-row').first()).toBeVisible()
  })

  test('la lista de tipos y la de condiciones se activan y se desactivan con un clic', { annotation: req('VIS-08', 'DET-12') }, async ({ page }) => {
    await openCompliance(page)
    const type = page.locator('[data-testid^="type-"]').first()
    const typeId = (await type.getAttribute('data-testid'))!.replace('type-', '')
    await type.click()
    await expect(type).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(new RegExp(`typeIds=${typeId}`))
    await expect(page.getByRole('combobox', { name: 'Tipo de EPP o conducta' })).not.toContainText('Todos')
    await type.click()
    await expect(type).toHaveAttribute('aria-pressed', 'false')
    await expect(page).not.toHaveURL(/typeIds=/)

    const condition = page.locator('[data-testid^="condition-"]').first()
    const conditionId = (await condition.getAttribute('data-testid'))!.replace('condition-', '')
    await condition.click()
    await expect(condition).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(new RegExp(`condition=${conditionId}`))
    await condition.click()
    await expect(condition).toHaveAttribute('aria-pressed', 'false')
    await expect(page).not.toHaveURL(/condition=/)
  })

  test('Ver en plano abre P3 con el punto y la zona', { annotation: req('VIS-08', 'DET-04') }, async ({ page }) => {
    await openCompliance(page)
    const row = page.locator('[data-testid^="zone-"]').first()
    const zoneId = (await row.getAttribute('data-testid'))!.replace('zone-', '')
    await row.getByRole('link', { name: /^Ver .* en el plano$/ }).click()
    await expect(page).toHaveURL(/\/app\/tower\/spatial\?/)
    await expect(page).toHaveURL(new RegExp(`zoneIds=${zoneId}`))
    await expect(page).toHaveURL(/pointId=P-\d{2}/)
    await expect(page.getByTestId('site-plan')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Quitar filtro de zona' })).toBeVisible()
  })

  test('"Turno actual" de P1 se cambia por "Hoy" y el período se elige en la barra', { annotation: req('VIS-08') }, async ({ page }) => {
    await page.goto('/app/tower/compliance?period=current_shift')
    await expect(page).toHaveURL(/period=today/)
    await expect(page.getByTestId('compliance-export')).toBeEnabled()
    const month = complianceResponse(page, url => url.searchParams.get('period') === '30d')
    await page.getByRole('button', { name: '30 días' }).click()
    await month
    await expect(page).toHaveURL(/period=30d/)
  })
})
