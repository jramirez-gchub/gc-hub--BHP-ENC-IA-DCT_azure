import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'

// P7 · Desempeño del servicio (docs/dashboards/tower/03_pantallas.md, P7). The month list goes from the start of the
// history to the current month (open). A fresh 30-day seed gives 2 months; an older dev database can give more. The
// tests read the month list from the API, not from fixed dates.
const kpisResponse = (page: Page, month: string) =>
  page.waitForResponse(res => res.url().includes('/api/tower/kpis?') && res.ok() && new URL(res.url()).searchParams.get('month') === month)

async function months(page: Page): Promise<string[]> {
  const res = await page.request.get('/api/tower/kpis')
  expect(res.ok()).toBe(true)
  return (await res.json() as { months: string[] }).months
}

async function openMonth(page: Page, month?: string) {
  await page.goto(`/app/tower/performance${month ? `?month=${month}` : ''}`)
  await expect(page.getByTestId('kpi-export')).toBeEnabled()
  await expect(page.getByTestId('month-status')).toBeVisible()
}

test.describe('P7 Desempeño', { tag: '@p7' }, () => {
  test('el mes anterior, el siguiente y el selector cambian el mes y la URL', { annotation: req('KPI-10', 'KPI-11', 'DAT-12') }, async ({ page }) => {
    const list = await months(page)
    expect(list.length).toBeGreaterThanOrEqual(2)
    const [newest, previousMonth] = list as [string, string]
    const oldest = list.at(-1)!
    // Without a month, the screen shows the newest one (open).
    await openMonth(page)
    await expect(page.getByRole('combobox', { name: 'Mes' })).toContainText('2026')
    await expect(page.getByTestId('month-status')).toContainText('Mes abierto')
    await expect(page.getByRole('button', { name: 'Mes siguiente' })).toBeDisabled()

    const previous = kpisResponse(page, previousMonth)
    await page.getByRole('button', { name: 'Mes anterior' }).click()
    await previous
    await expect(page).toHaveURL(new RegExp(`month=${previousMonth}`))
    await expect(page.getByTestId('month-status')).toContainText('Mes cerrado el')
    await expect(page.getByRole('button', { name: 'Mes siguiente' })).toBeEnabled()

    const next = kpisResponse(page, newest)
    await page.getByRole('button', { name: 'Mes siguiente' }).click()
    await next
    await expect(page).toHaveURL(new RegExp(`month=${newest}`))
    await expect(page.getByTestId('month-status')).toContainText('Mes abierto')

    // The last option of the selector is the oldest month: it has no previous month.
    await page.getByRole('combobox', { name: 'Mes' }).click()
    const picked = kpisResponse(page, oldest)
    await page.getByRole('option').last().click()
    await picked
    await expect(page).toHaveURL(new RegExp(`month=${oldest}`))
    await expect(page.getByRole('button', { name: 'Mes anterior' })).toBeDisabled()
    expect(newest).not.toBe(previousMonth)
  })

  test('un mes sin KPI muestra el mensaje dentro de la página', { annotation: req('KPI-10') }, async ({ page }) => {
    await page.goto('/app/tower/performance?month=2020-01')
    await expect(page.getByText('No hay KPI para ese mes')).toBeVisible()
    await expect(page.getByTestId('kpi-export')).toBeDisabled()
  })

  test('el resumen, la tabla de desempeño y la de negocio muestran los KPI contractuales', { annotation: req('KPI-10', 'KPI-11', 'KPI-15', 'KPI-01') }, async ({ page }) => {
    await openMonth(page)
    await expect(page.getByRole('region', { name: 'Resumen del mes' })).toContainText('Cumplen')
    await expect(page.getByTestId('count-ok')).toBeVisible()
    for (const id of ['KPI-10', 'KPI-11', 'KPI-15', 'KPI-17']) await expect(page.getByTestId(`kpi-row-${id}`)).toBeVisible()
    for (const id of ['KPI-01', 'KPI-05', 'KPI-07']) await expect(page.getByTestId(`kpi-row-${id}`)).toBeVisible()
    // KPI-15 has its value, its target and its margin.
    await expect(page.getByTestId('kpi-row-KPI-15')).toContainText('2 min')
    await expect(page.getByTestId('kpi-row-KPI-15').getByRole('cell').nth(2)).not.toBeEmpty()
    await expect(page.getByText('Campañas de validación IA')).toBeVisible()
  })

  test('Exportar datos y evidencia descarga el paquete JSON del mes', { annotation: req('DAT-12', 'DAT-11', 'KPI-15') }, async ({ page }) => {
    const [, closed] = await months(page)
    await openMonth(page, closed)
    const exported = page.waitForResponse(res => res.url().includes('/api/tower/kpis/export') && res.request().method() === 'POST')
    const download = page.waitForEvent('download')
    await page.getByTestId('kpi-export').click()
    expect((await exported).ok()).toBe(true)
    const file = await download
    expect(file.suggestedFilename()).toBe(`tower-kpi-${closed}.json`)
    const pack = JSON.parse(await readFile(await file.path(), 'utf8')) as Record<string, unknown>
    expect(Object.keys(pack).length).toBeGreaterThan(0)
    expect(JSON.stringify(pack)).toContain(closed!)
    await expect(page.getByText('Paquete exportado. La exportación queda en la auditoría.')).toBeVisible()
  })

  test('la hoja de evidencia del KPI de desempeño muestra la fórmula y el enlace a Alertas', { annotation: req('KPI-15', 'DAT-12') }, async ({ page }) => {
    await openMonth(page)
    await page.getByRole('button', { name: /^Ver la evidencia de KPI-15/ }).click()
    const sheet = page.getByTestId('kpi-evidence')
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText('KPI-15')
    await expect(sheet).toContainText('Fórmula')
    await expect(sheet).toContainText('Registros de origen')
    await sheet.getByRole('link', { name: /eventos fuera de plazo en Alertas$/ }).click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\?.*latencyFrom=/)
    await expect(page).toHaveURL(/severity=critical/)
  })

  test('la hoja de evidencia del KPI de negocio abre los reportes', { annotation: req('KPI-05', 'DAT-12') }, async ({ page }) => {
    await openMonth(page)
    await page.getByTestId('kpi-row-KPI-05').getByRole('button', { name: /^Ver la evidencia de KPI-05/ }).click()
    const sheet = page.getByTestId('kpi-evidence')
    await expect(sheet).toContainText('KPI-05')
    await expect(sheet).toContainText('Fuente')
    await sheet.getByRole('link', { name: 'Abrir los reportes' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/reports$/)
  })

  test('una barra de latencia abre Alertas con el rango de latencia', { annotation: req('KPI-15', 'VIS-08') }, async ({ page }) => {
    await openMonth(page)
    const bar = page.locator('[data-testid^="latency-"]').first()
    await expect(bar).toBeVisible()
    const from = (await bar.getAttribute('data-testid'))!.replace('latency-', '')
    await bar.click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\?/)
    await expect(page).toHaveURL(new RegExp(`latencyFrom=${from}(&|$)`))
    await expect(page).toHaveURL(/severity=critical/)
  })

  test('una barra de disponibilidad abre el punto y la agregada no navega', { annotation: req('KPI-11', 'OPS-02') }, async ({ page }) => {
    await openMonth(page)
    await expect(page.getByTestId('dot-aggregated')).toContainText('meta 97 %')
    await page.getByTestId('dot-aggregated').click()
    await expect(page).toHaveURL(/\/app\/tower\/performance$/)
    await page.getByTestId('dot-P-01').click()
    await expect(page).toHaveURL(/\/app\/tower\/points\/P-01$/)
    await expect(page.getByRole('heading', { name: /^P-01 · / })).toBeVisible()
  })
})
