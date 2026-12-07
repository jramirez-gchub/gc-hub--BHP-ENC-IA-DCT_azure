# infra-azure: ambiente DEV con el mundo simulado en AKS

Esta carpeta despliega en AKS el mismo stack que `make dev`: la aplicación en modo `sim`, el mundo simulado, SQL Server, Valkey y el IdP de desarrollo. Un pipeline de Azure DevOps la despliega con cada cambio en `main`. En cada pull request a `main`, el pipeline solo valida los manifiestos. Decisión: [ADR 0032](../docs/adr/0032-ambiente-dev-con-simulacion-en-aks.md).

ADVERTENCIA: este ambiente es solo de desarrollo. El IdP acepta cualquier usuario de prueba y `web` corre con `nuxt dev`. No cargues datos reales. No uses este ambiente como producción.

## Contenido

| Ruta | Uso |
| --- | --- |
| `pipelines/azure-pipelines.dev.yml` | Pipeline: valida los manifiestos (pull request y `main`). En `main` construye las imágenes en el ACR, las escanea y despliega |
| `k8s/base/` | Manifiestos de Kubernetes (Kustomize). Los valores del ambiente son marcadores `__NOMBRE__` |
| `k8s/overlays/dev/` | Overlay del ambiente DEV |
| `k8s/cluster/` | Recursos del clúster (espacio de nombres y clase de almacenamiento). Una persona los aplica una vez |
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
| `media-relay` (MediaMTX) | Deployment | UDP 8190 por balanceador con IP pública estática |
| `simulator` (consola, 10 puntos) | StatefulSet | Solo `kubectl port-forward` |
| `valkey`, `mssql`, `mqtt`, `link`, `mediamtx` | StatefulSet o Deployment | Solo dentro del clúster |
| `mssql-tls`, `pki`, `db-init`, `db-migrate` | Job de un solo uso | Cada despliegue los ejecuta otra vez |

## Prerrequisitos

El pipeline no crea la infraestructura de Azure. Antes del primer despliegue, una persona prepara:

1. Un AKS con estas funciones:
   - Emisor OIDC y Workload Identity (`az aks update --enable-oidc-issuer --enable-workload-identity`).
   - Driver Secrets Store CSI (`az aks enable-addons --addons azure-keyvault-secrets-provider`).
   - Add-on de App Routing con Key Vault (`az aks approuting enable` y `az aks approuting update --enable-kv --attach-kv <id del Key Vault>`).
   - El Service del controlador de App Routing con `externalTrafficPolicy: Local` (en el recurso `NginxIngressController`). Sin eso, NGINX no ve la IP del cliente y la lista de IP no protege. `deploy.sh` se detiene si el valor no es `Local`.
   - Políticas de red (Azure, Calico o Cilium).
   - Driver CSI de Azure Files (activo por defecto). La subred de los nodos necesita el service endpoint `Microsoft.Storage` para NFS.
2. Un ACR con el rol `AcrPull` para el AKS (`az aks update --attach-acr <ACR>`).
3. Un Key Vault con Azure RBAC. Guarda en él un certificado TLS válido para `APP_HOST` y para `IDP_HOST` (un certificado con los 2 nombres, o uno comodín).
4. 2 registros DNS (`APP_HOST` e `IDP_HOST`) hacia la IP pública del Ingress de App Routing.
5. En Azure DevOps:
   - Una conexión de servicio ARM (Workload identity federation) con estos permisos:
     - `AcrPush` sobre el ACR.
     - `Azure Kubernetes Service Cluster User Role` sobre el AKS.
     - `Azure Kubernetes Service RBAC Writer` solo en el espacio de nombres `gchub-dev`, y lectura de los Services de `app-routing-system`.
     - Lectura del AKS, de sus subredes y del grupo de recursos de los nodos.
   - Un environment `gchub-infra-aks` (ya existe en el proyecto `ENC-IA-DCT`). Agrega aprobaciones si las necesitas.
   - ADVERTENCIA: Azure DevOps usa el YAML de la rama que se ejecuta. Sin estos checks, una persona puede ejecutar a mano otra rama y desplegar código sin revisión. Agrega el check "Branch control" (solo `refs/heads/main`, con "Verify branch protection") a la conexión de servicio, al environment `gchub-infra-aks` y al grupo de variables `gchub-aks-dev`. Un pull request puede cambiar el YAML y pedir el grupo de variables desde `Validate`.
   - ADVERTENCIA: el stage `Validate` ejecuta el código del pull request. No usa la conexión de servicio ni el grupo de variables. En "Triggers" > "Pull request validation" > "Forks", deja desactivado "Make secrets available to builds of forks" y activa "Require a team member's comment before building a pull request".
   - Un agente con `az`, `kubectl`, `kubelogin`, `jq`, `python3` y Docker. El agente `ubuntu-24.04` de Microsoft ya los tiene. Para un agente propio, ejecuta el pipeline con el parámetro `agentPool` igual a `name: <pool>`.
   - ADVERTENCIA: un pull request puede cambiar el YAML y ejecutar su código en un agente propio. Después, `Deploy` usa la conexión de servicio en ese agente. Si usas un agente propio, agrega el check "Branch control" (solo `refs/heads/main`) a su pool, o usa agentes efímeros. Los pull requests deben usar el agente de Microsoft.

