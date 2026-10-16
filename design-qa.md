# Design QA — Task and Work Order workspaces

Date: 2026-10-07. Scope: this feature only, not a whole-product QA claim. This is a historical snapshot; its deployment and runtime statements are not current service evidence.

## Reference and implementation

- User supplied PMS compact-list and edit screenshots; functional structure is the reference, not a pixel-for-pixel clone of PMS branding.
- Tasks now use an eight-column Table with stored-dataset search/status filtering. Work Orders use a six-source-column Table, instant filters and an editor.
- Existing shared Button/Input/Select/Table primitives, application fonts and semantic surface/text roles are reused. No feature-specific CSS or hard-coded palette was added.
- Interface copy is English. The content of user records is not automatically translated.
- Official PMS editor was inspected in the user's existing visible Chrome tab, without changing or submitting a Work Order. Its actual status option values were checked.

## Gates

- Source/component checks: passing focused tests and ESLint; isolated V6-derived frontend build passes.
- Rendered comparison of the **new RiverChat UI**: pending coordinated deployment. Existing browser tabs do not establish that the new bundle is running.
- Desktop/narrow-width and keyboard interaction acceptance: pending.
- Feedback within 500 ms: target only; not measured or claimed achieved.
- Source completion latency: measured separately from immediate interaction feedback; a remote MCP roundtrip is not local filter latency.
- Exact screenshot feature parity: not achieved. Full source detail, category edits, findings/history and verified display of nonempty assignments remain incomplete. The candidate editor had category-creation controls and separate assignment submission; those UI controls did not establish that the authorized server endpoints were fully integrated.

Release gate: **blocked for full acceptance** until deployment and visible-browser checks are recorded. No headless or hidden browser was started, and no browser process was created by this feature task.

## Continued editor work — 7 October 2026

Visual thesis: preserve the existing RiverChat workspace; compact tables and restrained section spacing prioritize scanning many records over decorative cards.

Content thesis: show source facts, supported edits and separate outcomes. Do not turn absent detail into blank source values or a partial save into complete success.

Interaction thesis: local search/filter responds independently of remote reads. Saving the order and assigning people are separate operations; uncertain writes stop repeat submission without erasing the user's draft.

At this checkpoint, category/subcategory creation and Group-person selection were still being wired through separate authorized endpoints. A denial of one metadata feature must not suppress the independently permitted section. Existing categories remain read-only because the published update contract does not accept them. Nonempty current-assignee field meanings are not yet verified, so the UI does not guess person details from arbitrary source keys.

Current source-level regression: final rerun five client suites, 144 tests passed (earlier run 136; overlapping WorkOrders, Task workspace and existing work hooks). This is not a rendered-browser or latency result. The active runtime owner is preserving the current deployment while investigating refreshed-page latency; this feature window has not changed startup pins or restarted the shared service.
