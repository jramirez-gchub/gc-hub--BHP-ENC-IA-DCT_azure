# infra-azure: ambiente DEV con el mundo simulado en AKS

Esta carpeta despliega en AKS el mismo stack que `make dev`: la aplicación en modo `sim`, el mundo simulado, SQL Server, Valkey y el IdP de desarrollo. Un pipeline de Azure DevOps la despliega con cada cambio en `main`. En cada pull request a `main`, el pipeline solo valida los manifiestos. Decisión: [ADR 0032](../docs/adr/0032-ambiente-dev-con-simulacion-en-aks.md).

ADVERTENCIA: este ambiente es solo de desarrollo. El IdP acepta cualquier usuario de prueba y `web` corre con `nuxt dev`. No cargues datos reales. No uses este ambiente como producción.

`web` corre con `NUXT_DEVTOOLS=false`: `apps/web/nuxt.config.ts` apaga Nuxt DevTools con ese valor. No quites esa variable de `k8s/base/web.yaml`.

## Contenido

| Ruta | Uso |
| --- | --- |
| `pipelines/azure-pipelines.dev.yml` | Pipeline: valida los manifiestos (pull request y `main`). En `main` construye las imágenes en el agente, las escanea, las sube al ACR con un token de corta duración y despliega |
| `k8s/base/` | Manifiestos de Kubernetes (Kustomize). Los valores del ambiente son marcadores `__NOMBRE__` |
| `k8s/overlays/dev/` | Overlay del ambiente DEV con las reservas de CPU completas (3800m) |
| `k8s/overlays/dev-small/` | Overlay por defecto: el mismo stack para 1 nodo de 4 vCPU (reservas de CPU de 1450m, la mitad de la actividad del simulador) |
| `k8s/cluster/` | Recursos del clúster (espacio de nombres, clase de almacenamiento y los 2 controladores NGINX con su etiqueta DNS). Una persona los aplica una vez |
| `scripts/bootstrap-keyvault.sh` | Preparación única: identidad, secretos en Key Vault e IP pública del relé |
| `scripts/cluster-context.sh` | Lee de Azure las direcciones del clúster y la IP del relé |
| `scripts/render.py` | Valida los valores del grupo de variables y reemplaza los marcadores |
| `scripts/deploy.sh` | Aplica los manifiestos por fases y espera cada Job |
| `scripts/test_render.py` | Tests de `render.py` |

## Servicios

| Servicio | Tipo | Acceso |
| --- | --- | --- |
| `web` (Nuxt, target `dev`) | Deployment, 1 réplica, `Recreate` | Ingress `https://<APP_HOST>` |
| `idp` (mock-oauth2-server) | Deployment | Ingress `https://<IDP_HOST>` |
| `media-relay` (MediaMTX) | Deployment | UDP 8190 por balanceador con IP pública estática. TCP 8554 (RTSP del borde) por `edge-rtsp`, solo desde `EDGE_ALLOWED_CIDRS` |
| `mqtt` (Mosquitto) | StatefulSet | Dentro del clúster. TCP 8883 por `edge-mqtt`, solo desde `EDGE_ALLOWED_CIDRS` |
| `edge-gateway` (NGINX, subida del borde) | Deployment | TCP 8443 por `edge-upload`, solo desde `EDGE_ALLOWED_CIDRS` (ADR 0035) |
| `simulator` (consola, 10 puntos) | StatefulSet | Solo `kubectl port-forward` |
| `valkey`, `mssql`, `link`, `mediamtx` | StatefulSet o Deployment | Solo dentro del clúster |
| `mssql-tls`, `pki`, `db-init`, `db-migrate` | Job de un solo uso | Cada despliegue los ejecuta otra vez |

## Prerrequisitos

El pipeline no crea la infraestructura de Azure. Antes del primer despliegue, una persona prepara:

