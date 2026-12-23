import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs, listFindings, pendingFinding, SLOT } from './support/findings.ts'

// P2 per role and point scope (docs/dashboards/tower/05_roles_permisos.md). The tests only read.
async function openPending(page: Page) {
  const finding = await pendingFinding(page, SLOT.readOnly)
  await page.goto(`/app/tower/alerts/${finding.id}`)
  await expect(page.getByText(`${finding.code} · `)).toBeVisible()
  await expect(page.getByTestId('finding-metadata')).toBeVisible()
}

test.describe('P2 Alertas: roles y alcance', { tag: '@p2' }, () => {
  test.describe('rol viewer', () => {
    test.use({ persona: 'viewer' })

    test('ve la lista y el detalle, pero no los botones de decisión, exportación ni preservación', { annotation: req('PUB-08', 'SEG-02') }, async ({ page }) => {
      await openPending(page)
      await expect(page.getByTestId('finding-row').first()).toBeVisible()
      await expect(page.getByTestId('decision-buttons')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Exportar evidencia' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /Preservar evidencia|Evidencia preservada/ })).toHaveCount(0)
      // Without tower-config:write the version is plain text, not a link to P9.
      await expect(page.getByTestId('finding-metadata').getByRole('link')).toHaveCount(0)
    })
  })

  test.describe('rol analyst', () => {
    test.use({ persona: 'analyst' })

    test('decide y exporta, pero no preserva evidencia', { annotation: req('DAT-05', 'SEG-02') }, async ({ page }) => {
      await openPending(page)
      await expect(page.getByTestId('decision-buttons').getByRole('button', { name: 'Confirmar hallazgo' })).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Exportar evidencia' })).toBeVisible()
      await expect(page.getByRole('button', { name: /Preservar evidencia|Evidencia preservada/ })).toHaveCount(0)
    })
  })

  test.describe('analista con alcance P-01 y P-02', () => {
    test.use({ persona: 'scoped' })

    test('la lista muestra solo hallazgos de sus puntos', { annotation: req('VIS-14') }, async ({ page }) => {
      await page.goto('/app/tower/alerts?period=30d')
      const rows = page.getByTestId('finding-row')
      await expect(rows.first()).toBeVisible()
      const points = (await rows.allTextContents()).map(text => text.match(/P-\d{2}/)?.[0])
      expect(points.every(p => p === 'P-01' || p === 'P-02')).toBe(true)
    })

    test('un hallazgo fuera del alcance responde 404 y la pantalla muestra un mensaje', { annotation: req('VIS-14', 'SEG-02') }, async ({ page, baseURL }) => {
      const admin = await apiAs('admin', baseURL!)
      let id: string
      try {
        const { items } = await listFindings(admin, { period: '30d', pointIds: 'P-03' })
        expect(items.length, 'a finding of P-03').toBeGreaterThan(0)
        id = items[0]!.id
      }
      finally {
        await admin.dispose()
      }
      const detail = page.waitForResponse(res => res.url().endsWith(`/api/tower/findings/${id}`))
      await page.goto(`/app/tower/alerts/${id}`)
      expect((await detail).status()).toBe(404)
      await expect(page.getByText('El hallazgo no existe o no está en tu alcance.')).toBeVisible()
      await expect(page.getByTestId('error-page')).toHaveCount(0)
    })
  })
})
