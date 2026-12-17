# 05. Roles y permisos

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

## 1. Roles

El IdP entrega tres roles: `viewer`, `analyst` y `admin`. La Torre de Control HSS no agrega roles nuevos.

| Rol | Usuarios típicos |
| --- | --- |
| `viewer` | Ejecutivos BHP, EPCM, Project Controls, evaluador de desempeño |
| `analyst` | Operador de Torre de Control, especialista HSS |
| `admin` | Operación GC-HUB, administrador BHP de la plataforma |

## 2. Permisos nuevos

Agrega estos permisos a `apps/web/shared/auth/permissions.ts`.

Nota: desde el ADR 0013 la matriz existe solo en `apps/web/shared/auth/permissions.ts`. Ya no hay copia en Python.

| Permiso | Acción | `viewer` | `analyst` | `admin` | Requerimientos |
| --- | --- | --- | --- | --- | --- |
| `tower:read` | Ver P1 a P8, hallazgos, evidencia anonimizada, zonas y modelos | Sí | Sí | Sí | VIS-13, VIS-14 |
| `tower-findings:review` | Confirmar, descartar, escalar y anotar un hallazgo | — | Sí | Sí | PUB-08, IA-13 |
| `tower-cameras:live` | Abrir video en vivo bajo demanda | — | Sí | Sí | VIS-03 |
| `tower-cameras:ptz` | Controlar una cámara PTZ, también con un clic en la panorámica | — | Sí | Sí | VIS-04 |
| `tower-cameras:calibrate` | Calibrar la panorámica con la PTZ (MLAC, ADR 0037) | — | — | Sí | VIS-04 |
| `tower-evidence:export` | Exportar evidencia con motivo. El archivo lleva una marca de agua de trazabilidad con el código de exportación, no un control de copia (ADR 0021) | — | Sí | Sí | DAT-11 |
| `tower-evidence:preserve` | Preservar evidencia más allá de 60 días | — | — | Sí | DAT-05 |
| `tower-incidents:write` | Registrar un incidente técnico | — | Sí | Sí | OPS-11 |
| `tower-reports:read` | Ver y descargar reportes | Sí | Sí | Sí | VIS-09 |
| `tower-reports:schedule` | Programar y generar reportes | — | — | Sí | VIS-09 |
| `tower-config:write` | Editar y publicar zonas y reglas | — | — | Sí | DET-04, DET-05, ARQ-14 |
| `tower-users:admin` | Asignar alcance por punto a un usuario | — | — | Sí | VIS-14, SEG-02 |
| `tower-audit:read` | Ver la auditoría | — | — | Sí | SEG-04, DAT-11 |

## 3. Alcance por punto

1. Un usuario puede tener alcance sobre todos los puntos (`pointScope: 'all'`) o sobre una lista.
2. El servidor filtra por alcance en cada consulta. Un recurso fuera de alcance responde `404`.
3. Los KPI agregados se calculan solo con los puntos del alcance del usuario.
4. Un punto sin activar está fuera de un alcance parcial: solo el alcance total lo lista (flota, mapa de P1, CSV de flota). P9 asigna solo puntos activados.
5. Un acceso que el alcance rechaza escribe el evento de seguridad `scope_denied` en el log. La respuesta no cambia (`404` o `403`).

## 4. Reglas

1. El servidor comprueba el permiso en cada handler. La interfaz oculta las acciones sin permiso con `useCan()`.
2. Ningún rol puede quitar la anonimización, buscar personas ni ver un ranking de personas. Estas funciones no existen.
3. Cada acción de la columna "Acción" escribe una entrada de auditoría, excepto `tower:read` en listas.
4. Una vista de evidencia (`GET /findings/:id/evidence/*`) escribe una entrada de auditoría.
