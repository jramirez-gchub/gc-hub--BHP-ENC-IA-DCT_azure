# 0032. Ambiente DEV con el mundo simulado en AKS, desplegado por Azure DevOps

- Estado: Propuesta. Necesita la validación del dueño del clúster y de la suscripción.
- Fecha: 2026-12-06
- Relacionado: [0010](0010-desarrollo-en-docker.md) (`make dev`), [0016](0016-simulador-en-el-monorepositorio.md) (simulador), [0019](0019-video-en-vivo-por-webrtc-y-rele.md) (video en vivo), [0020](0020-fuente-unica-de-datos-y-almacen.md) (fuente única de datos), [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (SQL Server), [0030](0030-nombres-de-bases-de-datos-y-aks.md) (PoV en Azure).

## Contexto

El ambiente con el mundo simulado corre solo en el equipo de cada persona (`make dev`, ADR 0010). El usuario pidió (2026-12-06) un ambiente DEV compartido en AKS, con el mundo simulado, que un pipeline de Azure DevOps despliega con cada cambio en `main`.

Restricciones del código:

- `tower-guard.ts` impide la semilla y la ingesta en vivo con `NODE_ENV=production` (ADR 0020). El build de Nitro fija `NODE_ENV=production` en la imagen `runtime`. Esa imagen no puede correr el modo `sim`.
- El simulador nunca entra en producción (ADR 0016).
- `link` (Toxiproxy) separa la red del sitio y la red de la nube en Compose. El certificado del broker nombra `mqtt`.
- Varios servicios comparten volúmenes (`sim-pki`, `sim-seed`, `sim-releases`, `mssql-tls`). Los scripts dan cada llave a un UID distinto.
- La consola del simulador acepta solo un `Host` local (`apps/simulator/src/control/server.ts`).

Decisiones del usuario (2026-12-06): IdP `mock-oauth2-server` en AKS, Ingress NGINX con TLS y lista de IP, y SQL Server 2025 Developer en AKS.

## Decisión

1. **Carpeta `infra-azure/`.** Tiene los manifiestos (Kustomize, sin dependencias nuevas), los scripts y el pipeline. Reutiliza los archivos de configuración de `infra/` sin copiarlos.
2. **Mismo stack que `make dev`.** Un espacio de nombres `gchub-dev` con `web`, `db-migrate`, `valkey`, `mssql`, `db-init`, `idp`, `pki`, `mqtt`, `link`, `simulator`, `mediamtx` y `media-relay`. Las imágenes de terceros usan el mismo tag y digest que los Compose.
3. **`web` usa el target `dev` del Dockerfile (`nuxt dev`).** No se debilita `tower-guard.ts`. Este ambiente no es producción y no tiene datos reales.
4. **Red del sitio y de la nube con nombres de Service.** `mqtt`, `web` y `media-relay` apuntan a `link`. `cloud-mqtt`, `cloud-web` y `cloud-relay` apuntan a los servicios reales. El certificado del broker agrega el nombre `cloud-mqtt` (`pki-init.ts`), para que `web` hable con el broker sin pasar por `link`.
5. **Volumen compartido en Azure Files NFS (Premium, RWX).** NFS conserva el dueño y el modo de cada archivo. Cada pod monta solo sus carpetas (`subPath`). Los discos de un solo pod son Azure Disk.
6. **Secretos solo en Key Vault.** `bootstrap-keyvault.sh` los crea una vez con valores aleatorios. El driver Secrets Store CSI los lee con Workload Identity. Cada carga tiene su propio `SecretProviderClass` y su propio Secret, con solo sus secretos (mínimo privilegio). Ningún secreto está en el repositorio, en el pipeline ni en el grupo de variables.
7. **Entrada.** Cambio del 2026-12-15 (ADR 0033): oauth2-proxy con Microsoft Entra ID reemplaza la lista de IP de las personas; el texto de este punto queda como historia. Add-on de App Routing (NGINX) con TLS de Key Vault y `whitelist-source-range`. Hosts: aplicación e IdP, cada uno con su controlador NGINX, su IP pública y su nombre de Azure (`<etiqueta>.westus2.cloudapp.azure.com`), porque una IP pública tiene 1 sola etiqueta DNS. Los 2 controladores están en `k8s/cluster/ingress-controllers.yaml`. La lista suma las IP del grupo de variables y las direcciones del clúster: `web` llama al emisor del IdP por su URL pública. El video WebRTC usa un balanceador UDP 8190 con IP pública estática y `loadBalancerSourceRanges`.
8. **La consola del simulador no está en el Ingress.** Se abre con `kubectl port-forward`. Usa `SIM_CONTROL_AUTH=token`.
9. **NetworkPolicy.** Deniega todo el tráfico de entrada y de salida por defecto y permite un flujo por política, igual que las redes de Compose. Ningún pod llega al servicio de metadatos de la instancia ni al endpoint NFS del volumen compartido.
10. **Pod Security `baseline`.** Solo los Jobs `pki` y `mssql-tls` corren como root, con `CHOWN`, `DAC_OVERRIDE` y `FOWNER`, igual que en Compose. Los demás pods cumplen `restricted`, salvo `readOnlyRootFilesystem` en `web` y `db-migrate` (`nuxt dev` escribe en `/repo`).
11. **Pipeline.** `trigger: main` y `pr: main`, con filtro de rutas. Un pull request ejecuta solo el stage `Validate`: tests de `render.py` y render de los manifiestos con valores de ejemplo, sin conexión de servicio, sin grupo de variables y sin secretos. `Build` y `Deploy` corren solo en `refs/heads/main`. El agente construye las 2 imágenes con `docker build`. Grype escanea cada imagen local y falla con un aviso crítico con corrección. Después, `docker push` sube la imagen al ACR con un token de corta duración (`az acr login` con la conexión ARM de Workload identity federation y el rol `AcrPush`). No hay contraseña de registro. Una imagen con un aviso crítico no llega al registro. El despliegue usa el digest. Cambio del 2026-12-08: antes se usaba `az acr build`, que necesita el rol "Container Registry Tasks Contributor". La política de RBAC de la suscripción no permite asignar ese rol. `render.py` valida cada valor del grupo de variables antes de ponerlo en un manifiesto. `deploy.sh` aplica por fases y espera cada Job.
12. **Control de rama.** La conexión de servicio ARM, el environment `gchub-infra-aks`, el grupo de variables `gchub-aks-dev` y el pool de un agente propio tienen el check "Branch control" (solo `refs/heads/main`). La condición del YAML sola no basta: Azure DevOps usa el YAML de la rama que se ejecuta. Un pull request puede cambiar ese YAML; los checks bloquean su acceso a Azure. Los builds de forks necesitan el comentario de una persona del equipo y no reciben secretos.
13. **Mínimo privilegio del pipeline.** El espacio de nombres y la clase de almacenamiento son recursos del clúster. Una persona los crea una vez (`k8s/cluster/`). La identidad del pipeline escribe solo en `gchub-dev`. `deploy.sh` se detiene si el controlador de Ingress no usa `externalTrafficPolicy: Local`.
14. **Tareas de Azure DevOps.** No se pueden fijar por SHA. Se fijan por versión mayor (`AzureCLI@2`). La imagen de Grype se fija por tag y digest. `kubelogin` no viene en el agente de Microsoft: el stage `Deploy` lo descarga de la release de GitHub con versión y SHA-256 fijos (v0.2.22), y falla si el archivo no coincide. El escaneo usa la imagen de este archivo con una expresión de plantilla (`${{ variables.GRYPE_IMAGE }}`): un grupo de variables no la puede reemplazar. Grype usa su límite por defecto de antigüedad de la base (5 días), sin excepciones. Una excepción anterior (30 días) se quitó el 2026-12-09: se basó en el reloj desincronizado de un equipo, y Anchore publica una base cada día.
15. **Región y tamaño (2026-12-08).** El ambiente corre en `westus2`, la región del PoV de BHP (ADR 0030): AKS `gchub-aks-usw2` en el grupo `gchub-usw2`, con 1 nodo `Standard_D4as_v7` (4 vCPU, 16 GiB). Motivos: costo (~178 USD/mes, contra ~306 USD/mes en `brazilsouth` con el mismo stack) y cercanía con producción. En `westus2` la suscripción no tiene `D4s_v4` ni cuota para v5 y v6. El ACR `gchubusw2` (Basic, usuario administrador desactivado), el Key Vault `kv-gchub-dev-usw2` y la identidad `gchub-dev-secrets` están en el mismo grupo `gchub-usw2`. No quedan recursos del ambiente en `brazilsouth`. NGINX de App Routing usa 1 réplica, sin escalar (`maxReplicas: 1`), porque el nodo no tiene lugar para una 2ª. Nombres (2026-12-08): el dominio `gc-hub.tech` no es del equipo, así que el ambiente usa los nombres de Azure `gchub-dev.westus2.cloudapp.azure.com` (aplicación) y `gchub-dev-idp.westus2.cloudapp.azure.com` (IdP). El 2º controlador cuesta 1 IP pública (~3,65 USD/mes) y 1 pod NGINX.
16. **Overlay `dev-small` (2026-12-08).** El overlay por defecto baja las reservas de CPU del stack de 3800m a 1450m: `web` 200m, el job `db-migrate` 50m (con 250m quedaba `Pending` con todo el stack en marcha; 2026-12-09), `simulator` 400m, `mediamtx` y `media-relay` 150m cada uno, y `mssql` 250m. El simulador usa la mitad de la actividad (`SIM_ACTIVITY=0.5`). Mantiene 1280 × 720: MediaMTX codifica el video en vivo con ese tamaño fijo (`infra/sim/mediamtx.yml`), y un cuadro de 640 × 360 se veía como un mosaico de 2 × 4 copias (corregido el 2026-12-09). Los 10 puntos siguen activos: un filtro `SIM_POINTS` dejaría puntos sin borde. No cambian la memoria, los límites, las imágenes ni los controles de seguridad. El overlay `dev` conserva las reservas completas para un nodo de 8 vCPU. `deploy.sh` acepta solo `dev` y `dev-small` (variable `OVERLAY`).
17. **Certificado TLS autofirmado (2026-12-08).** El equipo no controla la zona `cloudapp.azure.com`: Let's Encrypt solo podría usar el desafío HTTP, y la lista de IP del Ingress lo bloquea. Decisión del usuario para este ambiente de pruebas: Key Vault crea un certificado autofirmado `gchub-dev-tls` (RSA 2048, 12 meses) con los 2 hosts (`bootstrap-keyvault.sh`). La llave es exportable: App Routing la copia a los Secrets `keyvault-web` y `keyvault-idp` del espacio de nombres. App Routing lo lee con la anotación `tls-cert-keyvault-uri`. La parte pública va al secreto `ingress-ca-cert`; `web` confía solo en ella con `NODE_EXTRA_CA_CERTS`, y la verificación TLS sigue activa. Se descartaron una excepción de la lista de IP para `/.well-known/acme-challenge/` (cert-manager) y un dominio propio.

## Consecuencias

- Hay un ambiente compartido para demostraciones y pruebas manuales, igual al de `make dev`.
- El ambiente expone 2 hosts HTTPS (2 IP públicas) y 1 puerto UDP. Los 3 tenían lista de IP. El IdP de desarrollo acepta cualquier usuario de prueba: la lista de IP era el control principal. Desde el 2026-12-15, el control principal es el login de Entra ID en oauth2-proxy (ADR 0033).
- `nuxt dev` no es un servidor endurecido. La imagen `dev` tiene `pnpm` y `corepack`. Por eso el escaneo falla solo con avisos críticos, no con altos. La imagen `runtime` sigue con su escaneo estricto en GitHub Actions.
- Los certificados de la PKI del simulador duran 30 días. Cada despliegue ejecuta otra vez `pki`. Sin despliegues por más de 28 días, el borde simulado pierde la conexión hasta el próximo despliegue.
- El rate limit de `/api` cuenta por IP del controlador de Ingress, no por persona: `trustedProxies` acepta IP fijas, no rangos.
- Azure Files Premium empieza en 100 GiB por recurso compartido. Se usa 1 solo recurso compartido con 4 carpetas.
- Todas las cargas usan la misma identidad administrada, con lectura de todo el Key Vault. Un pod comprometido que pide un token para esa identidad puede leer los otros secretos.
- La contraseña de Valkey queda en el argv de `valkey-server`, igual que en Compose.
- El navegador muestra una advertencia de TLS en los 2 hosts, salvo que la persona importe la parte pública del certificado. Las pruebas de navegador contra este ambiente necesitan confiar en ese certificado. Un certificado autofirmado no sirve para demostraciones a terceros: para eso hace falta un dominio propio.
- La identidad compartida `gchub-dev-secrets` lee todo el Key Vault, también la llave del certificado TLS. Un pod comprometido o la identidad del pipeline puede leerla y suplantar los 2 hosts ante `web` y ante las personas que importaron el certificado. Mitigación pendiente: rol por secreto o un Key Vault aparte para el certificado.
- Los nombres `*.westus2.cloudapp.azure.com` quedan libres cuando se borra la IP pública, y otra suscripción puede tomarlos. Después de borrar el ambiente, no uses esas URL.
- No hay `prune`: un recurso que se borra de los manifiestos queda en el clúster hasta que una persona lo borra.

## Por resolver

1. Si el ambiente pasa al clúster de BHP (ADR 0030), confirmar App Routing, Azure Files NFS y la IP pública del relé.
2. Ejecutar `render.py` y sus tests en el CI de GitHub Actions.
3. Medir los recursos reales de cada pod en AKS y ajustar `requests` y `limits`.

## Fuentes

- Add-on de App Routing con certificados de Key Vault: <https://learn.microsoft.com/azure/aks/app-routing-dns-ssl>
- Secrets Store CSI con Workload Identity: <https://learn.microsoft.com/azure/aks/csi-secrets-store-identity-access>
- Azure Files NFS con el driver CSI: <https://learn.microsoft.com/azure/aks/azure-files-csi>
- `az acr login`: <https://learn.microsoft.com/cli/azure/acr#az-acr-login>
- Tarea `AzureCLI@2`: <https://learn.microsoft.com/azure/devops/pipelines/tasks/reference/azure-cli-v2>
