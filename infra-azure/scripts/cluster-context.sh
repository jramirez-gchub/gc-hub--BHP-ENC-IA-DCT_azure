#!/usr/bin/env bash
# Reads from Azure the values of the environment that the variable group does not have. Prints 3 lines on stdout,
# `CLUSTER_CIDRS=...`, `RELAY_PUBLIC_IP=...` and `EDGE_PUBLIC_IP=...`. Runs inside AzureCLI@2, logged in with the
# service connection.
#   CLUSTER_CIDRS     outbound public IPs of the cluster and the pod range (the node subnets only without a pod range).
#                     `web` calls the IdP issuer through the Ingress: inside the cluster the source is the pod address,
#                     outside the outbound IP.
#   RELAY_PUBLIC_IP   static public IP of the WebRTC load balancer (bootstrap-keyvault.sh creates it).
#   EDGE_PUBLIC_IP    static public IP of the edge ports, MQTT 8883, upload 8443 and RTSP 8554 (ADR 0035). The
#                     Services name it (azure-pip-name): the line is a check and a log, render.py does not use it.
# Input: AKS_RESOURCE_GROUP, AKS_NAME. No secret is read or printed.
set -euo pipefail

: "${AKS_RESOURCE_GROUP:?}" "${AKS_NAME:?}"

aks=$(az aks show --resource-group "$AKS_RESOURCE_GROUP" --name "$AKS_NAME" --output json)
node_rg=$(jq -r '.nodeResourceGroup' <<<"$aks")

ranges=()
while IFS= read -r id; do
  [[ -n "$id" ]] || continue
  ip=$(az network public-ip show --ids "$id" --query ipAddress --output tsv)
  [[ -n "$ip" ]] && ranges+=("$ip/32")
done < <(jq -r '.networkProfile.loadBalancerProfile.effectiveOutboundIPs[]?.id' <<<"$aks")

# The pod range of an overlay network. Without it (Azure CNI with flat pod IPs), the pods use the node subnets.
pod_cidr=$(jq -r '.networkProfile.podCidr // empty' <<<"$aks")
if [[ -n "$pod_cidr" ]]; then
  ranges+=("$pod_cidr")
else
  while IFS= read -r subnet; do
    [[ -n "$subnet" ]] || continue
    while IFS= read -r prefix; do
      [[ -n "$prefix" ]] && ranges+=("$prefix")
    done < <(az network vnet subnet show --ids "$subnet" --query '[addressPrefix, addressPrefixes[]][]' --output tsv)
  done < <(jq -r '[.agentPoolProfiles[].vnetSubnetId // empty] | unique[]' <<<"$aks")
fi

if [[ ${#ranges[@]} -eq 0 ]]; then
  echo "cluster-context: no outbound IP, subnet or pod range found for the cluster" >&2
  exit 1
fi

relay_ip=$(az network public-ip show --resource-group "$node_rg" --name gchub-dev-relay-pip --query ipAddress --output tsv)
if [[ -z "$relay_ip" ]]; then
  echo "cluster-context: public IP gchub-dev-relay-pip not found in the node resource group. Run bootstrap-keyvault.sh" >&2
  exit 1
fi

edge_ip=$(az network public-ip show --resource-group "$node_rg" --name gchub-dev-edge-pip --query ipAddress --output tsv)
if [[ -z "$edge_ip" ]]; then
  echo "cluster-context: public IP gchub-dev-edge-pip not found in the node resource group. Run bootstrap-keyvault.sh" >&2
  exit 1
fi

cluster_cidrs=$(IFS=,; echo "${ranges[*]}")
echo "cluster-context: CLUSTER_CIDRS=$cluster_cidrs RELAY_PUBLIC_IP=$relay_ip EDGE_PUBLIC_IP=$edge_ip" >&2
echo "CLUSTER_CIDRS=$cluster_cidrs"
echo "RELAY_PUBLIC_IP=$relay_ip"
echo "EDGE_PUBLIC_IP=$edge_ip"
