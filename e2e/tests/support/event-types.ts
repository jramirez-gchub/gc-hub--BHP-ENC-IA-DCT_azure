import { expect, type Locator } from '@playwright/test'

/** Label of each event type (apps/web/layers/tower/shared/tower.ts, EVENT_TYPE_LABELS). */
export const EVENT_TYPE_LABELS: Record<string, string> = {
  no_helmet: 'Sin casco',
  no_vest: 'Sin chaleco reflectante',
  restricted_zone_entry: 'Ingreso a zona restringida',
  person_vehicle_proximity: 'Persona a menos de 12 m de equipo móvil',
  phone_in_prohibited_zone: 'Uso de celular en zona prohibida',
  phone_use: 'Uso de celular',
}

/**
 * Checks the first rows of a list of findings: each row has 1 icon of an event type, the icon is decorative and the
 * text of the row has the label of that type. The lists come from the live simulated world, so only some rows are read.
 */
export async function expectEventTypeIcons(rows: Locator, max = 8) {
  await expect(rows.first()).toBeVisible()
  const count = Math.min(max, await rows.count())
  for (let index = 0; index < count; index++) {
    const row = rows.nth(index)
    const icon = row.getByTestId('event-type-icon')
    await expect(icon).toHaveCount(1)
    await expect(icon).toHaveAttribute('aria-hidden', 'true')
    await expect(icon.locator('svg')).toBeVisible()
    const typeId = await icon.getAttribute('data-type')
    const label = EVENT_TYPE_LABELS[typeId ?? '']
    expect(label, `unknown event type ${typeId}`).toBeDefined()
    await expect(row).toContainText(label!)
  }
}
