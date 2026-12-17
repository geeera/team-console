# Container images: where they come from

Since #1468 nothing in CI pulls from Docker Hub. GitHub's hosted runners were refused at `auth.docker.io`
(401/429 before any of our code ran, from 2026-12-16), which broke `sast`, `runtime-image` and `runner-container` on
every pull request. Every image is still pinned by digest. A digest is the SHA-256 of the image index, so whichever
registry answers, Docker gets the exact bytes that were published under that digest or the pull fails. The registry
only carries the image. It can make a pull fail, but it cannot change what we run.

| Image | Used by | Pulled from |
|---|---|---|
| `node:22-bookworm-slim` | `Dockerfile`, `apps/runner/Dockerfile` (`ARG NODE_IMAGE`) | `public.ecr.aws/docker/library/node` |
| `docker/dockerfile` (BuildKit frontend) | the `# syntax=` line of both Dockerfiles | `mirror.gcr.io/docker/dockerfile` |
| `semgrep/semgrep` | `security.yml` `sast` | `mirror.gcr.io/semgrep/semgrep` (`tools/ci/scanner-image.sh`) |
| `tonistiigi/binfmt`, `moby/buildkit` | `release-runner.yml` (QEMU and buildx setup) | `mirror.gcr.io` |
| `ghcr.io/gitleaks/gitleaks` | `security.yml` `secret-scan` | GHCR, the vendor's own |
| `mcr.microsoft.com/playwright` | `ci.yml` e2e shards | MCR, the vendor's own |

Why these registries:

- `public.ecr.aws/docker/library/*` is Docker's own publication of the Docker Official Images on Amazon ECR Public.
  It is a complete copy, not a cache, so every tag and digest on Docker Hub is there.
- `mirror.gcr.io` is Google's pull-through cache of Docker Hub. It serves only images someone has already pulled
  through it, so a new tag may be missing for a while. If a pull fails with `not found`, retry later; never swap the
  pinned digest for whatever the mirror has.

## Bumping a pin

The digest always comes from the **upstream** registry (Docker Hub), never from the mirror. Then check that the
mirror answers the same digest:

```bash
# upstream index digest of a tag
docker buildx imagetools inspect node:22-bookworm-slim --format '{{json .Manifest.Digest}}'
# the mirror must answer the same one
docker buildx imagetools inspect public.ecr.aws/docker/library/node:22-bookworm-slim --format '{{json .Manifest.Digest}}'
```

- **Node base**: change `ARG NODE_IMAGE` in both Dockerfiles together. `tools/runtime-image/image-files.mjs` and
  `apps/runner/src/dockerfile.spec.ts` refuse any name other than `public.ecr.aws/docker/library/node:<tag>@sha256:…`.
- **Dockerfile frontend**: the `# syntax=` line names an exact version, such as
  `mirror.gcr.io/docker/dockerfile:1.29.0@sha256:…`. Nothing bumps it automatically.
- **Semgrep**: Dependabot bumps `.github/scanners/semgrep.Dockerfile`. That file keeps Docker Hub's name, so
  Dependabot reads the digest from upstream. `scanner-image.sh` prefixes `mirror.gcr.io/` when CI pulls.
- **binfmt / BuildKit** (release workflow): take the version tag that matches the action's default, and its Docker
  Hub digest.

## Locally

Developers need no change: `docker build .` and `docker build -f apps/runner/Dockerfile .` pull from the registries
above without logging in. A machine that can reach only Docker Hub can pass
`--build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<the same digest>`. The `# syntax=` line still needs
`mirror.gcr.io`.