## Primer despliegue

1. Ejecuta la preparación única con tu usuario de Azure:

   ```bash
   AKS_RESOURCE_GROUP=<grupo> AKS_NAME=<aks> KEYVAULT_NAME=<key vault> infra-azure/scripts/bootstrap-keyvault.sh
   ```

   El script no cambia un secreto que ya existe. Crea también el espacio de nombres `gchub-dev` y la clase de almacenamiento `gchub-dev-nfs` (`k8s/cluster/`): necesita permisos de administración del clúster. Al final muestra `TENANT_ID` y `WORKLOAD_CLIENT_ID`.
2. Crea el grupo de variables `gchub-aks-dev` en Azure DevOps. Ninguna variable es secreta:

   | Variable | Ejemplo |
   | --- | --- |
   | `AZURE_SERVICE_CONNECTION` | `sc-gchub-dev` |
   | `ACR_NAME` | `gchubdevacr` |
   | `AKS_RESOURCE_GROUP` | `rg-gchub-dev` |
   | `AKS_NAME` | `aks-gchub-dev` |
   | `KEYVAULT_NAME` | `kv-gchub-dev` |
   | `TENANT_ID` | salida del paso 1 |
   | `WORKLOAD_CLIENT_ID` | salida del paso 1 |
   | `APP_HOST` | `gchub-dev.example.com` |
   | `IDP_HOST` | `idp.gchub-dev.example.com` |
   | `TLS_CERT_URI` | `https://kv-gchub-dev.vault.azure.net/certificates/gchub-dev-tls` |
   | `ALLOWED_CIDRS` | `203.0.113.0/24,198.51.100.7/32` (máximo 40 rangos, cada uno `/16` o más estrecho en IPv4 y `/48` en IPv6) |

3. Crea el pipeline en Azure DevOps desde `infra-azure/pipelines/azure-pipelines.dev.yml`.
4. Abre un pull request a `main`. El pipeline ejecuta solo el stage `Validate`: tests de `render.py` y render de los manifiestos con valores de ejemplo.
5. Fusiona el pull request, o ejecuta el pipeline a mano sobre `main`. Los stages `Build` y `Deploy` corren solo en `refs/heads/main`. El primer despliegue tarda unos 20 min: `nuxt dev` compila la aplicación al iniciar.

## Operación

- Abre la aplicación en `https://<APP_HOST>`. El IdP de desarrollo muestra su página de login con los usuarios de prueba.
- Abre la consola del simulador:

  ```bash
  kubectl -n gchub-dev port-forward svc/simulator 8700:8700
  ```

  Después abre `http://127.0.0.1:8700`. El token está en el secreto `sim-control-token` del Key Vault.
- Mira el estado: `kubectl -n gchub-dev get pods`. Mira los logs: `kubectl -n gchub-dev logs deploy/web`.
- Prueba el render en tu equipo, sin clúster:

  ```bash
  python3 -I -m unittest discover -s infra-azure/scripts -p 'test_*.py'
  kubectl kustomize --load-restrictor=LoadRestrictionsNone infra-azure/k8s/overlays/dev
  ```

PRECAUCIÓN: los certificados de la PKI del simulador duran 30 días. Cada despliegue los renueva 2 días antes del fin. Si no hay despliegues por 28 días, ejecuta el pipeline a mano.

PRECAUCIÓN: el despliegue no borra recursos que salen de los manifiestos. Bórralos a mano con `kubectl -n gchub-dev delete`.

## Borrar el ambiente

ADVERTENCIA: estos pasos borran la base de datos, el historial y la PKI del ambiente DEV.

1. Borra el espacio de nombres: `kubectl delete namespace gchub-dev`.
2. Borra la clase de almacenamiento: `kubectl delete storageclass gchub-dev-nfs`.
3. Si no lo vas a usar otra vez, borra la IP `gchub-dev-relay-pip` del grupo de recursos de los nodos, la identidad `gchub-dev-secrets` y los secretos del Key Vault.
