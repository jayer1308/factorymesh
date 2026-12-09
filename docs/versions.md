# Pinned versions

Every version below is pinned and verified. Image tags must match
`infra/compose/docker-compose.yml` exactly; `scripts/check-versions.mjs`
enforces that. All digests were taken from the Docker Hub API on 2026-12-03
(no images were present locally at write time — `docker images` was empty —
so no digest could be cross-checked against `docker images --digests`;
re-check locally once the coordinator has loaded the images).

| Component                         | Pinned version | Image / package                              | Digest (sha256:...)                                                     | Verified by                  |
| --------------------------------- | -------------- | -------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------- |
| Node.js                           | v24.22.1       | node v24.22.1                                | n/a (runtime)                                                           | `node --version`, 2026-12-03 |
| pnpm                              | 10.34.9        | pnpm 10.34.9                                 | n/a (tooling)                                                           | `pnpm --version`, 2026-12-03 |
| PostgreSQL                        | 17.7           | postgres:17.7                                | sha256:2006493727bd5277eece187319af1ef82b4cf82cf4fc1ed00da0775b646ac2a4 | Docker Hub API, 2026-12-03   |
| Redis                             | 8.2.2          | redis:8.2.2                                  | sha256:4521b581dbddea6e7d81f8fe95ede93f5648aaa66a9dacd581611bf6fe7527bd | Docker Hub API, 2026-12-03   |
| Mosquitto                         | 2.0.23         | eclipse-mosquitto:2.0.23                     | sha256:6a332cc7a8dbe011cbc076180cbb76b37c6f0f55809682ea08e7980ef0112ad9 | Docker Hub API, 2026-12-03   |
| Keycloak                          | 26.8.2         | keycloak/keycloak:26.8.2                     | sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43 | Docker Hub API, 2026-12-07   |
| Mailpit                           | v1.34.1        | axllent/mailpit:v1.34.1                      | sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d | Docker Hub API, 2026-12-03   |
| OpenTelemetry Collector (contrib) | 0.166.0        | otel/opentelemetry-collector-contrib:0.166.0 | sha256:3e18fe04181de50bdd72e23ad4a4d6214b54351e63d496f1c58127cc4541ad7f | Docker Hub API, 2026-12-03   |
| Prometheus                        | v3.16.0        | prom/prometheus:v3.16.0                      | sha256:e04987641b57704f408e31f6373ba4138ecf27cb4a165d24aabb6c38fddd0f06 | Docker Hub API, 2026-12-03   |
| Grafana                           | 12.4.16        | grafana/grafana:12.4.16                      | sha256:982fa6bf18cc38280a30bf08c3b673486067d4805b25a9d4756688a689a993c7 | Docker Hub API, 2026-12-03   |
| k6 (load harness, M8)             | 2.4.0          | grafana/k6:2.4.0                             | sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276 | Docker Hub API, 2026-12-09   |

Notes:

- Mailpit: the image is `axllent/mailpit`, not `mailpit/mailpit` — the
  `mailpit/mailpit` namespace serves no tags through the Docker Hub API
  (every tag lookup 404s), while `axllent/mailpit` lists v1.34.1.
- Keycloak: the canonical upstream image is `quay.io/keycloak/keycloak`;
  the `keycloak/keycloak` Docker Hub mirror carries the same 26.8.2 tag and
  digest above.
- k6 (M8, GOAL-013): load-harness only, compose profile `load`; not part
  of the running product stack. Tag 2.4.0 is the current release line
  (Nov 2026); digest verified against the Docker Hub API by
  `scripts/check-versions.mjs` on 2026-12-09.
- Node.js / pnpm have no image digest: they are host tooling, pinned via
  `engines` / `packageManager` in the root `package.json`.
