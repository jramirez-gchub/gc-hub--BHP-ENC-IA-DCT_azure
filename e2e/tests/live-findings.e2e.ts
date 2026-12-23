import type { Page } from '@playwright/test'
import { runScenario } from '../fixtures/sim.ts'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs, pendingFinding, SLOT } from './support/findings.ts'

// Live findings of the simulated world (SSE). The scenario p01-e2e-rapido makes 3 findings on P-01 in under 15 s.
const firstCode = async (page: Page, testId: string) => (await page.getByTestId(testId).first().textContent())?.match(/H-\d{5}/)?.[0] ?? ''

test.describe('Hallazgos en vivo', { tag: '@live' }, () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ live: true })

  test('un hallazgo crítico nuevo aparece arriba del feed de P1 con la marca de nuevo', { annotation: req('PUB-01', 'PUB-02') }, async ({ page }) => {
    await page.goto('/app/tower?period=7d')
    await expect(page.getByRole('region', { name: 'Indicadores' }).locator('[data-slot="tooltip-trigger"]')).toHaveCount(6)
    const before = await page.getByTestId('critical-feed-item').count() ? await firstCode(page, 'critical-feed-item') : ''
    await runScenario('p01-e2e-rapido')
    await expect.poll(() => firstCode(page, 'critical-feed-item'), { timeout: 30_000 }).not.toBe(before)
    const fresh = page.getByTestId('critical-feed-item').first()
    await expect(fresh).toHaveAttribute('data-new', 'true')
    await expect(fresh).toContainText('P-01')
  })

  test('un hallazgo nuevo aparece en la lista de P2 sin recargar', { annotation: req('PUB-01', 'VIS-05') }, async ({ page }) => {
    await page.goto('/app/tower/alerts?period=7d&sort=captured_desc')
    await expect(page.getByTestId('finding-row').first()).toBeVisible()
    const before = await firstCode(page, 'finding-row')
    await runScenario('p01-e2e-rapido')
    await expect.poll(() => firstCode(page, 'finding-row'), { timeout: 30_000 }).not.toBe(before)
    await expect(page.getByTestId('finding-row').first()).toContainText('P-01')
  })

  test('la decisión de otra persona llega al detalle abierto', { tag: '@mutates', annotation: req('PUB-08') }, async ({ page, baseURL }) => {
    const finding = await pendingFinding(page, SLOT.liveUpdate)
    await page.goto(`/app/tower/alerts/${finding.id}`)
    await expect(page.getByTestId('decision-buttons').getByRole('button', { name: 'Confirmar hallazgo' })).toBeEnabled()
    const analyst = await apiAs('analyst', baseURL!)
    try {
      const res = await analyst.post(`/api/tower/findings/${finding.id}/decision`, { data: { decision: 'confirm' } })
      expect(res.status()).toBe(200)
    }
    finally {
      await analyst.dispose()
    }
    await expect(page.getByText(`${finding.code}: Andrés Analista registró una decisión.`)).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('decision-summary')).toContainText('Decisión de Andrés Analista')
  })
})
