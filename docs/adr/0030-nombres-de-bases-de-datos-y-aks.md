# 0030. Nombres de las bases de datos y definición del AKS

- Estado: Propuesta. Necesita la validación de BHP (ARQ-05, ARQ-08, TBD-12).
- Fecha: 2026-12-01
- Relacionado: [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (SQL Server), [0027](0027-valkey-y-licencias-del-nucleo.md) (Valkey y núcleo GC-HUB), [0028](0028-actualizacion-del-borde.md) (borde), [0029](0029-nombre-torre-de-control-hss.md) (nombre `tower`).

## Contexto

Se pidió definir 2 temas de la arquitectura de producción: el nombre de las bases de datos y el AKS donde corre el núcleo GC-HUB de la nube.

Restricciones del contrato:

| ID | Restricción | Efecto en esta propuesta |
| --- | --- | --- |
| ARQ-03, ARQ-04 | La tenencia y los datos son de BHP. GC-HUB opera con accesos delegados | Los recursos van en una suscripción del tenant de BHP |
| ARQ-06, ARQ-07 | Los datos residen en Chile | Región Azure **Chile Central** (Santiago). No tiene región pareada: ningún respaldo sale de Chile |
| ARQ-10 | Ambientes separados: desarrollo, pruebas, piloto y producción | 4 ambientes, cada uno con su base de datos |
| ARQ-12 | Tolerancia a fallas, sin puntos únicos de falla | 3 zonas de disponibilidad en producción |
| ARQ-13 | Secretos, certificados y llaves gestionados | Key Vault e identidades administradas. Sin contraseñas de SQL en Azure |
| ARQ-16 | Sin diseños cerrados | Kubernetes estándar, Gateway API, imágenes OCI |

Restricciones del código actual:

- `web` corre con **1 sola instancia**. El almacén en memoria es el modelo de lectura, y la memoria asigna los códigos `H-`, `INC-` y `EXP-` (ADR 0025 §6). Dos réplicas tendrían 2 almacenes distintos.
- El esquema de la base de datos es `tower` (ADR 0029). Las migraciones usan el esquema `migration`.
- La conexión a SQL Server usa hoy solo usuario y contraseña (`authentication.type = 'default'`, `server/database/connection.ts`).

## Decisión propuesta

### 1. Convención de nombres de Azure

Patrón del Cloud Adoption Framework de Microsoft: `<tipo>-<carga>-<ambiente>-<región>-<instancia>`.

| Parte | Valores |
| --- | --- |
| Tipo | Abreviatura oficial de Microsoft: `rg`, `aks`, `sql`, `sqldb`, `kv`, `acr`, `log`, `id`, `vnet`, `st` |
| Carga | `gchub` |
| Ambiente | `dev` (desarrollo), `test` (pruebas), `pilot` (piloto), `prod` (producción) |
| Región | `clc` (Chile Central) |
| Instancia | `01`, `02`, … |

Los recursos que no aceptan guiones (registro de contenedores y cuenta de almacenamiento) usan las mismas partes sin guiones: `acrgchubprodclc01`.

Si BHP tiene una convención propia de nombres, gana la de BHP. Esta tabla se ajusta a ella.

### 2. Bases de datos

| Ambiente | Servidor lógico de Azure SQL | Base de datos | Esquemas |
| --- | --- | --- | --- |
| Desarrollo | `sql-gchub-dev-clc-01` | `gchub` | `tower`, `migration` |
| Pruebas | `sql-gchub-test-clc-01` | `gchub` | `tower`, `migration` |
| Piloto | `sql-gchub-pilot-clc-01` | `gchub` | `tower`, `migration` |
| Producción | `sql-gchub-prod-clc-01` | `gchub` | `tower`, `migration` |
| Equipo local y CI (Docker) | `mssql` (contenedor) | `gchub` y `gchub_test` | `tower`, `migration` |

Reglas:

1. **La base de datos se llama `gchub` en todos los ambientes.** El ambiente está en el nombre del servidor, del grupo de recursos y de la suscripción. Así el código, las migraciones y los runbooks no cambian entre ambientes.
2. Los nombres de bases de datos y de esquemas usan letras minúsculas, números y `_`, sin guiones: T-SQL no necesita corchetes para ellos.
3. **Un dominio de negocio = un esquema.** La Torre de Control HSS usa `tower`. Otro dominio (por ejemplo, una ola siguiente del contrato) agrega su propio esquema en la misma base de datos, con su propio rol `<esquema>_app`.
4. `gchub_test` existe solo en Docker. El guard de los tests rechaza cualquier otro nombre (ADR 0025 §11).
5. Un servidor lógico por ambiente: el servidor no tiene costo propio, y separa firewall, identidades y respaldos.

Identidades en Azure, sin logins ni contraseñas de SQL (autenticación solo con Microsoft Entra ID):

| Identidad administrada | Uso | Permisos en `gchub` |
| --- | --- | --- |
| `id-gchub-web-<amb>-clc-01` | Contenedor `web` | Usuario contenido, miembro de `tower_app` (DML, auditoría de solo inserción) |
| `id-gchub-migrate-<amb>-clc-01` | Job `db-migrate` | Usuario contenido, miembro de `db_owner` |
| Grupo de Entra `grp-gchub-<amb>-sqladmin` | Administración de emergencia | Administrador de Entra del servidor |

Configuración del servicio:

- Producción y piloto: **General Purpose provisionado, 2 vCore, con redundancia de zona**. Pruebas y desarrollo: **General Purpose serverless** con pausa automática.
- Intercalación `Latin1_General_100_CI_AS_SC_UTF8` (ADR 0025).
- Sin acceso público. Solo un private endpoint en la red del AKS.
- Respaldos con almacenamiento de redundancia de zona (ZRS) o local (LRS). No usar almacenamiento geo-redundante: copiaría los datos fuera de Chile, porque Chile Central no tiene región pareada.
- Restauración a un punto en el tiempo: 35 días en producción y 7 días en los otros ambientes.

### 3. AKS

#### 3.1 Clústeres

| Clúster | Ambientes (espacios de nombres) | Nivel | Zonas |
| --- | --- | --- | --- |
| `aks-gchub-nonprod-clc-01` | `gchub-dev`, `gchub-test` | Free | Sin zonas |
| `aks-gchub-prod-clc-01` | `gchub-pilot`, `gchub-prod` | Standard (acuerdo de nivel de servicio del plano de control) | 1, 2 y 3 |

El piloto va en el clúster de producción: usa las cámaras reales del carro H0 y datos reales de faena. Los datos reales nunca entran al clúster de no producción.

#### 3.2 Configuración del clúster

| Tema | Valor propuesto |
| --- | --- |
| Región | Chile Central |
| Versión de Kubernetes | 1.37, con actualización automática de parches (canal `patch`) y de la imagen del nodo (`NodeImage`) en una ventana de mantenimiento semanal |
| Sistema operativo de los nodos | Azure Linux 3 |
| Red | Azure CNI Overlay con dataplane Cilium (políticas de red) |
| Plano de control | Clúster privado. El despliegue usa GitOps (extensión Flux de AKS): el clúster toma los manifiestos del repositorio y nadie entra a la API desde internet |
| Identidad | Integración con Entra ID y Azure RBAC para Kubernetes. Cuentas locales desactivadas. Workload Identity con emisor OIDC |
| Secretos | Key Vault `kv-gchub-<amb>-clc-01` con el driver Secrets Store CSI |
| Imágenes | `acrgchubprodclc01` (y `acrgchubnonprodclc01`), por digest, firmadas con cosign (ADR 0028). El clúster solo descarga de su registro |
| Entrada HTTPS | Gateway API. Primera opción: Application Gateway for Containers con WAF. Alternativa: application routing con Gateway API. No usar ingress-nginx (sin soporte desde noviembre de 2026) |
| Seguridad | Azure Policy (línea base de seguridad de pods), Microsoft Defender for Containers |
| Observabilidad | Azure Monitor: Prometheus administrado, Container Insights y Log Analytics `log-gchub-<amb>-clc-01` (ARQ-11) |
| Respaldo del clúster | Los manifiestos están en git (GitOps). Los datos durables están en Azure SQL. El nivel *vault* de AKS Backup no existe en Chile Central |

#### 3.3 Grupos de nodos

| Clúster | Grupo | Tamaño de VM | Nodos | Uso |
| --- | --- | --- | --- | --- |
| prod | `system` | Standard_D2ds_v5 (2 vCPU, 8 GiB) | 3, uno por zona | Complementos del sistema (taint `CriticalAddonsOnly`) |
| prod | `apps` | Standard_D4ds_v5 (4 vCPU, 16 GiB) | 2 a 4, con autoescalado, en las 3 zonas | Piloto y producción |
| nonprod | `system` | Standard_D2ds_v5 | 1 | Complementos del sistema |
| nonprod | `apps` | Standard_D4ds_v5 | 1 a 2, con autoescalado | Desarrollo y pruebas |

Si la serie v5 no está disponible en Chile Central, se usa la serie equivalente de la región.

#### 3.4 Cargas de trabajo de cada espacio de nombres

| Carga | Tipo | Réplicas | Almacenamiento | Exposición |
| --- | --- | --- | --- | --- |
| `web` (Nuxt: BFF, API, ingesta en vivo) | Deployment, estrategia `Recreate` | 1 (ADR 0025) | Evidencia en un volumen (pendiente, ver abajo) | HTTPS 443 por el Gateway |
| `db-migrate` | Job, antes de cada despliegue | — | — | Ninguna |
| `valkey` (sesiones, ADR 0027) | StatefulSet | 1 | Disco Premium ZRS | Solo interna |
| `mqtt` (Mosquitto, mTLS) | StatefulSet | 1 | Disco Premium ZRS | TCP 8883 por un balanceador de carga público con IP fija |
| `media-relay` (MediaMTX, ADR 0019) | Deployment | 1 | — | RTSPS desde el borde y UDP de WebRTC hacia los navegadores, por un balanceador de carga público con IP fija |

Los discos ZRS permiten que un pod de 1 réplica vuelva a iniciar en otra zona si una zona falla.

## Consecuencias

- `web`, `mqtt` y `valkey` siguen con 1 réplica. Una falla de zona los reinicia en otra zona en pocos minutos, pero son puntos únicos de falla (ARQ-12 parcial). Varias réplicas de `web` necesitan un ADR propio: el almacén en memoria y los códigos legibles deben pasar a un modelo compartido.
- El código debe soportar la autenticación de Entra ID en `server/database/connection.ts` (tipo `azure-active-directory-default` de `tedious`). Hoy solo acepta usuario y contraseña. Es un cambio con su propio pull request y tests.
- La migración 0001 crea el rol `ola1_app` y la 0002 lo renombra a `tower_app` (ADR 0029). En Azure, el usuario contenido de `web` se agrega a `tower_app` después de las migraciones.
- El borde publica hoy el video en vivo por RTSP sin TLS (solo en la red de Compose). En la nube, el relé necesita RTSPS con el token de la sesión.
- La red del carro sale solo por Starlink (ADR 0028). Las IP públicas del broker y del relé son fijas para que la regla de salida del router de BHP sea estable.
- Costo: 3 nodos de sistema y de 2 a 4 nodos de aplicación en producción, más 2 a 3 nodos en no producción, y 4 bases de datos General Purpose. El valor se calcula con la calculadora de Azure una vez que BHP acepte la propuesta.

## Pendiente

- Validación de BHP: nube Azure (TBD-12), suscripciones, convención de nombres de BHP y acceso delegado de GC-HUB (ARQ-04).
- Confirmar en Chile Central: redundancia de zona de Azure SQL Database General Purpose, Application Gateway for Containers y la serie de VM.
- Almacenamiento de la evidencia por 60 días (DAT-04, DAT-05): hoy es una carpeta local de `web` con cuota. Propuesta para un ADR siguiente: Blob Storage `stgchub<amb>clc01` con ZRS, acceso por private endpoint y Workload Identity.
- Varias réplicas de `web`, `mqtt` y `valkey` (ARQ-12).
- Valores de RPO y RTO (ARQ-12) y prueba de restauración.

## Fuentes

- Abreviaturas de recursos de Azure (Cloud Adoption Framework): <https://learn.microsoft.com/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations>
- Lista de regiones de Azure (Chile Central, 3 zonas, sin región pareada): <https://learn.microsoft.com/azure/reliability/regions-list>
- Versiones de Kubernetes soportadas en AKS: <https://learn.microsoft.com/azure/aks/supported-kubernetes-versions>
- Retiro de ingress-nginx en AKS: <https://blog.aks.azure.com/2025/11/13/ingress-nginx-update>
- Matriz de soporte de AKS Backup (nivel vault fuera de Chile Central): <https://learn.microsoft.com/azure/backup/azure-kubernetes-service-cluster-backup-support-matrix>
- Redundancia de zona de Azure SQL Database: <https://learn.microsoft.com/azure/azure-sql/database/high-availability-sla>
