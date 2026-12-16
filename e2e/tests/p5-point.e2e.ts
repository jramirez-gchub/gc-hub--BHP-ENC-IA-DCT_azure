import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { expect, req, test } from '../fixtures/test.ts'
import { apiAs } from './support/findings.ts'

// P5 · Punto y cámaras (docs/dashboards/tower/03_pantallas.md, P5). The data come from the live simulated world.
// Live video: WebRTC may not play in a headless browser, so the tests check the buttons, the session API and the player
// element, not video frames.
const camera = (page: Page, code: string) => page.getByTestId(`camera-${code}`)
const position = (page: Page) => page.getByTestId('ptz-position')

async function openPoint(page: Page, id: string) {
  await page.goto(`/app/tower/points/${id}`)
  await expect(page.getByRole('heading', { name: new RegExp(`^${id} · `) })).toBeVisible()
  await expect(page.getByTestId('cameras-grid')).toBeVisible()
}

test.describe('P5 Punto', { tag: '@p5' }, () => {
  test('Ver zonas del punto abre la configuración de zonas del punto', { annotation: req('DET-04', 'VIS-14') }, async ({ page }) => {
    await openPoint(page, 'P-03')
    await page.getByRole('link', { name: 'Ver zonas del punto' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/config\/zones\?pointId=P-03$/)
    await expect(page.getByRole('navigation', { name: 'Ruta' })).toContainText('Configuración')
  })

  test('Reportar falla registra un incidente del punto', { tag: '@mutates', annotation: req('OPS-11', 'OPS-03') }, async ({ page }) => {
    const text = `e2e-${Date.now()} cámara sin imagen desde la mañana`
    await openPoint(page, 'P-04')
    await page.getByRole('button', { name: 'Reportar falla' }).click()
    const dialog = page.getByRole('dialog')
    // The point is fixed: the dialog opens with the point of the screen.
    await expect(dialog.getByRole('combobox', { name: 'Punto' })).toContainText('P-04')
    await expect(dialog.getByRole('button', { name: 'Registrar incidente' })).toBeDisabled()
    await dialog.getByRole('textbox', { name: 'Descripción' }).fill(text)
    const created = page.waitForResponse(res => res.url().endsWith('/api/tower/incidents') && res.request().method() === 'POST')
    await dialog.getByRole('button', { name: 'Registrar incidente' }).click()
    const response = await created
    expect(response.status()).toBe(201)
    expect(await response.json()).toMatchObject({ pointId: 'P-04', status: 'open' })
    await expect(page.getByText(/^Incidente INC-\d+ registrado$/)).toBeVisible()
    await expect(dialog).toHaveCount(0)
  })

  test('la cuadrícula agrupa 2 panorámicas y 3 PTZ y una cámara se puede ampliar', { annotation: req('VIS-02', 'HW-02', 'DIF-02') }, async ({ page }) => {
    await openPoint(page, 'P-02')
    // The whole test id of a camera card: the buttons inside a card have ids with the same prefix (`camera-PAN-1-live`).
    await expect(page.getByTestId('cameras-row-panoramic').getByTestId(/^camera-PAN-\d+$/)).toHaveCount(2)
    await expect(page.getByTestId('cameras-row-ptz').getByTestId(/^camera-PTZ-\d+$/)).toHaveCount(3)

    const pan = camera(page, 'PAN-1')
    await expect(pan.getByRole('img', { name: /^Snapshot anonimizado de / })).toBeVisible()
    await pan.getByRole('button', { name: /^Ampliar / }).click()
    await expect(page.getByTestId('cameras-row-focus').getByTestId(/^camera-(PAN|PTZ)-\d+$/)).toHaveCount(1)
    await expect(page.getByTestId('cameras-row-panoramic')).toHaveCount(0)
    await page.getByTestId('cameras-show-all').click()
    await expect(page.getByTestId('cameras-row-panoramic')).toBeVisible()
    await expect(page.getByTestId('cameras-show-all')).toHaveCount(0)
  })

  test('la telemetría de 24 h muestra los 4 gráficos con sus límites', { annotation: req('OPS-02', 'OPS-03', 'KPI-11') }, async ({ page }) => {
    await openPoint(page, 'P-03')
    await expect(page.getByText('Telemetría 24 h')).toBeVisible()
    for (const title of ['Batería', 'Generación solar', 'Latencia del enlace', 'Temperatura del borde']) {
      await expect(page.getByRole('img', { name: title })).toBeVisible()
    }
    await expect(page.getByText(/^Bajo \d+ %$/)).toBeVisible()
    await expect(page.getByText(/^Máx\. \d+ °C$/)).toBeVisible()
    // The hover reads the chart: the pointer over a chart does not break it.
    await page.getByRole('img', { name: 'Batería' }).hover()
    await expect(page.getByRole('img', { name: 'Batería' })).toBeVisible()
  })

  test('Ver en Alertas abre P2 filtrado por el punto y un hallazgo reciente abre su diálogo y su detalle', { annotation: req('PUB-08', 'ALC-03') }, async ({ page }) => {
    await openPoint(page, 'P-03')
    await page.getByRole('link', { name: 'Ver en Alertas' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\?pointIds=P-03$/)
    await expect(page.getByTestId('finding-row').first()).toBeVisible()
    for (const text of await page.getByTestId('finding-row').allTextContents()) expect(text).toContain('P-03')

    await openPoint(page, 'P-03')
    // A recent finding opens in a dialog, with any review status: the point page stays in place behind it.
    const recent = page.getByTestId('recent-finding').first()
    await expect(recent).toBeVisible()
    await recent.click()
    const dialog = page.getByTestId('finding-dialog')
    await expect(dialog.getByTestId('finding-dialog-fields')).toContainText('P-03')
    await expect(page).toHaveURL(/\/app\/tower\/points\/P-03$/)
    await dialog.getByTestId('finding-dialog-detail-link').click()
    await expect(page).toHaveURL(/\/app\/tower\/alerts\/[0-9a-f-]{36}$/)
    await expect(page.getByTestId('finding-metadata')).toContainText('P-03')
  })

  test('un punto sin activar muestra el mensaje y vuelve a la flota', { annotation: req('ALC-03', 'ALC-04') }, async ({ page }) => {
    await page.goto('/app/tower/points/P-05')
    await expect(page.getByText('El punto no existe, no está activado o no está en tu alcance.')).toBeVisible()
    await page.getByRole('link', { name: 'Volver a la flota' }).click()
    await expect(page).toHaveURL(/\/app\/tower\/points$/)
  })

  test.describe('video en vivo del analista', () => {
    test.use({ persona: 'analyst' })

    test('En vivo abre la sesión de la cámara y Volver a snapshot la cierra', { annotation: req('VIS-03', 'DIF-02') }, async ({ page }) => {
      await openPoint(page, 'P-04')
      const pan = camera(page, 'PAN-1')
      const live = pan.getByRole('button', { name: 'En vivo' })
      await expect(live).toBeEnabled()
      await expect(pan).toContainText('snapshot')

      const opened = page.waitForResponse(res => res.url().endsWith('/api/tower/cameras/P-04-PAN-1/live-session') && res.request().method() === 'POST')
      await live.click()
      const session = await opened
      expect(session.ok()).toBe(true)
      expect(await session.json()).toMatchObject({ transport: 'webrtc' })
      await expect(page.getByText('Video en vivo de PAN-1 por 5 min')).toBeVisible()
      await expect(pan).toContainText('EN VIVO')
      // The video element is there. Playback depends on WebRTC, which a headless browser may not provide.
      await expect(pan.getByTestId('live-player')).toBeVisible()

      const closed = page.waitForResponse(res => res.url().endsWith('/api/tower/cameras/P-04-PAN-1/live-session') && res.request().method() === 'DELETE')
      await pan.getByRole('button', { name: 'Volver a snapshot' }).click()
      await closed
      await expect(pan.getByTestId('live-player')).toHaveCount(0)
      await expect(pan).toContainText('snapshot')
    })
  })

  test.describe('rol viewer', () => {
    test.use({ persona: 'viewer' })

    test('no ve el botón En vivo, ni el control PTZ, ni Reportar falla y la API de video responde 403', { annotation: req('VIS-03', 'VIS-04', 'SEG-02') }, async ({ page, baseURL }) => {
      await openPoint(page, 'P-04')
      await expect(camera(page, 'PAN-1')).toBeVisible()
      await expect(page.getByRole('button', { name: 'En vivo' })).toHaveCount(0)
      await expect(page.getByText('Control de una cámara PTZ')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Reportar falla' })).toHaveCount(0)
      // The snapshots stay visible: the viewer sees images, not live video.
      await expect(camera(page, 'PAN-1').getByRole('img', { name: /^Snapshot anonimizado de / })).toBeVisible()

      const api = await apiAs('viewer', baseURL!)
      try {
        expect((await api.post('/api/tower/cameras/P-04-PAN-1/live-session')).status()).toBe(403)
        expect((await api.post('/api/tower/cameras/P-04-PTZ-1/ptz/lock')).status()).toBe(403)
      }
      finally {
        await api.dispose()
      }
    })
  })
})

// PTZ control. The lock belongs to a user and lasts 300 s: the tests run in series, with the analyst persona (no other
// test of the suite takes a lock with it) and 1 camera of P-02 each. Every test releases its lock at the end.
test.describe('P5 Punto: control PTZ', { tag: ['@p5', '@mutates'] }, () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ persona: 'analyst' })

  const CAMERAS = ['P-02-PTZ-1', 'P-02-PTZ-2', 'P-02-PTZ-3']
  const release = async (api: APIRequestContext) => {
    for (const id of CAMERAS) await api.delete(`/api/tower/cameras/${id}/ptz/lock`)
  }

  test.beforeEach(async ({ baseURL }) => {
    for (const persona of ['analyst', 'admin'] as const) {
      const api = await apiAs(persona, baseURL!)
      try {
        await release(api)
      }
      finally {
        await api.dispose()
      }
    }
  })

  test.afterEach(async ({ baseURL }) => {
    for (const persona of ['analyst', 'admin'] as const) {
      const api = await apiAs(persona, baseURL!)
      try {
        await release(api)
      }
      finally {
        await api.dispose()
      }
    }
  })

  test('el selector elige qué cámara PTZ se controla', { annotation: req('VIS-04', 'HW-03') }, async ({ page }) => {
    await openPoint(page, 'P-02')
    const selector = page.getByTestId('ptz-selector')
    await expect(selector.getByRole('button')).toHaveCount(3)
    await selector.getByRole('button', { name: 'Controlar PTZ-2' }).click()
    await expect(selector.getByRole('button', { name: 'Controlar PTZ-2' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('El control mueve la PTZ que elijas (PTZ-2).')).toBeVisible()
    await selector.getByRole('button', { name: 'Controlar PTZ-3' }).click()
    await expect(page.getByText('El control mueve la PTZ que elijas (PTZ-3).')).toBeVisible()
  })

  test('Tomar control muestra la cuenta regresiva y Liberar control devuelve la vista', { annotation: req('VIS-04', 'DAT-11') }, async ({ page }) => {
    await openPoint(page, 'P-02')
    const pad = page.getByTestId('ptz-pad')
    await expect(pad).toContainText('Cámara en posición de vigilancia')
    await expect(pad.getByRole('button', { name: 'Arriba' })).toBeDisabled()

    const taken = page.waitForResponse(res => res.url().endsWith('/api/tower/cameras/P-02-PTZ-1/ptz/lock') && res.request().method() === 'POST')
    await pad.getByRole('button', { name: 'Tomar control' }).click()
    expect((await taken).ok()).toBe(true)
    await expect(pad).toContainText(/Control tuyo · (04:5\d|05:00)/)
    await expect(page.getByTestId('cameras-control-mode')).toBeVisible()
    await expect(pad.getByRole('button', { name: 'Arriba' })).toBeEnabled()
    const first = (await pad.textContent())?.match(/Control tuyo · (\d\d:\d\d)/)?.[1]
    // The counter goes down each second.
    await expect(pad).not.toContainText(`Control tuyo · ${first}`)

    const released = page.waitForResponse(res => res.url().endsWith('/api/tower/cameras/P-02-PTZ-1/ptz/lock') && res.request().method() === 'DELETE')
    await pad.getByRole('button', { name: 'Liberar control' }).click()
    expect((await released).ok()).toBe(true)
    await expect(pad).toContainText('Cámara en posición de vigilancia')
    await expect(page.getByTestId('cameras-control-mode')).toHaveCount(0)
    await expect(pad.getByRole('button', { name: 'Arriba' })).toBeDisabled()
  })

  test('los botones de dirección y de zoom envían comandos y cambian la posición', { annotation: req('VIS-04', 'HW-03', 'DAT-11') }, async ({ page }) => {
    await openPoint(page, 'P-02')
    await page.getByTestId('ptz-selector').getByRole('button', { name: 'Controlar PTZ-2' }).click()
    const pad = page.getByTestId('ptz-pad')
    await pad.getByRole('button', { name: 'Tomar control' }).click()
    await expect(pad).toContainText('Control tuyo')

    // Sends one command with a button and returns the position text before it.
    const send = async (button: Locator, action: string) => {
      const sent = page.waitForResponse(res => res.url().endsWith('/api/tower/cameras/P-02-PTZ-2/ptz/command') && res.request().method() === 'POST')
      const before = (await position(page).textContent())!
      await button.click()
      const response = await sent
      expect(response.ok()).toBe(true)
      expect(response.request().postDataJSON()).toMatchObject({ action })
      return before
    }

    const beforeRight = await send(pad.getByRole('button', { name: 'Derecha' }), 'move')
    await expect(position(page)).not.toHaveText(beforeRight)
    const beforeZoom = await send(pad.getByRole('button', { name: 'Zoom' }).first(), 'zoom')
    await expect(position(page)).not.toHaveText(beforeZoom)
    // HOME goes back to the home position of the camera, which the zoom of the previous step left.
    const beforeHome = await send(pad.getByRole('button', { name: 'HOME' }), 'home')
    await expect(position(page)).not.toHaveText(beforeHome)
  })

  test('otra persona con el control bloquea la cámara: 423 en la API y aviso en la pantalla', { annotation: req('VIS-04', 'SEG-02') }, async ({ page, baseURL }) => {
    const other = await apiAs('admin', baseURL!)
    try {
      expect((await other.post('/api/tower/cameras/P-02-PTZ-3/ptz/lock')).ok()).toBe(true)

      await openPoint(page, 'P-02')
      await page.getByTestId('ptz-selector').getByRole('button', { name: 'Controlar PTZ-3' }).click()
      const pad = page.getByTestId('ptz-pad')
      await expect(pad).toContainText(/En uso por AA · \d\d:\d\d/)
      await expect(pad.getByRole('button', { name: 'Arriba' })).toBeDisabled()

      const denied = page.waitForResponse(res => res.url().endsWith('/api/tower/cameras/P-02-PTZ-3/ptz/lock') && res.request().method() === 'POST')
      await pad.getByRole('button', { name: 'Pedir control' }).click()
      expect((await denied).status()).toBe(423)
      await expect(page.getByText('La cámara está en uso por Ana Admin.')).toBeVisible()
      await expect(pad.getByRole('button', { name: 'Arriba' })).toBeDisabled()

      const mine = await apiAs('analyst', baseURL!)
      try {
        expect((await mine.post('/api/tower/cameras/P-02-PTZ-3/ptz/command', { data: { action: 'home' } })).status()).toBe(423)
      }
      finally {
        await mine.dispose()
      }
    }
    finally {
      await other.dispose()
    }
  })
})
