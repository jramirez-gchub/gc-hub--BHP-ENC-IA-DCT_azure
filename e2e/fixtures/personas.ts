// Test personas of the development IdP (infra/idp/login.html). Simulated users only: no real person or credential.
export const PERSONAS = {
  admin: { button: 'Ana Admin', name: 'Ana Admin', role: 'admin' },
  analyst: { button: 'Andrés Analista', name: 'Andrés Analista', role: 'analyst' },
  viewer: { button: 'Laura Lectora', name: 'Laura Lectora', role: 'viewer' },
  // Analyst with the point scope P-01 and P-02 (seed of the simulator, apps/simulator/src/history/users.ts).
  scoped: { button: 'Especialista HSS 01', name: 'Especialista HSS 01', role: 'analyst' },
} as const

export type Persona = keyof typeof PERSONAS

export const PERSONA_NAMES = Object.keys(PERSONAS) as Persona[]

/** File of the saved session of a persona (`storageState`). Ignored by git: it holds a session cookie of the dev stack. */
export const storageOf = (persona: Persona) => new URL(`../.auth/${persona}.json`, import.meta.url).pathname
