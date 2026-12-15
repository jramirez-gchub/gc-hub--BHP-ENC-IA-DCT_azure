# infra-azure: ambiente DEV con el mundo simulado en AKS

Esta carpeta despliega en AKS el mismo stack que `make dev`: la aplicación en modo `sim`, el mundo simulado, SQL Server, Valkey y el IdP de desarrollo. Un pipeline de Azure DevOps la despliega con cada cambio en `main`. En cada pull request a `main`, el pipeline solo valida los manifiestos. Decisión: [ADR 0032](../docs/adr/0032-ambiente-dev-con-simulacion-en-aks.md).

ADVERTENCIA: este ambiente es solo de desarrollo. El IdP acepta cualquier usuario de prueba y `web` corre con `nuxt dev`. No cargues datos reales. No uses este ambiente como producción.

Control de acceso ([ADR 0033](../docs/adr/0033-acceso-a-aks-dev-con-oauth2-proxy-y-entra-id.md)): cada petición de una persona pasa primero por `oauth2-proxy`, que exige un login con Microsoft Entra ID. Solo entran las personas asignadas a la aplicación en Entra ID. No hay lista de IP de personas.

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
| `oauth2-proxy-web`, `oauth2-proxy-idp` | Deployment, 1 réplica cada uno | Ingress `https://<APP_HOST>` y `https://<IDP_HOST>`, con login de Entra ID |
| `web` (Nuxt, target `dev`) | Deployment, 1 réplica, `Recreate` | Solo a través de `oauth2-proxy-web` |
| `idp` (mock-oauth2-server) | Deployment | A través de `oauth2-proxy-idp`. Las rutas de servidor (`/gchub/.well-known/openid-configuration`, `/gchub/token`, `/gchub/jwks`) solo desde las direcciones del clúster |
| `media-relay` (MediaMTX) | Deployment | UDP 8190 por balanceador con IP pública estática, abierto a Internet (la sesión empieza por WHEP en `web`) |
| `simulator` (consola, 10 puntos) | StatefulSet | Solo `kubectl port-forward` |
| `valkey`, `mssql`, `mqtt`, `link`, `mediamtx` | StatefulSet o Deployment | Solo dentro del clúster |
| `mssql-tls`, `pki`, `db-init`, `db-migrate` | Job de un solo uso | Cada despliegue los ejecuta otra vez |

## Prerrequisitos

El pipeline no crea la infraestructura de Azure. Antes del primer despliegue, una persona prepara:

1. Un AKS con estas funciones:
   - Emisor OIDC y Workload Identity (`az aks update --enable-oidc-issuer --enable-workload-identity`).
   - Driver Secrets Store CSI (`az aks enable-addons --addons azure-keyvault-secrets-provider`).
   - Add-on de App Routing con Key Vault (`az aks approuting enable` y `az aks approuting update --enable-kv --attach-kv <id del Key Vault>`).
   - El Service del controlador de App Routing con `externalTrafficPolicy: Local` (en el recurso `NginxIngressController`). Sin eso, NGINX no ve la IP del cliente y la lista de direcciones del clúster del Ingress `idp-backchannel` no protege. `deploy.sh` se detiene si el valor no es `Local`.
   - Políticas de red (Azure, Calico o Cilium).
   - Driver CSI de Azure Files (activo por defecto). La subred de los nodos necesita el service endpoint `Microsoft.Storage` para NFS.
2. Un ACR con el rol `AcrPull` para el AKS (`az aks update --attach-acr <ACR>`).
3. Un Key Vault con Azure RBAC. `bootstrap-keyvault.sh` crea en él el certificado TLS autofirmado `gchub-dev-tls` para `APP_HOST` e `IDP_HOST`. La persona que ejecuta el script necesita "Key Vault Secrets Officer" y "Key Vault Certificates Officer".
4. Los nombres de `APP_HOST` e `IDP_HOST`. El ambiente actual usa los nombres de Azure de 2 controladores NGINX, cada uno con su IP pública (`k8s/cluster/ingress-controllers.yaml`, aplicado por `bootstrap-keyvault.sh`). Con un dominio propio, crea 2 registros DNS hacia esas IP.
5. En Microsoft Entra ID (una persona con permiso para crear aplicaciones):
   1. Crea un App registration `gchub-dev-access`, de un solo tenant ("Accounts in this organizational directory only").
   2. En "Authentication", agrega la plataforma "Web" con 2 redirect URI: `https://<APP_HOST>/oauth2/callback` y `https://<IDP_HOST>/oauth2/callback`.
   3. No crees un client secret. oauth2-proxy usa una credencial federada (Workload Identity). `bootstrap-keyvault.sh` la crea si le das `ENTRA_CLIENT_ID`.
   4. En "Enterprise applications" > `gchub-dev-access` > "Properties", activa "Assignment required" = Yes.
   5. En "Users and groups", asigna las personas o los grupos que pueden entrar al ambiente.
   6. Anota el "Application (client) ID": es `ENTRA_CLIENT_ID`.

   ADVERTENCIA: sin "Assignment required" = Yes, cualquier cuenta del tenant entra al ambiente.
