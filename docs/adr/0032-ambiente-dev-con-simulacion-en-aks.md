# 0032. Ambiente DEV con el mundo simulado en AKS, desplegado por Azure DevOps

- Estado: Propuesta. Necesita la validación del dueño del clúster y de la suscripción.
- Fecha: 2026-12-23
- Relacionado: [0010](0010-desarrollo-en-docker.md) (`make dev`), [0016](0016-simulador-en-el-monorepositorio.md) (simulador), [0019](0019-video-en-vivo-por-webrtc-y-rele.md) (video en vivo), [0020](0020-fuente-unica-de-datos-y-almacen.md) (fuente única de datos), [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (SQL Server), [0030](0030-nombres-de-bases-de-datos-y-aks.md) (PoV en Azure).

## Contexto

El ambiente con el mundo simulado corre solo en el equipo de cada persona (`make dev`, ADR 0010). El usuario pidió (2026-12-23) un ambiente DEV compartido en AKS, con el mundo simulado, que un pipeline de Azure DevOps despliega con cada cambio en `main`.

Restricciones del código:

- `tower-guard.ts` impide la semilla y la ingesta en vivo con `NODE_ENV=production` (ADR 0020). El build de Nitro fija `NODE_ENV=production` en la imagen `runtime`. Esa imagen no puede correr el modo `sim`.
- El simulador nunca entra en producción (ADR 0016).
- `link` (Toxiproxy) separa la red del sitio y la red de la nube en Compose. El certificado del broker nombra `mqtt`.
- Varios servicios comparten volúmenes (`sim-pki`, `sim-seed`, `sim-releases`, `mssql-tls`). Los scripts dan cada llave a un UID distinto.
- La consola del simulador acepta solo un `Host` local (`apps/simulator/src/control/server.ts`).

Decisiones del usuario (2026-12-23): IdP `mock-oauth2-server` en AKS, Ingress NGINX con TLS y lista de IP, y SQL Server 2025 Developer en AKS.

## Decisión

1. **Carpeta `infra-azure/`.** Tiene los manifiestos (Kustomize, sin dependencias nuevas), los scripts y el pipeline. Reutiliza los archivos de configuración de `infra/` sin copiarlos.
2. **Mismo stack que `make dev`.** Un espacio de nombres `gchub-dev` con `web`, `db-migrate`, `valkey`, `mssql`, `db-init`, `idp`, `pki`, `mqtt`, `link`, `simulator`, `mediamtx` y `media-relay`. Las imágenes de terceros usan el mismo tag y digest que los Compose.
3. **`web` usa el target `dev` del Dockerfile (`nuxt dev`).** No se debilita `tower-guard.ts`. Este ambiente no es producción y no tiene datos reales.
4. **Red del sitio y de la nube con nombres de Service.** `mqtt`, `web` y `media-relay` apuntan a `link`. `cloud-mqtt`, `cloud-web` y `cloud-relay` apuntan a los servicios reales. El certificado del broker agrega el nombre `cloud-mqtt` (`pki-init.ts`), para que `web` hable con el broker sin pasar por `link`.
5. **Volumen compartido en Azure Files NFS (Premium, RWX).** NFS conserva el dueño y el modo de cada archivo. Cada pod monta solo sus carpetas (`subPath`). Los discos de un solo pod son Azure Disk.
6. **Secretos solo en Key Vault.** `bootstrap-keyvault.sh` los crea una vez con valores aleatorios. El driver Secrets Store CSI los lee con Workload Identity. Cada carga tiene su propio `SecretProviderClass` y su propio Secret, con solo sus secretos (mínimo privilegio). Ningún secreto está en el repositorio, en el pipeline ni en el grupo de variables.
7. **Entrada.** Add-on de App Routing (NGINX) con TLS de Key Vault y `whitelist-source-range`. Hosts: aplicación e IdP. La lista suma las IP del grupo de variables y las direcciones del clúster: `web` llama al emisor del IdP por su URL pública. El video WebRTC usa un balanceador UDP 8190 con IP pública estática y `loadBalancerSourceRanges`.
8. **La consola del simulador no está en el Ingress.** Se abre con `kubectl port-forward`. Usa `SIM_CONTROL_AUTH=token`.
9. **NetworkPolicy.** Deniega todo el tráfico de entrada y de salida por defecto y permite un flujo por política, igual que las redes de Compose. Ningún pod llega al servicio de metadatos de la instancia ni al endpoint NFS del volumen compartido.
10. **Pod Security `baseline`.** Solo los Jobs `pki` y `mssql-tls` corren como root, con `CHOWN`, `DAC_OVERRIDE` y `FOWNER`, igual que en Compose. Los demás pods cumplen `restricted`, salvo `readOnlyRootFilesystem` en `web` y `db-migrate` (`nuxt dev` escribe en `/repo`).
11. **Pipeline.** `trigger: main` y `pr: main`, con filtro de rutas. Un pull request ejecuta solo el stage `Validate`: tests de `render.py` y render de los manifiestos con valores de ejemplo, sin conexión de servicio, sin grupo de variables y sin secretos. `Build` y `Deploy` corren solo en `refs/heads/main`. `az acr build` construye las imágenes en el ACR (el agente no necesita Docker para construir). El despliegue usa el digest. Grype escanea las 2 imágenes y falla con un aviso crítico con corrección. `render.py` valida cada valor del grupo de variables antes de ponerlo en un manifiesto. `deploy.sh` aplica por fases y espera cada Job.
12. **Control de rama.** La conexión de servicio, el environment `gchub-infra-aks`, el grupo de variables `gchub-aks-dev` y el pool de un agente propio tienen el check "Branch control" (solo `refs/heads/main`). La condición del YAML sola no basta: Azure DevOps usa el YAML de la rama que se ejecuta. Un pull request puede cambiar ese YAML; los checks bloquean su acceso a Azure. Los builds de forks necesitan el comentario de una persona del equipo y no reciben secretos.
13. **Mínimo privilegio del pipeline.** El espacio de nombres y la clase de almacenamiento son recursos del clúster. Una persona los crea una vez (`k8s/cluster/`). La identidad del pipeline escribe solo en `gchub-dev`. `deploy.sh` se detiene si el controlador de Ingress no usa `externalTrafficPolicy: Local`.
14. **Tareas de Azure DevOps.** No se pueden fijar por SHA. Se fijan por versión mayor (`AzureCLI@2`). La imagen de Grype se fija por tag y digest.

## Consecuencias

- Hay un ambiente compartido para demostraciones y pruebas manuales, igual al de `make dev`.
- El ambiente expone 2 hosts HTTPS y 1 puerto UDP. Los 3 tienen lista de IP. El IdP de desarrollo acepta cualquier usuario de prueba: la lista de IP es el control principal.
- `nuxt dev` no es un servidor endurecido. La imagen `dev` tiene `pnpm` y `corepack`. Por eso el escaneo falla solo con avisos críticos, no con altos. La imagen `runtime` sigue con su escaneo estricto en GitHub Actions.
- Los certificados de la PKI del simulador duran 30 días. Cada despliegue ejecuta otra vez `pki`. Sin despliegues por más de 28 días, el borde simulado pierde la conexión hasta el próximo despliegue.
- El rate limit de `/api` cuenta por IP del controlador de Ingress, no por persona: `trustedProxies` acepta IP fijas, no rangos.
- Azure Files Premium empieza en 100 GiB por recurso compartido. Se usa 1 solo recurso compartido con 4 carpetas.
- Todas las cargas usan la misma identidad administrada, con lectura de todo el Key Vault. Un pod comprometido que pide un token para esa identidad puede leer los otros secretos.
- La contraseña de Valkey queda en el argv de `valkey-server`, igual que en Compose.
- No hay `prune`: un recurso que se borra de los manifiestos queda en el clúster hasta que una persona lo borra.

## Por resolver

1. Si el ambiente pasa al clúster de BHP (ADR 0030), confirmar App Routing, Azure Files NFS y la IP pública del relé.
2. Ejecutar `render.py` y sus tests en el CI de GitHub Actions.
3. Medir los recursos reales de cada pod en AKS y ajustar `requests` y `limits`.

## Fuentes

- Add-on de App Routing con certificados de Key Vault: <https://learn.microsoft.com/azure/aks/app-routing-dns-ssl>
- Secrets Store CSI con Workload Identity: <https://learn.microsoft.com/azure/aks/csi-secrets-store-identity-access>
- Azure Files NFS con el driver CSI: <https://learn.microsoft.com/azure/aks/azure-files-csi>
- `az acr build`: <https://learn.microsoft.com/cli/azure/acr#az-acr-build>
- Tarea `AzureCLI@2`: <https://learn.microsoft.com/azure/devops/pipelines/tasks/reference/azure-cli-v2>
