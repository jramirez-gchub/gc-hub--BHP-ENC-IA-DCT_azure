import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { EVENT_TYPE_LABELS, expectEventTypeIcons } from './support/event-types.ts'

// P2 · Alertas, list side (docs/dashboards/tower/03_pantallas.md, P2-1 and P2-2). The filters live in the URL.
// The tests use 30 days: "today" can start empty.
const rows = (page: Page) => page.getByTestId('finding-row')
const codeOf = async (page: Page, index: number) => (await rows(page).nth(index).getByRole('cell').first().textContent())?.match(/H-\d{5,}/)?.[0] ?? ''
const findingsResponse = (page: Page, check: (url: URL) => boolean) =>
  page.waitForResponse(res => res.url().includes('/api/tower/findings?') && res.ok() && check(new URL(res.url())))

async function choose(page: Page, select: string, option: string) {
  await page.getByRole('combobox', { name: select }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.describe('P2 Alertas: lista', { tag: '@p2' }, () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/app/tower/alerts?period=30d')
    await expect(rows(page).first()).toBeVisible()
  })

  test('la búsqueda por ID deja solo ese hallazgo y queda en la URL', { annotation: req('PUB-05') }, async ({ page }) => {
    const code = await codeOf(page, 3)
    await page.getByRole('textbox', { name: 'Buscar por ID de hallazgo' }).fill(code)
    await expect(page).toHaveURL(new RegExp(`q=${code}`))
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText(code)
  })

  test('la búsqueda sin resultados muestra el mensaje de lista vacía', async ({ page }) => {
    await page.getByRole('textbox', { name: 'Buscar por ID de hallazgo' }).fill('H-99999999')
    await expect(page.getByText('Sin hallazgos con estos filtros.')).toBeVisible()
    await expect(rows(page)).toHaveCount(0)
  })

  test('los filtros de severidad, revisión y tipo cambian la lista y la URL', { annotation: req('PUB-05', 'DET-10') }, async ({ page }) => {
    const nonCritical = findingsResponse(page, url => url.searchParams.get('severity') === 'non_critical')
    await choose(page, 'Severidad', 'No crítico')
    await expect(page).toHaveURL(/severity=non_critical/)
    await nonCritical
    await expect(rows(page).first()).toBeVisible()
    for (const text of await rows(page).allTextContents()) expect(text).toContain('No crítico')

    await choose(page, 'Severidad', 'Todas')
    await expect(page).not.toHaveURL(/severity=/)

    const pending = findingsResponse(page, url => url.searchParams.get('review') === 'pending')
    await choose(page, 'Revisión', 'Pendiente')
    await expect(page).toHaveURL(/review=pending/)
    await pending
    await expect(rows(page).first()).toBeVisible()
    for (const text of await rows(page).allTextContents()) expect(text).toContain('Pendiente')

    const typed = findingsResponse(page, url => url.searchParams.get('typeIds') === 'no_helmet')
    await choose(page, 'Tipo', 'Sin casco')
    await expect(page).toHaveURL(/typeIds=no_helmet/)
    const { items } = await (await typed).json() as { items: { typeId: string }[] }
    expect(items.every(i => i.typeId === 'no_helmet')).toBe(true)
  })

  test('cada fila muestra el ícono de su tipo de evento, y el filtro Tipo tiene un ícono por opción', async ({ page }) => {
    await expectEventTypeIcons(rows(page))
    await page.getByRole('combobox', { name: 'Tipo' }).click()
    for (const [typeId, label] of Object.entries(EVENT_TYPE_LABELS)) {
      const option = page.getByRole('option', { name: label, exact: true })
      await expect(option.getByTestId('event-type-icon')).toHaveAttribute('data-type', typeId)
    }
    await page.keyboard.press('Escape')
    // The detail of a finding has the icon of its type in the title.
    const type = await rows(page).first().getByTestId('event-type-icon').getAttribute('data-type')
    await rows(page).first().click()
    await expect(page.getByTestId('finding-detail-title').getByTestId('event-type-icon')).toHaveAttribute('data-type', type!)
  })

  test('Limpiar filtros vuelve al filtro por defecto', { annotation: req('PUB-05') }, async ({ page }) => {
    await choose(page, 'Severidad', 'Crítico')
    await page.getByRole('textbox', { name: 'Buscar por ID de hallazgo' }).fill('H-0')
    await expect(page).toHaveURL(/q=H-0/)
    await page.getByRole('button', { name: 'Limpiar filtros' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts$/)
    await expect(page.getByRole('textbox', { name: 'Buscar por ID de hallazgo' })).toHaveValue('')
    await expect(page.getByRole('combobox', { name: 'Severidad' })).toContainText('Todas')
  })

  test('los filtros que vienen de otra pantalla aparecen como chips que se pueden quitar', async ({ page }) => {
    await page.goto('/app/tower/alerts?period=30d&hour=10&condition=night')
    const chips = page.getByRole('list', { name: 'Filtros que vienen de otra pantalla' })
    await expect(chips.getByRole('button')).toHaveCount(2)
    await chips.getByRole('button', { name: /^Quitar el filtro Hora: 10:00–10:59/ }).click()
    await expect(page).not.toHaveURL(/hour=/)
    await expect(page).toHaveURL(/condition=night/)
    await expect(chips.getByRole('button')).toHaveCount(1)
    await expect(chips).toContainText('Condición')
  })

  test('los encabezados ordenan la lista por captura y por estado', { annotation: req('PUB-01', 'KPI-15') }, async ({ page }) => {
    const byCapture = findingsResponse(page, url => url.searchParams.get('sort') === 'captured_desc')
    await page.getByRole('button', { name: 'Captura ↓' }).click()
    await expect(page).toHaveURL(/sort=captured_desc/)
    const { items } = await (await byCapture).json() as { items: { capturedAt: string }[] }
    const times = items.map(i => Date.parse(i.capturedAt))
    expect(times).toEqual([...times].sort((a, b) => b - a))

    await page.getByRole('button', { name: 'Estado ↓' }).click()
    await expect(page).not.toHaveURL(/sort=/)
  })

  test.describe('pantalla ancha', () => {
    test.use({ viewport: { width: 1680, height: 1000 } })

    test('el encabezado Latencia ordena de mayor a menor', { annotation: req('KPI-15') }, async ({ page }) => {
      const byLatency = findingsResponse(page, url => url.searchParams.get('sort') === 'latency_desc')
      await page.getByRole('button', { name: 'Latencia ↓' }).click()
      await expect(page).toHaveURL(/sort=latency_desc/)
      const { items } = await (await byLatency).json() as { items: { latencySeconds: number | null }[] }
      const latencies = items.flatMap(i => (i.latencySeconds === null ? [] : [i.latencySeconds]))
      expect(latencies).toEqual([...latencies].sort((a, b) => b - a))
    })
  })

  test('la paginación avanza y retrocede de a 25 hallazgos', async ({ page }) => {
    await expect(page.getByText(/^Página 1 de \d+ · \d+ hallazgos$/)).toBeVisible()
    const first = await codeOf(page, 0)
    const second = findingsResponse(page, url => url.searchParams.get('page') === '2')
    await page.getByRole('button', { name: 'Siguiente' }).click()
    await expect(page).toHaveURL(/page=2/)
    await second
    await expect(page.getByText(/^Página 2 de \d+/)).toBeVisible()
    await expect(rows(page)).toHaveCount(25)
    expect(await codeOf(page, 0)).not.toBe(first)
    await page.getByRole('button', { name: 'Anterior' }).click()
    await expect(page).not.toHaveURL(/page=/)
    await expect(page.getByRole('button', { name: 'Anterior' })).toBeDisabled()
  })

  test('un clic en una fila abre el detalle con metadatos y trazabilidad', { annotation: req('PUB-05', 'PUB-09', 'DAT-02', 'DAT-03') }, async ({ page }) => {
    const code = await codeOf(page, 0)
    await rows(page).first().click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\/[0-9a-f-]{36}\?period=30d/)
    await expect(rows(page).first()).toHaveAttribute('data-state', 'selected')
    await expect(page.getByText(`${code} · `)).toBeVisible()
    const metadata = page.getByTestId('finding-metadata')
    for (const term of ['Regla', 'Zona', 'Captura', 'Publicación', 'Condición', 'Versión', 'Posición', 'Retención']) {
      await expect(metadata.getByRole('term').filter({ hasText: term })).toBeVisible()
    }
    await expect(page.getByRole('heading', { name: 'Trazabilidad' })).toBeVisible()
    await expect(page.getByTestId('finding-trace').getByRole('listitem').first()).toBeVisible()
  })

  test('las teclas J y K pasan al hallazgo siguiente y al anterior', { annotation: req('PUB-05') }, async ({ page }) => {
    const [first, second] = [await codeOf(page, 0), await codeOf(page, 1)]
    await rows(page).first().click()
    await expect(page.getByText(`${first} · `)).toBeVisible()
    await page.keyboard.press('j')
    await expect(page.getByText(`${second} · `)).toBeVisible()
    await expect(rows(page).nth(1)).toHaveAttribute('data-state', 'selected')
    await page.keyboard.press('k')
    await expect(page.getByText(`${first} · `)).toBeVisible()
    await expect(rows(page).first()).toHaveAttribute('data-state', 'selected')
  })

  test('el enlace de la versión abre P9 en la pestaña Modelos', { annotation: req('PUB-05') }, async ({ page }) => {
    await rows(page).first().click()
    await page.getByTestId('finding-metadata').getByRole('link', { name: /^Modelo .* · reglas / }).click()
    await expect(page).toHaveURL(/\/app\/tower\/config\/models$/)
  })

  test.describe('pantalla angosta', () => {
    test.use({ viewport: { width: 1024, height: 900 } })

    test('el detalle reemplaza a la lista y Volver a la lista mantiene los filtros', async ({ page }) => {
      await choose(page, 'Severidad', 'Crítico')
      await expect(page).toHaveURL(/severity=critical/)
      await rows(page).first().click()
      await expect(page.getByTestId('findings-table')).toBeHidden()
      await page.getByRole('button', { name: 'Volver a la lista' }).click()
      await expect(page).toHaveURL(/\/app\/tower\/alerts\?.*severity=critical/)
      await expect(page.getByTestId('findings-table')).toBeVisible()

      await rows(page).first().click()
      await expect(page).toHaveURL(/\/alerts\/[0-9a-f-]{36}/)
      await page.goBack()
      await expect(page).toHaveURL(/\/app\/tower\/alerts\?/)
      await expect(page.getByTestId('findings-table')).toBeVisible()
    })
  })
})
