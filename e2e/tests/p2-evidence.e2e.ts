import { expect, req, test } from '../fixtures/test.ts'
import { findingWithEvidence } from './support/findings.ts'

// P2-3 evidence viewer and P2-7 export (docs/dashboards/tower/03_pantallas.md, P2). The evidence comes from the
// simulated edge: only the findings of the current simulator run have a file (findingWithEvidence).
test.describe('P2 Alertas: evidencia', { tag: '@p2' }, () => {
  test('el visor muestra la imagen anonimizada con recuadros que se pueden ocultar', { annotation: req('PUB-04', 'PRI-01', 'PRI-03') }, async ({ page }) => {
    const finding = await findingWithEvidence(page)
    await page.goto(`/app/tower/alerts/${finding.id}`)
    const image = page.getByTestId('evidence-image')
    await expect(image).toHaveAttribute('alt', `Evidencia anonimizada de ${finding.code}`)
    await expect(image).toBeVisible()
    await expect(page.getByText('anonimizada en el borde')).toBeVisible()
    await expect(page.getByTestId('evidence-box').first()).toBeVisible()

    const boxes = page.getByRole('switch', { name: 'Recuadros' })
    await boxes.click()
    await expect(boxes).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('evidence-box')).toHaveCount(0)
    await boxes.click()
    await expect(page.getByTestId('evidence-box').first()).toBeVisible()
  })

  test('Ampliar abre la imagen en un diálogo', { annotation: req('PUB-04') }, async ({ page }) => {
    const finding = await findingWithEvidence(page)
    await page.goto(`/app/tower/alerts/${finding.id}`)
    await expect(page.getByTestId('evidence-image')).toBeVisible()
    await page.getByRole('button', { name: 'Ampliar' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(`${finding.code} · `)
    await expect(dialog.getByRole('img', { name: `Evidencia anonimizada de ${finding.code}` })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  test('la imagen ampliada tiene zoom: botones, clic, arrastre, hallazgo, teclas y restablecer', { annotation: req('PUB-04', 'PRI-01') }, async ({ page }) => {
    const finding = await findingWithEvidence(page)
    await page.goto(`/app/tower/alerts/${finding.id}`)
    await expect(page.getByTestId('evidence-image')).toBeVisible()
    await page.getByRole('button', { name: 'Ampliar' }).click()
    const dialog = page.getByRole('dialog')
    const level = dialog.getByTestId('evidence-zoom-level')
    const viewport = dialog.getByTestId('evidence-zoom')
    const image = dialog.getByRole('img', { name: `Evidencia anonimizada de ${finding.code}` })
    await expect(level).toHaveText('100 %')
    await expect(dialog.getByRole('button', { name: 'Alejar' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Restablecer' })).toBeDisabled()

    await dialog.getByRole('button', { name: 'Acercar', exact: true }).click()
    await expect(level).toHaveText('150 %')
    // The image is 1.5 times its frame. Both are measured now: the dialog opens with an animation that changes its size.
    await expect.poll(async () => (await image.boundingBox())!.width / (await viewport.boundingBox())!.width).toBeCloseTo(1.5, 2)
    await dialog.getByRole('button', { name: 'Alejar' }).click()
    await expect(level).toHaveText('100 %')

    // One click on the image enlarges at once. With Shift it reduces. A drag moves the image and does not zoom.
    const size = (await viewport.boundingBox())!
    await viewport.click({ position: { x: size.width * 0.75, y: size.height * 0.5 } })
    await expect(level).toHaveText('200 %')
    const before = (await image.boundingBox())!
    await page.mouse.move(size.x + size.width * 0.5, size.y + size.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(size.x + size.width * 0.4, size.y + size.height * 0.45, { steps: 5 })
    await page.mouse.up()
    await expect(level).toHaveText('200 %')
    expect((await image.boundingBox())!.x).toBeLessThan(before.x - 20)
    await viewport.click({ position: { x: size.width * 0.5, y: size.height * 0.5 }, modifiers: ['Shift'] })
    await expect(level).toHaveText('100 %')

    // The box of the finding goes to the centre of the frame, enlarged.
    await dialog.getByRole('button', { name: 'Acercar al hallazgo' }).click()
    await expect(level).not.toHaveText('100 %')
    const frame = (await viewport.boundingBox())!
    const box = (await dialog.getByTestId('evidence-zoom-target').boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(frame.x - 1)
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 1)
    expect(box.y).toBeGreaterThanOrEqual(frame.y - 1)
    expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height + 1)

    // Keys on the frame: 0 restores, + enlarges. The wheel enlarges too.
    await viewport.focus()
    await page.keyboard.press('0')
    await expect(level).toHaveText('100 %')
    await page.keyboard.press('+')
    await expect(level).toHaveText('150 %')
    await viewport.hover()
    await page.mouse.wheel(0, -200)
    await expect(level).not.toHaveText('150 %')
    await dialog.getByRole('button', { name: 'Restablecer' }).click()
    await expect(level).toHaveText('100 %')
    await expect(image).toBeVisible()
  })

  test('el botón Clip cambia al clip con avance por cuadro y vuelve a la imagen', { annotation: req('PUB-04') }, async ({ page }) => {
    const finding = await findingWithEvidence(page)
    await page.goto(`/app/tower/alerts/${finding.id}`)
    await expect(page.getByTestId('evidence-image')).toBeVisible()
    await page.getByRole('button', { name: 'Clip ±10 s' }).click()
    await expect(page.getByRole('button', { name: 'Cuadro anterior' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cuadro siguiente' })).toBeVisible()
    await expect(page.getByRole('switch', { name: 'Recuadros' })).toBeHidden()
    // The clip may still be on its way from the edge: the viewer shows the video or its state, never the image.
    await expect(page.locator('video').or(page.getByTestId('evidence-state'))).toBeVisible()
    await expect(page.getByTestId('evidence-image')).toBeHidden()

    await page.getByRole('button', { name: 'Imagen' }).click()
    await expect(page.getByTestId('evidence-image')).toBeVisible()
  })

  test('sin archivo en el borde, el visor muestra el motivo y no permite ampliar', { annotation: req('PUB-04') }, async ({ page }) => {
    // The simulated edge keeps the evidence of all its findings: the test gives the answer of an edge without the file.
    await page.route('**/evidence/image/status', route => route.fulfill({
      status: 404,
      json: { state: 'not_found', reason: 'El borde no tiene la evidencia de este hallazgo.', code: 'not_found', url: null },
    }))
    await page.goto('/app/tower/alerts?period=30d')
    await page.getByTestId('finding-row').first().click()
    const state = page.getByTestId('evidence-state')
    await expect(state).toHaveAttribute('data-state', 'problem')
    await expect(state).toHaveAttribute('data-problem', 'not_found')
    await expect(state).toContainText('Evidencia no encontrada')
    await expect(page.getByRole('button', { name: 'Ampliar' })).toBeDisabled()
    await expect(page.getByTestId('finding-metadata')).toBeVisible()
  })

  test('mientras el borde envía el archivo, el visor muestra Evidencia en camino y los metadatos', { annotation: req('PUB-04', 'PUB-05') }, async ({ page }) => {
    await page.route('**/evidence/image/status', route => route.fulfill({ status: 202, json: { state: 'pending', url: null, retryAfterSeconds: 1 } }))
    await page.goto('/app/tower/alerts?period=30d')
    await page.getByTestId('finding-row').first().click()
    const state = page.getByTestId('evidence-state')
    await expect(state).toHaveAttribute('data-state', 'pending')
    await expect(state).toContainText('Evidencia en camino…')
    await expect(page.getByTestId('finding-metadata')).toBeVisible()
  })

  test('Exportar evidencia pide un motivo y descarga el archivo con marca de agua', { tag: '@mutates', annotation: req('DAT-11', 'SEG-04') }, async ({ page }) => {
    const finding = await findingWithEvidence(page)
    await page.goto(`/app/tower/alerts/${finding.id}`)
    await expect(page.getByTestId('evidence-image')).toBeVisible()
    await page.getByRole('button', { name: 'Exportar evidencia' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(`Exportar evidencia de ${finding.code}`)
    const generate = dialog.getByRole('button', { name: 'Generar archivo' })
    await dialog.getByLabel('Motivo').fill('abc')
    await expect(generate).toBeDisabled()
    await dialog.getByLabel('Motivo').fill(`prueba e2e-${Date.now()}`)
    const download = page.waitForEvent('download')
    await generate.click()
    expect((await download).suggestedFilename()).toMatch(/\.jpe?g$/)
    await expect(page.getByText(/^Archivo .* generado\. La exportación EXP-\d{4}-\d{6,}/)).toBeVisible()
    await expect(dialog).toBeHidden()
  })
})