6. En Azure DevOps:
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
     APP_HOST=<host de la aplicación> IDP_HOST=<host del IdP> ENTRA_CLIENT_ID=<client ID del paso 5> \
     infra-azure/scripts/bootstrap-keyvault.sh
   ```

   El script no cambia un secreto que ya existe. Crea también el espacio de nombres `gchub-dev` y la clase de almacenamiento `gchub-dev-nfs` (`k8s/cluster/`): necesita permisos de administración del clúster. Con `ENTRA_CLIENT_ID` crea la credencial federada del App registration y le da "Key Vault Secrets User" solo sobre el secreto `oauth2-proxy-cookie-secret`: necesita ser propietario del App registration. Sin `ENTRA_CLIENT_ID` muestra el comando para ejecutarlo después. Al final muestra `TENANT_ID`, `WORKLOAD_CLIENT_ID` y `TLS_CERT_URI`.

   PRECAUCIÓN: el App registration debe estar en el mismo tenant que `TENANT_ID`. oauth2-proxy acepta solo cuentas de ese tenant.
2. Crea el grupo de variables `gchub-aks-dev` en Azure DevOps. Ninguna variable es secreta. El nombre de la conexión de servicio no va en el grupo: Azure DevOps lo necesita al compilar el pipeline, así que está en `AZURE_SERVICE_CONNECTION` del YAML (`azure-connection`):

   | Variable | Ejemplo |
   | --- | --- |
   | `ACR_NAME` | `gchubdevacr` |
   | `AKS_RESOURCE_GROUP` | `rg-gchub-dev` |
   | `AKS_NAME` | `aks-gchub-dev` |
   | `KEYVAULT_NAME` | `kv-gchub-dev` |
   | `TENANT_ID` | salida del paso 1 |
   | `WORKLOAD_CLIENT_ID` | salida del paso 1 |
   | `ENTRA_CLIENT_ID` | "Application (client) ID" del App registration `gchub-dev-access` (distinto de `WORKLOAD_CLIENT_ID`) |
   | `APP_HOST` | `gchub-dev.westus2.cloudapp.azure.com` |
   | `IDP_HOST` | `gchub-dev-idp.westus2.cloudapp.azure.com` |
   | `TLS_CERT_URI` | salida del paso 1 (`https://<key vault>.vault.azure.net/certificates/gchub-dev-tls`) |

   Si el grupo todavía tiene `ALLOWED_CIDRS`, bórrala: ya no se usa (ADR 0033).

3. Crea el pipeline en Azure DevOps desde `infra-azure/pipelines/azure-pipelines.dev.yml`.
4. Abre un pull request a `main`. El pipeline ejecuta solo el stage `Validate`: tests de `render.py` y render de los manifiestos con valores de ejemplo.
5. Fusiona el pull request, o ejecuta el pipeline a mano sobre `main`. Los stages `Build` y `Deploy` corren solo en `refs/heads/main`. El primer despliegue tarda unos 20 min: `nuxt dev` compila la aplicación al iniciar.

## Operación

- Abre la aplicación en `https://<APP_HOST>`. Primero Entra ID pide tu cuenta corporativa. Después, el IdP de desarrollo muestra su página de login con los usuarios de prueba.
- Para dar acceso a una persona, asígnala a la Enterprise application `gchub-dev-access` en Entra ID. Para quitarlo, borra la asignación. La sesión de `oauth2-proxy` termina cuando vence el ID token de Entra ID (cerca de 1 h): después la persona hace login otra vez y Entra ID comprueba la asignación otra vez.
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

## Borrar el ambiente

ADVERTENCIA: estos pasos borran la base de datos, el historial y la PKI del ambiente DEV.

1. Borra el espacio de nombres: `kubectl delete namespace gchub-dev`.
2. Borra la clase de almacenamiento: `kubectl delete storageclass gchub-dev-nfs`.
3. ADVERTENCIA: al borrar los controladores NGINX o sus IP, los nombres `gchub-dev.westus2.cloudapp.azure.com` y `gchub-dev-idp.westus2.cloudapp.azure.com` quedan libres y otra suscripción puede tomarlos. Borra los marcadores y los enlaces a esas URL, y avisa a las personas que importaron el certificado que lo quiten.
4. Si no lo vas a usar otra vez, borra la IP `gchub-dev-relay-pip` del grupo de recursos de los nodos, la identidad `gchub-dev-secrets` y los secretos del Key Vault.
