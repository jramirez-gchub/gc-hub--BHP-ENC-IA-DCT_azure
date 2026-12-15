#!/usr/bin/env bash
# Deploys the DEV environment with simulation to AKS (ADR 0032), in the order of `make dev`:
#   foundation  shared volume, secrets (Key Vault), NetworkPolicies, ConfigMaps, Services, Ingress
# The namespace and the StorageClass are cluster resources: bootstrap-keyvault.sh creates them once (k8s/cluster/), so
# the pipeline needs rights in the namespace only.
#   setup       jobs mssql-tls (SQL Server CA) and pki (edge PKI, shared folders)
#   data        valkey, mssql, idp, oauth2-proxy (web and idp), mqtt
#   dbinit      job db-init (databases, logins, role)
#   migrate     job db-migrate (Kysely migrations, owner login)
#   app         link, simulator, mediamtx, media-relay, web
# Input: the current kubectl context (az aks get-credentials) and the variables of infra-azure/scripts/render.py.
# Jobs are immutable: each deployment deletes them and creates them again. Nothing is pruned.
# OVERLAY selects the overlay: dev-small (default, 1 node of 4 vCPU) or dev (full CPU requests). Nothing else is accepted.
# Usage: [OVERLAY=dev|dev-small] infra-azure/scripts/deploy.sh [--render-only <file>]
set -euo pipefail

OVERLAY=${OVERLAY:-dev-small}
case "$OVERLAY" in
  dev | dev-small) ;;
  *) echo "deploy: invalid OVERLAY (allowed: dev, dev-small)" >&2; exit 2 ;;
esac

NS=gchub-dev
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
RENDERED="$WORK/rendered.yaml"

log() { printf '%s deploy: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

render() {
  kubectl kustomize --load-restrictor=LoadRestrictionsNone "$ROOT/infra-azure/k8s/overlays/$OVERLAY" > "$WORK/kustomized.yaml"
  python3 "$ROOT/infra-azure/scripts/render.py" < "$WORK/kustomized.yaml" > "$RENDERED"
}

apply_phase() {
  log "apply phase $1"
  kubectl apply -f "$RENDERED" -l "gchub.cl/phase=$1"
}

# Prints the logs of a failed job, then exits.
job_failed() {
  log "job $1 failed. Logs:"
  kubectl -n "$NS" logs "job/$1" --all-containers --tail=200 || true
  exit 1
}

run_job() {
  local job=$1 phase=$2 timeout=$3
  kubectl -n "$NS" delete job "$job" --ignore-not-found --wait=true
  apply_phase "$phase"
  log "wait for job $job (up to $timeout)"
  kubectl -n "$NS" wait --for=condition=complete "job/$job" --timeout="$timeout" || job_failed "$job"
}

rollout() {
  local kind=$1 name=$2 timeout=${3:-5m}
  log "wait for $kind/$name (up to $timeout)"
  kubectl -n "$NS" rollout status "$kind/$name" --timeout="$timeout"
}

if [[ "${1:-}" == "--render-only" ]]; then
  render
  cp "$RENDERED" "${2:?output file}"
  exit 0
fi

render
log "client-side validation"
kubectl apply --dry-run=client -f "$RENDERED" > /dev/null

# The Ingress idp-backchannel allows only the addresses of the cluster (ADR 0033). That works only when NGINX sees the
# IP of the client. With externalTrafficPolicy Cluster the source becomes a node address, which is in that list: anyone
# would reach the server paths of the IdP. Stop then.
policies=$(kubectl -n app-routing-system get service \
  -o jsonpath='{range .items[?(@.spec.type=="LoadBalancer")]}{.spec.externalTrafficPolicy}{"\n"}{end}')
if [[ -z "$policies" ]] || grep -qvx 'Local' <<<"$policies"; then
  log "the Ingress controller (app-routing-system) must use externalTrafficPolicy Local (infra-azure/README.md)"
  exit 1
fi
kubectl get namespace "$NS" > /dev/null || { log "namespace $NS is missing: run bootstrap-keyvault.sh"; exit 1; }

apply_phase foundation

# The setup jobs (mssql-tls and pki) are independent: start both, then wait for both.
kubectl -n "$NS" delete job mssql-tls pki --ignore-not-found --wait=true
apply_phase setup
kubectl -n "$NS" wait --for=condition=complete job/mssql-tls --timeout=10m || job_failed mssql-tls
kubectl -n "$NS" wait --for=condition=complete job/pki --timeout=10m || job_failed pki
# pki-init ends with {"message":"pki ready","outcome":"kept"} when it keeps the set. Otherwise (created or renewed)
# the broker and its clients need the new certificates.
pki_renewed=true
if kubectl -n "$NS" logs job/pki -c pki | grep -q '"outcome":"kept"'; then pki_renewed=false; fi

apply_phase data
rollout statefulset valkey
rollout statefulset mssql 10m
rollout statefulset mqtt
rollout deployment idp
rollout deployment oauth2-proxy-web
rollout deployment oauth2-proxy-idp

run_job db-init dbinit 10m
run_job db-migrate migrate 15m

apply_phase app
if [[ "$pki_renewed" == true ]]; then
  log "new edge PKI: restart the broker, the simulator and web"
  kubectl -n "$NS" rollout restart statefulset/mqtt statefulset/simulator deployment/web
  rollout statefulset mqtt
fi
rollout deployment link
rollout deployment mediamtx
rollout deployment media-relay
rollout statefulset simulator 10m
# The first start of `nuxt dev` compiles the app.
rollout deployment web 15m

log "done"
kubectl -n "$NS" get pods -o wide
