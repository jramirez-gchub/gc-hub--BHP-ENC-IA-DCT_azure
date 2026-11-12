import * as oidc from 'openid-client'
import { allowsPlainHttpIssuer } from '#shared/auth/local-dev-host'

let configuration: Promise<oidc.Configuration> | undefined

/** OIDC client configuration from discovery. Plain HTTP needs an explicit flag and a local IdP (ADR 0010). */
export function oidcConfig(): Promise<oidc.Configuration> {
  if (!configuration) {
    const { oidc: settings } = useRuntimeConfig()
    const issuer = new URL(settings.issuer)
    const localDevIdp = allowsPlainHttpIssuer(issuer, settings.allowInsecureLocalIdp)
    configuration = oidc.discovery(
      issuer,
      settings.clientId,
      settings.clientSecret,
      undefined,
      localDevIdp ? { execute: [oidc.allowInsecureRequests] } : undefined,
    )
    configuration.catch(() => {
      configuration = undefined
    })
  }
  return configuration
}

export { oidc }
