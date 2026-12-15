#!/usr/bin/env bash
# One-time setup of the DEV environment with simulation (ADR 0032). A person runs it, never the pipeline.
# Needs: Azure CLI logged in, rights to create identities and role assignments in the resource group, and the
# "Key Vault Secrets Officer" role (or more) on the Key Vault. The Key Vault uses Azure RBAC.
# It creates, only when missing:
#   1. The user-assigned managed identity `gchub-dev-secrets` and its federated credential for the ServiceAccount
#      gchub-dev/gchub-dev-secrets (Workload Identity). Role "Key Vault Secrets User" on the Key Vault.
#   2. The random secrets of the environment in Key Vault (same rules as scripts/generate-dev-env.mjs).
#      An existing secret is never changed. Values never go to argv, to the terminal or to a log.
#   3. The static public IP `gchub-dev-relay-pip` of the WebRTC load balancer, in the node resource group.
#   4. The cluster resources of infra-azure/k8s/cluster: the namespace gchub-dev, the StorageClass gchub-dev-nfs and
#      the NGINX controllers. The pipeline does not create them, so its identity needs rights in the namespace only.
#   5. The self-signed TLS certificate `gchub-dev-tls` of the Ingress (APP_HOST and IDP_HOST, 12 months), created by
#      Key Vault. The key is exportable: App Routing copies it to the Ingress Secrets, and the shared identity can read
#      it (ADR 0032). Its public part goes to the secret `ingress-ca-cert`, so that web
#      trusts the IdP issuer (NODE_EXTRA_CA_CERTS). A new certificate version is made when the hosts change.
#      Needs the "Key Vault Certificates Officer" role. Test environment only: browsers warn (infra-azure/README.md).
#   6. With ENTRA_CLIENT_ID (App registration of oauth2-proxy, ADR 0033): its federated credential for the
#      ServiceAccount gchub-dev/oauth2-proxy, so oauth2-proxy signs in to Entra ID without a client secret, and the role
#      "Key Vault Secrets User" on the secret oauth2-proxy-cookie-secret only (the CSI driver of oauth2-proxy reads it
#      with this App registration, never with gchub-dev-secrets). Needs owner rights on the App registration. Without
#      ENTRA_CLIENT_ID the script prints the commands to run later.
# At the end it prints the values for the variable group `gchub-aks-dev` (no secret among them).
# Usage: AKS_RESOURCE_GROUP=... AKS_NAME=... KEYVAULT_NAME=... APP_HOST=... IDP_HOST=... [ENTRA_CLIENT_ID=...] \
#          infra-azure/scripts/bootstrap-keyvault.sh
set -euo pipefail