1. Un AKS con estas funciones:
   - Integración con Entra ID y Azure RBAC para Kubernetes (`az aks update --enable-aad --enable-azure-rbac`). Sin eso, `kubelogin` y los roles "Azure Kubernetes Service RBAC" del paso 5 no funcionan. Si la cuenta local está activa, desactívala con `--disable-local-accounts`.
   - Emisor OIDC y Workload Identity (`az aks update --enable-oidc-issuer --enable-workload-identity`).
   - Driver Secrets Store CSI (`az aks enable-addons --addons azure-keyvault-secrets-provider`).
   - Add-on de App Routing con Key Vault (`az aks approuting enable` y `az aks approuting update --enable-kv --attach-kv <id del Key Vault>`).
   - El Service del controlador de App Routing con `externalTrafficPolicy: Local` (en el recurso `NginxIngressController`). Sin eso, NGINX no ve la IP del cliente y la lista de IP no protege. `deploy.sh` se detiene si el valor no es `Local`.
   - Políticas de red (Azure, Calico o Cilium).
   - Driver CSI de Azure Files (activo por defecto). La subred de los nodos necesita el service endpoint `Microsoft.Storage` para NFS.
2. Un ACR con el rol `AcrPull` para el AKS (`az aks update --attach-acr <ACR>`).
3. Un Key Vault con Azure RBAC. `bootstrap-keyvault.sh` crea en él el certificado TLS autofirmado `gchub-dev-tls` para `APP_HOST` e `IDP_HOST`. La persona que ejecuta el script necesita "Key Vault Secrets Officer" y "Key Vault Certificates Officer".
4. Los nombres de `APP_HOST` e `IDP_HOST`. El ambiente actual usa los nombres de Azure de 2 controladores NGINX, cada uno con su IP pública (`k8s/cluster/ingress-controllers.yaml`, aplicado por `bootstrap-keyvault.sh`). Con un dominio propio, crea 2 registros DNS hacia esas IP.
5. En Azure DevOps:
   - Una conexión de servicio ARM (Workload identity federation) con estos permisos. La usan los stages `Build` y `Deploy`:
     - `AcrPush` sobre el ACR (`az acr login` y `docker push`, con un token de corta duración).
     - `Azure Kubernetes Service Cluster User Role` sobre el AKS.
     - `Azure Kubernetes Service RBAC Writer` solo en el espacio de nombres `gchub-dev`, y lectura de los Services de `app-routing-system`.
     - Lectura del AKS, de sus subredes y del grupo de recursos de los nodos.
   - Un environment `gchub-infra-aks` (ya existe en el proyecto `ENC-IA-DCT`). Agrega aprobaciones si las necesitas.
   - ADVERTENCIA: Azure DevOps usa el YAML de la rama que se ejecuta. Sin estos checks, una persona puede ejecutar a mano otra rama y desplegar código sin revisión. Agrega el check "Branch control" (solo `refs/heads/main`, con "Verify branch protection") a la conexión de servicio, al environment `gchub-infra-aks` y al grupo de variables `gchub-aks-dev`. Un pull request puede cambiar el YAML y pedir el grupo de variables desde `Validate`.
   - ADVERTENCIA: el stage `Validate` ejecuta el código del pull request. No usa la conexión de servicio ni el grupo de variables. En "Triggers" > "Pull request validation" > "Forks", deja desactivado "Make secrets available to builds of forks" y activa "Require a team member's comment before building a pull request".
   - Un agente con `az`, `kubectl`, `kubelogin`, `jq`, `python3` y Docker. El agente `ubuntu-24.04` de Microsoft tiene todos menos `kubelogin`: el pipeline lo descarga con versión y SHA-256 fijos (v0.2.22). Para un agente propio, ejecuta el pipeline con el parámetro `agentPool` igual a `name: <pool>`.
   - ADVERTENCIA: un pull request puede cambiar el YAML y ejecutar su código en un agente propio. Después, `Deploy` usa la conexión de servicio en ese agente. Si usas un agente propio, agrega el check "Branch control" (solo `refs/heads/main`) a su pool, o usa agentes efímeros. Los pull requests deben usar el agente de Microsoft.

## Primer despliegue

