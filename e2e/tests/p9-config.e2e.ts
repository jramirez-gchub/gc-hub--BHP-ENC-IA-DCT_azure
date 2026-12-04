import { readFile } from 'node:fs/promises'
import type { APIRequestContext, Browser, Page, Request, Response } from '@playwright/test'
import { PERSONAS } from '../fixtures/personas.ts'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs } from './support/findings.ts'

// P9 · Configuración (docs/dashboards/tower/03_pantallas.md, P9): tabs, event rules, users, models, edge releases and
// audit. The zones are in p9-zones.e2e.ts. The tests that change data restore it in `finally`.
const TABS = [['zones', 'Zonas y polígonos'], ['rules', 'Reglas de eventos'], ['users', 'Usuarios y roles'], ['models', 'Modelos y versiones'], ['releases', 'Versiones del borde'], ['audit', 'Auditoría']] as const

interface EventRule { id: string, label: string, severity: 'critical' | 'non_critical', minConfidence: number, active: boolean, params?: { distanceM?: number }, draft?: boolean }
interface ScopedUser { sub: string, name: string, pointScope: 'all' | string[] }

/** Viewer of the development IdP that no other test uses. Only the scope test changes it. */
const EXTRA_USER = { sub: 'e2e-alcance', name: 'Usuario E2E Alcance' } as const

/**
 * Signs in as EXTRA_USER: the development IdP (mock-oauth2-server) takes the user name and the claims from the form, so
 * the test rewrites the form of the viewer before it sends it. The app records the user at its first request.
 * Costs 2 requests of the /auth limit.
 */
async function signInExtraUser(browser: Browser, baseURL: string) {
  // Inside a test, browser.newContext() takes the `use` options too, the session of the persona included: start empty.
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  try {
    const page = await context.newPage()
    await page.route('**/api/tower/stream**', route => route.fulfill({ status: 204 }))
    await page.goto('/login?returnTo=/app/tower')
    await page.getByTestId('login-button').click()
    const button = page.getByRole('button', { name: PERSONAS.viewer.button })
    await button.evaluate((el, user) => {
      const form = el.closest('form')!
      form.querySelector<HTMLInputElement>('input[name="username"]')!.value = user.sub
      form.querySelector<HTMLInputElement>('input[name="claims"]')!.value = JSON.stringify({ name: user.name, email: `${user.sub}@gchub.local`, roles: ['viewer'] })
    }, EXTRA_USER)
    await button.click()
    await page.waitForURL(url => url.pathname.startsWith('/app/tower'))
    await expect(page.getByTestId('user-menu')).toContainText(EXTRA_USER.name)
  }
  finally {
    await context.close()
  }
}

async function rulesOf(api: APIRequestContext): Promise<EventRule[]> {
  return ((await (await api.get('/api/tower/event-rules')).json()) as { items: EventRule[] }).items
}

async function restoreRule(api: APIRequestContext, rule: EventRule) {
  const data = { id: rule.id, severity: rule.severity, minConfidence: rule.minConfidence, active: rule.active, ...(rule.params?.distanceM !== undefined ? { distanceM: rule.params.distanceM } : {}) }
  expect((await api.put('/api/tower/event-rules', { data })).ok()).toBe(true)
}

async function choose(page: Page, select: string, option: string) {
  await page.getByRole('combobox', { name: select }).click()
  // A select list can open outside the viewport: choose with the keyboard.
  const target = page.getByRole('option', { name: option, exact: true })
  await target.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('combobox', { name: select })).toContainText(option)
}

