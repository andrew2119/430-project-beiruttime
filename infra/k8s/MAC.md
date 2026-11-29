# Running the Kubernetes demo on an Apple silicon Mac

`infra/k8s/start-mac.sh` starts the demo on a Mac with an Apple silicon chip.
It checks the Mac first, asks before it installs or downloads anything, and then runs `infra/k8s/demo.sh up`.
`--yes` skips the questions.
When it finishes, the site is at http://127.0.0.1:3000 on that Mac only, and `infra/k8s/demo.sh down` deletes the cluster again.

## What the Mac needs first

- Docker Desktop, running, with buildx and compose (both ship with it).
- The Xcode command line tools for git, curl, openssl and python3 (`xcode-select --install`).
- Homebrew, if minikube, kubectl, jq or yq are missing; the script offers to install them with it.

## Every download, with its size

These sizes were read by `infra/k8s/downloads.sh` in the GitHub run below, from registry manifests, the Homebrew formula API and HTTP headers, without downloading any listed item.
They are the arm64 sizes a Mac downloads for minikube v1.39.0 with Kubernetes v1.37.0 on containerd, the versions that run used.
Anything Docker or Homebrew already has is not downloaded again.

| What | From | Size |
| --- | --- | --- |
| Docker Desktop (if not installed yet) | `https://desktop.docker.com/mac/main/arm64/Docker.dmg` | 547.0 MiB |
| Homebrew minikube 1.39.0 | `ghcr.io/homebrew/core/minikube` | 52.9 MiB |
| Homebrew kubernetes-cli 1.37.3 | `ghcr.io/homebrew/core/kubernetes-cli` | 18.1 MiB |
| Homebrew jq 1.8.2 | `ghcr.io/homebrew/core/jq` | 0.4 MiB |
| Homebrew oniguruma 6.9.10 (needed by jq) | `ghcr.io/homebrew/core/oniguruma` | 0.4 MiB |
| Homebrew yq 4.54.3 | `ghcr.io/homebrew/core/yq` | 5.6 MiB |
| minikube node image | `gcr.io/k8s-minikube/kicbase:v0.0.51` | 470.5 MiB |
| Kubernetes v1.37.0 images (minikube preload) | `storage.googleapis.com/minikube-preloaded-volume-tarballs`, containerd arm64 | 311.7 MiB |
| Base image for the site | `node:22.21.1-alpine` | 55.0 MiB |
| Base image for the services | `python:3.11.14-slim` | 43.6 MiB |
| Database image | `postgres:17.6-alpine` | 101.6 MiB |

Total of the listed items: 1.57 GiB, or 1.03 GiB when Docker Desktop is already installed.
The image builds also fetch the Python and Node packages the services and the site depend on.
No registry states their size in advance; the run below measured them together with the base images (see the next section).
`downloads.sh` prints the same table for the current versions at any time, without downloading any listed item.

## What one full run took

These figures come from the GitHub-hosted runner (ubuntu-24.04, linux/amd64, 15.6 GiB of memory), not from a Mac.
They show the order of size; a Mac's own times depend on its chip, its network and what Docker already has.

| Step | Time on the runner |
| --- | --- |
| Check the manifests | 6 s |
| Build the ten images | 100 s |
| Start the cluster and load the images | 130 s |
| Migrations | 15 s |
| Deploy | 10 s |
| Smoke check | 6 s |

- Received from the network in total: 1.35 GiB, counted on the runner's own network interface only (loading the built images into the cluster downloads nothing and is not counted).
  Of that, 0.47 GiB came during the image builds (the base images and the Python and Node packages) and 0.88 GiB while the cluster started (the node image and the Kubernetes images), all for linux/amd64.
- Most disk in use at once: 7.7 GiB, still in use until `demo.sh down`.
- Memory the cluster used with everything running: 1.38 GiB.
  minikube shares Docker's memory with no cap of its own, so Docker Desktop's memory setting is the limit.

Source: run https://github.com/andrew2119/430-project-beiruttime/actions/runs/46295994895, where all eleven workloads became ready and every smoke step passed, including the site answering at its in-cluster address.