1. Ejecuta la preparación única con tu usuario de Azure:

   ```bash
   AKS_RESOURCE_GROUP=<grupo> AKS_NAME=<aks> KEYVAULT_NAME=<key vault> \
     APP_HOST=<host de la aplicación> IDP_HOST=<host del IdP> infra-azure/scripts/bootstrap-keyvault.sh
   ```

   El script no cambia un secreto que ya existe. Crea también el espacio de nombres `gchub-dev` y la clase de almacenamiento `gchub-dev-nfs` (`k8s/cluster/`): necesita permisos de administración del clúster. Crea la IP `gchub-dev-edge-pip` de los puertos del borde, con la etiqueta DNS `EDGE_DNS_LABEL` (por defecto `gchub-dev-edge`), y el certificado `gchub-dev-edge-tls` (ADR 0035). Al final muestra `TENANT_ID`, `WORKLOAD_CLIENT_ID`, `TLS_CERT_URI`, `EDGE_HOST` y `EDGE_TLS_CERT_NAME`.
2. Crea el grupo de variables `gchub-aks-dev` en Azure DevOps. Ninguna variable es secreta. El nombre de la conexión de servicio no va en el grupo: Azure DevOps lo necesita al compilar el pipeline, así que está en `AZURE_SERVICE_CONNECTION` del YAML (`azure-connection`):

   | Variable | Ejemplo |
   | --- | --- |
   | `ACR_NAME` | `gchubdevacr` |
   | `AKS_RESOURCE_GROUP` | `rg-gchub-dev` |
   | `AKS_NAME` | `aks-gchub-dev` |
   | `KEYVAULT_NAME` | `kv-gchub-dev` |
   | `TENANT_ID` | salida del paso 1 |
   | `WORKLOAD_CLIENT_ID` | salida del paso 1 |
   | `APP_HOST` | `gchub-dev.westus2.cloudapp.azure.com` |
   | `IDP_HOST` | `gchub-dev-idp.westus2.cloudapp.azure.com` |
   | `TLS_CERT_URI` | salida del paso 1 (`https://<key vault>.vault.azure.net/certificates/gchub-dev-tls`) |
   | `ALLOWED_CIDRS` | `203.0.113.0/24,198.51.100.7/32` (máximo 40 rangos, cada uno `/16` o más estrecho en IPv4 y `/48` en IPv6) |
   | `EDGE_HOST` | salida del paso 1 (`gchub-dev-edge.westus2.cloudapp.azure.com`) |
   | `EDGE_TLS_CERT_NAME` | salida del paso 1 (`gchub-dev-edge-tls`) |
   | `EDGE_ALLOWED_CIDRS` | IP pública de la oficina del borde, como `/32` (máximo 4 rangos, cada uno público y `/29` o más estrecho en IPv4, `/64` en IPv6). Solo esos rangos llegan a los puertos del borde |

3. Crea el pipeline en Azure DevOps desde `infra-azure/pipelines/azure-pipelines.dev.yml`.
4. Abre un pull request a `main`. El pipeline ejecuta solo el stage `Validate`: tests de `render.py` y render de los manifiestos con valores de ejemplo.
5. Fusiona el pull request, o ejecuta el pipeline a mano sobre `main`. Los stages `Build` y `Deploy` corren solo en `refs/heads/main`. El primer despliegue tarda unos 20 min: `nuxt dev` compila la aplicación al iniciar.

## Operación

- Abre la aplicación en `https://<APP_HOST>`. El IdP de desarrollo muestra su página de login con los usuarios de prueba.
- El certificado TLS es autofirmado: el navegador muestra una advertencia en los 2 hosts. Para quitarla, descarga la parte pública e impórtala como certificado de confianza en tu equipo o en tu navegador:

  ```bash
  az keyvault certificate download --vault-name <key vault> --name gchub-dev-tls --encoding PEM --file gchub-dev-tls.crt
  ```

  ADVERTENCIA: confía en ese certificado solo para estos 2 hosts de prueba. No importes la llave privada; el archivo de arriba no la tiene.
