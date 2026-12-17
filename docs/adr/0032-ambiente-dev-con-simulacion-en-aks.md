# 0032. Ambiente DEV con el mundo simulado en AKS y despliegue con Azure DevOps

- Estado: Aceptada para el ambiente DEV. Modificada por [0038](0038-dev-en-aks-sin-mundo-simulado.md): el mundo simulado ya no corre en AKS. No cambia el despliegue del PoV de BHP (ADR 0030).
- Fecha: 2026-12-10
- Relacionado: [0016](0016-simulador-en-el-monorepositorio.md) (simulador), [0019](0019-video-en-vivo-por-webrtc-y-rele.md) (video en vivo), [0020](0020-fuente-unica-de-datos-y-almacen.md) (mundo simulado), [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (SQL Server), [0030](0030-nombres-de-bases-de-datos-y-aks.md) (PoV de BHP).

## Contexto

El equipo necesita un ambiente compartido para mostrar la Torre de Control HSS fuera de un equipo local. El ambiente debe tener el mismo comportamiento que `make dev`: modo `sim`, mundo simulado de 10 puntos, SQL Server, Valkey y el IdP de desarrollo.

La aplicación en modo `sim` no corre con la imagen `runtime`: `tower-guard.ts` rechaza la semilla y la ingesta en vivo con `NODE_ENV=production` (ADR 0020). Por eso el ambiente usa la imagen `dev` (`nuxt dev`).

El PoV de BHP (ADR 0030) es otro ambiente, en el tenant de BHP y sin IP públicas. Este ADR no lo cambia.

## Decisión

1. El ambiente DEV corre en un AKS propio, en el espacio de nombres `gchub-dev`. Los archivos están en `infra-azure/`.
2. Los manifiestos usan Kustomize: `k8s/base` y 2 overlays (`dev` y `dev-small`). Reusan los archivos de configuración de `infra/` (SQL Server, IdP, Mosquitto, MediaMTX), sin copias.
3. Los valores del ambiente son marcadores `__NOMBRE__`. `scripts/render.py` valida cada valor con un patrón estricto antes de reemplazarlo. Un valor nunca agrega claves YAML ni recursos.
4. Las imágenes `web` y `simulator` vienen solo del ACR y siempre por digest.
5. Un pipeline de Azure DevOps (`pipelines/azure-pipelines.dev.yml`) tiene 3 stages: `Validate` (pull request y `main`), `Build` y `Deploy` (solo `refs/heads/main`).
6. `Validate` no usa la conexión de servicio ni el grupo de variables. El código de un pull request nunca llega a Azure.
7. `Build` construye las imágenes en el agente, las escanea con Grype (falla con un aviso crítico con corrección) y después las sube. La subida usa un token corto de `az acr login`, sin contraseña del registro.
8. La conexión de servicio ARM usa Workload identity federation. No hay credencial estática.
9. Los secretos están solo en Key Vault. `scripts/bootstrap-keyvault.sh` los crea 1 vez con valores aleatorios. El driver Secrets Store CSI los lee con Workload Identity. Cada workload tiene su `SecretProviderClass` con solo sus secretos.
10. El grupo de variables `gchub-aks-dev` no tiene secretos.
11. `scripts/deploy.sh` aplica los manifiestos por fases (`gchub.cl/phase`): `foundation`, `setup`, `data`, `dbinit`, `migrate` y `app`. Espera cada Job y cada rollout. Los Jobs se borran y se crean otra vez en cada despliegue.
12. El espacio de nombres, la StorageClass y los controladores NGINX son recursos del clúster. Una persona los aplica 1 vez (`k8s/cluster`). La identidad del pipeline solo tiene permisos en `gchub-dev`.
13. La entrada de las personas usa el add-on App Routing (NGINX administrado) con TLS desde Key Vault. Cada Ingress acepta solo `ALLOWED_CIDRS` y las direcciones del clúster. El controlador usa `externalTrafficPolicy: Local`; `deploy.sh` se detiene si no.
14. El certificado TLS es autofirmado, creado por Key Vault para `APP_HOST` e `IDP_HOST` (12 meses). `web` confía solo en ese certificado (`NODE_EXTRA_CA_CERTS`). La verificación TLS sigue activa.
15. Cada host tiene su controlador NGINX, con su IP pública y su etiqueta DNS de Azure. Cada controlador tiene 1 réplica: el nodo de 4 vCPU no tiene lugar para una segunda.
16. El overlay por defecto es `dev-small`: el mismo stack para 1 nodo de 4 vCPU. Baja las reservas de CPU y la actividad del simulador a la mitad. Los 10 puntos siguen activos. `dev` usa las reservas completas y necesita un nodo de 8 vCPU o más.
17. El volumen compartido (PKI, semilla, catálogo de versiones y CA de SQL Server) es Azure Files NFS Premium con `NoRootSquash`. Los discos de un solo pod son Azure Disks.
18. NetworkPolicies niegan por defecto el tráfico de entrada y de salida. PodSecurity aplica `baseline`. Solo los Jobs `pki` y `mssql-tls` corren como root, con `CHOWN`, `DAC_OVERRIDE` y `FOWNER`. Semgrep marca el valor `runAsNonRoot: false`. Las 3 líneas de esos Jobs tienen un comentario `nosemgrep` con el motivo. Ningún otro manifiesto usa esa excepción.
19. El video en vivo usa un balanceador UDP con una IP pública estática (`gchub-dev-relay-pip`), limitado a `ALLOWED_CIDRS`.
20. La consola del simulador no está en el Ingress. Se abre solo con `kubectl port-forward`.
21. Nuxt DevTools está apagado en el ambiente (`NUXT_DEVTOOLS=false`, leído por `apps/web/nuxt.config.ts`).
22. Las tareas de Azure DevOps no se pueden fijar por SHA. Se fijan por versión mayor (`AzureCLI@2`). `kubelogin` se descarga con versión y SHA-256 fijos. La imagen de Grype usa tag y digest.

## Alternativas descartadas

- Imagen `runtime` en DEV: no carga el mundo simulado (`tower-guard.ts`).
- Azure SQL Database en DEV: el ambiente reproduce `make dev`, con SQL Server Developer en un contenedor. Azure SQL queda para el PoV (ADR 0030).
- Secretos en el grupo de variables: quedan en el pipeline y en sus logs. Key Vault con Workload Identity no expone valores al pipeline.
- Construir las imágenes con `az acr build`: el escaneo debe ocurrir antes de que la imagen llegue al registro.

## Consecuencias

- El ambiente es solo de desarrollo. El IdP acepta cualquier usuario de prueba y `web` corre con `nuxt dev`. No se cargan datos reales.
- El ambiente queda expuesto a Internet, limitado por la lista de IP. Una lista mal escrita abre el IdP de prueba. `render.py` rechaza rangos más amplios que `/16` (IPv4) o `/48` (IPv6) y el rango `/0`.
- Azure DevOps ejecuta el YAML de la rama. Los checks "Branch control" (solo `main`) en la conexión de servicio, el environment y el grupo de variables son obligatorios (`infra-azure/README.md`).
- Los certificados de la PKI del simulador duran 30 días. Sin despliegues por 28 días, una persona ejecuta el pipeline a mano.
- El despliegue no borra recursos que salen de los manifiestos.
- El primer despliegue tarda unos 20 min: `nuxt dev` compila la aplicación al iniciar.

## Pendiente

- Medir el uso real (`kubectl top pods -n gchub-dev`) y ajustar `k8s/overlays/dev-small/resources.yaml`.
- Confirmar el primer despliegue real en AKS con evidencia (AGENTS.md sección 11).
