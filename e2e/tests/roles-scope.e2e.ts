import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs } from './support/findings.ts'

// Point scope (docs/dashboards/tower/05_roles_permisos.md §3, 04_contrato_api.md §7.7) with the analyst whose scope is
// P-01 and P-02. P-03 and P-04 are activated points outside the scope. roles-access.e2e.ts, p2-roles.e2e.ts and
// p8-reports.e2e.ts cover the fleet, the findings and the reports.
const OWN = ['P-01', 'P-02']

async function pointFilterIds(page: Page): Promise<string[]> {
  await page.getByRole('button', { name: 'Puntos' }).click()
  const boxes = page.getByRole('dialog').getByRole('checkbox')
  await expect(boxes.first()).toBeVisible()
  return (await page.getByRole('dialog').getByRole('listitem').allTextContents()).map(text => text.match(/P-\d{2}/)?.[0] ?? '')
}

test.describe('Alcance por punto', { tag: '@roles' }, () => {
  test.use({ persona: 'scoped' })

  for (const [screen, url] of [['P1', '/app/tower'], ['P2', '/app/tower/alerts']] as const) {
    test(`el filtro de puntos de ${screen} lista solo P-01 y P-02`, { annotation: req('VIS-14', 'SEG-02') }, async ({ page }) => {
      await page.goto(url)
      expect(await pointFilterIds(page)).toEqual(OWN)
    })
  }

  test('el selector de punto de P3 lista solo P-01 y P-02', { annotation: req('VIS-14') }, async ({ page }) => {
    await page.goto('/app/tower/spatial?period=7d')
    await expect(page.getByTestId('site-plan')).toBeVisible()
    await page.getByRole('combobox', { name: 'Punto' }).click()
    const options = page.getByRole('option')
    await expect(options).toHaveCount(2)
    expect((await options.allTextContents()).map(text => text.match(/P-\d{2}/)?.[0])).toEqual(OWN)
  })

  test('P6 muestra solo zonas de P-01 y P-02', { annotation: req('VIS-14') }, async ({ page }) => {
    await page.goto('/app/tower/compliance?period=7d')
    const zones = page.locator('[data-testid^="zone-Z-"]')
    await expect(zones.first()).toBeVisible()
    const points = new Set((await zones.allTextContents()).map(text => text.match(/P-\d{2}/)?.[0]))
    expect([...points].every(p => p === 'P-01' || p === 'P-02')).toBe(true)
  })

  test('P7 explica que los KPI necesitan todos los puntos', { annotation: req('VIS-14', 'SEG-02') }, async ({ page }) => {
    const kpis = page.waitForResponse(res => new URL(res.url()).pathname === '/api/tower/kpis')
    await page.goto('/app/tower/performance')
    expect((await kpis).status()).toBe(404)
    await expect(page.getByText('No hay KPI para ese mes, o tu alcance no incluye todos los puntos.')).toBeVisible()
    await expect(page.getByTestId('error-page')).toHaveCount(0)
  })

  test('P5 de un punto activado fuera del alcance muestra el mensaje de punto no encontrado', { annotation: req('VIS-14') }, async ({ page }) => {
    const detail = page.waitForResponse(res => res.url().endsWith('/api/tower/points/P-03'))
    await page.goto('/app/tower/points/P-03')
    expect((await detail).status()).toBe(404)
    await expect(page.getByText('El punto no existe, no está activado o no está en tu alcance.')).toBeVisible()
  })

  test('la API responde 403 a las escrituras y lecturas globales', { annotation: req('SEG-02', 'VIS-14') }, async ({ baseURL }) => {
    const api = await apiAs('scoped', baseURL!)
    try {
      // Bodies valid for the schema, so that only the permission or the scope can deny them. The scope PUT carries the
      // current scope of the persona: if the check failed, nothing would change.
      const denied = {
        'PUT event-rules': await api.put('/api/tower/event-rules', { data: { id: 'phone_use', severity: 'non_critical', minConfidence: 0.75, active: true } }),
        'POST event-rules': await api.post('/api/tower/event-rules', { data: { label: 'e2e alcance', severity: 'critical', rule: 'Regla que no debe crearse.' } }),
        'PUT report-schedules': await api.put('/api/tower/report-schedules', { data: { type: 'daily', time: '07:00', language: 'es', recipients: ['role:hss'], publishToSharePoint: false, active: true } }),
        'POST reports/generate': await api.post('/api/tower/reports/generate', { data: { type: 'daily' } }),
        'PUT users scope': await api.put('/api/tower/users/u-analyst-03/scope', { data: { pointScope: OWN } }),
        'GET users': await api.get('/api/tower/users'),
        'GET audit': await api.get('/api/tower/audit'),
      }
      expect(Object.fromEntries(Object.entries(denied).map(([name, res]) => [name, res.status()]))).toEqual(Object.fromEntries(Object.keys(denied).map(name => [name, 403])))
    }
    finally {
      await api.dispose()
    }
  })

  test('la API responde 404 a los recursos de un punto fuera del alcance', { annotation: req('VIS-14', 'SEG-02') }, async ({ baseURL }) => {
    const api = await apiAs('scoped', baseURL!)
    try {
      expect((await api.get('/api/tower/points/P-01')).status()).toBe(200)
      const hidden = [
        await api.get('/api/tower/points/P-04'),
        await api.get('/api/tower/cameras/P-04-PAN-1/snapshot'),
        await api.post('/api/tower/cameras/P-04-PAN-1/live-session'),
        await api.get('/api/tower/spatial', { params: { pointId: 'P-03' } }),
        await api.get('/api/tower/zones', { params: { pointId: 'P-03' } }),
        await api.post('/api/tower/incidents', { data: { pointId: 'P-03', component: 'camera', description: 'Incidente que no debe crearse.' } }),
        // The contractual KPIs cover every point (04_contrato_api.md §7.7).
        await api.get('/api/tower/kpis'),
      ]
      expect(hidden.map(res => `${new URL(res.url()).pathname} ${res.status()}`)).toEqual(hidden.map(res => `${new URL(res.url()).pathname} 404`))
    }
    finally {
      await api.dispose()
    }
  })
})
