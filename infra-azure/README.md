# infra-azure: ambiente DEV en AKS

Esta carpeta despliega en AKS la aplicación con la ingesta en vivo, SQL Server, Valkey, el broker, el relé de video y el IdP de desarrollo. El mundo simulado no corre aquí: el único punto es `P-11`, el borde de la oficina ([ADR 0038](../docs/adr/0038-dev-en-aks-sin-mundo-simulado.md)). Un pipeline de Azure DevOps la despliega con cada cambio en `main`. En cada pull request a `main`, el pipeline solo valida los manifiestos. Decisión: [ADR 0032](../docs/adr/0032-ambiente-dev-con-simulacion-en-aks.md).

ADVERTENCIA: este ambiente es solo de desarrollo. El IdP acepta cualquier usuario de prueba y `web` corre con `nuxt dev`. Ninguna cámara puede mostrar personas reales. No uses este ambiente como producción.

`web` corre con `NUXT_DEVTOOLS=false`: `apps/web/nuxt.config.ts` apaga Nuxt DevTools con ese valor. No quites esa variable de `k8s/base/web.yaml`.

## Contenido

| Ruta | Uso |
| --- | --- |
| `pipelines/azure-pipelines.dev.yml` | Pipeline: valida los manifiestos (pull request y `main`). En `main` construye las imágenes en el agente, las escanea, las sube al ACR con un token de corta duración y despliega |
| `k8s/base/` | Manifiestos de Kubernetes (Kustomize). Los valores del ambiente son marcadores `__NOMBRE__` |
| `k8s/overlays/dev/` | Overlay del ambiente DEV con las reservas de CPU completas |
| `k8s/overlays/dev-small/` | Overlay por defecto: el mismo stack para 1 nodo de 4 vCPU, con reservas de CPU menores |
| `k8s/cluster/` | Recursos del clúster (espacio de nombres, clase de almacenamiento y los 2 controladores NGINX con su etiqueta DNS). Una persona los aplica una vez |
| `scripts/bootstrap-keyvault.sh` | Preparación única: identidad, secretos en Key Vault e IP pública del relé |
| `scripts/cluster-context.sh` | Lee de Azure las direcciones del clúster y la IP del relé |
| `scripts/render.py` | Valida los valores del grupo de variables y reemplaza los marcadores |
| `scripts/deploy.sh` | Aplica los manifiestos por fases y espera cada Job |
| `scripts/check_no_simulation.py` | Falla si los manifiestos contienen el mundo simulado (ADR 0038) |
| `scripts/test_*.py` | Tests de los 2 scripts anteriores |

## Servicios

| Servicio | Tipo | Acceso |
| --- | --- | --- |
| `web` (Nuxt, target `dev`) | Deployment, 1 réplica, `Recreate` | Ingress `https://<APP_HOST>` |
| `idp` (mock-oauth2-server) | Deployment | Ingress `https://<IDP_HOST>` |
| `media-relay` (MediaMTX) | Deployment | UDP 8190 por balanceador con IP pública estática. TCP 8554 (RTSP del borde) por `edge-rtsp`, solo desde `EDGE_ALLOWED_CIDRS` |
| `mqtt` (Mosquitto) | StatefulSet | Dentro del clúster. TCP 8883 por `edge-mqtt`, solo desde `EDGE_ALLOWED_CIDRS` |
| `edge-gateway` (NGINX, subida del borde) | Deployment | TCP 8443 por `edge-upload`, solo desde `EDGE_ALLOWED_CIDRS` (ADR 0035) |
| `valkey`, `mssql` | StatefulSet | Solo dentro del clúster |
| `mssql-tls`, `pki`, `db-init`, `db-migrate` | Job de un solo uso | Cada despliegue los ejecuta otra vez. `pki` usa la imagen del simulador, solo para emitir certificados |
| `mssql-backup` | CronJob | Todos los días a las 07:00 UTC |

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
- Mira el estado: `kubectl -n gchub-dev get pods`. Mira los logs: `kubectl -n gchub-dev logs deploy/web`.
- Prueba el render en tu equipo, sin clúster:

  ```bash
  python3 -I -m unittest discover -s infra-azure/scripts -p 'test_*.py'
  kubectl kustomize --load-restrictor=LoadRestrictionsNone infra-azure/k8s/overlays/dev-small
  ```

