import type { APIRequestContext, Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs } from './support/findings.ts'

// P9 · Zonas y polígonos (docs/dashboards/tower/03_pantallas.md, P9-2 to P9-4). The tests work on the zones of P-04:
// the P3 tests read the published zones of P-02 and P-03. Every test removes its draft, and the publication test ends
// with the same published zones as at the start (2 new versions per run).
const POINT = 'P-04'

interface ZoneShape { id: string, name: string, kind: string, polygon: [number, number][], activeEventTypeIds: string[], schedule: string }
interface ZonesView { items: ZoneShape[], published: ZoneShape[], publishedVersion: number, draft: { version: number, changes: string[] } | null }

const item = (page: Page, id: string) => page.getByTestId(`zone-item-${id}`)
const editor = (page: Page) => page.getByTestId('zone-editor')
const shape = ({ id, name, kind, polygon, activeEventTypeIds, schedule }: ZoneShape) => ({ id, name, kind, polygon, activeEventTypeIds, schedule })

async function zonesOf(api: APIRequestContext): Promise<ZonesView> {
  const res = await api.get('/api/tower/zones', { params: { pointId: POINT } })
  expect(res.ok(), `GET /api/tower/zones: ${res.status()}`).toBe(true)
  return await res.json() as ZonesView
}

/** Drops the draft of the point, if any. The published version does not change. */
async function discardDraft(api: APIRequestContext) {
  if ((await zonesOf(api)).draft) expect((await api.post('/api/tower/zones/discard', { data: { pointId: POINT } })).ok()).toBe(true)
}

async function openZones(page: Page) {
  await page.goto(`/app/tower/config/zones?pointId=${POINT}`)
  await expect(page.getByTestId('zones-published')).toBeVisible()
  await expect(editor(page)).toHaveAttribute('aria-label', new RegExp(`^Editor de zonas de ${POINT}: \\d+ zonas\\.$`))
}

async function choose(page: Page, select: string, option: string) {
  await page.getByRole('combobox', { name: select }).click()
  // The list of a select in the side panel can open outside the viewport: choose with the keyboard.
  const target = page.getByRole('option', { name: option, exact: true })
  await target.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('combobox', { name: select })).toContainText(option)
}

