# Local 33090 baseline recovery — 2026-11-17

This is a reconstructed integration baseline, not a release or a claim that every
file in the original build environment has been recovered. It precedes the D3 and
I changes that will be integrated separately.

- Running API image: `sha256:949b0a38a298b54ff96f04d193ae3a75d96067a80641fa09f064d1cb236443bd`.
- Prior integration source: `477cba15786e8970a709cb70ede0a179318cb940`.
- Frontend build source image: `sha256:1be4ae4e8631d9fcb80122595e28bdc731098e1daaedce6af35447b5a50062d1`, with the recorded 949 frontend context applied.
- API and data-schemas compiled sources were recovered from the running image's source maps; Express route files were compared with the running container. Two empty JSON source-map entries were recovered from the existing image files.
- The running frontend and backend were built with differing versions of shared `data-service.ts` and `social.ts`. The recovered source retains the frontend Browser `accessMode` type and the runtime Social API superset. Rebuilding confirms the outputs below match despite these source-level differences.

An offline frontend preflight rebuilt all 426 files in `/app/client/dist` byte-for-byte identical to the running image, including index SHA-256 `81830391d3dd56487a527c7cfdb5baffab5b2e023fc177e0edecaf65ef450873`.

Offline backend preflight reproduced these primary runtime files byte-for-byte:

| Runtime file | SHA-256 |
| --- | --- |
| `packages/api/dist/index.cjs` | `26f51a6d61d47e6c957fdff988fb531af2bbd48f5e4704fab74903768ed237f9` |
| `packages/data-schemas/dist/index.cjs` | `8e6ae239528fc52e616359e79c53f2d3c0c61a3cd7a530e6f5da4016565d2c70` |
| `packages/data-provider/dist/index.js` | `c723711f20c13333f8ef85d5fb8ff7b745f9acf3e31a2da4958c110966ce8bb4` |
| `packages/data-provider/dist/data-service-H1minp9h.js` | `a7cddbd13350e36e50fffb4ab443323c66e521a79af50886ea0354933b5b0c29` |

Preflight source and evidence are under `D:/DXX/BB2/baseline-949-recovered-20261117` and `D:/LIN_RD/_tmp/LibreChat/baseline-949-*-preflight-20261117`. These comparisons do not establish complete source provenance, typecheck success, user acceptance, migration safety, or deployment readiness. Other runtime assets and configuration require the appropriate release checks.
