#!/usr/bin/env bash
# List every download infra/k8s/start-mac.sh needs on an Apple silicon Mac, with its size, without
# downloading any of it: an image's size is summed from its registry manifests (linux/arm64 layers,
# compressed, as Docker pulls them) and a file's size comes from its HTTP headers.
#
#   infra/k8s/downloads.sh   prints a Markdown table; run it after `demo.sh cluster`
#
# The minikube in use names the node image, the Kubernetes version and the preload file, so run it
# where the demo cluster is up. Needs docker with buildx, minikube, kubectl, curl and jq.
set -euo pipefail
cd "$(dirname "$0")/../.."

CLUSTER=${BT_K8S_CLUSTER:-beirut-time}
TOTAL=0

human() { awk -v b="$1" 'BEGIN { if (b >= 1073741824) printf "%.2f GiB", b / 1073741824; else printf "%.1f MiB", b / 1048576 }'; }

row() { # what, where, bytes
  TOTAL=$((TOTAL + $3))
  echo "| $1 | \`$2\` | $(human "$3") |"
}

# Bytes of the last response's Content-Length after redirects (0 when the server sends none).
http_size() {
  curl -sSIL --fail "$@" | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n + 0 }'
}

# Compressed linux/arm64 size of an image: its layers plus its config.
image_size() {
  local ref=$1 repo digest
  repo=${ref%@*}
  case ${repo##*/} in *:*) repo=${repo%:*} ;; esac
  digest=$(docker buildx imagetools inspect --raw "$ref" | jq -r '
    if .manifests then [.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64")][0].digest // empty
    else empty end')
  [ -n "$digest" ] || { echo "no linux/arm64 image for $ref" >&2; return 1; }
  docker buildx imagetools inspect --raw "$repo@$digest" | jq '[.layers[].size, .config.size] | add'
}

# Every base image the site's Dockerfiles start from (FROM lines that name no earlier stage).
base_images() {
  local file
  for file in $(jq -r '.build.dockerfilePath' infra/railway/*.json | sort -u); do
    awk 'toupper($1) == "FROM" { image = $2; if (!(image in stage)) print image
                                 for (i = 3; i < NF; i++) if (toupper($i) == "AS") stage[$(i + 1)] = 1 }' "$file"
  done | sort -u
}

# Images the manifests run that are not built here.
external_images() {
  kubectl kustomize infra/k8s | awk '$1 == "image:" { print $2 }' | grep -v '^beirut-time/' | sort -u
}

# Homebrew bottle for Apple silicon: the formula and everything it depends on, each once.
declare -A SEEN=()
bottles() {
  local formula=$1 info url token dep
  [ -z "${SEEN[$formula]:-}" ] || return 0
  SEEN[$formula]=1
  info=$(curl -sS --fail "https://formulae.brew.sh/api/formula/$formula.json")
  url=$(jq -r '.bottle.stable.files as $f | ($f.arm64_tahoe // $f.arm64_sequoia // $f.arm64_sonoma // $f.all).url' <<<"$info")
  token=$(curl -sS --fail "https://ghcr.io/token?scope=repository:homebrew/core/${formula//@//}:pull" | jq -r .token)
  row "Homebrew $formula $(jq -r .versions.stable <<<"$info")" "$url" "$(http_size -H "Authorization: Bearer $token" "$url")"
  for dep in $(jq -r '.dependencies[]' <<<"$info"); do bottles "$dep"; done
}

node_image=$(docker inspect "$CLUSTER" --format '{{.Config.Image}}')
preload=$(ls "${MINIKUBE_HOME:-$HOME/.minikube}"/cache/preloaded-tarball/*.tar.lz4 | head -n 1)
preload=$(basename "$preload")
# preloaded-images-k8s-<preload version>-<kubernetes version>-docker-overlay2-<arch>.tar.lz4
IFS=- read -r _ _ _ preload_version kubernetes _ <<<"$preload"
arm_preload=${preload/-amd64./-arm64.}

echo "## Downloads for an Apple silicon Mac"
echo
echo "Measured from registry manifests and HTTP headers by \`infra/k8s/downloads.sh\`, nothing downloaded:"
echo "$(minikube version --short) with Kubernetes $kubernetes, as this run used."
echo
echo '| What | From | Size |'
echo '| --- | --- | --- |'
url=https://desktop.docker.com/mac/main/arm64/Docker.dmg
row 'Docker Desktop (if not installed yet)' "$url" "$(http_size "$url")"
for formula in minikube jq yq; do bottles "$formula"; done
row 'minikube node image' "$node_image" "$(image_size "$node_image")"
url=https://storage.googleapis.com/minikube-preloaded-volume-tarballs/$preload_version/$kubernetes/$arm_preload
row "Kubernetes $kubernetes images (minikube preload)" "$url" "$(http_size "$url")"
for image in $(base_images) $(external_images); do
  row "image $image" "$image" "$(image_size "$image")"
done
echo
echo "Total: $(human "$TOTAL"), plus the Python and Node packages the image builds fetch (the run's"
echo "downloaded column for the images step counts those together with the base images, for linux/amd64)."
