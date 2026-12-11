import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs } from './support/findings.ts'

// P8 · Reportes (docs/dashboards/tower/03_pantallas.md, P8). The simulated world has scheduled reports for the last
// 62 days. The tests check structure and behavior, not totals.
const rows = (page: Page) => page.locator('[data-testid^="report-RPT-"]')
const schedule = (page: Page) => page.getByTestId('report-schedule')
const preview = (page: Page) => page.getByTestId('report-preview')

interface ScheduleItem { type: string, time: string, language: string, recipients: string[], publishToSharePoint: boolean, active: boolean }

async function openReports(page: Page, query = '') {
  // The schedule form takes its values when /api/tower/report-schedules answers (watch in reports.vue). An answer
  // after the first edit resets the form: wait for it before any edit.
  const schedules = page.waitForResponse(res => res.url().endsWith('/api/tower/report-schedules') && res.request().method() === 'GET')
  await page.goto(`/app/tower/reports${query}`)
  await schedules
  await expect(rows(page).first()).toBeVisible()
}

async function choose(page: Page, select: string, option: string) {
  await page.getByRole('combobox', { name: select }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.describe('P8 Reportes', { tag: '@p8' }, () => {
  test('las pestañas de tipo cambian la lista y la URL y Time-lapse queda por definir', { annotation: req('VIS-09', 'VIS-10', 'VIS-11', 'VIS-12', 'KPI-05') }, async ({ page }) => {
    await openReports(page)
    await expect(page.getByTestId('tab-daily')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('kpi-05')).toContainText('KPI-05')
    await expect(rows(page).first()).toContainText('Reporte diario')

    for (const [tab, text] of [['weekly', 'Semanal'], ['monthly', 'Mensual'], ['hss_events', 'Eventos HSS'], ['availability', 'Disponibilidad']] as const) {
      // The list of the tab comes from the API. Without this wait, the rows of the tab of before are still on the page
      // and a check of "some row" passes or fails by speed. HSS events and availability have reports on demand only:
      // a new world has none.
      const listed = page.waitForResponse(res => new URL(res.url()).pathname === '/api/tower/reports' && new URL(res.url()).searchParams.get('type') === tab && res.ok())
      await page.getByTestId(`tab-${tab}`).click()
      const { items } = await (await listed).json() as { items: { id: string }[] }
      await expect(page).toHaveURL(new RegExp(`type=${tab}`))
      await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByRole('heading', { name: 'Reportes generados' })).toBeVisible()
      await expect(page.getByTestId(`tab-${tab}`)).toContainText(text)
      await expect(rows(page)).toHaveCount(items.length)
      if (items.length) await expect(page.getByTestId(`report-${items[0]!.id}`)).toBeVisible()
      else await expect(page.getByText('Sin reportes para este filtro.')).toBeVisible()
    }

    await page.getByTestId('tab-timelapse').click()
    await expect(page).toHaveURL(/type=timelapse/)
    await expect(page.getByTestId('timelapse-tbd')).toContainText('Por definir (TBD-14)')
    await expect(rows(page)).toHaveCount(0)
  })

  test('el filtro de entrega deja solo los reportes a tiempo y queda en la URL', { annotation: req('KPI-05', 'VIS-09') }, async ({ page }) => {
    await openReports(page)
    const filtered = page.waitForResponse(res => res.url().includes('/api/tower/reports?') && new URL(res.url()).searchParams.get('delivery') === 'on_time' && res.ok())
    await choose(page, 'Estado de entrega', 'A tiempo')
    await filtered
    await expect(page).toHaveURL(/delivery=on_time/)
    await expect(rows(page).first()).toBeVisible()
    for (const text of await rows(page).allTextContents()) expect(text).toMatch(/A tiempo|Generado a pedido/)

    await choose(page, 'Estado de entrega', 'Todas')
    await expect(page).not.toHaveURL(/delivery=/)
  })

  test('Ver muestra la vista previa y los 2 formatos se descargan', { annotation: req('VIS-09', 'DAT-11', 'DAT-12') }, async ({ page }) => {
    await openReports(page)
    // The first generated report is selected by default. Pick another one with the button "Ver".
    // Fix the row by its id: a report that another test generates in parallel moves the rows.
    const secondId = (await rows(page).filter({ hasText: /A tiempo/ }).nth(1).getAttribute('data-testid'))!
    const second = page.getByTestId(secondId)
    await second.getByRole('button', { name: /^Ver / }).click()
    await expect(second.getByRole('button', { name: /^Ver / })).toHaveAttribute('aria-pressed', 'true')
    const label = (await second.getByRole('button', { name: /^Ver / }).getAttribute('aria-label'))!.replace(/^Ver /, '')
    await expect(preview(page)).toContainText(label)
    await expect(preview(page).getByRole('term').first()).toBeVisible()
    await expect(preview(page).getByRole('listitem').first()).toBeVisible()

    const id = secondId.replace('report-', '')
    for (const format of ['pdf', 'xlsx'] as const) {
      const download = page.waitForEvent('download')
      await page.getByTestId(`download-${format}`).click()
      const file = await download
      expect(file.suggestedFilename()).toBe(`${id}.${format}`)
      expect((await readFile(await file.path())).length).toBeGreaterThan(100)
      await expect(page.getByText(`Descarga lista: ${id}.${format}. La descarga queda en la auditoría.`)).toBeVisible()
    }
  })

  test('la vista previa mantiene el reporte elegido si la respuesta del reporte anterior llega después', { annotation: req('VIS-09') }, async ({ page }) => {
    // Hold the detail of the report selected by default until the detail of the chosen report is on the page.
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let heldUrl = ''
    await page.route(/\/api\/tower\/reports\/RPT-[^/?]+$/, async (route) => {
      if (!heldUrl) {
        heldUrl = route.request().url()
        await held
      }
      await route.continue()
    })
    await openReports(page)
    const secondId = (await rows(page).filter({ hasText: /A tiempo/ }).nth(1).getAttribute('data-testid'))!
    const second = page.getByTestId(secondId)
    await second.getByRole('button', { name: /^Ver / }).click()
    const label = (await second.getByRole('button', { name: /^Ver / }).getAttribute('aria-label'))!.replace(/^Ver /, '')
    await expect(preview(page)).toContainText(label)

    expect(heldUrl).not.toContain(secondId.replace('report-', ''))
    const late = page.waitForResponse(res => res.url() === heldUrl)
    release()
    await late
    // 2 frames: the page had time to draw the late answer, if it used it.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
    await expect(preview(page)).toContainText(label)
    await expect(preview(page).getByTestId('download-pdf')).toBeVisible()
  })

  test('el formulario de programación valida la hora y los destinatarios', { annotation: req('VIS-09', 'VIS-15') }, async ({ page }) => {
    await openReports(page, '?type=daily')
    const form = schedule(page)
    const save = page.getByTestId('schedule-save')
    await expect(form).toContainText('Programación · diario')
    await expect(save).toBeEnabled()

    // Remove every recipient profile: the form asks for one.
    const selected = form.getByRole('button', { pressed: true })
    while (await selected.count()) await selected.first().click()
    await expect(form.getByRole('alert')).toContainText('Elige al menos un perfil de destinatarios.')
    await expect(save).toBeDisabled()
    await form.getByRole('button', { name: 'Torre de Control' }).click()
    await expect(form.getByRole('alert')).toHaveCount(0)
    await expect(save).toBeEnabled()
    await expect(form.getByText('Los destinatarios son perfiles. No se escriben nombres de personas.')).toBeVisible()
    await expect(form.getByTestId('schedule-delivery-note')).toContainText('no están conectados')
  })

  test('el administrador guarda la programación semanal y queda guardada', { tag: '@mutates', annotation: req('VIS-09', 'VIS-15', 'VIS-17') }, async ({ page, baseURL }) => {
    const api = await apiAs('admin', baseURL!)
    const before = ((await (await api.get('/api/tower/report-schedules')).json()) as { items: ScheduleItem[] }).items.find(s => s.type === 'weekly')!
    try {
      await openReports(page, '?type=weekly')
      const form = schedule(page)
      await expect(form).toContainText('Programación · semanal')
      await form.getByLabel('Hora', { exact: true }).fill('07:15')
      // The list of the select can open outside the viewport (form at the bottom of the page): choose with the keyboard.
      await form.getByRole('combobox', { name: 'Idioma' }).click()
      const option = page.getByRole('option', { name: before.language === 'es' ? 'Inglés' : 'Español', exact: true })
      await option.focus()
      await page.keyboard.press('Enter')
      await expect(form.getByRole('combobox', { name: 'Idioma' })).toContainText(before.language === 'es' ? 'Inglés' : 'Español')
      const contracts = form.getByRole('button', { name: 'Contratos' })
      const wasOn = before.recipients.includes('role:contracts')
      await contracts.click()
      await expect(contracts).toHaveAttribute('aria-pressed', String(!wasOn))
      await form.getByRole('switch', { name: 'Publicar copia en SharePoint' }).click()
      await form.getByRole('switch', { name: 'Programación activa' }).click()

      const saved = page.waitForResponse(res => res.url().endsWith('/api/tower/report-schedules') && res.request().method() === 'PUT')
      await page.getByTestId('schedule-save').click()
      const response = await saved
      expect(response.ok()).toBe(true)
      expect(response.request().postDataJSON()).toMatchObject({
        type: 'weekly',
        time: 'lunes 07:15',
        language: before.language === 'es' ? 'en' : 'es',
        publishToSharePoint: !before.publishToSharePoint,
        active: !before.active,
      })
      await expect(page.getByText('Programación guardada. Aplica desde el próximo ciclo.')).toBeVisible()
      await expect(form.getByText(before.active ? 'Inactiva' : 'Activa', { exact: true })).toBeVisible()

      await openReports(page, '?type=weekly')
      await expect(schedule(page).getByLabel('Hora', { exact: true })).toHaveValue('07:15')
      await expect(schedule(page).getByRole('switch', { name: 'Programación activa' })).toHaveAttribute('aria-checked', String(!before.active))
    }
    finally {
      // Restore the schedule: the other tests and the next runs start from the same values.
      const { type, time, language, recipients, publishToSharePoint, active } = before
      const restored = await api.put('/api/tower/report-schedules', { data: { type, time, language, recipients, publishToSharePoint, active } })
      expect(restored.ok()).toBe(true)
      await api.dispose()
    }
  })

  test('Generar ahora crea un reporte a pedido y espera hasta que queda generado', { tag: '@mutates', annotation: req('VIS-09', 'KPI-05', 'DAT-11') }, async ({ page }) => {
    await openReports(page, '?type=weekly')
    const generated = page.waitForResponse(res => res.url().endsWith('/api/tower/reports/generate') && res.request().method() === 'POST')
    await page.getByTestId('generate-now').click()
    const response = await generated
    // The app keeps 50 on-demand reports at most until `make reset`: at the limit it answers 409.
    test.skip(response.status() === 409, 'the limit of on-demand reports is reached')
    expect(response.status()).toBe(202)
    const { reportId } = await response.json() as { jobId: string, reportId: string }
    await expect(page.getByText('Reporte en generación. Aparece en la lista en unos segundos.')).toBeVisible()

    // The job takes 4 s and the page reads the list again after 5 s: wait for the state of the row.
    const row = page.getByTestId(`report-${reportId}`)
    await expect(row).toBeVisible()
    await expect(row).toContainText('Generado a pedido', { timeout: 20_000 })
    await expect(row.getByRole('button', { name: /^Ver / })).toBeVisible()
  })

  for (const persona of ['analyst', 'viewer'] as const) {
    test.describe(`rol ${persona}`, () => {
      test.use({ persona })

      test('ve la programación deshabilitada y sin Generar ahora', { annotation: req('SEG-02', 'VIS-14') }, async ({ page }) => {
        await openReports(page)
        const form = schedule(page)
        await expect(form).toContainText('Solo el administrador puede cambiar la programación.')
        await expect(form.getByLabel('Hora', { exact: true })).toBeDisabled()
        await expect(form.getByRole('combobox', { name: 'Idioma' })).toBeDisabled()
        await expect(form.getByRole('switch', { name: 'Publicar copia en SharePoint' })).toBeDisabled()
        await expect(form.getByRole('switch', { name: 'Programación activa' })).toBeDisabled()
        for (const role of await form.getByRole('button', { name: /HSS BHP|Torre de Control|Supervisión EPCM|Project Controls|Contratos/ }).all()) await expect(role).toBeDisabled()
        await expect(page.getByTestId('generate-now')).toHaveCount(0)
        await expect(page.getByTestId('schedule-save')).toHaveCount(0)
        // The role can read the reports: the preview and the downloads work.
        await expect(preview(page).getByRole('button', { name: /^Descargar / }).first()).toBeVisible()
      })
    })
  }

  test.describe('analista con alcance P-01 y P-02', () => {
    test.use({ persona: 'scoped' })

    test('ve la lista pero no la vista previa ni las descargas', { annotation: req('SEG-02', 'ALC-03') }, async ({ page }) => {
      await openReports(page)
      await expect(page.getByTestId('reports-scope-note')).toContainText('Tu alcance no incluye todos los puntos')
      await expect(preview(page)).toContainText('La vista previa necesita acceso a todos los puntos.')
      await expect(page.getByTestId('download-pdf')).toHaveCount(0)
    })
  })
})
