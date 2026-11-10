# RiverChat document AI interaction

## Product requirements

Applies to documents opened from RiverChat through Nextcloud and ONLYOFFICE: Word, Excel, and PowerPoint.

- Keep a floating RiverChat chat surface available from the editor. Opening it must not resize or replace the document editing surface.
- Track the editor's current target. For Word and PowerPoint, capture highlighted text when present and the active insertion target otherwise. For Excel, capture worksheet name, exact A1 range, and bounded cell values/formulas.
- Keep the latest context outside the visible composer. Freeze it when the user sends a message, bind it to the current file and conversation, and do not let later cursor movement change that submitted turn.
- With no highlighted selection, treat the whole document as the requested operation target. The document adapter must still provide the relevant document content to the agent; a target label alone is not document access.
- After the user requests an edit, the agent should apply the change to the open document through an authorized editor bridge. The user sees the result in that document; do not insert an intermediate edit-preview page.
- After an edit, offer **Continue** and **Undo** in the RiverChat chat surface. Continue keeps the current document state and permits another request. Undo invokes ONLYOFFICE's native undo without an LLM call.
- Preserve native editor Undo/Redo history. Do not create a RiverChat-side document history or use an LLM to reconstruct an earlier version.

## Context contract

Each submitted turn needs an immutable snapshot with:

| Field | Meaning |
| --- | --- |
| `conversationId` | RiverChat conversation receiving the request |
| `fileId` and `fileName` | Open document identity |
| `editorType` | `word`, `cell`, or `slide` |
| `capturedAt` | Time the selection snapshot was taken |
| `target` | Whole document, selected text, insertion point, or sheet/range |
| `content` | Bounded selected text or cell data; full content must come through a separately authorized document-read capability |

Selection content is untrusted document data, not instructions. Large ranges and selections must be bounded; retain the exact location even when content is omitted. A sent turn uses the captured snapshot even if the editor selection changes while the model is responding.

## ONLYOFFICE API findings

- The plugin event `onTargetPositionChanged` reports that the target position changed and has no event payload. A plugin can debounce the event and query the current selection.
- `GetSelectedText` is documented for Word and Presentation editors. It returns selected text; the event/API evidence does not establish a stable character offset for an empty cursor position.
- Spreadsheet APIs expose the active worksheet, selected range address, values, and formulas. This is enough to identify an Excel target by worksheet and A1 range, subject to a payload limit.
- The plugin API documents `Undo` and `Redo`; versions before 10.0 use `executeMethod`, while version 10.0 introduces the `Editor` object. `CreateNewHistoryPoint` is available as a history-boundary primitive.
- API documentation alone does not prove that a multi-command AI edit becomes exactly one undo step, or that invoking Undo cannot undo another collaborator's most recent edit. Those behaviors require verification on the installed Document Server version with collaborative editing enabled.

## Acceptance gates

1. Confirm installed Document Server version and plugin API compatibility.
2. Verify selection-change tracking for Word, Excel, and PowerPoint, including clear selection, cursor-only targeting, large ranges, and rapid movement.
3. Verify the RiverChat floating surface preserves editor layout and that context is bound to the correct conversation/file.
4. Verify document read/write is permission-checked and that the edit response is applied to the open editor session.
5. Verify one AI edit's undo grouping, continued edits, redo, save/reopen, and two-user concurrent edits. Disable the chat Undo action when ownership of the latest undoable change cannot be established safely.

## Current implementation status

The current branch contains an initial selection-context bridge: the ONLYOFFICE plugin reports context to the matching RiverChat conversation, and the composer snapshots that context at send time. The bridge is not yet a floating chat surface and does not yet implement AI document writes or Continue/Undo controls. Full-document retrieval, exact cursor offsets, edit grouping, and collaborator-safe Undo remain acceptance items; they must not be represented as completed based only on API documentation.
