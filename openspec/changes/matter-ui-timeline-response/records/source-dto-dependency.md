# Exact source-data DTO dependency

UI base224756dc1c27cde6ebf476624e2d0a071de654ec was clean. K released client integration against Host2ded39c266ba349f36ca7ca6b94dbc0c40d604a4 and Center7e18e09dcb5de67f11ff162fbbfc91cd5507e9ec.

Only packages/data-provider/src/matter.ts and its colocated matter.spec.ts are copied byte-for-byte from Host2ded. The shared contract adds optional per-event sourceEvidence, discriminated by status. Available entries have sourceText and typed riverchat_conversation target(conversationId/sourceMessageId/responseMessageId); unavailable entries have status only. No backend runtime/auth/source reader path is transplanted by the UI owner. Both original blobs are identical to2ded. This avoids concurrent editing of the backend owner's tree; future integration should recognize the same blobs rather than reapply an unrelated provider diff.

The client must render verified user source text as text, not a new model summary or assistant response. Only available entries may open the existing encoded/c/:conversationId route. No historical-reference guessing or messageId jump is added. Typed unavailable stays unavailable; one honest notice is retained. Same-version backend integration and actual authenticated acceptance remain K/BB2 gates; list performance remains unresolved.
