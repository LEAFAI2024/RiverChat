# RiverChat prompt registry

K owns model-facing wording and assembly changes. This partial registry records the native DM instruction change by exact source commit and blob. It does not register private saved Agent prompts, MCP instructions, or the complete provider payload.

`agent.communication.native-dm` v1.2.0 addresses the current message and prevents older dispatch requests from authorizing another action. It is injected only on the existing eligible LEAF primary Agent route. The previous v1.1.0 source candidate was not included in the observed b66 deployment. See registry.json for both identities and the actual deployed-base source identity.

Model output preservation is a separate API/UI contract: normal and resumed replies retain their body; streamed output is forwarded; a command is not a delivery receipt. Previously erased text cannot be reconstructed. The source checkpoint and tests do not prove deployment or real-model behavior. The final exact-source verification and release state must be recorded separately.
