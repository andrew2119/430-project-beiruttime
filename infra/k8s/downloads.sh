#!/usr/bin/env bash
# List every download infra/k8s/start-mac.sh needs on an Apple silicon Mac, with its size, without
# downloading any listed item: an image's size is summed from its registry manifests (linux/arm64
# layers, compressed, as Docker pulls them), a Homebrew bottle is found through the Homebrew formula
# API and the GitHub Packages token endpoint, and a file's size comes from its HTTP headers.
#
#   infra/k8s/downloads.sh   prints a Markdown table; run it after `demo.sh cluster`
#
# The minikube profile in use names the node image, the Kubernetes version and the container runtime,
# so run it where the demo cluster is up. Needs docker with buildx, minikube, kubectl, curl and jq.
# Bash 3.2 compatible.
set -euo pipefail
cd "$(dirname "$0")/../.."

CLUSTER=${BT_K8S_CLUSTER:-beirut-time}
TOTAL=0
SEEN=' '

fail() { echo "stop: $*" >&2; exit 1; }

human() { awk -v b="$1" 'BEGIN { if (b >= 1073741824) printf "%.2f GiB", b / 1073741824; else printf "%.1f MiB", b / 1048576 }'; }

row() { # what, where, command printing the size in bytes
  local what=$1 where=$2 bytes
  shift 2
  bytes=$("$@") || fail "no size for $where"
  case $bytes in '' | *[!0-9]* | 0) fail "no size for $where" ;; esac
  TOTAL=$((TOTAL + bytes))
  echo "| $what | \`$where\` | $(human "$bytes") |"
}

# Bytes of the final response's Content-Length after redirects (nothing when it sends none).
http_size() {
  local headers
  headers=$(curl -sSIL --fail "$@") || return 1
  tr -d '\r' <<<"$headers" | awk '/^HTTP\// { n = "" } tolower($1) == "content-length:" { n = $2 } END { print n }'
}

