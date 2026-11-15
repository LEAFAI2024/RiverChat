# 33090 Builder Source Snapshot — 2026-11-15

This commit captures a source snapshot from `riverchat-build:avatar-109-runtime-20261115` (`sha256:be916e233572e797b00167942d99f86642418ed683282c087c635143c26c546a`). It records the verified source needed as a common frontend/shared-package starting point; it does not claim to reproduce the complete running 33090 runtime.

## Captured source scope

- `client/src`
- `packages/api/src`
- `packages/data-provider/src`
- `packages/data-schemas/src`

The source was copied from a stopped, read-only inspection container. The container was never started and was removed after extraction. The build-source inventory has 6,194 normalized Git blobs; all 6,194 match the extracted source. An independent raw SHA-256 comparison also matched all 6,247 files present in those four source directories in the builder image. The 53 image files outside the normalized source inventory are included in the source snapshot.

Evidence inventory SHA-256: `f3a179aca5ed7e253099223a0e512e8d0d0b323bca5472f796decca418efd803`.

The source route fingerprints are `client/src/routes/index.tsx` raw/normalized blob `881a08d3b6bcfe95f741f343bcc522591f310f00` and `client/src/routes/Assistant.tsx` raw blob `5e517e9101dd65e41f230b7961b372fe21fba130` (normalized Git blob `95f0d200cdbd816c991a92076e5a09e9779a50c3`). The `Assistant.tsx` CRLF normalization difference is expected.

## Git and runtime provenance

The snapshot branch is based on Git commit `04629977b1365a27591b007c082ad4ef100735ac`. This is a reconstruction scaffold, not a claim that it is the historical parent of the builder image. The image label `org.leaf.source.ui.commit=f44c9aa22916de15e15ef383d456a359a4ebe978` has a different `routes/index.tsx` blob, so it is not an exact source parent. Thirty-three files from the scaffold remain outside the builder image's source file list; they have not been treated as builder-source evidence and require separate runtime-overlay reconciliation.

At capture time, `riverchat-api-1` used image `sha256:0d50819f3252a9a37511c289ed799638c5e1cc400af14da95d56444d050437bd`. The `riverchat-web-1` container served `127.0.0.1:33090` from image `sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236`. These deployment image IDs are recorded separately; this snapshot does not claim the builder image alone represents every API or web overlay in the deployed runtime.

No `.env`, PEM/private-key, database, upload, or log files were imported. A source scan found no private-key PEM, AWS access-key, or common provider-key markers. The imported material is source-tree content only; no runtime data or credential values were read.
