/**
 * Person model: featureless boxes (no face, no identity). Legs and arms swing from the hip and the shoulder while
 * the person walks. Helmet, vest with two reflective bands and a phone at the head follow the person flags.
 * The role adds what the person carries: a stop paddle, a survey tripod or a prism pole.
 */
import type { Rgb } from '../scenario/schema.ts'
import type { Person } from '../world/types.ts'
import { DARK, ORANGE, PHONE, RED, REFLECTIVE, SKIN, STEEL, WHITE } from './palette.ts'
import { castBox, frameReset, framePitch, framePop, framePush, frameTranslate, frameYaw, lbox, lprismY, ltaper, OCT } from './shapes.ts'
import type { Casters, FaceList } from './shapes.ts'

const BOOT: Rgb = [58, 44, 34]
const INSTRUMENT: Rgb = [236, 190, 30]

/** Height of a person with a helmet, meters (tests check the drawn height). */
export const PERSON_HEIGHT_M = 1.85

/**
 * Adds a person standing on the ground at height `z`. `timeSec` drives the flagger's raised paddle.
 * The person is one caster box for the shadow.
 */
export function pushPerson(out: FaceList, casters: Casters, p: Readonly<Person>, z: number, timeSec: number): void {
  const { x, y, heading, id, colors } = p
  frameReset(x, y, z, heading)
  const swing = p.moved ? Math.sin(p.distance * 2.6) * 26 : 0
  for (const side of [-1, 1]) {
    framePush()
    frameTranslate(side * 0.1, 0, 0.9)
    framePitch(side * swing)
    lbox(out, 0, 0, -0.44, 0.15, 0.18, 0.86, colors.pants, id)
    lbox(out, 0, 0.04, -0.85, 0.16, 0.28, 0.11, BOOT, id)
    framePop()
  }
  ltaper(out, 0, 0, 0.86, 1.47, 0.36, 0.22, 0.45, 0.25, colors.shirt, id)
  if (p.vest) {
    ltaper(out, 0, 0, 0.97, 1.43, 0.4, 0.26, 0.485, 0.29, colors.vest, id)
    lbox(out, 0, 0, 1.1, 0.44, 0.295, 0.05, REFLECTIVE, id)
    lbox(out, 0, 0, 1.28, 0.475, 0.305, 0.05, REFLECTIVE, id)
  }
  lbox(out, 0, 0.01, 1.6, 0.2, 0.22, 0.25, SKIN, id)
  if (p.helmet) {
    ltaper(out, 0, 0.01, 1.7, 1.84, 0.27, 0.31, 0.18, 0.21, colors.helmet, id)
    lbox(out, 0, 0.04, 1.715, 0.29, 0.37, 0.03, colors.helmet, id)
  }
  // Left arm swings opposite to the left leg.
  arm(out, -1, swing, colors.shirt, id)
  const raised = p.role === 'flagger' && !p.moved && ((timeSec + id * 1.7) % 10) < 4
  if (p.phone) {
    lbox(out, 0.25, 0.05, 1.49, 0.12, 0.14, 0.44, colors.shirt, id)
    lbox(out, 0.16, 0.08, 1.62, 0.05, 0.09, 0.15, PHONE, id)
  } else if (raised) {
    // Arm forward and up, the paddle shown to the operator.
    framePush()
    frameTranslate(0.29, 0, 1.42)
    framePitch(110)
    lbox(out, 0, 0, -0.3, 0.12, 0.14, 0.6, colors.shirt, id)
    lbox(out, 0, 0, -0.95, 0.035, 0.035, 0.75, STEEL, id)
    lprismY(out, -0.02, 0.02, OCT, 0.22, 0.22, 0, -1.4, RED, id)
    framePop()
  } else {
    arm(out, 1, -swing, colors.shirt, id)
  }
  if (p.role === 'flagger' && !raised) {
    lbox(out, 0.33, 0.06, 0.95, 0.035, 0.035, 1.3, STEEL, id)
    lprismY(out, 0.04, 0.08, OCT, 0.22, 0.22, 0.33, 1.62, RED, id)
  }
  if (p.role === 'rodman') {
    // Prism pole held upright beside the person, red and white bands, prism on top.
    lbox(out, 0.36, 0.12, 0.55, 0.035, 0.035, 1.1, RED, id)
    lbox(out, 0.36, 0.12, 1.45, 0.035, 0.035, 0.7, WHITE, id)
    lbox(out, 0.36, 0.12, 1.85, 0.035, 0.035, 0.1, RED, id)
    lbox(out, 0.36, 0.12, 1.95, 0.14, 0.08, 0.12, ORANGE, id)
  }
  if (p.role === 'surveyor' && !p.moved) {
    // Tripod in front of the person with the instrument on top.
    for (const yaw of [0, 120, 240]) {
      framePush()
      frameTranslate(0, 0.62, 0)
      frameYaw(yaw)
      frameTranslate(0, 0.19, 0.7)
      framePitch(15)
      lbox(out, 0, 0, 0, 0.04, 0.04, 1.45, DARK, id)
      framePop()
    }
    lbox(out, 0, 0.62, 1.45, 0.22, 0.22, 0.1, DARK, id)
    lbox(out, 0, 0.62, 1.6, 0.18, 0.2, 0.22, INSTRUMENT, id)
  }
  castBox(casters, 0, 0, 0.92, 0.5, 0.3, 1.84, z)
}

function arm(out: FaceList, side: number, swing: number, color: Rgb, id: number): void {
  framePush()
  frameTranslate(side * 0.29, 0, 1.42)
  framePitch(swing * 0.8)
  lbox(out, 0, 0, -0.3, 0.12, 0.14, 0.6, color, id)
  framePop()
}
