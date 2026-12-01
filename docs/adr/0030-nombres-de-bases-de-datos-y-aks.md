# 0030. Despliegue del PoV en Azure de BHP: nombres, base de datos, AKS y red

- Estado: Propuesta. Se ajusta al diagrama de despliegue de BHP y necesita su validación (ARQ-05, ARQ-08, TBD-12).
- Fecha: 2026-12-01
- Relacionado: [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (SQL Server), [0027](0027-valkey-y-licencias-del-nucleo.md) (Valkey y núcleo GC-HUB), [0028](0028-actualizacion-del-borde.md) (borde), [0029](0029-nombre-torre-de-control-hss.md) (nombre `tower`).

## Contexto

Se pidió definir el nombre de las bases de datos y el AKS donde corre el núcleo GC-HUB de la nube.

BHP compartió el diagrama «BHP - ENC AI DCT Vision - Deployment Viewpoint - Target State - PoV Environment» (2026-11-06). El diagrama fija:

| Tema | Lo que fija BHP |
| --- | --- |
| Tenant y suscripción | Tenant de BHP. Grupo de recursos `it-poc-dctvisionaiminam` |
| Ambiente | 1 solo ambiente de prueba de valor (PoV), con el código `poc` |
| Región del cómputo | US West 2 (`usw2`): AKS `it-usw2-aks-dctvisionai`, VM de GPU y VM del agente de DevOps |
| Servicios de datos | Con el código `clc1`: almacenamiento (Blob y Queue), Key Vault, ACR y Azure SQL, cada uno con un private endpoint en la red de `usw2` |
| Red | VNet `it-poc-vnt-10.xx.xx.xx-dctai` con 3 subredes: `sub-poc-iaas-dctvisionai`, `sub-poc-aks-dctvisionai` y `sub-poc-paas-ingres-dctvisionai` |
| Entrada de usuarios | `https://dctvisionai-poc.bhp.com` desde la red de Escondida, por el Internal Application Gateway del hub de BHP |
| Entrada del borde | El carro sale por el router SD-WAN y Starlink al Internal Firewall del hub (`udp/tcp`) |
| Identidad | Azure Entra ID de BHP |
| CI/CD y operación | Azure DevOps (SaaS) con un agente en la VM `MUSW20ETDCT002`. Power BI. Azure Virtual Desktop para administrar |

Restricciones del código:

- `web` corre con 1 sola instancia: el almacén en memoria es el modelo de lectura y asigna los códigos `H-`, `INC-` y `EXP-` (ADR 0025 §6).
- La conexión a SQL Server acepta hoy solo usuario y contraseña (`server/database/connection.ts`).
- La ingesta en vivo y las rutas de máquina del borde existen solo en el modo `sim`. `tower-guard.ts` impide iniciar con ellas en producción (ADR 0020).

## Decisión propuesta

### 1. Nombres: la convención de BHP

GC-HUB usa la convención de BHP: `it-<región>-<ambiente>-<tipo>-<carga>`, con la carga `dctvisionai` y el ambiente `poc`. La propuesta anterior (convención `gchub` del Cloud Adoption Framework) queda retirada.

| Recurso | Nombre en el diagrama | Observación |
| --- | --- | --- |
| AKS | `it-usw2-aks-dctvisionai` | Sin el código de ambiente, a diferencia del resto. Confirmar |
| Azure SQL (servidor lógico) | `it-clc1-poc-sql-dctvisionai` | Válido |
| Key Vault | `it-clc1-poc-akv-dctvisionai` | 27 caracteres: Key Vault acepta de 3 a 24. Necesita otro nombre |
| Container Registry | `it-clc1-poc-acr-dctvisionai` | ACR solo acepta letras y números: `itclc1pocacrdctvisionai` |
| Cuenta de almacenamiento | `it-clc1-poc-stg-dctvisionai` | Solo minúsculas y números, de 3 a 24: `itclc1pocstgdctvisionai` (23) |
| Espacio de nombres de Kubernetes | — | Propuesta: `dctvisionai` |

### 2. Base de datos

| Tema | Propuesta |
| --- | --- |
| Servidor | `it-clc1-poc-sql-dctvisionai` |
| Base de datos | `dctvisionai`. Sigue el nombre de la carga de BHP. El código lo lee de `NUXT_DATABASE_NAME`, así que BHP puede elegir otro sin cambios de código |
| Esquemas | `tower` (Torre de Control HSS, ADR 0029) y `migration` (migraciones). Un dominio nuevo agrega su propio esquema y su rol `<esquema>_app` |
| Equipo local y CI | `gchub` y `gchub_test` en Docker, sin cambios. El guard de los tests acepta solo `gchub_test` |
| Nivel | General Purpose provisionado, 2 vCore. Redundancia de zona si la región la ofrece |
| Autenticación | Solo Microsoft Entra ID. La identidad de `web` es un usuario contenido, miembro de `tower_app`. La identidad del job de migraciones es miembro de `db_owner` |
| Acceso | Solo private endpoint. La administración entra por Azure Virtual Desktop |
| Intercalación | `Latin1_General_100_CI_AS_SC_UTF8` (ADR 0025) |
| Respaldos | Almacenamiento ZRS o LRS, nunca geo-redundante, para que no salgan de la región de los datos |

### 3. AKS

1 clúster, el de BHP (`it-usw2-aks-dctvisionai`), en la subred `sub-poc-aks-dctvisionai`. Las cargas de GC-HUB van en el espacio de nombres `dctvisionai`:

| Carga | Tipo | Réplicas | Almacenamiento | Exposición |
| --- | --- | --- | --- | --- |
| `web` (Nuxt: interfaz, BFF, API, ingesta y comandos) | Deployment, estrategia `Recreate` | 1 (ADR 0025) | Evidencia en Blob Storage (pendiente) | Servicio interno, detrás del Internal Application Gateway de BHP |
| `db-migrate` | Job antes de cada versión | — | — | Ninguna |
| `valkey` (sesiones, ADR 0027) | StatefulSet | 1 | Disco persistente | Solo dentro del clúster |
| `mqtt` (Mosquitto, mTLS) | StatefulSet | 1 | Disco persistente | Balanceador **interno**, sin IP pública |
| `media-relay` (MediaMTX, ADR 0019) | Deployment | 1 | — | Balanceador **interno**, sin IP pública |

- Imágenes desde el ACR de BHP, por digest y firmadas con cosign (ADR 0028).
- Secretos y llaves de firma desde Key Vault, con Workload Identity y el driver Secrets Store CSI.
- Ningún servicio de GC-HUB tiene IP pública. mTLS, firmas y tokens se mantienen como defensa adicional.
- `NUXT_PUBLIC_APP_ORIGIN` = `https://dctvisionai-poc.bhp.com`: la verificación de origen compara con ese valor.

Tamaño propuesto. El clúster es de BHP: estos valores son lo que GC-HUB necesita, no una configuración de BHP.

| Tema | Propuesta |
| --- | --- |
| Nivel del clúster | Standard, con SLA del plano de control |
| Nodos para GC-HUB | 1 grupo de nodos Linux: 2 nodos `Standard_D4s_v5` (4 vCPU y 16 GiB cada uno), en zonas distintas si la región lo permite |
| Reserva de las cargas | `web` 1 vCPU y 2 GiB, `media-relay` 1 vCPU y 1 GiB, `valkey` 0,25 vCPU y 0,5 GiB, `mqtt` 0,25 vCPU y 0,25 GiB, `db-migrate` 0,25 vCPU y 0,5 GiB (solo durante el despliegue). Total: unos 2,75 vCPU y 4,25 GiB |
| Discos | 2 Azure Disk pequeños, para `valkey` y `mqtt` |
| Funciones del clúster | Azure CNI, emisor OIDC y Workload Identity, driver Secrets Store CSI, políticas de red, permiso `AcrPull` sobre el ACR y balanceadores internos |
| API del clúster | Privada, o con IP autorizadas para el agente de Azure DevOps. Decide BHP |

PRECAUCIÓN: la reserva es una estimación desde los límites de memoria del entorno de desarrollo (por ejemplo, `mem_limit: 768m` de `web` en `infra/compose.dev.yaml`). No está medida bajo carga.

### 4. Flujos de red y reglas del firewall que pedimos a BHP

| # | Origen | Destino | Puerto | Uso |
| --- | --- | --- | --- | --- |
| 1 | Escritorio BHP (Escondida, IT Zone 1) | Internal Application Gateway → `web` | TCP 443 | Interfaz, API, SSE y señalización WHEP |
| 2 | Escritorio BHP | `media-relay` | UDP 8189 (o TCP con TURN) | Video en vivo WebRTC. Por resolver: el Application Gateway no pasa UDP |
| 3 | Borde del carro (SD-WAN) | Internal Firewall → `mqtt` | TCP 8883 | MQTT 5 con mTLS: eventos, comandos, configuración y versiones |
| 4 | Borde del carro | Internal Firewall → `web` | TCP 443 | Subida de evidencia y snapshots, descarga de versiones (ADR 0028) |
| 5 | Borde del carro | Internal Firewall → `media-relay` | TCP 8322 | Publicación RTSPS del video en vivo |
| 6 | AKS | Private endpoint de Azure SQL | TCP 1433 | Base de datos |
| 7 | AKS | Private endpoints de Key Vault, ACR y almacenamiento | TCP 443 | Secretos, imágenes y evidencia |
| 8 | AKS | Entra ID (`login.microsoftonline.com`) | TCP 443 | Login OIDC de los usuarios |
| 9 | Agente de DevOps (`MUSW20ETDCT002`) | API del AKS y ACR | TCP 443 | Despliegue |
| 10 | Azure Virtual Desktop | Private endpoint de Azure SQL | TCP 1433 | Administración de la base de datos |

## Consecuencias

- La propuesta anterior de 2 clústeres y 4 ambientes queda para después del PoV (ARQ-10).
- `web`, `mqtt` y `valkey` son puntos únicos de falla (ARQ-12 parcial). Varias réplicas de `web` necesitan un ADR propio.
- El código debe aceptar la autenticación de Entra ID en `server/database/connection.ts` (tipo `azure-active-directory-default` de `tedious`).
- El relé necesita RTSPS. Hoy el borde simulado publica RTSP sin TLS dentro de la red de Compose.
- El diagrama de BHP no muestra `valkey`, `mqtt`, `media-relay` ni `db-migrate`. GC-HUB los declara (SEG-07).

## Por resolver con BHP

1. **Residencia de los datos (ARQ-06, ARQ-07).** El cómputo (AKS y VM de GPU) está en US West 2. Los datos parecen estar en Chile Central (`clc1`, sin confirmar). El contrato exige una aprobación previa de BHP para procesar fuera de Chile. Además, cada acción de una persona confirma primero en SQL (ADR 0025): con la aplicación en EE. UU. y la base en Chile, cada viaje suma latencia, estimada en unos 150 ms (sin medir). Pedimos la aprobación escrita y que la aplicación y la base de datos queden en la misma región.
2. **Video en vivo.** WebRTC usa UDP desde el relé hasta el navegador. El Internal Application Gateway solo pasa HTTP(S). Opciones: una regla UDP del firewall, o un servidor TURN sobre TCP 443 dentro del AKS.
3. **Ingesta en producción.** Hoy la ingesta en vivo existe solo con el simulador. El PoV con el carro real necesita un ADR: PKI (de BHP o de GC-HUB), una credencial por punto (cierra el hallazgo bajo 2 del ADR 0028) y el retiro del bloqueo de `tower-guard.ts` solo para la fuente real.
4. **CI/CD.** BHP usa Azure DevOps con un agente propio. Nuestro CI está en GitHub Actions. Decidir si el despliegue pasa a Azure DevOps o si el agente de BHP despliega desde GitHub.
5. **Queue Storage.** Nuestro diseño no usa colas. Preguntar su uso.
6. **Power BI.** Si lee la base de datos, proponemos un esquema `report` con vistas sin datos por persona y un rol de solo lectura (PR-1 a PR-6, SEG-04).
7. **Identidad del borde.** El diagrama tiene una línea del borde hacia Entra ID. Preguntar si BHP espera que el borde se autentique con Entra ID.
8. **Nombres.** Corregir los nombres de Key Vault, ACR y almacenamiento (sección 1). Confirmar el nombre del AKS sin `poc` y el nombre de la base de datos.

## Fuentes

- Reporte para BHP: [`docs/propuesta-despliegue-pov/index.html`](../propuesta-despliegue-pov/index.html). Tiene la misma información, con el diagrama de despliegue y la descripción de cada parte.
- Diagrama de BHP «Deployment Viewpoint - Target State - PoV Environment», 2026-11-06 (compartido por el cliente, fuera del repositorio).
- Reglas de nombres de recursos de Azure: <https://learn.microsoft.com/azure/azure-resource-manager/management/resource-name-rules>
- Lista de regiones de Azure: <https://learn.microsoft.com/azure/reliability/regions-list>
- Alta disponibilidad de Azure SQL Database: <https://learn.microsoft.com/azure/azure-sql/database/high-availability-sla>
