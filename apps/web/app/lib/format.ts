export function initials(name: string | undefined): string {
  return (name ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('')
}

export const ROLE_LABELS: Record<string, string> = {
  admin: 'Administrador',
  analyst: 'Analista',
  viewer: 'Lector',
}
