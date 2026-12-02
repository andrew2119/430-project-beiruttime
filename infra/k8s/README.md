# Kubernetes demo

The whole site (the nine services, their migrations, one Postgres and the web front end) on a throwaway [minikube](https://minikube.sigs.k8s.io/) cluster on the docker driver, built from the current checkout.

```sh
infra/k8s/demo.sh up     # build, start, migrate, deploy and smoke check; the site is at http://127.0.0.1:3000
infra/k8s/demo.sh down   # delete the cluster and everything in it
infra/k8s/demo.sh heal catalog   # delete a pod and watch Kubernetes bring it back
```

It needs Docker with buildx, minikube, kubectl, jq, yq, openssl, curl, git and python3.
On an Apple silicon Mac, `infra/k8s/start-mac.sh` checks all of that, asks before installing anything, and then runs `up`; `MAC.md` lists every download with its size.
Every password and signing key is generated in the run for demo use only and stays inside the cluster.
A new cluster starts with empty databases, and they disappear with the cluster.
`up` reuses a cluster that already exists, with its Secrets and database data, so run `down` first for a fresh start.

`demo.sh check` runs first and needs Compose, kubectl and yq to produce its inputs, but no cluster; `check.py` itself needs only Python.

`.github/workflows/kubernetes.yml` runs the same steps on a GitHub-hosted runner on every push to main, on pull requests that change this folder or the workflow, and from the Run workflow button.
It runs at most two at a time, one for main pushes and manual runs and one for all pull requests.
A running main or manual run is never cancelled, and only the newest run waiting behind it is kept.
A newer pull request run cancels the one in progress, whichever pull request it belongs to.

## Self-healing

`demo.sh heal <service>` runs against a deployed site (after `up`) and takes any of the nine services or `web`; with no name it uses `catalog`.
Act 1 deletes that service's pod, prints a timestamped line every second (Terminating, Pending, ContainerCreating, Running, Ready) until the new pod is ready, checks that all ten deployments are ready again and prints how many seconds it took.
Act 2 scales `web` to two pods, requests the home page every half second while one web pod is deleted, prints how many requests were answered out of how many were sent, and scales `web` back to one.
Every wait is bounded at 240 seconds; the step fails only when a pod is not back inside its bound, and the request count is the real one, never rounded up.
`web.yaml` keeps a deleted web pod answering for five seconds while the Service stops sending it new requests, which is what lets Act 2 answer every request.
The workflow runs this after the smoke check with `catalog` on pushes and pull requests; Run workflow has a "Service to break" dropdown, and the job summary gets a table of what was deleted, when it was ready again and how long it took.

| File | What it is |
| --- | --- |
| `minikube.yaml` | One-node cluster on the docker driver; publishes the site on 127.0.0.1:3000 only. |
| `kustomization.yaml` | The stack: `kubectl kustomize infra/k8s` renders every object below. |
| `namespace.yaml` | The `beirut-time` namespace everything lives in. |
| `postgres.yaml` | Postgres with the Compose image, init script and health check. |
| `services/<service>.yaml` | Per service: its migration Job, its Deployment and its in-cluster address. |
| `web.yaml` | The site and its NodePort, the demo's one entry point. |
| `demo.sh` | Every step, from building the images to the smoke check, the self-healing demo and the run summary. |
| `downloads.sh` | Lists what a Mac downloads to run the demo, with sizes read from registry manifests, the Homebrew formula API and HTTP headers, downloading none of it. |
| `start-mac.sh` | Starts the demo on an Apple silicon Mac with Docker Desktop. |
| `MAC.md` | What a Mac needs, every download with its size, and what one full run took. |
| `check.py` | Fails when a manifest drifts from `infra/railway/` or the Compose stack, or when the cluster would publish anything beyond the site on 127.0.0.1:3000. |

When a service gains a variable in Compose or a new command in `infra/railway/<service>.json`, or a new service appears, `demo.sh check` names what to change here.
