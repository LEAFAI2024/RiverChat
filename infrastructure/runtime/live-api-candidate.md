# Local layered API candidate activation

`start-leaf-chat.ps1 -CheckOnly` remains the ordinary formal entry. The current
local POC has 115 live Compose overlays while formal release.env still pins two
retired images. Replacing that deployment with the base file loses OpenIM,
authority settings, and mounted configuration. Do not use base-only startup for
this candidate.

The reviewed `scripts/activate-live-api-candidate.py` is the narrow local
compatibility launcher. It reuses the exact live Compose project and ordered
files, verifies their hashes, reconstructs effective environment from the image
and rendered service, checks live mounts/networks/process, and requires a render
whose only changes are the immutable API image and pull policy. It validates
three SDK backup hashes, preserves all bind data and volumes, and uses API-only
`up --no-deps`. Every other container ID/image/state must remain unchanged.
Failed activation restores the previous immutable API and checks health.

For an approved WhatsApp executable update, `--wacli-manifest` additionally permits
only the existing read-only `/opt/wacli/wacli` bind source and its
`LEAF_WHATSAPP_EXECUTABLE_SHA256` pin to change with the API image. The manifest
and new executable must be under `D:\worktrees\XYZ\BB2`. Its exact fields are
`target`, `oldPath`, `oldSha256`, `newPath`, and `newSha256`. Both file hashes and
the live old mount/pin are checked before rendering and again before activation;
the new file must be ELF. All other environment, bind flags, mounts, networks
and services remain constrained. The API container's actual executable hash is
checked after health. Rollback restores the old image, old bind and old pin,
then verifies both effective configuration and the old in-container hash. A
failed rollback check is reported as `ROLLBACK_NOT_VERIFIED`.

The default without this optional manifest remains image-only. Keep the old
executable unchanged for rollback; do not replace the live file in place. The
helper verifies artifact identity, not upstream patch behavior: retain the
source/build receipt and privacy, mixed-batch and protocol test evidence too.

Preflight is the default. Execution additionally requires explicit operator
acknowledgment that the user has authorized retaining old SDK test messages
without waiting for old test work completion. This is not a durable replay or
RAM-drain guarantee. Do not replay unknown messages. No AWS action, database
deletion, pruning, or unrelated service restart belongs to this procedure.

Keep the activation receipt and both immutable images. This local compatibility
entry does not repair the stale base-only startup pins; that reconciliation is a
separate runtime-owner task.