: "${AKS_RESOURCE_GROUP:?}" "${AKS_NAME:?}" "${KEYVAULT_NAME:?}" "${APP_HOST:?}" "${IDP_HOST:?}"
# Same rule as render.py: the hosts go into a certificate policy and the manifests.
host_pattern='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
for host in "$APP_HOST" "$IDP_HOST"; do
  [[ ${#host} -le 63 && "$host" =~ $host_pattern ]] || { echo "bootstrap: invalid host: $host" >&2; exit 1; }
done
ENTRA_CLIENT_ID=${ENTRA_CLIENT_ID:-}
guid_pattern='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
if [[ -n "$ENTRA_CLIENT_ID" && ! "$ENTRA_CLIENT_ID" =~ $guid_pattern ]]; then
  echo "bootstrap: invalid ENTRA_CLIENT_ID" >&2
  exit 1
fi
IDENTITY_NAME=${IDENTITY_NAME:-gchub-dev-secrets}
NS=gchub-dev
SA=gchub-dev-secrets
PROXY_SA=oauth2-proxy

aks=$(az aks show --resource-group "$AKS_RESOURCE_GROUP" --name "$AKS_NAME" --output json)
issuer=$(jq -r '.oidcIssuerProfile.issuerUrl // empty' <<<"$aks")
node_rg=$(jq -r '.nodeResourceGroup' <<<"$aks")
location=$(jq -r '.location' <<<"$aks")
if [[ -z "$issuer" ]]; then
  echo "bootstrap: the cluster has no OIDC issuer. Enable it: az aks update --enable-oidc-issuer --enable-workload-identity" >&2
  exit 1
fi

# 1. Identity, federated credential and role.
if ! az identity show --resource-group "$AKS_RESOURCE_GROUP" --name "$IDENTITY_NAME" --output none 2>/dev/null; then
  az identity create --resource-group "$AKS_RESOURCE_GROUP" --name "$IDENTITY_NAME" --location "$location" --output none
fi
client_id=$(az identity show --resource-group "$AKS_RESOURCE_GROUP" --name "$IDENTITY_NAME" --query clientId --output tsv)
principal_id=$(az identity show --resource-group "$AKS_RESOURCE_GROUP" --name "$IDENTITY_NAME" --query principalId --output tsv)
tenant_id=$(az identity show --resource-group "$AKS_RESOURCE_GROUP" --name "$IDENTITY_NAME" --query tenantId --output tsv)

if ! az identity federated-credential show --resource-group "$AKS_RESOURCE_GROUP" --identity-name "$IDENTITY_NAME" \
  --name gchub-dev-secrets --output none 2>/dev/null; then
  az identity federated-credential create --resource-group "$AKS_RESOURCE_GROUP" --identity-name "$IDENTITY_NAME" \
    --name gchub-dev-secrets --issuer "$issuer" --subject "system:serviceaccount:$NS:$SA" \
    --audiences api://AzureADTokenExchange --output none
fi

kv_id=$(az keyvault show --name "$KEYVAULT_NAME" --query id --output tsv)
az role assignment create --assignee-object-id "$principal_id" --assignee-principal-type ServicePrincipal \
  --role "Key Vault Secrets User" --scope "$kv_id" --output none

# 2. Secrets. Generated by Python `secrets` (CSPRNG). Written with --file from a private temporary folder.
work=$(mktemp -d)
chmod 700 "$work"
trap 'rm -rf "$work"' EXIT

generate() {
  python3 - "$1" <<'PY'
import secrets, string, sys
kind = sys.argv[1]
if kind == "sql":
    # SQL Server policy, letters and digits only (infra/mssql/init-entrypoint.sh refuses anything else).
    upper, lower, digits = "ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789"
    chars = [secrets.choice(upper), secrets.choice(lower), secrets.choice(digits)]
    chars += [secrets.choice(upper + lower + digits) for _ in range(29)]
    secrets.SystemRandom().shuffle(chars)
    sys.stdout.write("".join(chars))
elif kind == "aes256":
    # Cookie secret of oauth2-proxy: 32 random bytes, URL-safe base64. oauth2-proxy decodes only URL-safe base64:
    # a standard value with '+' or '/' stays 44 bytes and oauth2-proxy refuses it.
    import base64
    sys.stdout.write(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())
else:
    sys.stdout.write(secrets.token_urlsafe(int(kind)))
PY
}

ensure_secret() {
  local name=$1 kind=$2
  if az keyvault secret show --vault-name "$KEYVAULT_NAME" --name "$name" --query id --output none 2>/dev/null; then
    echo "bootstrap: secret $name exists, kept"
    return
  fi
  ( umask 077; generate "$kind" > "$work/value" )
  az keyvault secret set --vault-name "$KEYVAULT_NAME" --name "$name" --file "$work/value" --encoding utf-8 --output none
  rm -f "$work/value"
  echo "bootstrap: secret $name created"
}

ensure_secret valkey-password 24
ensure_secret mssql-sa-password sql
ensure_secret mssql-owner-password sql
ensure_secret mssql-app-password sql
ensure_secret mssql-test-owner-password sql
ensure_secret mssql-test-app-password sql
ensure_secret nuxt-app-secret 48
ensure_secret nuxt-oidc-client-secret 24
ensure_secret sim-control-token 24
ensure_secret sim-raw-token 24
ensure_secret sim-rtsp-read-pass 24
ensure_secret sim-edge-upload-token 24
ensure_secret sim-onvif-pass 24
ensure_secret sim-relay-hook-secret 32
ensure_secret sim-link-token 24
ensure_secret oauth2-proxy-cookie-secret aes256

# 3. Static public IP of the WebRTC load balancer (media-relay-webrtc Service).
if ! az network public-ip show --resource-group "$node_rg" --name gchub-dev-relay-pip --output none 2>/dev/null; then
  az network public-ip create --resource-group "$node_rg" --name gchub-dev-relay-pip --location "$location" \
    --sku Standard --allocation-method Static --output none
fi

# 4. Cluster resources (needs cluster rights: run it with your own user, not with the pipeline identity).
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
kubeconfig="$work/kubeconfig"
az aks get-credentials --resource-group "$AKS_RESOURCE_GROUP" --name "$AKS_NAME" --file "$kubeconfig" --output none
if command -v kubelogin > /dev/null; then KUBECONFIG="$kubeconfig" kubelogin convert-kubeconfig -l azurecli; fi
KUBECONFIG="$kubeconfig" kubectl apply -k "$root/infra-azure/k8s/cluster"

# 5. Self-signed TLS certificate of the Ingress, made by Key Vault (exportable: App Routing reads it as a secret).
cert=gchub-dev-tls
python3 -I - "$APP_HOST" "$IDP_HOST" > "$work/policy.json" <<'PY'
import json, sys
app, idp = sys.argv[1], sys.argv[2]
json.dump({
    "issuerParameters": {"name": "Self"},
    "keyProperties": {"exportable": True, "keyType": "RSA", "keySize": 2048, "reuseKey": False},
    "secretProperties": {"contentType": "application/x-pkcs12"},
    "x509CertificateProperties": {
        "subject": f"CN={app}",
        "subjectAlternativeNames": {"dnsNames": [app, idp]},
        "keyUsage": ["digitalSignature", "keyEncipherment"],
        "ekus": ["1.3.6.1.5.5.7.3.1"],
        "validityInMonths": 12,
    },
    "lifetimeActions": [{"trigger": {"daysBeforeExpiry": 30}, "action": {"actionType": "EmailContacts"}}],
}, sys.stdout)
PY
wanted=$(printf '%s\n' "$APP_HOST" "$IDP_HOST" | sort | tr '\n' ' ')
current=$(az keyvault certificate show --vault-name "$KEYVAULT_NAME" --name "$cert" \
  --query 'policy.x509CertificateProperties.subjectAlternativeNames.dnsNames' --output tsv 2>/dev/null | sort | tr '\n' ' ' || true)
if [[ "$current" != "$wanted" ]]; then
  az keyvault certificate create --vault-name "$KEYVAULT_NAME" --name "$cert" --policy "@$work/policy.json" --output none
  for _ in $(seq 1 30); do
    status=$(az keyvault certificate pending show --vault-name "$KEYVAULT_NAME" --name "$cert" --query status --output tsv 2>/dev/null || echo completed)
    [[ "$status" == completed ]] && break
    sleep 5
  done
  [[ "$status" == completed ]] || { echo "bootstrap: certificate $cert not ready ($status)" >&2; exit 1; }
  echo "bootstrap: certificate $cert created for $APP_HOST and $IDP_HOST"
else
  echo "bootstrap: certificate $cert exists for $APP_HOST and $IDP_HOST, kept"
fi
# Public part only (no key): web trusts it. Updated when the certificate changes.
az keyvault certificate download --vault-name "$KEYVAULT_NAME" --name "$cert" --encoding PEM --file "$work/ingress-ca.pem"
if ! grep -q 'BEGIN CERTIFICATE' "$work/ingress-ca.pem" || grep -q 'PRIVATE KEY' "$work/ingress-ca.pem"; then
  echo "bootstrap: unexpected content in the public certificate" >&2
  exit 1
fi
stored=$(az keyvault secret show --vault-name "$KEYVAULT_NAME" --name ingress-ca-cert --query value --output tsv 2>/dev/null || true)
if [[ "$stored" != "$(cat "$work/ingress-ca.pem")" ]]; then
  az keyvault secret set --vault-name "$KEYVAULT_NAME" --name ingress-ca-cert --file "$work/ingress-ca.pem" \
    --encoding utf-8 --content-type application/x-pem-file --output none
  echo "bootstrap: secret ingress-ca-cert updated. If web runs: kubectl -n $NS rollout restart deployment/web"
fi

# 6. Federated credential of the App registration of oauth2-proxy (ADR 0033). No client secret exists.
proxy_credential=$(python3 -I -c 'import json, sys; json.dump({"name": "gchub-dev-oauth2-proxy", "issuer": sys.argv[1],
  "subject": sys.argv[2], "audiences": ["api://AzureADTokenExchange"]}, sys.stdout)' "$issuer" "system:serviceaccount:$NS:$PROXY_SA")
if [[ -n "$ENTRA_CLIENT_ID" ]]; then
  if [[ -z "$(az ad app federated-credential list --id "$ENTRA_CLIENT_ID" \
    --query "[?name=='gchub-dev-oauth2-proxy'].name" --output tsv)" ]]; then
    az ad app federated-credential create --id "$ENTRA_CLIENT_ID" --parameters "$proxy_credential" --output none
    echo "bootstrap: federated credential of the App registration created for $NS/$PROXY_SA"
  else
    echo "bootstrap: federated credential of the App registration exists, kept"
  fi
  # Least privilege: the App registration reads the cookie secret only, not the rest of the Key Vault.
  proxy_sp=$(az ad sp show --id "$ENTRA_CLIENT_ID" --query id --output tsv)
  az role assignment create --assignee-object-id "$proxy_sp" --assignee-principal-type ServicePrincipal \
    --role "Key Vault Secrets User" --scope "$kv_id/secrets/oauth2-proxy-cookie-secret" --output none
  echo "bootstrap: App registration can read the secret oauth2-proxy-cookie-secret only"
else
  echo "bootstrap: ENTRA_CLIENT_ID not set. After you create the App registration (infra-azure/README.md), run:"
  echo "  az ad app federated-credential create --id <ENTRA_CLIENT_ID> --parameters '$proxy_credential'"
  echo "  az role assignment create --assignee-object-id \$(az ad sp show --id <ENTRA_CLIENT_ID> --query id -o tsv) \\"
  echo "    --assignee-principal-type ServicePrincipal --role 'Key Vault Secrets User' --scope $kv_id/secrets/oauth2-proxy-cookie-secret"
fi

echo
echo "Values for the variable group gchub-aks-dev (not secret):"
echo "  KEYVAULT_NAME=$KEYVAULT_NAME"
echo "  TENANT_ID=$tenant_id"
echo "  WORKLOAD_CLIENT_ID=$client_id"
if [[ -n "$ENTRA_CLIENT_ID" ]]; then echo "  ENTRA_CLIENT_ID=$ENTRA_CLIENT_ID"; fi
echo "  TLS_CERT_URI=https://$KEYVAULT_NAME.vault.azure.net/certificates/$cert"
