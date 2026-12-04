import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The Playwright image brings the browser of one Playwright version: the package must be the same version.
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const pkg = JSON.parse(read('e2e/package.json')) as { devDependencies: Record<string, string> }
const IMAGE = /mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble@sha256:[a-f0-9]{64}/

describe('Playwright versions', () => {
  it('pins @playwright/test to an exact version', () => {
    expect(pkg.devDependencies['@playwright/test']).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it.each(['Makefile', '.github/workflows/e2e.yml'])('%s uses the image of the same version, with its digest', (file) => {
    const match = read(file).match(IMAGE)
    expect(match, `${file} has no Playwright image with tag and digest`).not.toBeNull()
    expect(match![1]).toBe(pkg.devDependencies['@playwright/test'])
  })
})