- `web` confía en el mismo certificado (`NODE_EXTRA_CA_CERTS`, secreto `ingress-ca-cert`) para llamar al IdP. Si el certificado cambia (otros hosts o renovación), ejecuta otra vez `bootstrap-keyvault.sh` y después `kubectl -n gchub-dev rollout restart deployment/web`.
- Abre la consola del simulador:

  ```bash
  kubectl -n gchub-dev port-forward svc/simulator 8700:8700
  ```

  Después abre `http://127.0.0.1:8700`. El token está en el secreto `sim-control-token` del Key Vault.
- Mira el estado: `kubectl -n gchub-dev get pods`. Mira los logs: `kubectl -n gchub-dev logs deploy/web`.
- Prueba el render en tu equipo, sin clúster:

  ```bash
  python3 -I -m unittest discover -s infra-azure/scripts -p 'test_*.py'
  kubectl kustomize --load-restrictor=LoadRestrictionsNone infra-azure/k8s/overlays/dev-small
  ```

- Elige el overlay al ejecutar el pipeline a mano: parámetro `overlay`, con `dev-small` (por defecto) o `dev`. Usa `dev` solo con un nodo de 8 vCPU o más.
- Después del primer despliegue, mide el uso real con `kubectl top pods -n gchub-dev` y ajusta `k8s/overlays/dev-small/resources.yaml`.

PRECAUCIÓN: el certificado TLS dura 12 meses. Key Vault avisa a sus contactos 30 días antes del fin. Para renovarlo, crea otra versión (`az keyvault certificate create` con la misma política) y sigue el paso anterior.

PRECAUCIÓN: los certificados de la PKI del simulador duran 30 días. Cada despliegue los renueva 2 días antes del fin. Si no hay despliegues por 28 días, ejecuta el pipeline a mano.

PRECAUCIÓN: el despliegue no borra recursos que salen de los manifiestos. Bórralos a mano con `kubectl -n gchub-dev delete`.

### Imágenes base en el ACR

El stage `Build` no descarga imágenes de Docker Hub. Docker Hub rechaza el pedido de token del agente de Microsoft con `401 Unauthorized`. El build usa una copia de cada imagen en el ACR, con la misma digest:

- Cada `FROM` de `apps/web/Dockerfile` y `apps/simulator/Dockerfile` recibe un `--build-context` hacia `<ACR>.azurecr.io/<repositorio>@<digest>`. Los Dockerfiles no cambian: `make dev` y el CI de GitHub siguen con Docker Hub.
- Grype (`GRYPE_IMAGE` del pipeline) corre desde `<ACR>.azurecr.io/anchore/grype@<digest>`.
- Si una imagen no está en el ACR, el stage se detiene antes del build y muestra el comando `az acr import` que falta.
- Si un `FROM` no es una imagen de Docker Hub con digest, el stage se detiene.

PRECAUCIÓN: Renovate cambia la digest de `node` en los Dockerfiles. Grype cambia a mano, en `GRYPE_IMAGE` del pipeline y en `scripts/scan-images.sh`. Después de cada cambio de digest, importa la digest nueva al ACR antes de fusionar el pull request. Si no lo haces, el stage `Build` de `main` falla.

Importa una imagen con tu usuario de Azure (`AcrPush` no permite `az acr import`). Usa un rol personalizado con `Microsoft.ContainerRegistry/registries/importImage/action` y lectura del ACR, o `Contributor` por tiempo limitado. El ACR descarga la imagen con su propia IP:

```bash
az acr import --name <ACR> --source docker.io/library/node@<digest> --image node:24-alpine
az acr import --name <ACR> --source docker.io/anchore/grype@<digest> --image anchore/grype:v0.122.1
```

## Borde fuera del clúster (`P-11`)

Un `hss-edge` que corre en la oficina llega al ambiente por 3 puertos de la IP `gchub-dev-edge-pip` (nombre `EDGE_HOST`). Decisión: [ADR 0035](../docs/adr/0035-exposicion-del-borde-en-aks-dev.md).