# Compressed linux/arm64 size of an image: its layers plus its config.
image_size() {
  local ref=$1 repo digest
  repo=${ref%@*}
  case ${repo##*/} in *:*) repo=${repo%:*} ;; esac
  digest=$(docker buildx imagetools inspect --raw "$ref" | jq -r '
    if .manifests then [.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64")][0].digest // empty
    else empty end') || return 1
  [ -n "$digest" ] || { echo "no linux/arm64 image for $ref" >&2; return 1; }
  docker buildx imagetools inspect --raw "$repo@$digest" | jq '[.layers[].size, .config.size] | add'
}

# Every base image the site's final build stages need: the stage that is built (the last one) and each
# stage or image it reaches through FROM, COPY --from or RUN --mount from=, so test-only stages are left out.
base_images() {
  local file
  for file in $(jq -r '.build.dockerfilePath' infra/railway/*.json | sort -u); do
    awk '
      function visit(s,   k, m, parts) {
        if (s in seen) return
        seen[s] = 1
        reach(from[s])
        m = split(uses[s], parts, " ")
        for (k = 1; k <= m; k++) reach(parts[k])
      }
      function reach(r) {
        if (tolower(r) in stage) visit(stage[tolower(r)])
        else if (r ~ /^[0-9]+$/) visit(r + 1)
        else print r
      }
      toupper($1) == "FROM" {
        n++
        i = 2
        while ($i ~ /^--/) i++
        from[n] = $i
        for (j = i + 1; j < NF; j++) if (toupper($j) == "AS") stage[tolower($(j + 1))] = n
        next
      }
      n && (toupper($1) == "COPY" || toupper($1) == "ADD") {
        for (j = 2; j <= NF; j++) if ($j ~ /^--from=/) uses[n] = uses[n] " " substr($j, 8)
      }
      n && toupper($1) == "RUN" {
        for (j = 2; j <= NF; j++) if ($j ~ /^--mount=/ && match($j, /[=,]from=[^,]+/)) {
          v = substr($j, RSTART + 1, RLENGTH - 1); sub(/^from=/, "", v); uses[n] = uses[n] " " v
        }
      }
      END { if (n) visit(n) }' "$file"
  done | sort -u
}

# Images the manifests run that are not built here.
external_images() {
  kubectl kustomize infra/k8s | awk '$1 == "image:" { print $2 }' | grep -v '^beirut-time/' | sort -u
}

# Homebrew bottle for Apple silicon: the formula and everything it depends on, each once.
bottles() {
  local formula=$1 info url token dep
  case $SEEN in *" $formula "*) return 0 ;; esac
  SEEN="$SEEN$formula "
  info=$(curl -sS --fail "https://formulae.brew.sh/api/formula/$formula.json") || fail "no Homebrew formula $formula"
  url=$(jq -er '.bottle.stable.files as $f | ($f.arm64_tahoe // $f.arm64_sequoia // $f.arm64_sonoma // $f.all).url' <<<"$info") \
    || fail "no Apple silicon bottle for $formula"
  token=$(curl -sS --fail "https://ghcr.io/token?scope=repository:homebrew/core/${formula//@//}:pull" | jq -er .token) \
    || fail "no download token for $formula"
  row "Homebrew $formula $(jq -r .versions.stable <<<"$info")" "$url" http_size -H "Authorization: Bearer $token" "$url"
  for dep in $(jq -r '.dependencies[]' <<<"$info"); do bottles "$dep"; done
}

node_image=$(docker inspect "$CLUSTER" --format '{{.Config.Image}}')
profile=$(minikube profile list -o json | jq -er --arg name "$CLUSTER" '
  [.valid[]? | select(.Name == $name) | .Config.KubernetesConfig
   | "\(.KubernetesVersion) \(.ContainerRuntime)"][0] // empty') || fail "no minikube profile $CLUSTER"
kubernetes=${profile% *}
runtime=${profile#* }
# preloaded-images-k8s-<preload version>-<kubernetes version>-<runtime>-overlay2-<arch>.tar.lz4
set -- "${MINIKUBE_HOME:-$HOME/.minikube}"/cache/preloaded-tarball/preloaded-images-k8s-*-"$kubernetes-$runtime"-overlay2-*.tar.lz4
[ $# -eq 1 ] && [ -e "$1" ] || fail "expected one preload for Kubernetes $kubernetes on $runtime, found: $*"
preload_version=$(basename "$1")
preload_version=${preload_version#preloaded-images-k8s-}
preload_version=${preload_version%%-*}
arm_preload=preloaded-images-k8s-$preload_version-$kubernetes-$runtime-overlay2-arm64.tar.lz4

echo "## Downloads for an Apple silicon Mac"
echo
echo "Sizes read by \`infra/k8s/downloads.sh\` from registry manifests, the Homebrew formula API and"
echo "HTTP headers, without downloading any listed item: $(minikube version --short) with Kubernetes"
echo "$kubernetes on $runtime, as this run used."
echo
echo '| What | From | Size |'
echo '| --- | --- | --- |'
url=https://desktop.docker.com/mac/main/arm64/Docker.dmg
row 'Docker Desktop (if not installed yet)' "$url" http_size "$url"
for formula in minikube kubernetes-cli jq yq; do bottles "$formula"; done
row 'minikube node image' "$node_image" image_size "$node_image"
url=https://storage.googleapis.com/minikube-preloaded-volume-tarballs/$preload_version/$kubernetes/$arm_preload
row "Kubernetes $kubernetes images (minikube preload)" "$url" http_size "$url"
for image in $(base_images) $(external_images); do
  row "image $image" "$image" image_size "$image"
done
echo
echo "Total of the listed items: $(human "$TOTAL"). The image builds also fetch the Python and Node"
echo "packages the site depends on; the run summary's network column for the images step measures them"
echo "together with the base images (for linux/amd64)."