test.describe('P9 Configuración', { tag: '@p9' }, () => {
  test('las 6 pestañas cambian la sección y la URL', { annotation: req('VIS-14', 'SEG-02') }, async ({ page }) => {
    await page.goto('/app/tower/config/zones')
    await expect(page.getByRole('navigation', { name: 'Pestañas de configuración' }).getByRole('link')).toHaveCount(TABS.length)
    for (const [tab, label] of TABS) {
      await page.getByTestId(`config-tab-${tab}`).click()
      await expect(page).toHaveURL(new RegExp(`/app/tower/config/${tab}$`))
      await expect(page.getByTestId(`config-tab-${tab}`)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId(`config-tab-${tab}`)).toHaveText(label)
    }
    await expect(page.getByRole('heading', { name: 'Auditoría' })).toBeVisible()
  })

  test('una pestaña que no existe muestra la página 404', { annotation: req('SEG-02') }, async ({ page }) => {
    await page.goto('/app/tower/config/otra')
    await expect(page.getByTestId('error-page')).toContainText('Esta página no existe')
  })

  test('Modelos muestra la versión activa por punto, las reglas y el historial, solo para leer', { annotation: req('IA-11', 'ARQ-14') }, async ({ page }) => {
    await page.goto('/app/tower/config/models')
    const byPoint = page.getByRole('table').first()
    await expect(byPoint.getByRole('row').filter({ hasText: 'P-01' })).toContainText(/epp-v\d/)
    await expect(page.getByText('Versiones de reglas')).toBeVisible()
    const history = page.getByRole('table').nth(1)
    await expect(history.getByRole('row').filter({ hasText: /epp-v[\d.]+\s*Detector\s*Activo/ })).toHaveCount(1)
    await expect(history.getByRole('row').filter({ hasText: /epp-v[\d.]+\s*Detector\s*Retirado/ }).first()).toBeVisible()
    // Read only: no button, input or select in the tab.
    await expect(page.locator('main').getByRole('button', { name: /Editar|Guardar|Publicar/ })).toHaveCount(0)
  })

  test.describe('reglas de eventos', () => {
    test.describe.configure({ mode: 'serial' })

    test('el diálogo de edición valida la confianza mínima y Cancelar no guarda', { annotation: req('DET-15', 'DET-10') }, async ({ page }) => {
      const puts: Request[] = []
      page.on('request', r => r.method() === 'PUT' && r.url().endsWith('/api/tower/event-rules') && puts.push(r))
      await page.goto('/app/tower/config/rules')
      await expect(page.getByText('Lista propuesta · por acordar (TBD-02)')).toBeVisible()
      const row = page.getByTestId('rule-row-person_vehicle_proximity')
      await expect(row).toContainText(/distancia: \d+ m/)
      await row.getByRole('button', { name: /^Editar la regla / }).click()

      const dialog = page.getByTestId('rule-dialog')
      await expect(dialog.getByLabel('Distancia en metros (1 a 50)')).toBeVisible()
      const confidence = dialog.getByLabel('Confianza mínima (0,50 a 0,99)')
      for (const value of ['0.4', '1']) {
        await confidence.fill(value)
        await expect(dialog.getByRole('alert')).toHaveText('Usa un valor entre 0,50 y 0,99.')
        await expect(dialog.getByTestId('rule-save')).toBeDisabled()
      }
      await confidence.fill('0.99')
      await expect(dialog.getByRole('alert')).toHaveCount(0)
      await expect(dialog.getByTestId('rule-save')).toBeEnabled()
      await dialog.getByRole('button', { name: 'Cancelar' }).click()
      await expect(dialog).toHaveCount(0)
      expect(puts).toHaveLength(0)

      // A rule without distance has no distance field.
      await page.getByTestId('rule-row-no_helmet').getByRole('button', { name: /^Editar la regla / }).click()
      await expect(page.getByTestId('rule-dialog').getByLabel('Confianza mínima (0,50 a 0,99)')).toBeVisible()
      await expect(page.getByTestId('rule-dialog').getByLabel('Distancia en metros (1 a 50)')).toHaveCount(0)
    })

    test('editar severidad, confianza y estado guarda la regla', { tag: '@mutates', annotation: req('DET-10', 'DET-15', 'OPS-12', 'SEG-04') }, async ({ page, baseURL }) => {
      // "Uso de celular" goes only to the daily report: a short change does not disturb the other tests.
      const api = await apiAs('admin', baseURL!)
      const before = (await rulesOf(api)).find(r => r.id === 'phone_use')!
      try {
        await page.goto('/app/tower/config/rules')
        const row = page.getByTestId('rule-row-phone_use')
        await row.getByRole('button', { name: /^Editar la regla / }).click()
        const dialog = page.getByTestId('rule-dialog')
        const severity = before.severity === 'critical' ? 'No crítico' : 'Crítico'
        await choose(page, 'Severidad', severity)
        await dialog.getByLabel('Confianza mínima (0,50 a 0,99)').fill('0.91')
        await dialog.getByRole('switch').click()
        await expect(dialog.getByRole('switch')).toHaveAttribute('aria-checked', String(!before.active))

        const saved = page.waitForResponse(res => res.url().endsWith('/api/tower/event-rules') && res.request().method() === 'PUT')
        await dialog.getByTestId('rule-save').click()
        const response = await saved
        expect(response.ok()).toBe(true)
        expect(response.request().postDataJSON()).toEqual({ id: 'phone_use', severity: before.severity === 'critical' ? 'non_critical' : 'critical', minConfidence: 0.91, active: !before.active })
        await expect(page.getByText('Regla guardada. El cambio queda en la auditoría.')).toBeVisible()
        await expect(dialog).toHaveCount(0)
        await expect(row).toContainText(severity)
        await expect(row).toContainText('0,91')
        await expect(row).toContainText(before.active ? 'Inactiva' : 'Activa')
      }
      finally {
        await restoreRule(api, before)
        await api.dispose()
      }
    })

    test('editar la distancia de la regla persona-equipo la muestra en la tabla', { tag: '@mutates', annotation: req('DET-15', 'OPS-12') }, async ({ page, baseURL }) => {
      const api = await apiAs('admin', baseURL!)
      const before = (await rulesOf(api)).find(r => r.id === 'person_vehicle_proximity')!
      const distance = before.params!.distanceM! === 50 ? 49 : before.params!.distanceM! + 1
      try {
        await page.goto('/app/tower/config/rules')
        const row = page.getByTestId('rule-row-person_vehicle_proximity')
        await row.getByRole('button', { name: /^Editar la regla / }).click()
        await page.getByTestId('rule-dialog').getByLabel('Distancia en metros (1 a 50)').fill(String(distance))
        const saved = page.waitForResponse(res => res.url().endsWith('/api/tower/event-rules') && res.request().method() === 'PUT')
        await page.getByTestId('rule-save').click()
        expect((await saved).request().postDataJSON()).toMatchObject({ id: 'person_vehicle_proximity', distanceM: distance })
        await expect(row).toContainText(`distancia: ${distance} m`)
      }
      finally {
        await restoreRule(api, before)
        await api.dispose()
      }
    })

    test('Agregar tipo de evento valida los campos y crea un borrador sin modelo', { tag: '@mutates', annotation: req('DET-09', 'DET-15') }, async ({ page }) => {
      const label = `e2e-${Date.now()}`
      await page.goto('/app/tower/config/rules')
      await page.getByTestId('rule-add').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toContainText('Agregar tipo de evento')
      const create = dialog.getByRole('button', { name: 'Crear borrador' })
      await expect(create).toBeDisabled()
      await dialog.getByLabel('Nombre (3 a 60 caracteres)').fill('ab')
      await dialog.getByLabel('Regla (10 a 200 caracteres)').fill('Persona sin arnés sobre 1,8 m de altura.')
      await expect(create).toBeDisabled()
      await dialog.getByLabel('Nombre (3 a 60 caracteres)').fill(label)
      await dialog.getByLabel('Regla (10 a 200 caracteres)').fill('corta')
      await expect(create).toBeDisabled()
      await dialog.getByLabel('Regla (10 a 200 caracteres)').fill('Persona sin arnés sobre 1,8 m de altura.')
      await choose(page, 'Severidad', 'No crítico')
      await expect(create).toBeEnabled()

      const created = page.waitForResponse(res => res.url().endsWith('/api/tower/event-rules') && res.request().method() === 'POST')
      await create.click()
      const response = await created
      // The app keeps 20 draft event types at most and has no delete: at the limit it answers 409 until `make reset`.
      test.skip(response.status() === 409, 'the limit of draft event types is reached')
      expect(response.status()).toBe(201)
      expect(response.request().postDataJSON()).toEqual({ label, severity: 'non_critical', rule: 'Persona sin arnés sobre 1,8 m de altura.' })
      await expect(page.getByText('Tipo de evento creado como borrador. Queda inactivo hasta tener un modelo.')).toBeVisible()
      const row = page.getByRole('row').filter({ hasText: label })
      await expect(row).toContainText('Borrador · sin modelo')
      await expect(row).toContainText('No crítico')
      await expect(row.getByRole('button', { name: /^Editar/ })).toHaveCount(0)
    })
  })

  test('Cambiar alcance de un usuario guarda puntos específicos y todos los puntos', { tag: '@mutates', annotation: req('VIS-14', 'SEG-02', 'SEG-04') }, async ({ page, baseURL, browser }) => {
    const api = await apiAs('admin', baseURL!)
    // The scope of the test personas must not change: the other tests run with them in parallel. A new stack knows only
    // the 4 personas: the test signs in once as a 5th user of the development IdP.
    const listUsers = async () => ((await (await api.get('/api/tower/users')).json()) as { items: ScopedUser[] }).items
    let user = (await listUsers()).find(u => u.sub === EXTRA_USER.sub)
    if (!user) {
      await signInExtraUser(browser, baseURL!)
      user = (await listUsers()).find(u => u.sub === EXTRA_USER.sub)
    }
    expect(user, 'the user of the scope test').toBeDefined()
    const restore = async () => {
      expect((await api.put(`/api/tower/users/${encodeURIComponent(user!.sub)}/scope`, { data: { pointScope: user!.pointScope } })).ok()).toBe(true)
    }
    try {
      await page.goto('/app/tower/config/users')
      const row = page.getByTestId(`user-${user!.sub}`)
      for (const name of Object.values(PERSONAS).map(p => p.name)) await expect(page.getByRole('row').filter({ hasText: name }).first()).toBeVisible()
      await row.getByRole('button', { name: `Cambiar el alcance de ${user!.name}` }).click()
      const dialog = page.getByTestId('scope-dialog')
      await expect(dialog).toContainText(`Alcance de ${user!.name}`)
      await dialog.getByRole('radio', { name: 'Solo estos puntos' }).check()
      const boxes = dialog.getByRole('checkbox')
      await expect(boxes).toHaveCount(4)
      for (const box of await boxes.all()) await box.uncheck()
      await expect(dialog.getByText('Sin puntos elegidos, el usuario no ve ningún punto.')).toBeVisible()
      await dialog.getByRole('checkbox', { name: /P-04/ }).check()
      await dialog.getByRole('checkbox', { name: /P-03/ }).check()
      await expect(dialog.getByText('Sin puntos elegidos')).toHaveCount(0)

      let saved = page.waitForResponse(res => res.url().endsWith(`/api/tower/users/${user!.sub}/scope`) && res.request().method() === 'PUT')
      await dialog.getByTestId('scope-save').click()
      expect((await saved).request().postDataJSON()).toEqual({ pointScope: ['P-03', 'P-04'] })
      await expect(page.getByText('Alcance guardado. Aplica desde la próxima petición del usuario.')).toBeVisible()
      await expect(row).toContainText('P-03 · P-04')

      await row.getByRole('button', { name: `Cambiar el alcance de ${user!.name}` }).click()
      await expect(dialog.getByRole('checkbox', { name: /P-03/ })).toBeChecked()
      await dialog.getByRole('radio', { name: 'Todos los puntos' }).check()
      await expect(dialog.getByRole('checkbox')).toHaveCount(0)
      saved = page.waitForResponse(res => res.url().endsWith(`/api/tower/users/${user!.sub}/scope`) && res.request().method() === 'PUT')
      await dialog.getByTestId('scope-save').click()
      expect((await saved).request().postDataJSON()).toEqual({ pointScope: 'all' })
      await expect(row).toContainText('Todos los puntos')
    }
    finally {
      await restore()
      await api.dispose()
    }
  })

  test.describe('versiones del borde', () => {
    test('la tabla muestra la versión de cada punto y el historial', { annotation: req('ARQ-14', 'IA-11') }, async ({ page }) => {
      await page.goto('/app/tower/config/releases')
      for (const id of ['P-01', 'P-02', 'P-03', 'P-04']) await expect(page.getByTestId(`release-row-${id}`)).toContainText(/sim-edge\/\d+\.\d+\.\d+/)
      const history = page.getByTestId('releases-history')
      // The history exists after the first release (scripts/sim-e2e.sh publishes 3 on P-01).
      test.skip(await history.count() === 0, 'no edge release was published yet')
      await history.getByText('Historial de versiones').click()
      await expect(history.getByRole('listitem').first()).toContainText(/P-\d{2} · secuencia \d+/)
    })

    test('el diálogo de publicación valida los campos y Cancelar no publica', { annotation: req('ARQ-14', 'IA-11', 'HW-30') }, async ({ page }) => {
      // Publishing restarts the simulated edge of the point, and every activated point is used by other tests: the test
      // stops before "Publicar".
      const posts: Request[] = []
      page.on('request', r => r.url().endsWith('/api/tower/releases/publish') && posts.push(r))
      await page.goto('/app/tower/config/releases')
      await page.getByTestId('releases-publish').click()
      const dialog = page.getByTestId('release-publish-dialog')
      const confirm = dialog.getByTestId('release-publish-confirm')
      // The newest versions of the catalog are chosen by default.
      await expect(dialog.getByTestId('release-software')).toContainText('sim-edge/')
      await expect(dialog.getByTestId('release-model')).toContainText('epp-v')
      await expect(dialog.getByTestId('release-battery')).toHaveValue('40')
      await expect(confirm).toBeDisabled()

      await dialog.getByTestId('release-reason').fill('Prueba e2e del diálogo de publicación')
      await expect(confirm).toBeDisabled()
      await dialog.getByTestId('release-point-P-04').check()
      await expect(confirm).toBeEnabled()
      for (const value of ['101', '-1', '']) {
        await dialog.getByTestId('release-battery').fill(value)
        await expect(confirm).toBeDisabled()
      }
      await dialog.getByTestId('release-battery').fill('60')
      await expect(confirm).toBeEnabled()
      await dialog.getByTestId('release-reason').fill('abc')
      await expect(confirm).toBeDisabled()
      await dialog.getByTestId('release-reason').fill('Prueba e2e del diálogo de publicación')
      await dialog.getByTestId('release-point-P-04').uncheck()
      await expect(confirm).toBeDisabled()
      await dialog.getByTestId('release-point-P-04').check()

      await dialog.getByTestId('release-software').click()
      await expect(page.getByRole('option')).not.toHaveCount(0)
      await page.getByRole('option').first().click()
      await expect(dialog.getByTestId('release-software')).toContainText('sim-edge/')
      await expect(confirm).toBeEnabled()

      await dialog.getByRole('button', { name: 'Cancelar' }).click()
      await expect(dialog).toHaveCount(0)
      expect(posts).toHaveLength(0)
    })
  })

  test.describe('auditoría', () => {
    test('los 3 filtros quedan en la URL y Limpiar filtros los quita', { annotation: req('SEG-04', 'DAT-11') }, async ({ page }) => {
      // Opening the audit writes a "Ver auditoría" entry of the user: that filter always has rows.
      await page.goto('/app/tower/config/audit')
      const rows = page.getByTestId('audit-row')
      await expect(rows.first()).toBeVisible()
      await choose(page, 'Acción', 'Ver auditoría')
      await expect(page).toHaveURL(/action=audit_view/)
      await choose(page, 'Usuario', 'Ana Admin')
      await expect(page).toHaveURL(/user=admin/)
      await choose(page, 'Resultado', 'Correcto')
      await expect(page).toHaveURL(/result=ok/)
      await expect(rows.first()).toBeVisible()
      for (const text of await rows.allTextContents()) {
        expect(text).toContain('Ver auditoría')
        expect(text).toContain('Ana Admin')
        expect(text).toContain('Correcto')
      }

      await choose(page, 'Resultado', 'Denegado')
      await expect(page).toHaveURL(/result=denied/)
      await expect(page.getByText('Sin registros para estos filtros.')).toBeVisible()

      await page.getByRole('button', { name: 'Limpiar filtros' }).click()
      await expect(page).toHaveURL(/\/app\/tower\/config\/audit$/)
      await expect(page.getByRole('combobox', { name: 'Acción' })).toContainText('Todas')
      await expect(page.getByRole('button', { name: 'Limpiar filtros' })).toHaveCount(0)
    })

    test('Exportar CSV descarga la auditoría con los filtros y la columna origen', { annotation: req('SEG-04', 'DAT-11') }, async ({ page }) => {
      await page.goto('/app/tower/config/audit?action=audit_view')
      await expect(page.getByTestId('audit-row').first()).toBeVisible()
      const exported = page.waitForResponse(res => res.url().includes('/api/tower/audit/export'))
      const download = page.waitForEvent('download')
      await page.getByTestId('audit-export').click()
      expect(new URL((await exported).url()).searchParams.get('action')).toBe('audit_view')
      const file = await download
      expect(file.suggestedFilename()).toBe('tower-auditoria.csv')
      const lines = (await readFile(await file.path(), 'utf8')).trim().split('\n')
      expect(lines[0]).toContain('origen')
      expect(lines.length).toBeGreaterThan(1)
      await expect(page.getByText('Auditoría exportada con los filtros actuales. La exportación queda en la auditoría.')).toBeVisible()
    })

    test('Siguiente y Anterior cambian la página y quedan en la URL', { annotation: req('SEG-04') }, async ({ page }) => {
      // Rows of the same minute can have the same text: compare the ids of the 2 answers.
      const pageOf = (n: string) => page.waitForResponse(res => res.url().includes('/api/tower/audit?') && (new URL(res.url()).searchParams.get('page') ?? '1') === n)
      const ids = async (res: Promise<Response>) => ((await (await res).json()) as { items: { id: string }[] }).items.map(i => i.id)
      const first = pageOf('1')
      await page.goto('/app/tower/config/audit')
      const firstIds = await ids(first)
      await expect(page.getByTestId('audit-row')).toHaveCount(25)
      await expect(page.getByText(/Página 1 de \d+\./)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Anterior' })).toBeDisabled()

      const second = pageOf('2')
      await page.getByRole('button', { name: 'Siguiente' }).click()
      const secondIds = await ids(second)
      expect(secondIds.length).toBeGreaterThan(0)
      // New entries of parallel tests can move a few rows of page 1 to page 2: most rows differ.
      expect(secondIds.filter(id => !firstIds.includes(id)).length).toBeGreaterThan(secondIds.length / 2)
      await expect(page).toHaveURL(/page=2/)
      await expect(page.getByText(/Página 2 de \d+\./)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Anterior' })).toBeEnabled()

      await page.getByRole('button', { name: 'Anterior' }).click()
      await expect(page).not.toHaveURL(/page=/)
      await expect(page.getByText(/Página 1 de \d+\./)).toBeVisible()
    })
  })
})