- Elige el overlay al ejecutar el pipeline a mano: parámetro `overlay`, con `dev-small` (por defecto) o `dev`. Usa `dev` solo con un nodo de 8 vCPU o más.
- Después del primer despliegue, mide el uso real con `kubectl top pods -n gchub-dev` y ajusta `k8s/overlays/dev-small/resources.yaml`.

PRECAUCIÓN: el certificado TLS dura 12 meses. Key Vault avisa a sus contactos 30 días antes del fin. Para renovarlo, crea otra versión (`az keyvault certificate create` con la misma política) y sigue el paso anterior.

PRECAUCIÓN: los certificados de la PKI de desarrollo duran 30 días. Cada despliegue los renueva 2 días antes del fin. Si no hay despliegues por 28 días, ejecuta el pipeline a mano.

PRECAUCIÓN: el despliegue no borra recursos que salen de los manifiestos. Bórralos a mano con `kubectl -n gchub-dev delete`.

## Respaldos de SQL Server

El CronJob `mssql-backup` escribe `gchub-day<1-7>.bak` en la carpeta `mssql-backup` del volumen `shared` y comprueba cada archivo. Quedan 7 copias.

PRECAUCIÓN: los respaldos están en el mismo ambiente. Borrar el espacio de nombres los borra también.

Haz un respaldo con nombre propio, fuera de la rotación. Un nombre repetido se rechaza:

```bash
label=pre-cambio-20261217
kubectl -n gchub-dev create job "mssql-backup-$label" --from=cronjob/mssql-backup --dry-run=client -o yaml \
  | kubectl set env --local -f - "BACKUP_LABEL=$label" -o yaml \
  | kubectl -n gchub-dev create -f -
kubectl -n gchub-dev wait --for=condition=complete "job/mssql-backup-$label" --timeout=10m
kubectl -n gchub-dev logs "job/mssql-backup-$label"
```

Prueba un respaldo: restáuralo con otro nombre, compara y borra la copia:

```bash
kubectl -n gchub-dev exec mssql-0 -c mssql -- /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -N -b -Q "
RESTORE DATABASE gchub_verify FROM DISK = N'/backup/gchub-$label.bak' WITH CHECKSUM,
  MOVE N'gchub' TO N'/var/opt/mssql/data/gchub_verify.mdf', MOVE N'gchub_log' TO N'/var/opt/mssql/data/gchub_verify.ldf';
SELECT (SELECT COUNT(*) FROM gchub.tower.finding) AS live, (SELECT COUNT(*) FROM gchub_verify.tower.finding) AS restored;
DROP DATABASE gchub_verify;"
```

ADVERTENCIA: un respaldo no incluye las fotos. Al iniciar, `web` borra de `/evidence` los archivos que ninguna fila de la base referencia. Si restauras un respaldo antiguo, pierdes las fotos posteriores.

ADVERTENCIA: para volver a un respaldo, detén `web` (`kubectl -n gchub-dev scale deployment/web --replicas=0`) y restaura sobre `gchub` con `WITH REPLACE`. Se pierde todo lo posterior al respaldo. Después ejecuta el pipeline: `db-init` y `db-migrate` ponen al día los usuarios y el esquema.

## Retirar el mundo simulado de un ambiente que ya existe

Estos pasos se hacen 1 vez, después del primer despliegue sin el mundo simulado (ADR 0038).

ADVERTENCIA: el paso 5 borra todos los datos de la aplicación, y el paso 6 borra las fotos guardadas, que el respaldo no incluye. No sigas si el respaldo del paso 1 no se restaura bien.

