# Container images: where they come from

Since #1468 nothing in CI pulls from Docker Hub. GitHub's hosted runners were refused at `auth.docker.io`
(401/429 before any of our code ran, from 2026-12-16), which broke `sast`, `runtime-image` and `runner-container` on
every pull request. Every image is still pinned by digest. A digest is the SHA-256 of the image index, so whichever
registry answers, Docker gets the exact bytes that were published under that digest or the pull fails. The registry
only carries the image. It can make a pull fail, but it cannot change what we run.

| Image | Used by | Pulled from |
|---|---|---|
| `node:22-bookworm-slim` | `Dockerfile`, `apps/runner/Dockerfile` (`ARG NODE_IMAGE`) | `mirror.gcr.io/library/node` |
| `docker/dockerfile` (BuildKit frontend) | the `# syntax=` line of both Dockerfiles | `mirror.gcr.io/docker/dockerfile` |
| `semgrep/semgrep` | `security.yml` `sast` | `mirror.gcr.io/semgrep/semgrep` (`tools/ci/scanner-image.sh`) |
| `tonistiigi/binfmt`, `moby/buildkit` | `release-runner.yml` (QEMU and buildx setup) | `mirror.gcr.io` |
| `ghcr.io/gitleaks/gitleaks` | `security.yml` `secret-scan` | GHCR, the vendor's own |
| `mcr.microsoft.com/playwright` | `ci.yml` e2e shards | MCR, the vendor's own |

Why these registries:

- `mirror.gcr.io` is Google's cache of Docker Hub. It needs no login, and between 2026-12-17 and 2026-12-25 no failed
  CI job we checked failed on it.
- `public.ecr.aws/docker/library/*`, Docker's own copy on Amazon ECR Public, served the Node image until #1633. ECR
  Public limits how much data one IP address may pull without signing in, and GitHub's hosted runners share theirs with
  strangers. Pulls from it failed at least 18 of our jobs on 2026-12-24 and 25, with
  `toomanyrequests: Data limit exceeded` wherever we read the reason.

What the mirror does not promise ([Google's page](https://docs.cloud.google.com/artifact-registry/docs/pull-cached-dockerhub-images)):

- An image may leave the cache when nobody asks for it, and a new tag may be missing for a while. The page says to
  use the mirror only as a Docker daemon setting, which falls back to Docker Hub. We name it directly, as for the
  other images here, so there is no fallback.
- If a pull fails with `not found` or a limit, rerun the job. If it keeps failing, bump to a current digest (below) or
  name another registry that answers the **same** digest, in both Dockerfiles and the two checks. ECR Public has it.
  Never swap the pinned digest for whatever the mirror has.

## Bumping a pin

The digest always comes from the **upstream** registry (Docker Hub), never from the mirror. Then check that the
mirror answers the same digest:

```bash
# upstream index digest of a tag
docker buildx imagetools inspect node:22-bookworm-slim --format '{{json .Manifest.Digest}}'
# the mirror must answer the same one
docker buildx imagetools inspect mirror.gcr.io/library/node:22-bookworm-slim --format '{{json .Manifest.Digest}}'
```

- **Node base**: change `ARG NODE_IMAGE` in both Dockerfiles together. `tools/runtime-image/image-files.mjs` and
  `apps/runner/src/dockerfile.spec.ts` refuse any name other than `mirror.gcr.io/library/node:<tag>@sha256:…`.
- **Dockerfile frontend**: the `# syntax=` line names an exact version, such as
  `mirror.gcr.io/docker/dockerfile:1.29.0@sha256:…`. Nothing bumps it automatically.
- **Semgrep**: Dependabot bumps `.github/scanners/semgrep.Dockerfile`. That file keeps Docker Hub's name, so
  Dependabot reads the digest from upstream. `scanner-image.sh` prefixes `mirror.gcr.io/` when CI pulls.
- **Runner release**: `release-runner.yml` builds `apps/runner/Dockerfile`, so its Node base comes from the same place
  by the same digest, for `linux/amd64` and `linux/arm64`. CI pulls only `amd64`; check the mirror's `arm64` after a bump.
- **binfmt / BuildKit** (release workflow): take the version tag that matches the action's default, and its Docker
  Hub digest.

## Locally

Developers need no change: `docker build .` and `docker build -f apps/runner/Dockerfile .` pull from the registries
above without logging in. A machine that can reach only Docker Hub can pass
`--build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<the same digest>`. The `# syntax=` line still needs
`mirror.gcr.io`.
