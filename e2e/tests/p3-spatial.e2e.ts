import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { expectEventTypeIcons } from './support/event-types.ts'

// P3 · Vista espacial (docs/dashboards/tower/03_pantallas.md, P3). The data come from the live simulated world: the
// tests check structure and behavior, not totals. They use 7 days: the current shift can start without events.
const PLAN_URL = '/app/tower/spatial?pointId=P-02&period=7d'
const plan = (page: Page) => page.getByTestId('site-plan')
const eventRows = (page: Page) => page.getByRole('list', { name: 'Eventos visibles en el plano' }).getByRole('listitem')
const viewBox = async (page: Page) => (await plan(page).getAttribute('viewBox'))!.split(' ').map(Number) as [number, number, number, number]
const counts = async (page: Page) => {
  const [, visible, total] = (await page.getByTestId('visible-count').textContent())?.match(/(\d+) de (\d+)/) ?? []
  return { visible: Number(visible), total: Number(total) }
}

async function openPlan(page: Page) {
  await page.goto(PLAN_URL)
  await expect(page.getByTestId('visible-count')).toBeVisible()
  await expect(plan(page)).toBeVisible()
}

test.describe('P3 Vista espacial', { tag: '@p3' }, () => {
  test('cambiar el punto carga su plano y queda en la URL', { annotation: req('VIS-08', 'ALC-03') }, async ({ page }) => {
    await openPlan(page)
    await expect(page.getByRole('heading', { name: 'Plano de P-02' })).toBeVisible()
    await page.getByRole('combobox', { name: 'Punto' }).click()
    // Only activated points are in the list.
    await expect(page.getByRole('option')).toHaveCount(4)
    await page.getByRole('option', { name: /^P-03 · / }).click()
    await expect(page).toHaveURL(/pointId=P-03/)
    await expect(page.getByRole('heading', { name: 'Plano de P-03' })).toBeVisible()
    await expect(plan(page)).toHaveAttribute('aria-label', /^Plano de P-03:/)
  })

  test('cada capa del plano se activa y se desactiva con su botón', { annotation: req('VIS-08', 'DET-04') }, async ({ page }) => {
    await openPlan(page)
    const layer = (name: string) => plan(page).locator(`[data-layer="${name}"]`)
    const button = (name: string) => page.getByTestId(`layer-${name}`)

    // Default: zones, coverage and events on. The heat map starts off.
    for (const name of ['zones', 'coverage', 'events']) await expect(button(name)).toHaveAttribute('aria-pressed', 'true')
    await expect(button('heatmap')).toHaveAttribute('aria-pressed', 'false')
    await expect(layer('heatmap')).toHaveCount(0)

    await button('heatmap').click()
    await expect(button('heatmap')).toHaveAttribute('aria-pressed', 'true')
    await expect(layer('heatmap')).toHaveCount(1)
    await expect(page.getByRole('list', { name: 'Leyenda' })).toContainText('Densidad de hallazgos')

    for (const name of ['zones', 'coverage', 'events']) {
      await button(name).click()
      await expect(button(name)).toHaveAttribute('aria-pressed', 'false')
      await expect(layer(name)).toHaveCount(0)
    }
    await button('zones').click()
    await expect(layer('zones')).toHaveCount(1)
  })

  test('acercar, alejar, mover y restablecer el plano', { annotation: req('VIS-08') }, async ({ page }) => {
    await openPlan(page)
    const zoomIn = page.getByRole('button', { name: 'Acercar' })
    const zoomOut = page.getByRole('button', { name: 'Alejar' })
    const reset = page.getByRole('button', { name: 'Restablecer' })
    const [x0, y0, w0] = await viewBox(page)
    await expect(zoomOut).toBeDisabled()
    await expect(reset).toBeDisabled()

    await zoomIn.click()
    await zoomIn.click()
    await expect.poll(async () => (await viewBox(page))[2]).toBeLessThan(w0)
    await expect(reset).toBeEnabled()
    const [, , wZoomed] = await viewBox(page)

    // Drag the plan: the view moves and keeps its zoom.
    const box = (await plan(page).boundingBox())!
    const start = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.3 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 60, start.y + 40, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await viewBox(page))[0] !== x0 || (await viewBox(page))[1] !== y0).toBe(true)
    expect((await viewBox(page))[2]).toBe(wZoomed)

    await zoomOut.click()
    await expect.poll(async () => (await viewBox(page))[2]).toBeGreaterThan(wZoomed)

    await reset.click()
    await expect.poll(async () => (await viewBox(page)).slice(0, 3)).toEqual([x0, y0, w0])
    await expect(reset).toBeDisabled()

    // Keyboard: "+" zooms in with the plan focused.
    await plan(page).focus()
    await page.keyboard.press('+')
    await expect.poll(async () => (await viewBox(page))[2]).toBeLessThan(w0)
  })

  test('la línea de tiempo acumula eventos hasta la hora elegida', { annotation: req('VIS-08', 'DET-14') }, async ({ page }) => {
    await openPlan(page)
    const slider = page.getByRole('slider', { name: 'Hora de la línea de tiempo' })
    const cursor = page.getByTestId('timeline-cursor')
    const full = await counts(page)
    expect(full.total).toBeGreaterThan(0)
    expect(full.visible).toBe(full.total)
    const endText = await cursor.textContent()

    await slider.fill('0')
    await expect(page.getByTestId('visible-count')).toHaveText(`0 de ${full.total}`)
    await expect(page.getByText('Sin eventos hasta la hora elegida')).toBeVisible()
    await expect(cursor).not.toHaveText(endText!)

    const max = await slider.getAttribute('max')
    await slider.fill(String(Math.floor(Number(max) / 2)))
    await expect.poll(async () => (await counts(page)).visible).toBeGreaterThan(0)
    expect((await counts(page)).visible).toBeLessThan(full.total)
    await expect(eventRows(page)).toHaveCount((await counts(page)).visible)

    await slider.fill(max!)
    await expect(page.getByTestId('visible-count')).toHaveText(`${full.total} de ${full.total}`)
  })

  test('Reproducir avanza la hora y Pausar la detiene', { annotation: req('VIS-08') }, async ({ page }) => {
    await openPlan(page)
    const slider = page.getByRole('slider', { name: 'Hora de la línea de tiempo' })
    const cursor = page.getByTestId('timeline-cursor')
    await slider.fill('0')
    const start = await cursor.textContent()

    await page.getByRole('button', { name: 'Reproducir la línea de tiempo' }).click()
    const pause = page.getByRole('button', { name: 'Pausar la línea de tiempo' })
    await expect(pause).toBeVisible()
    // The timer moves the cursor 1 step each second.
    await expect(cursor).not.toHaveText(start!)
    await pause.click()
    await expect(page.getByRole('button', { name: 'Reproducir la línea de tiempo' })).toBeVisible()
    const paused = await cursor.textContent()
    // After the pause the cursor stays: the next second does not move it.
    await expect(cursor).toHaveText(paused!)
    await expect(page.getByRole('slider', { name: 'Hora de la línea de tiempo' })).toHaveAttribute('aria-valuetext', paused!)
  })

  test('el turno Día y Noche cambia la consulta y la URL', { annotation: req('DET-12', 'DET-14') }, async ({ page }) => {
    await openPlan(page)
    const group = page.getByRole('group', { name: 'Turno de la línea de tiempo' })
    const shift = (value: string) => page.waitForResponse(res => res.url().includes('/api/tower/spatial?') && new URL(res.url()).searchParams.get('shift') === value && res.ok())
    const day = shift('day')
    await group.getByRole('button', { name: 'Día' }).click()
    await day
    await expect(page).toHaveURL(/shift=day/)
    await expect(group.getByRole('button', { name: 'Día' })).toHaveAttribute('aria-pressed', 'true')

    const night = shift('night')
    await group.getByRole('button', { name: 'Noche' }).click()
    await night
    await expect(page).toHaveURL(/shift=night/)
    await expect(group.getByRole('button', { name: 'Noche' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('cada evento de la lista muestra el ícono de su tipo', async ({ page }) => {
    await openPlan(page)
    await expectEventTypeIcons(eventRows(page))
  })

  test('elegir un evento en la lista o en el plano lo marca en los dos', { annotation: req('VIS-08') }, async ({ page }) => {
    await openPlan(page)
    await expect(eventRows(page).first()).toBeVisible()
    const first = eventRows(page).first().getByRole('button', { name: /^\d{2}:\d{2}/ })
    const code = (await eventRows(page).first().textContent())?.match(/H-\d{5,}/)?.[0] ?? ''
    expect(code).not.toBe('')

    await first.click()
    await expect(first).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId(`plan-event-${code}`)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('selected-event')).toContainText(code)

    // Select another event from the plan with the keyboard: markers can overlap, so a mouse click may hit a neighbor.
    const other = eventRows(page).nth(1)
    const otherCode = (await other.textContent())?.match(/H-\d{5,}/)?.[0] ?? ''
    expect(otherCode).not.toBe(code)
    await page.getByTestId(`plan-event-${otherCode}`).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(`plan-event-${otherCode}`)).toHaveAttribute('aria-pressed', 'true')
    await expect(other.getByRole('button', { name: /^\d{2}:\d{2}/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(first).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('selected-event')).toContainText(otherCode)

    // The same marker again clears the selection.
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('selected-event')).toHaveCount(0)
  })

  test('Revisar abre el hallazgo en Alertas', { annotation: req('VIS-08', 'PUB-08') }, async ({ page }) => {
    await openPlan(page)
    await expect(eventRows(page).first()).toBeVisible()
    const code = (await eventRows(page).first().textContent())?.match(/H-\d{5,}/)?.[0] ?? ''
    await eventRows(page).first().getByRole('link', { name: `Revisar ${code} en Alertas` }).click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\/[0-9a-f-]{36}$/)
    await expect(page.getByText(`${code} · `)).toBeVisible()

    await openPlan(page)
    await eventRows(page).first().getByRole('button', { name: /^\d{2}:\d{2}/ }).click()
    await page.getByTestId('selected-event').getByRole('link', { name: /Revisar en Alertas/ }).click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\/[0-9a-f-]{36}$/)
  })

  test('el filtro de zona resalta la zona y se puede quitar', { annotation: req('DET-04', 'VIS-08') }, async ({ page }) => {
    await page.goto(PLAN_URL)
    const zones = plan(page).locator('[data-layer="zones"] polygon')
    await expect(zones.first()).toBeVisible()
    const zoneId = await page.request.get('/api/tower/spatial?pointId=P-02&period=7d').then(async r => (await r.json() as { zones: { id: string }[] }).zones[0]!.id)

    await page.goto(`${PLAN_URL}&zoneIds=${zoneId}`)
    const clear = page.getByRole('button', { name: 'Quitar filtro de zona' })
    await expect(clear).toBeVisible()
    await clear.click()
    await expect(page).not.toHaveURL(/zoneIds=/)
    await expect(clear).toHaveCount(0)
  })
})