test.describe('P9 Configuración: zonas', { tag: ['@p9', '@mutates'] }, () => {
  test.describe.configure({ mode: 'serial' })

  let api: APIRequestContext
  let start: ZoneShape[]

  test.beforeAll(async ({ baseURL }) => {
    api = await apiAs('admin', baseURL!)
    await discardDraft(api)
    start = (await zonesOf(api)).published.map(shape)
  })

  test.afterEach(async () => {
    await discardDraft(api)
  })

  test.afterAll(async () => {
    await api.dispose()
  })

  test('el selector de punto carga las zonas del punto y queda en la URL', { annotation: req('DET-04', 'DET-05') }, async ({ page }) => {
    await page.goto('/app/tower/config/zones')
    await expect(page.getByTestId('zones-published')).toBeVisible()
    await page.getByRole('combobox', { name: 'Punto' }).click()
    // Only activated points are in the list.
    await expect(page.getByRole('option')).toHaveCount(4)
    await page.getByRole('option', { name: new RegExp(`^${POINT} · `) }).click()
    await expect(page).toHaveURL(new RegExp(`pointId=${POINT}`))
    await expect(editor(page)).toHaveAttribute('aria-label', new RegExp(`^Editor de zonas de ${POINT}:`))
    for (const zone of start) await expect(item(page, zone.id)).toContainText(zone.name)
    await expect(page.getByTestId('zones-published')).toContainText(/Publicada: versión \d+/)
    await expect(page.getByTestId('zones-draft')).toHaveCount(0)
    await expect(page.getByTestId('zones-pending')).toContainText('Sin cambios. El borrador es igual a la versión publicada.')
    await expect(page.getByTestId('zones-publish')).toBeDisabled()
  })

  test('dibujar un polígono crea una zona en borrador y Descartar borrador la quita', { annotation: req('DET-04', 'DET-05') }, async ({ page }) => {
    await openZones(page)
    await page.getByTestId('zones-draw').click()
    await expect(editor(page)).toHaveAttribute('aria-label', /^Dibujo de una zona nueva en P-04: 0 vértices/)
    const box = (await editor(page).boundingBox())!
    // 3 vertices about 5 m around the point: inside the site plan.
    for (const [fx, fy] of [[0.45, 0.45], [0.55, 0.45], [0.55, 0.55]] as const) await editor(page).click({ position: { x: box.width * fx, y: box.height * fy } })
    await expect(page.getByRole('status').filter({ hasText: 'Zona nueva: 3 vértices' })).toBeVisible()

    const created = page.waitForResponse(res => res.url().endsWith('/api/tower/zones') && res.request().method() === 'POST')
    await page.getByTestId('draw-close').click()
    expect((await created).status()).toBe(201)
    await expect(page.getByText('Zona creada como borrador. Define su nombre, tipo y reglas.')).toBeVisible()
    const fresh = (await zonesOf(api)).items.find(z => !start.some(s => s.id === z.id))!
    expect(fresh).toMatchObject({ name: `Z-Zona ${start.length + 1}`, kind: 'monitoring', schedule: 'always' })
    expect(fresh.polygon).toHaveLength(3)
    await expect(item(page, fresh.id)).toHaveAttribute('aria-pressed', 'true')
    await expect(item(page, fresh.id)).toContainText('3 vértices')
    await expect(page.getByTestId('zones-draft')).toContainText('1 cambio sin publicar')
    await expect(page.getByTestId('zones-publish')).toBeEnabled()

    await page.getByRole('button', { name: 'Descartar borrador' }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText(`¿Descartar el borrador de ${POINT}?`)
    await expect(confirm).toContainText('Se pierden 1 cambio sin publicar')
    const discarded = page.waitForResponse(res => res.url().endsWith('/api/tower/zones/discard'))
    await confirm.getByTestId('discard-confirm').click()
    expect((await discarded).ok()).toBe(true)
    await expect(page.getByText('Borrador descartado.')).toBeVisible()
    await expect(item(page, fresh.id)).toHaveCount(0)
    await expect(page.getByTestId('zones-draft')).toHaveCount(0)
  })

  test('mover, insertar y eliminar vértices, y cambiar las propiedades, guarda un borrador auditado', { annotation: req('DET-04', 'DET-05', 'SEG-04') }, async ({ page }) => {
    // The first zone of P-04 has 2 vertices inside the 100 m canvas: vertex 2 (index 1) and vertex 3 (index 2).
    const zone = start[0]!
    const name = `e2e-${Date.now()}`
    await openZones(page)
    await item(page, zone.id).click()
    await expect(item(page, zone.id)).toHaveAttribute('aria-pressed', 'true')
    await expect(item(page, zone.id)).toContainText(`${zone.polygon.length} vértices`)

    // Drag a vertex.
    const vertex = page.getByTestId('vertex-1')
    const before = await vertex.getAttribute('aria-label')
    const at = (await vertex.boundingBox())!
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    await page.mouse.move(at.x + at.width / 2 - 30, at.y + at.height / 2 - 20, { steps: 5 })
    await page.mouse.up()
    await expect(vertex).not.toHaveAttribute('aria-label', before!)
    await expect(page.getByTestId('vertex-readout')).toContainText('Vértice 2:')
    await expect(item(page, zone.id)).toContainText('Sin guardar')

    // Insert a vertex at a midpoint, then remove it with "Eliminar vértice" (the new vertex is the active one).
    await page.getByTestId('midpoint-1').click()
    await expect(item(page, zone.id)).toContainText(`${zone.polygon.length + 1} vértices`)
    await expect(page.getByTestId('vertex-readout')).toContainText('Vértice 3:')
    await page.getByRole('button', { name: 'Eliminar vértice' }).click()
    await expect(item(page, zone.id)).toContainText(`${zone.polygon.length} vértices`)

    // Properties.
    await page.getByLabel('Nombre', { exact: true }).fill('x')
    await expect(page.getByRole('alert').filter({ hasText: 'Usa de 3 a 40 letras' })).toBeVisible()
    await expect(page.getByTestId('zones-save')).toBeDisabled()
    await page.getByLabel('Nombre', { exact: true }).fill(name)
    await expect(page.getByTestId('zones-save')).toBeEnabled()
    await choose(page, 'Tipo de zona', 'Zona restringida')
    await choose(page, 'Horario', 'Turno día · 08:00–20:00')
    const helmet = page.getByTestId('rule-no_helmet')
    const helmetOn = zone.activeEventTypeIds.includes('no_helmet')
    await expect(helmet).toHaveAttribute('aria-checked', String(helmetOn))
    await helmet.click()
    await expect(helmet).toHaveAttribute('aria-checked', String(!helmetOn))

    const saved = page.waitForResponse(res => res.url().endsWith(`/api/tower/zones/${zone.id}`) && res.request().method() === 'PUT')
    await page.getByTestId('zones-save').click()
    const response = await saved
    expect(response.ok()).toBe(true)
    expect(response.request().postDataJSON()).toMatchObject({ name, kind: 'restricted', schedule: '08:00-20:00' })
    await expect(page.getByText('Borrador guardado. El punto sigue con la versión publicada.')).toBeVisible()
    await expect(item(page, zone.id)).toContainText(name)
    await expect(item(page, zone.id)).toContainText('Borrador')
    await expect(page.getByTestId('zones-pending').getByRole('listitem').first()).toBeVisible()
    await expect(page.getByTestId('zones-draft')).toContainText('sin publicar')

    // The draft is in the audit, with the zone as object.
    await page.goto('/app/tower/config/audit?action=zone_draft_save&user=admin')
    const row = page.getByTestId('audit-row').first()
    await expect(row).toContainText('Guardar borrador de zona')
    await expect(row).toContainText(zone.id)
    await expect(row).toContainText('Ana Admin')
  })

  test('Eliminar zona pide confirmación y quita la zona del borrador', { annotation: req('DET-04', 'DET-05') }, async ({ page }) => {
    const zone = start.at(-1)!
    await openZones(page)
    await item(page, zone.id).click()

    await page.getByTestId('zones-delete').click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText(`¿Eliminar la zona ${zone.name}?`)
    await confirm.getByRole('button', { name: 'Cancelar' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(item(page, zone.id)).toBeVisible()

    await page.getByTestId('zones-delete').click()
    const deleted = page.waitForResponse(res => res.url().endsWith(`/api/tower/zones/${zone.id}`) && res.request().method() === 'DELETE')
    await page.getByRole('alertdialog').getByTestId('delete-confirm').click()
    expect((await deleted).ok()).toBe(true)
    await expect(page.getByText(`Zona ${zone.name} eliminada en el borrador.`)).toBeVisible()
    await expect(item(page, zone.id)).toHaveCount(0)
    await expect(page.getByTestId('zones-pending')).toContainText(zone.name)
    // The point keeps the zone until a publication: the published version still has it.
    expect((await zonesOf(api)).published.some(z => z.id === zone.id)).toBe(true)
  })

  test('Publicar pide un motivo, el historial muestra la versión y Volver a esta versión la restaura', { annotation: req('DET-05', 'SEG-04', 'ARQ-14') }, async ({ page }) => {
    const zone = start[1]!
    const first = (await zonesOf(api)).publishedVersion
    try {
      // The draft to publish: a new name for 1 zone (the edge of P-04 gets only a new name).
      const renamed = await api.put(`/api/tower/zones/${zone.id}`, { data: { name: `e2e-${Date.now()}`, kind: zone.kind, polygon: zone.polygon, activeEventTypeIds: zone.activeEventTypeIds, schedule: zone.schedule } })
      expect(renamed.ok(), `PUT zone: ${renamed.status()}`).toBe(true)
      await openZones(page)
      await expect(page.getByTestId('zones-draft')).toContainText(`Borrador: versión ${first + 1}`)

      await page.getByTestId('zones-publish').click()
      const dialog = page.getByTestId('publish-dialog')
      await expect(dialog).toContainText(`Publicar la versión ${first + 1} en ${POINT}`)
      await expect(dialog.getByRole('listitem').first()).toContainText(zone.name)
      const confirm = dialog.getByTestId('publish-confirm')
      await expect(confirm).toBeDisabled()
      await dialog.getByLabel('Motivo (obligatorio)').fill('abc')
      await expect(confirm).toBeDisabled()
      await dialog.getByLabel('Motivo (obligatorio)').fill('Prueba e2e: cambio de nombre de una zona')
      const published = page.waitForResponse(res => res.url().endsWith('/api/tower/zones/publish'))
      await confirm.click()
      expect((await published).ok()).toBe(true)
      await expect(page.getByText(/^Versión publicada( y enviada al punto|\. Queda pendiente de envío)/)).toBeVisible()
      await expect(dialog).toHaveCount(0)
      await expect(page.getByTestId('zones-published')).toContainText(`Publicada: versión ${first + 1}`)
      await expect(page.getByTestId('zones-draft')).toHaveCount(0)

      await page.getByRole('button', { name: 'Ver historial' }).click()
      const history = page.getByTestId('zones-history')
      await expect(history).toContainText(`Historial de versiones · ${POINT}`)
      const version = (n: number) => history.getByRole('listitem').filter({ has: page.getByText(`Versión ${n}`, { exact: true }) })
      await expect(version(first + 1)).toContainText('Prueba e2e: cambio de nombre de una zona')
      await expect(version(first + 1)).toContainText('Ana Admin')
      await expect(version(first + 1).getByRole('button', { name: 'Volver a esta versión' })).toHaveCount(0)

      const restored = page.waitForResponse(res => res.url().endsWith('/api/tower/zones/restore'))
      await version(first).getByRole('button', { name: 'Volver a esta versión' }).click()
      expect((await restored).ok()).toBe(true)
      await expect(page.getByText(`La versión ${first} está en el borrador. Publica para aplicarla en el punto.`)).toBeVisible()
      await expect(history).toHaveCount(0)
      await expect(item(page, zone.id)).toContainText(zone.name)
      await expect(page.getByTestId('zones-draft')).toContainText(`Borrador: versión ${first + 2}`)

      // Publish the restored version: the point ends with the zones of the start.
      await page.getByTestId('zones-publish').click()
      await page.getByTestId('publish-dialog').getByLabel('Motivo (obligatorio)').fill('Prueba e2e: vuelve a la versión anterior')
      await page.getByTestId('publish-dialog').getByTestId('publish-confirm').click()
      await expect(page.getByTestId('zones-published')).toContainText(`Publicada: versión ${first + 2}`)
      expect((await zonesOf(api)).published.map(shape)).toEqual(start)
    }
    finally {
      // A failure in the middle: put the published zones of the start back.
      await discardDraft(api)
      const now = await zonesOf(api)
      if (JSON.stringify(now.published.map(shape)) !== JSON.stringify(start)) {
        expect((await api.post('/api/tower/zones/restore', { data: { pointId: POINT, version: first } })).ok()).toBe(true)
        expect((await api.post('/api/tower/zones/publish', { data: { pointId: POINT, reason: 'Prueba e2e: restaura las zonas' } })).ok()).toBe(true)
      }
    }
  })
})