1. Haz un respaldo con nombre propio y pruébalo (sección anterior).
2. Detén `web`: `kubectl -n gchub-dev scale deployment/web --replicas=0`.
3. Borra los recursos retirados, antes de vaciar el broker. Los Services `mqtt`, `web` y `media-relay` son nombres de `link`: no borres los workloads con esos nombres.

   ```bash
   kubectl -n gchub-dev delete statefulset/simulator deployment/link deployment/mediamtx
   kubectl -n gchub-dev delete service simulator link mediamtx mqtt web media-relay
   kubectl -n gchub-dev delete networkpolicy simulator link mediamtx egress-simulator egress-link egress-mediamtx
   kubectl -n gchub-dev delete secretproviderclass simulator-kv link-kv mediamtx-kv
   kubectl -n gchub-dev delete pvc data-simulator-0
   ```

4. Vacía el broker. Guarda los inventarios retenidos de los puntos simulados, que crearían otra vez esos puntos:

   ```bash
   kubectl -n gchub-dev scale statefulset/mqtt --replicas=0
   kubectl -n gchub-dev wait --for=delete pod/mqtt-0 --timeout=2m
   kubectl -n gchub-dev delete pvc data-mqtt-0
   kubectl -n gchub-dev scale statefulset/mqtt --replicas=1
   ```

5. Borra la base `gchub`:

   ```bash
   kubectl -n gchub-dev exec mssql-0 -c mssql -- /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -N -b -Q \
     "ALTER DATABASE gchub SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE gchub;"
   ```

6. Ejecuta el pipeline sobre `main`. `db-init` y `db-migrate` crean la base vacía, y `web` inicia. `P-11` aparece con su inventario.
7. Quedan sin uso las carpetas `sim-seed` y `sim-releases` del volumen `shared`, y estos secretos del Key Vault: `sim-control-token`, `sim-raw-token`, `sim-rtsp-read-pass`, `sim-onvif-pass` y `sim-link-token`. Ningún pod los monta. Bórralos cuando no necesites volver atrás.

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

3. Copia la identidad de `P-11` con un pod temporal que monta solo esa carpeta, en modo lectura. Las llaves quedan con modo 0600:

   ```bash
   kubectl apply -f infra-azure/k8s/tools/p11-identity.yaml
   kubectl -n gchub-dev wait --for=condition=Ready pod/p11-identity --timeout=2m
   for file in ca.crt client.crt client.key cmd-signing.pub release-signing.pub; do
     (umask 077; kubectl -n gchub-dev exec p11-identity -- cat "/identity/$file" > "./P-11/$file")
   done
   kubectl -n gchub-dev delete pod p11-identity
   ```

   El pod termina solo a los 10 min.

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

Si la carpeta de `P-11` se pierde o alguien la copia sin permiso, el certificado sirve hasta su fin (30 días como máximo). La PKI de desarrollo no tiene lista de revocación. Para invalidarlo, hay que crear un juego nuevo: `pki-init.ts` lo crea en el próximo despliegue si falta un archivo del juego, por ejemplo `sim-pki/ca/ca.crt` del volumen `shared`. Hoy no hay un comando del repositorio para borrarlo (pendiente del ADR 0035). Después del despliegue, copia la carpeta nueva de `P-11` al equipo autorizado.

PRECAUCIÓN: si el certificado `gchub-dev-edge-tls` cambia, ejecuta `kubectl -n gchub-dev rollout restart deployment/edge-gateway` y descarga otra vez su parte pública.

## Borrar el ambiente

ADVERTENCIA: estos pasos borran la base de datos, sus respaldos, la evidencia y la PKI del ambiente DEV.

1. Borra el espacio de nombres: `kubectl delete namespace gchub-dev`.
2. Borra la clase de almacenamiento: `kubectl delete storageclass gchub-dev-nfs`.
3. ADVERTENCIA: al borrar los controladores NGINX o sus IP, o la IP `gchub-dev-edge-pip`, los nombres `gchub-dev.westus2.cloudapp.azure.com`, `gchub-dev-idp.westus2.cloudapp.azure.com` y `EDGE_HOST` quedan libres y otra suscripción puede tomarlos. Borra los marcadores y los enlaces a esas URL, y avisa a las personas que importaron el certificado que lo quiten.
4. Si no lo vas a usar otra vez, borra las IP `gchub-dev-relay-pip` y `gchub-dev-edge-pip` del grupo de recursos de los nodos, la identidad `gchub-dev-secrets` y los secretos del Key Vault.
