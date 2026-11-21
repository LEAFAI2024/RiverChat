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

Preflight is the default. Execution additionally requires explicit operator
acknowledgment that the user has authorized retaining old SDK test messages
without waiting for old test work completion. This is not a durable replay or
RAM-drain guarantee. Do not replay unknown messages. No AWS action, database
deletion, pruning, or unrelated service restart belongs to this procedure.

Keep the activation receipt and both immutable images. This local compatibility
entry does not repair the stale base-only startup pins; that reconciliation is a
separate runtime-owner task.
