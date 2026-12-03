import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs, pendingFinding, SLOT, type FindingItem } from './support/findings.ts'

// P2-5 human decision and P2-7 preservation (docs/dashboards/tower/03_pantallas.md, P2). Each test decides on a
// pending finding of its own group (support/findings.ts): the tests run in parallel and twice in a row.
const buttons = (page: Page) => page.getByTestId('decision-buttons')
/** A toast of vue-sonner (the trace can show the same text). */
const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: /^Notifications/ }).getByText(text)

async function openFinding(page: Page, finding: FindingItem) {
  await page.goto(`/app/tower/alerts/${finding.id}`)
  await expect(page.getByText(`${finding.code} · `)).toBeVisible()
}

test.describe('P2 Alertas: decisión humana', { tag: ['@p2', '@mutates'] }, () => {
  test('Confirmar hallazgo registra la decisión y bloquea los botones', { annotation: req('PUB-08', 'IA-13', 'KPI-12') }, async ({ page }) => {
    const finding = await pendingFinding(page, SLOT.confirm)
    await openFinding(page, finding)
    await buttons(page).getByRole('button', { name: 'Confirmar hallazgo' }).click()
    await expect(toast(page, 'Hallazgo confirmado')).toBeVisible()
    const summary = page.getByTestId('decision-summary')
    await expect(summary).toContainText('Confirmada')
    await expect(summary).toContainText('Decisión de Ana Admin')
    for (const name of ['Confirmar hallazgo', 'Descartar', 'Escalar a HSS BHP']) {
      await expect(buttons(page).getByRole('button', { name })).toBeDisabled()
    }
    await expect(buttons(page).getByRole('button', { name: 'Agregar nota' })).toBeEnabled()
    await expect(page.getByTestId('finding-trace')).toContainText('Ana Admin')
  })

  test('Descartar exige un motivo y guarda el motivo y la nota', { annotation: req('PUB-08', 'IA-13') }, async ({ page }) => {
    const finding = await pendingFinding(page, SLOT.dismiss)
    const note = `e2e-${Date.now()} reflejo en el casco`
    await openFinding(page, finding)
    await buttons(page).getByRole('button', { name: 'Descartar' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(`Descartar ${finding.code}`)
    const submit = dialog.getByRole('button', { name: 'Descartar hallazgo' })
    await expect(submit).toBeDisabled()
    await dialog.getByRole('combobox', { name: 'Motivo' }).click()
    await page.getByRole('option', { name: 'Falso positivo' }).click()
    await dialog.getByLabel('Nota (opcional)').fill(note)
    await submit.click()
    await expect(toast(page, 'Hallazgo descartado')).toBeVisible()
    const summary = page.getByTestId('decision-summary')
    await expect(summary).toContainText('Descartada · Falso positivo')
    await expect(summary).toContainText(note)
  })

  test('Cancelar el diálogo de descarte no registra una decisión', async ({ page }) => {
    const finding = await pendingFinding(page, SLOT.readOnly)
    await openFinding(page, finding)
    await buttons(page).getByRole('button', { name: 'Descartar' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.getByTestId('decision-summary')).toHaveCount(0)
    await expect(buttons(page).getByRole('button', { name: 'Confirmar hallazgo' })).toBeEnabled()
  })

  test('Escalar a HSS BHP pide destinatario y nota', { annotation: req('PUB-08', 'IA-13') }, async ({ page }) => {
    const finding = await pendingFinding(page, SLOT.escalate)
    const note = `e2e-${Date.now()} revisar el acceso norte`
    await openFinding(page, finding)
    await buttons(page).getByRole('button', { name: 'Escalar a HSS BHP' }).click()
    const dialog = page.getByRole('dialog')
    const submit = dialog.getByRole('button', { name: 'Escalar hallazgo' })
    await dialog.getByRole('combobox', { name: 'Destinatario' }).click()
    await page.getByRole('option', { name: 'HSS BHP · Jefe de área' }).click()
    await expect(submit).toBeDisabled()
    await dialog.getByLabel('Nota').fill(note)
    await submit.click()
    await expect(toast(page, 'Hallazgo escalado a HSS')).toBeVisible()
    const summary = page.getByTestId('decision-summary')
    await expect(summary).toContainText('Escalada a HSS · HSS BHP · Jefe de área')
    await expect(summary).toContainText(note)
  })

  test('Agregar nota deja el texto en la trazabilidad sin cambiar el estado', { annotation: req('PUB-09', 'DAT-03') }, async ({ page }) => {
    const finding = await pendingFinding(page, SLOT.note)
    const note = `e2e-${Date.now()} nota de turno`
    await openFinding(page, finding)
    await buttons(page).getByRole('button', { name: 'Agregar nota' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('button', { name: 'Agregar nota' })).toBeDisabled()
    await dialog.getByRole('textbox', { name: 'Nota' }).fill(note)
    await dialog.getByRole('button', { name: 'Agregar nota' }).click()
    await expect(toast(page, 'Nota agregada')).toBeVisible()
    await expect(page.getByTestId('finding-trace')).toContainText(note)
    await expect(buttons(page).getByRole('button', { name: 'Confirmar hallazgo' })).toBeEnabled()
  })

  test('Preservar evidencia pide un motivo y la retención queda como Preservada', { annotation: req('DAT-05', 'DAT-06', 'SEG-04') }, async ({ page }) => {
    const finding = await pendingFinding(page, SLOT.preserve, { unpreserved: true })
    await openFinding(page, finding)
    await page.getByRole('button', { name: 'Preservar evidencia' }).click()
    const dialog = page.getByRole('dialog')
    const submit = dialog.getByRole('button', { name: 'Preservar evidencia' })
    await expect(submit).toBeDisabled()
    await dialog.getByRole('combobox', { name: 'Motivo' }).click()
    await page.getByRole('option', { name: 'Investigación' }).click()
    await submit.click()
    await expect(toast(page, 'Evidencia preservada')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Evidencia preservada' })).toBeDisabled()
    await expect(page.getByTestId('finding-metadata')).toContainText('Preservada')
  })

  test('si otra persona decide primero, el detalle muestra su decisión', { annotation: req('PUB-08') }, async ({ page, baseURL }) => {
    const finding = await pendingFinding(page, SLOT.conflict)
    await openFinding(page, finding)
    // The analyst decides through the API while the admin has the detail open (the live feed is off in this test).
    const analyst = await apiAs('analyst', baseURL!)
    try {
      const res = await analyst.post(`/api/tower/findings/${finding.id}/decision`, { data: { decision: 'confirm' } })
      expect(res.status()).toBe(200)
    }
    finally {
      await analyst.dispose()
    }
    const conflict = page.waitForResponse(res => res.url().endsWith(`/api/tower/findings/${finding.id}/decision`))
    await buttons(page).getByRole('button', { name: 'Confirmar hallazgo' }).click()
    expect((await conflict).status()).toBe(409)
    await expect(toast(page, 'Otra persona registró una decisión antes. Se muestra su decisión.')).toBeVisible()
    await expect(page.getByTestId('decision-summary')).toContainText('Decisión de Andrés Analista')
    await expect(buttons(page).getByRole('button', { name: 'Confirmar hallazgo' })).toBeDisabled()
  })
})
