#!/usr/bin/env bash
# Start the whole site on this Mac (Apple silicon) in a throwaway minikube cluster on Docker Desktop,
# with the same steps the Kubernetes demo workflow runs on GitHub. The site is then at
# http://127.0.0.1:3000 on this Mac only. infra/k8s/MAC.md lists every download with its size.
#
#   infra/k8s/start-mac.sh         check this Mac, ask before any install or download, then start
#   infra/k8s/start-mac.sh --yes   the same without the questions
#   infra/k8s/demo.sh down         delete the cluster and everything in it
#
# Docker Desktop must already be installed and running; missing command-line tools come from
# Homebrew, only after a yes.
set -euo pipefail
cd "$(dirname "$0")/../.."

YES=0
[ "${1:-}" != --yes ] || YES=1

stop() { echo "stop: $*" >&2; exit 1; }

ask() {
  local answer
  [ "$YES" = 0 ] || return 0
  read -r -p "$1 [y/N] " answer
  [ "$answer" = y ] || [ "$answer" = Y ]
}

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || stop "this script is for an Apple silicon Mac"

docker info >/dev/null 2>&1 \
  || stop "Docker is not running: install Docker Desktop (see infra/k8s/MAC.md), start it and run this again"
docker buildx version >/dev/null 2>&1 || stop "Docker has no buildx; update Docker Desktop"
docker compose version >/dev/null 2>&1 || stop "Docker has no compose; update Docker Desktop"

for tool in openssl curl git python3; do
  command -v "$tool" >/dev/null || stop "$tool is missing; install the Xcode command line tools (xcode-select --install)"
done

# Each tool demo.sh needs that macOS does not ship, with its Homebrew formula (bash 3.2 compatible).
missing=()
for pair in minikube:minikube kubectl:kubernetes-cli jq:jq yq:yq; do
  command -v "${pair%%:*}" >/dev/null || missing+=("${pair#*:}")
done
if [ ${#missing[@]} -gt 0 ]; then
  command -v brew >/dev/null || stop "missing ${missing[*]}; install Homebrew from https://brew.sh first"
  echo "Missing: ${missing[*]} (sizes in infra/k8s/MAC.md)."
  ask "Install them with Homebrew now?" || stop "nothing installed"
  brew install "${missing[@]}"
fi

echo "Docker has $(docker info --format '{{.NCPU}}') CPUs and $(docker info --format '{{.MemTotal}}' \
  | awk '{ printf "%.1f GiB", $1 / 1073741824 }') of memory; minikube shares it uncapped (minikube.yaml)."
echo "Starting downloads the minikube node image, the Kubernetes images and the base images the build"
echo "needs, unless Docker has them already (infra/k8s/MAC.md lists them with their sizes)."
ask "Build and start the site now?" || stop "nothing started"
exec infra/k8s/demo.sh up
