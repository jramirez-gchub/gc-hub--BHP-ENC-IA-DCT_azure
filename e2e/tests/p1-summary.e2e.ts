import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { expectEventTypeIcons } from './support/event-types.ts'

// P1 · Resumen operativo (docs/dashboards/tower/03_pantallas.md, P1). The data come from the live simulated world:
// the tests check structure and navigation, not totals.
const tiles = (page: Page) => page.getByRole('region', { name: 'Indicadores' }).locator('[data-slot="tooltip-trigger"]')
const feedItems = (page: Page) => page.getByTestId('critical-feed-item')

test.describe('P1 Resumen', { tag: '@p1' }, () => {
  // Bug: TowerKpiTile renders `<nuxtlink>` (resolveComponent('NuxtLink') in the template), not a link: a click on a tile
  // does not navigate.
  test.fixme('cada indicador abre su pantalla de detalle con el mismo filtro', { annotation: req('KPI-04', 'KPI-11', 'KPI-15') }, async ({ page }) => {
    const targets = [
      ['IND-01', /\/app\/tower\/alerts\?.*severity=critical.*period=current_shift/, 'Alertas'],
      ['IND-10', /\/app\/tower\/alerts\?.*review=pending.*period=current_shift/, 'Alertas'],
      ['IND-03', /\/app\/tower\/compliance\?period=current_shift/, 'Cumplimiento EPP'],
      ['KPI-15', /\/app\/tower\/performance$/, 'Desempeño'],
      ['KPI-11', /\/app\/tower\/performance$/, 'Desempeño'],
      ['KPI-04', /\/app\/tower\/points$/, 'Flota'],
    ] as const
    for (const [id, url, crumb] of targets) {
      await page.goto('/app/tower')
      await expect(tiles(page)).toHaveCount(6)
      await page.getByTestId(`kpi-${id}`).click()
      await expect(page).toHaveURL(url)
      await expect(page.getByRole('navigation', { name: 'Ruta' })).toContainText(crumb)
    }
  })

  test('pasar el cursor por un indicador muestra su definición', async ({ page }) => {
    await page.goto('/app/tower')
    await page.getByTestId('kpi-IND-10').hover()
    await expect(page.getByRole('tooltip')).toContainText('IND-10 · Pendientes de revisión')
  })

  test('un punto activo del mapa abre P5 y uno sin activar no navega', { annotation: req('ALC-03', 'ALC-06', 'OPS-02') }, async ({ page }) => {
    await page.goto('/app/tower')
    const map = page.getByRole('img', { name: 'Plano esquemático de puntos de monitoreo' })
    const inactive = map.getByRole('button', { name: /^P-\d{2} · No activado/ }).first()
    await expect(inactive).toHaveAttribute('tabindex', '-1')

    const point = map.getByRole('button', { name: /^P-01 · / })
    await point.hover()
    await expect(page.getByText(/^P-01 · /).last()).toBeVisible()
    await point.click()
    await expect(page).toHaveURL(/\/app\/tower\/points\/P-01$/)
  })

  test('cada alerta crítica muestra el ícono de su tipo de evento', async ({ page }) => {
    // 7 days: the current shift can start without critical findings.
    await page.goto('/app/tower?period=7d')
    await expectEventTypeIcons(feedItems(page))
  })

  test('una alerta del feed abre su diálogo, Ver detalle abre P2 con esa alerta y Ver todas abre P2 filtrado', { annotation: req('PUB-01', 'PUB-02', 'PUB-08') }, async ({ page }) => {
    // 7 days: the current shift can start without critical findings.
    await page.goto('/app/tower?period=7d')
    await expect(feedItems(page).first()).toBeVisible()
    await feedItems(page).first().click()
    // The finding opens in a dialog: the feed stays in place behind it.
    const dialog = page.getByTestId('finding-dialog')
    await expect(dialog.getByTestId('finding-dialog-fields')).toBeVisible()
    await expect(page).toHaveURL(/\/app\/tower\?period=7d$/)
    // The feed is live: a new finding can take the first place before the click. The dialog must show a finding of the feed.
    const code = /^\s*(\S+) · /.exec(await dialog.getByRole('heading').innerText())?.[1]
    expect(code).toBeTruthy()
    await expect(page.getByTestId('critical-feed')).toContainText(code!)

    const detailLink = dialog.getByTestId('finding-dialog-detail-link')
    const href = await detailLink.getAttribute('href')
    expect(href).toMatch(/^\/app\/tower\/alerts\/[0-9a-f-]{36}$/)
    await detailLink.click()
    await expect(page).toHaveURL(new RegExp(`${href}$`))
    await expect(page.getByTestId('finding-metadata')).toBeVisible()

    await page.goto('/app/tower?period=7d')
    await page.getByRole('link', { name: 'Ver todas' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\?.*severity=critical.*period=7d/)
    await expect(page.getByRole('combobox', { name: 'Severidad' })).toContainText('Crítico')
  })

  test('una barra de hallazgos por hora abre P2 con esa hora', { annotation: req('DET-14', 'PUB-03') }, async ({ page }) => {
    await page.goto('/app/tower?period=today')
    const bar = page.locator('[data-testid="hourly-bar"][data-selectable="true"]').last()
    await expect(bar).toBeVisible()
    await bar.hover()
    await expect(page.getByText(/^Críticos: \d+$/)).toBeVisible()
    await bar.click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\?/)
    const url = new URL(page.url())
    expect(url.searchParams.get('period')).toBe('custom')
    const from = Date.parse(url.searchParams.get('from') ?? '')
    const to = Date.parse(url.searchParams.get('to') ?? '')
    expect(to - from).toBe(3_600_000)
  })

  test('la salud del sistema abre P4 filtrado por el componente', { annotation: req('OPS-03', 'HW-30', 'HW-40', 'KPI-10') }, async ({ page }) => {
    // The simulated world is usually healthy: the test marks the link as "Atención" in the answer of the API, so the
    // row exists. The navigation is the code under test.
    await page.route('**/api/tower/summary?*', async (route) => {
      const response = await route.fetch()
      const body = await response.json() as { health: { component: string, status: string }[] }
      body.health = body.health.map(h => (h.component === 'link' ? { ...h, status: 'warning' } : h))
      await route.fulfill({ response, json: body })
    })
    await page.goto('/app/tower')
    // Other components of the live world can be in attention too: pick the row of the link by its target.
    await expect(page.getByTestId('health-row').first()).toBeVisible()
    const row = page.locator('[data-testid="health-row"][href$="component=link"]')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Atención')
    await row.click()
    await expect(page).toHaveURL(/\/app\/tower\/points\?component=link$/)

    await page.goto('/app/tower')
    await page.getByRole('link', { name: 'Abrir flota' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/points$/)
  })

  test('el botón de sonido cambia de estado y la preferencia queda en el navegador', async ({ page }) => {
    await page.goto('/app/tower')
    const sound = page.getByRole('button', { name: /^(Activar|Silenciar) sonido$/ })
    await expect(sound).toBeVisible()
    const before = await sound.getAttribute('aria-pressed') === 'true'
    await sound.click()
    await expect(sound).toHaveAttribute('aria-pressed', String(!before))
    await expect(sound).toHaveText(before ? 'Activar sonido' : 'Silenciar sonido')
    expect(await page.evaluate(() => localStorage.getItem('tower.sound'))).toBe(before ? 'off' : 'on')
    await page.reload()
    await expect(sound).toHaveAttribute('aria-pressed', String(!before))
  })

  test('el modo videowall oculta la navegación y rota a P4 a los 60 s', { annotation: req('VIS-05') }, async ({ page }) => {
    await page.clock.install()
    await page.goto('/app/tower?pantalla=muro')
    await expect(tiles(page)).toHaveCount(6)
    await expect(page.getByRole('link', { name: /^P\d · / })).toHaveCount(0)
    await page.clock.runFor(59_000)
    await expect(page).toHaveURL(/\/app\/tower\?pantalla=muro$/)
    await page.clock.runFor(2_000)
    await expect(page).toHaveURL(/\/app\/tower\/points\?pantalla=muro$/)
  })
})