| Puerto | Uso | Protección |
| --- | --- | --- |
| TCP 8883 | MQTT 5 | TLS mutuo con el certificado del punto y ACL por punto |
| TCP 8443 | Subida de evidencia y de snapshots | TLS, certificado del punto con CN igual a `X-Point-Id`, token Bearer |
| TCP 8554 | Publicación del video en vivo (RTSP) | Token de `live.start`. Sin TLS |

ADVERTENCIA: el puerto 8554 no tiene TLS. El video y el token de la sesión pasan en claro por internet, y una persona en la ruta de red puede leer o cambiar los cuadros. Usa solo video de banco de prueba: el doble de `visionkit` con la cámara virtual del simulador, o una cámara del banco que nunca muestra personas reales. `hss-edge` exige `HSS_EDGE_ALLOW_PLAIN_RTSP=test-bench-video` para publicar en ese puerto. No muestres personas reales en este ambiente (ADR 0032 y ADR 0035).

Prepara el equipo de la oficina:

1. Comprueba que `EDGE_ALLOWED_CIDRS` tiene la IP pública de la oficina.
2. Crea una carpeta privada para la identidad del punto:

   ```bash
   install -d -m 700 ./P-11
   ```

3. Copia la identidad de `P-11` desde el simulador. Las llaves quedan con modo 0600:

   ```bash
   for file in ca.crt client.crt client.key cmd-signing.pub release-signing.pub; do
     (umask 077; kubectl -n gchub-dev exec simulator-0 -c simulator -- cat "/pki/edge/P-11/$file" > "./P-11/$file")
   done
   ```

4. Descarga la parte pública del certificado del gateway:

   ```bash
   az keyvault certificate download --vault-name <key vault> --name gchub-dev-edge-tls --encoding PEM --file ./edge-upload-ca.pem
   ```

5. Guarda el token de subida en un archivo, sin mostrarlo en la pantalla:

   ```bash
   (umask 077; az keyvault secret show --vault-name <key vault> --name sim-edge-upload-token --query value --output tsv > ./upload-token)
   ```

6. Configura `hss-edge` como indica [`docs/borde/06_hss-edge-contra-aks-dev.md`](../docs/borde/06_hss-edge-contra-aks-dev.md).

PRECAUCIÓN: cada juego nuevo de la PKI cambia la CA. Después de un despliegue que renueva la PKI (log `new edge PKI` de `deploy.sh`), copia otra vez la carpeta de `P-11`.

Si la carpeta de `P-11` se pierde o alguien la copia sin permiso, el certificado sirve hasta su fin (30 días como máximo). La PKI del simulador no tiene lista de revocación. Para invalidarlo, hay que crear un juego nuevo: `pki-init.ts` lo crea en el próximo despliegue si falta un archivo del juego, por ejemplo `sim-pki/ca/ca.crt` del volumen `shared`. Hoy no hay un comando del repositorio para borrarlo (pendiente del ADR 0035). Después del despliegue, copia la carpeta nueva de `P-11` al equipo autorizado.

PRECAUCIÓN: si el certificado `gchub-dev-edge-tls` cambia, ejecuta `kubectl -n gchub-dev rollout restart deployment/edge-gateway` y descarga otra vez su parte pública.

## Borrar el ambiente

ADVERTENCIA: estos pasos borran la base de datos, el historial y la PKI del ambiente DEV.

1. Borra el espacio de nombres: `kubectl delete namespace gchub-dev`.
2. Borra la clase de almacenamiento: `kubectl delete storageclass gchub-dev-nfs`.
3. ADVERTENCIA: al borrar los controladores NGINX o sus IP, o la IP `gchub-dev-edge-pip`, los nombres `gchub-dev.westus2.cloudapp.azure.com`, `gchub-dev-idp.westus2.cloudapp.azure.com` y `EDGE_HOST` quedan libres y otra suscripción puede tomarlos. Borra los marcadores y los enlaces a esas URL, y avisa a las personas que importaron el certificado que lo quiten.
4. Si no lo vas a usar otra vez, borra las IP `gchub-dev-relay-pip` y `gchub-dev-edge-pip` del grupo de recursos de los nodos, la identidad `gchub-dev-secrets` y los secretos del Key Vault.
