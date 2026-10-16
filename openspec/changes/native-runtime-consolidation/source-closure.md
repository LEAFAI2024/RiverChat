# Native runtime source closure

Status: STATIC SOURCE CLOSURE INVENTORIED; MIXED-OWNER INTEGRATION AND REPRODUCIBLE RELEASE NOT ACCEPTED.

Audit: 2026-10-08; repository D:/LIN_RD/LEAF/LibreChat.
Baseline commit: `8edd29656f7bc178673469518a08c6e2266b7046`.
Audit HEAD: `d3b3e557d5f8f58f740d590d5b8ab1b746ce8bd3`.

This is an exact source/dependency and changed-file-scope inventory, not a semantic review of every file, security certification, test/build result or proof that the existing image used this exact source snapshot. Only this document may be written. No application edits, staging, commits, builds, tests, runtime/browser/login/DB operations or secret-file reads were performed.

## Method and evidence

- Applied leaf-change-impact-map to direct/indirect source contracts and leaf-doc-sync-check to documentation/build/owner boundaries. No behavior changed.
- Enumerated Git tracked/untracked paths under api, client and packages. Read actual requested extra modules and callers. Parsed import, export, import-equals, literal require and literal dynamic import with the installed TypeScript AST parser; no compilation/typecheck.
- Seeds: 2594 tracked non-test JS/TS production/build-source files; visited paths: 2841. This is conservative whole-application coverage, not only LEAF roots. Optional tracked modules may not execute at runtime.
- Resolved relative imports, API/client/package ~/ aliases, provider src/ alias and first-party workspace packages; included type-only source/declaration imports. Third-party packages/builtins terminate at package and lockfile boundaries.
- Excluded node_modules/dist as source seeds, nested .codex-temp, tests/specs/helpers/coverage and explicit fixtures. Confirmed public resource dependency separately.
- Found 167 referenced untracked production source/catalog files and 4 additional untracked application-directory modules without a tracked import entrypoint. All such project source is listed below.
- Baseline and current HEAD track only leaf/login/conversations.ts, drafts.ts and their conversations-read.spec.ts/drafts-read.spec.ts in the three new backend directories. Bare 8edd is ambiguous: use the full SHA.
- Bounded combined diff: git diff --no-ext-diff --unified=0 HEAD -- api client packages infrastructure scripts package.json package-lock.json Dockerfile Dockerfile.multi .dockerignore .env.example.
- That diff has 246 changed files, including 161 production/build JS/TS files and 72 conventional test files.
- Tracked combined diff SHA-256: `22045be816eb98bf602718434b3d53086b54f9e2da933bcd9ed4a227157b5ed5`.
- Proposed untracked snapshot SHA-256: `7c48ee06ac7800ca940e6a292553572c34e4ee30e48d5153f0139a8ca43ff5d4`, 175 files. Hash input: sorted repository-relative UTF-8 pathname, NUL, raw bytes, NUL for each file. Includes the referenced list, four detached modules, logo/provenance and two admin patch/provenance files; excludes this document. This records source inputs, not image provenance.

## A. Exact referenced untracked production source proposal

Include together with the coupled tracked callers in section D, subject to owner approval. No blanket directory staging. Caller evidence establishes imports, not correctness; up to three caller locations are shown.

| Exact untracked path | Caller evidence |
|---|---|
| `api/server/routes/notebook.js` | `api/server/routes/index.js:22` |
| `api/server/routes/todos.js` | `api/server/routes/index.js:21` |
| `api/server/services/leaf.js` | `api/server/routes/messages.js:29`; `api/server/routes/auth.js:31`; `api/server/routes/files/index.js:50` |
| `client/src/components/Leaf/Contacts/Community.tsx` | `client/src/components/Leaf/Contacts/Page.tsx:27` |
| `client/src/components/Leaf/Contacts/Detail.tsx` | `client/src/components/Leaf/Contacts/Page.tsx:26` |
| `client/src/components/Leaf/Contacts/Page.tsx` | `client/src/components/Leaf/Contacts/index.ts:1`; `client/src/components/Leaf/Contacts/index.ts:2` |
| `client/src/components/Leaf/Contacts/index.ts` | `client/src/routes/index.tsx:27` |
| `client/src/components/Leaf/Drafts.tsx` | `client/src/components/Leaf/GroupSwitch.tsx:26` |
| `client/src/components/Leaf/FeatureAccess.tsx` | `client/src/routes/index.tsx:22`; `client/src/hooks/Nav/useUnifiedSidebarLinks.ts:25`; `client/src/components/Leaf/WorkOrders/index.tsx:38` |
| `client/src/components/Leaf/GroupSwitch.tsx` | `client/src/components/Leaf/index.ts:1` |
| `client/src/components/Leaf/Notebook.tsx` | `client/src/routes/index.tsx:25` |
| `client/src/components/Leaf/NotebookCategories.tsx` | `client/src/components/Leaf/Notebook.tsx:32` |
| `client/src/components/Leaf/NotebookSavedLink.tsx` | `client/src/components/Chat/Messages/Content/ToolCall.tsx:23` |
| `client/src/components/Leaf/TaskDetail.tsx` | `client/src/components/Leaf/TasksWorkspace.tsx:45`; `client/src/components/Leaf/TaskSubtasks.tsx:4` |
| `client/src/components/Leaf/TaskSubtasks.tsx` | `client/src/components/Leaf/TasksWorkspace.tsx:46` |
| `client/src/components/Leaf/TasksWorkspace.tsx` | `client/src/components/Leaf/index.ts:3` |
| `client/src/components/Leaf/Todos.tsx` | `client/src/routes/index.tsx:24` |
| `client/src/components/Leaf/WhatsApp/Chats.tsx` | `client/src/components/Leaf/WhatsApp/Workspace.tsx:30` |
| `client/src/components/Leaf/WhatsApp/ComposerControls.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:47` |
| `client/src/components/Leaf/WhatsApp/Forward.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:41` |
| `client/src/components/Leaf/WhatsApp/GroupInfo.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:45` |
| `client/src/components/Leaf/WhatsApp/MessageSearch.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:46` |
| `client/src/components/Leaf/WhatsApp/Navigation.tsx` | `client/src/components/UnifiedSidebar/UnifiedSidebar.tsx:23` |
| `client/src/components/Leaf/WhatsApp/ReadPosition.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:42` |
| `client/src/components/Leaf/WhatsApp/Record.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:40` |
| `client/src/components/Leaf/WhatsApp/Settings.tsx` | `client/src/components/Nav/Settings/Connections.tsx:24`; `client/src/components/Leaf/WhatsApp/Workspace.tsx:28` |
| `client/src/components/Leaf/WhatsApp/Status.tsx` | `client/src/components/Nav/Settings/Connections.tsx:25`; `client/src/components/Leaf/WhatsApp/Settings.tsx:16`; `client/src/components/Leaf/WhatsApp/Workspace.tsx:29` |
| `client/src/components/Leaf/WhatsApp/Text.tsx` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:38`; `client/src/components/Leaf/WhatsApp/PhotoAlbum.tsx:6` |
| `client/src/components/Leaf/WhatsApp/Transcribe.tsx` | `client/src/components/Leaf/WhatsApp/Media.tsx:7` |
| `client/src/components/Leaf/WhatsApp/Workspace.tsx` | `client/src/routes/index.tsx:23` |
| `client/src/components/Leaf/WhatsApp/composerMentions.ts` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:48` |
| `client/src/components/Leaf/WorkDate.tsx` | `client/src/components/Leaf/WorkOrders/index.tsx:44`; `client/src/components/Leaf/TasksWorkspace.tsx:47` |
| `client/src/components/Leaf/WorkOrders/TaskLinks.tsx` | `client/src/components/Leaf/WorkOrders/index.tsx:43` |
| `client/src/components/Leaf/WorkOrders/catalog.ts` | `client/src/components/Leaf/WorkOrders/index.tsx:25`; `client/src/components/Leaf/WorkOrders/index.tsx:45` |
| `client/src/components/Leaf/WorkOrders/index.tsx` | `client/src/routes/index.tsx:26` |
| `client/src/components/Leaf/WorkPanel.tsx` | `client/src/components/Leaf/index.ts:2` |
| `client/src/components/Leaf/groupSort.ts` | `client/src/components/Leaf/WorkOrders/index.tsx:42`; `client/src/components/Leaf/TasksWorkspace.tsx:48`; `client/src/components/Leaf/GroupSwitch.tsx:29` |
| `client/src/components/Leaf/index.ts` | `client/src/routes/index.tsx:21`; `client/src/components/Chat/ChatView.tsx:25` |
| `client/src/components/Nav/Settings/Connections.tsx` | `client/src/components/Nav/Settings/registry.tsx:54` |
| `client/src/components/Nav/Settings/LeafAccessStatus.tsx` | `client/src/components/Nav/Settings/registry.tsx:53` |
| `client/src/components/UnifiedSidebar/width.ts` | `client/src/components/UnifiedSidebar/UnifiedSidebar.tsx:26` |
| `client/src/data-provider/Leaf/cache.ts` | `client/src/data-provider/Leaf/session.ts:1`; `client/src/data-provider/Leaf/hooks.ts:6`; `client/src/data-provider/Leaf/hooks.ts:7` |
| `client/src/data-provider/Leaf/communityContacts.ts` | `client/src/components/Leaf/Contacts/Community.tsx:3` |
| `client/src/data-provider/Leaf/contactChat.ts` | `client/src/components/Leaf/WhatsApp/Workspace.tsx:24` |
| `client/src/data-provider/Leaf/contactReferences.ts` | `client/src/components/Leaf/Contacts/Detail.tsx:11` |
| `client/src/data-provider/Leaf/contacts.ts` | `client/src/components/Leaf/Contacts/Page.tsx:16`; `client/src/components/Leaf/Contacts/Detail.tsx:10` |
| `client/src/data-provider/Leaf/context.ts` | `client/src/data-provider/Leaf/hooks.ts:9`; `client/src/data-provider/Leaf/native-composer.ts:13`; `client/src/data-provider/Leaf/composer.ts:23` |
| `client/src/data-provider/Leaf/drafts.ts` | `client/src/data-provider/Leaf/index.ts:3` |
| `client/src/data-provider/Leaf/hooks.ts` | `client/src/hooks/AuthContext.tsx:50`; `client/src/data-provider/Leaf/index.ts:2`; `client/src/data-provider/Leaf/provider.tsx:6` |
| `client/src/data-provider/Leaf/index.ts` | `client/src/components/Nav/Settings/LeafAccessStatus.tsx:3`; `client/src/components/Leaf/WorkOrders/index.tsx:35`; `client/src/components/Leaf/TasksWorkspace.tsx:27` |
| `client/src/data-provider/Leaf/lifecycle.ts` | `client/src/data-provider/Leaf/session.ts:2`; `client/src/data-provider/Leaf/cache.ts:2`; `client/src/data-provider/Leaf/hooks.ts:8` |
| `client/src/data-provider/Leaf/native-composer.ts` | `client/src/data-provider/Files/mutations.ts:15`; `client/src/hooks/Files/useFileHandling.ts:36`; `client/src/utils/drafts.ts:8` |
| `client/src/data-provider/Leaf/provider.tsx` | `client/src/data-provider/Leaf/index.ts:6`; `client/src/routes/Layouts/Auth.tsx:5` |
| `client/src/data-provider/Leaf/requestRoom.ts` | `client/src/hooks/SSE/useSSE.ts:27`; `client/src/hooks/SSE/useResumableSSE.ts:81`; `client/src/data-provider/Leaf/index.ts:4` |
| `client/src/data-provider/Leaf/session.ts` | `client/src/hooks/AuthContext.tsx:38`; `client/src/hooks/AuthContext.tsx:51`; `client/src/data-provider/Leaf/hooks.ts:10` |
| `client/src/data-provider/Leaf/startup.ts` | `client/src/hooks/AuthContext.tsx:49` |
| `client/src/data-provider/Leaf/whatsapp.ts` | `client/src/components/Nav/Settings/Connections.tsx:14`; `client/src/components/Leaf/WhatsApp/Settings.tsx:14`; `client/src/data-provider/Leaf/whatsappConnection.ts:13` |
| `client/src/data-provider/Leaf/whatsappGroup.ts` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:27`; `client/src/components/Leaf/WhatsApp/ComposerControls.tsx:5`; `client/src/data-provider/Leaf/whatsappSearch.ts:11` |
| `client/src/data-provider/Leaf/whatsappPreferences.ts` | `client/src/components/Leaf/WhatsApp/Chats.tsx:20`; `client/src/components/Leaf/WhatsApp/ReadPosition.tsx:8` |
| `client/src/data-provider/Leaf/whatsappSearch.ts` | `client/src/components/Leaf/WhatsApp/MessageSearch.tsx:14` |
| `client/src/data-provider/Leaf/whatsappSend.ts` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:33`; `client/src/components/Leaf/WhatsApp/Forward.tsx:16` |
| `client/src/data-provider/Leaf/whatsappSummary.ts` | `client/src/components/Nav/Settings/Connections.tsx:20` |
| `client/src/data-provider/Leaf/whatsappUpload.ts` | `client/src/components/Leaf/WhatsApp/Conversation.tsx:34`; `client/src/data-provider/Leaf/whatsappSend.ts:16` |
| `client/src/data-provider/Leaf/work.ts` | `client/src/data-provider/Leaf/index.ts:5`; `client/src/components/Leaf/WorkOrders/TaskLinks.tsx:4` |
| `client/src/data-provider/Leaf/workorders.ts` | `client/src/components/Leaf/WorkOrders/index.tsx:26` |
| `client/src/data-provider/Notebook/index.ts` | `client/src/data-provider/index.ts:3`; `client/src/components/Leaf/Notebook.tsx:27` |
| `client/src/data-provider/Notebook/queries.ts` | `client/src/data-provider/Notebook/index.ts:1` |
| `client/src/data-provider/Todos/index.ts` | `client/src/data-provider/index.ts:2`; `client/src/components/Leaf/Todos.tsx:6` |
| `client/src/data-provider/Todos/queries.ts` | `client/src/data-provider/Todos/index.ts:1` |
| `client/src/locales/englishOnly.ts` | `client/src/main.jsx:4`; `client/src/components/System/LanguageSync.tsx:10` |
| `client/src/routes/Layouts/Auth.tsx` | `client/src/routes/index.tsx:18` |
| `client/src/utils/date.ts` | `client/src/components/Prompts/display/PromptVersions.tsx:7`; `client/src/components/Projects/ProjectChatList.tsx:21`; `client/src/components/Projects/ProjectsView.tsx:23` |
| `client/src/voice/Option.tsx` | `client/src/voice/Settings.tsx:2`; `client/src/components/Chat/Input/ToolsDropdown.tsx:22` |
| `client/src/voice/Settings.tsx` | `client/src/components/Nav/Settings/registry.tsx:55` |
| `packages/api/src/auth/diagnostics.ts` | `packages/api/src/index.ts:94` |
| `packages/api/src/leaf/contacts/archive.ts` | `packages/api/src/leaf/contacts/directory.ts:8` |
| `packages/api/src/leaf/contacts/community.ts` | `packages/api/src/leaf/contacts/directory.ts:7`; `packages/api/src/leaf/contacts/archive.ts:7` |
| `packages/api/src/leaf/contacts/directory.ts` | `packages/api/src/leaf/contacts/runtime.ts:9` |
| `packages/api/src/leaf/contacts/http.ts` | `packages/api/src/leaf/login/runtime.ts:34` |
| `packages/api/src/leaf/contacts/registry.ts` | `packages/api/src/leaf/contacts/http.ts:11`; `packages/api/src/leaf/contacts/service.ts:4` |
| `packages/api/src/leaf/contacts/runtime.ts` | `packages/api/src/leaf/login/runtime.ts:35` |
| `packages/api/src/leaf/contacts/service.ts` | `packages/api/src/leaf/contacts/http.ts:6`; `packages/api/src/leaf/contacts/http.ts:10` |
| `packages/api/src/leaf/features/permissions.ts` | `packages/api/src/index.ts:98`; `packages/api/src/leaf/login/runtime.ts:36`; `packages/api/src/leaf/login/runtime.ts:37` |
| `packages/api/src/leaf/foundation/client.ts` | `packages/api/src/leaf/foundation/service.ts:2`; `packages/api/src/leaf/index.ts:2`; `packages/api/src/leaf/login/runtime.ts:10` |
| `packages/api/src/leaf/foundation/migration.ts` | `packages/api/src/leaf/foundation/service.ts:17` |
| `packages/api/src/leaf/foundation/permissions.ts` | `packages/api/src/leaf/foundation/service.ts:3`; `packages/api/src/leaf/foundation/service.ts:16`; `packages/api/src/leaf/foundation/client.ts:3` |
| `packages/api/src/leaf/foundation/service.ts` | `packages/api/src/leaf/login/drafts.ts:6`; `packages/api/src/leaf/login/conversations.ts:6`; `packages/api/src/leaf/index.ts:1` |
| `packages/api/src/leaf/foundation/types.ts` | `packages/api/src/leaf/login/drafts.ts:3`; `packages/api/src/leaf/login/drafts.ts:5`; `packages/api/src/leaf/foundation/service.ts:4` |
| `packages/api/src/leaf/index.ts` | `packages/api/src/index.ts:97` |
| `packages/api/src/leaf/login/bridge.ts` | `packages/api/src/leaf/login/index.ts:2`; `packages/api/src/leaf/login/history.ts:4`; `packages/api/src/leaf/login/http.ts:6` |
| `packages/api/src/leaf/login/client.ts` | `packages/api/src/leaf/login/index.ts:1`; `packages/api/src/leaf/login/bridge.ts:12`; `packages/api/src/leaf/login/bridge.ts:13` |
| `packages/api/src/leaf/login/composer.ts` | `packages/api/src/leaf/login/index.ts:6`; `packages/api/src/leaf/login/http.ts:10`; `packages/api/src/leaf/login/runtime.ts:19` |
| `packages/api/src/leaf/login/guards.ts` | `packages/api/src/leaf/index.ts:5`; `packages/api/src/leaf/login/index.ts:5`; `packages/api/src/leaf/login/runtime.ts:17` |
| `packages/api/src/leaf/login/history.ts` | `packages/api/src/leaf/login/index.ts:7`; `packages/api/src/leaf/login/runtime.ts:7`; `packages/api/src/leaf/login/runtime.ts:18` |
| `packages/api/src/leaf/login/http.ts` | `packages/api/src/leaf/login/index.ts:3`; `packages/api/src/leaf/login/history.ts:6`; `packages/api/src/leaf/login/runtime.ts:6` |
| `packages/api/src/leaf/login/index.ts` | `packages/api/src/leaf/index.ts:4` |
| `packages/api/src/leaf/login/models.ts` | `packages/api/src/leaf/login/index.ts:8` |
| `packages/api/src/leaf/login/runtime.ts` | `packages/api/src/leaf/login/index.ts:4`; `packages/api/src/leaf/contacts/runtime.ts:5` |
| `packages/api/src/leaf/mcp/pms.json` | `packages/api/src/leaf/mcp/tools.ts:10` |
| `packages/api/src/leaf/mcp/tools.ts` | `packages/api/src/leaf/workorders/service.ts:19`; `packages/api/src/leaf/workorders/service.ts:22`; `packages/api/src/leaf/login/runtime.ts:30` |
| `packages/api/src/leaf/mcp/wiki.json` | `packages/api/src/leaf/mcp/tools.ts:11` |
| `packages/api/src/leaf/whatsapp/bindings.ts` | `packages/api/src/leaf/contacts/http.ts:7`; `packages/api/src/leaf/whatsapp/contacts.ts:12`; `packages/api/src/leaf/whatsapp/store.ts:20` |
| `packages/api/src/leaf/whatsapp/capture.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:20`; `packages/api/src/leaf/whatsapp/http.ts:9` |
| `packages/api/src/leaf/whatsapp/connection.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:6`; `packages/api/src/leaf/whatsapp/mediaHttp.ts:5`; `packages/api/src/leaf/whatsapp/connectionHttp.ts:6` |
| `packages/api/src/leaf/whatsapp/connectionHttp.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:7` |
| `packages/api/src/leaf/whatsapp/connectionProcess.ts` | `packages/api/src/leaf/whatsapp/connection.ts:12`; `packages/api/src/leaf/whatsapp/connection.ts:14`; `packages/api/src/leaf/whatsapp/connectionRegistry.ts:8` |
| `packages/api/src/leaf/whatsapp/connectionRegistry.ts` | `packages/api/src/leaf/whatsapp/connection.ts:11`; `packages/api/src/leaf/whatsapp/connection.ts:13`; `packages/api/src/leaf/whatsapp/connectionHttp.ts:7` |
| `packages/api/src/leaf/whatsapp/contacts.ts` | `packages/api/src/leaf/contacts/registry.ts:17`; `packages/api/src/leaf/whatsapp/store.ts:35`; `packages/api/src/leaf/whatsapp/groups.ts:11` |
| `packages/api/src/leaf/whatsapp/forward.ts` | `packages/api/src/leaf/whatsapp/send.ts:16`; `packages/api/src/leaf/whatsapp/send.ts:22` |
| `packages/api/src/leaf/whatsapp/groups.ts` | `packages/api/src/leaf/whatsapp/store.ts:19`; `packages/api/src/leaf/whatsapp/http.ts:11`; `packages/api/src/leaf/whatsapp/send.ts:18` |
| `packages/api/src/leaf/whatsapp/http.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:5`; `packages/api/src/leaf/whatsapp/runtime.ts:19`; `packages/api/src/leaf/whatsapp/summaryHttp.ts:5` |
| `packages/api/src/leaf/whatsapp/media.ts` | `packages/api/src/leaf/whatsapp/mediaHttp.ts:8` |
| `packages/api/src/leaf/whatsapp/mediaHttp.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:13` |
| `packages/api/src/leaf/whatsapp/preferences.ts` | `packages/api/src/leaf/whatsapp/store.ts:26`; `packages/api/src/leaf/whatsapp/store.ts:27`; `packages/api/src/leaf/whatsapp/http.ts:13` |
| `packages/api/src/leaf/whatsapp/runtime.ts` | `packages/api/src/leaf/login/runtime.ts:32` |
| `packages/api/src/leaf/whatsapp/send.ts` | `packages/api/src/leaf/whatsapp/uploads.ts:11`; `packages/api/src/leaf/whatsapp/sendHttp.ts:11` |
| `packages/api/src/leaf/whatsapp/sendHttp.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:9`; `packages/api/src/leaf/whatsapp/mediaHttp.ts:6`; `packages/api/src/leaf/whatsapp/uploadHttp.ts:6` |
| `packages/api/src/leaf/whatsapp/sendProvider.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:14`; `packages/api/src/leaf/whatsapp/send.ts:13`; `packages/api/src/leaf/whatsapp/send.ts:19` |
| `packages/api/src/leaf/whatsapp/source.ts` | `packages/api/src/leaf/whatsapp/capture.ts:6` |
| `packages/api/src/leaf/whatsapp/store.ts` | `packages/api/src/leaf/contacts/http.ts:8`; `packages/api/src/leaf/whatsapp/contacts.ts:11`; `packages/api/src/leaf/whatsapp/groups.ts:8` |
| `packages/api/src/leaf/whatsapp/summary.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:17`; `packages/api/src/leaf/whatsapp/summaryWorker.ts:4`; `packages/api/src/leaf/whatsapp/summaryWorker.ts:5` |
| `packages/api/src/leaf/whatsapp/summaryHttp.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:8` |
| `packages/api/src/leaf/whatsapp/summaryModel.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:16`; `packages/api/src/leaf/whatsapp/summary.ts:12`; `packages/api/src/leaf/whatsapp/summaryWorker.ts:2` |
| `packages/api/src/leaf/whatsapp/summaryWorker.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:15` |
| `packages/api/src/leaf/whatsapp/types.ts` | `packages/api/src/leaf/contacts/archive.ts:5`; `packages/api/src/leaf/contacts/http.ts:5`; `packages/api/src/leaf/contacts/registry.ts:16` |
| `packages/api/src/leaf/whatsapp/uploadHttp.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:10` |
| `packages/api/src/leaf/whatsapp/uploadSecurity.ts` | `packages/api/src/leaf/login/runtime.ts:33`; `packages/api/src/leaf/whatsapp/runtime.ts:12`; `packages/api/src/leaf/whatsapp/voice.ts:6` |
| `packages/api/src/leaf/whatsapp/uploads.ts` | `packages/api/src/leaf/whatsapp/runtime.ts:11`; `packages/api/src/leaf/whatsapp/sendProvider.ts:9`; `packages/api/src/leaf/whatsapp/sendProvider.ts:11` |
| `packages/api/src/leaf/whatsapp/voice.ts` | `packages/api/src/leaf/whatsapp/sendProvider.ts:10`; `packages/api/src/leaf/whatsapp/sendProvider.ts:18`; `packages/api/src/leaf/whatsapp/uploads.ts:14` |
| `packages/api/src/leaf/work/assistant-tools.ts` | `packages/api/src/leaf/login/runtime.ts:27`; `packages/api/src/agents/initialize.ts:5`; `packages/api/src/agents/initialize.ts:7` |
| `packages/api/src/leaf/work/client.ts` | `packages/api/src/leaf/work/service.ts:5`; `packages/api/src/leaf/login/runtime.ts:21` |
| `packages/api/src/leaf/work/community-tools.ts` | `packages/api/src/leaf/login/runtime.ts:28`; `packages/api/src/leaf/login/runtime.ts:29`; `packages/api/src/leaf/contacts/runtime.ts:8` |
| `packages/api/src/leaf/work/execution-tools.ts` | `packages/api/src/index.ts:108`; `packages/api/src/agents/initialize.ts:6` |
| `packages/api/src/leaf/work/limits.ts` | `packages/api/src/leaf/work/work-order-mcp-reader.ts:7`; `packages/api/src/leaf/work/store.ts:15`; `packages/api/src/leaf/work/payload.ts:3` |
| `packages/api/src/leaf/work/payload.ts` | `packages/api/src/leaf/work/store.ts:14`; `packages/api/src/leaf/work/client.ts:6` |
| `packages/api/src/leaf/work/response.ts` | `packages/api/src/leaf/login/http.ts:13` |
| `packages/api/src/leaf/work/service.ts` | `packages/api/src/leaf/login/http.ts:11`; `packages/api/src/leaf/login/runtime.ts:22`; `packages/api/src/leaf/login/runtime.ts:23` |
| `packages/api/src/leaf/work/store.ts` | `packages/api/src/leaf/login/http.ts:12`; `packages/api/src/leaf/work/work-order-mcp-reader.ts:5`; `packages/api/src/leaf/work/work-order-reader.ts:2` |
| `packages/api/src/leaf/work/work-order-mcp-reader.ts` | `packages/api/src/leaf/mcp/tools.ts:9`; `packages/api/src/leaf/login/runtime.ts:26` |
| `packages/api/src/leaf/work/work-order-reader.ts` | `packages/api/src/leaf/work/work-order-mcp-reader.ts:6`; `packages/api/src/leaf/work/service.ts:7` |
| `packages/api/src/leaf/workorders/http.ts` | `packages/api/src/leaf/login/http.ts:16` |
| `packages/api/src/leaf/workorders/permissions.ts` | `packages/api/src/leaf/workorders/service.ts:20` |
| `packages/api/src/leaf/workorders/service.ts` | `packages/api/src/leaf/login/http.ts:14`; `packages/api/src/leaf/login/http.ts:15`; `packages/api/src/leaf/workorders/http.ts:4` |
| `packages/api/src/notebook/daily.ts` | `packages/api/src/index.ts:101`; `packages/api/src/index.ts:102`; `packages/api/src/notebook/handlers.ts:21` |
| `packages/api/src/notebook/handlers.ts` | `packages/api/src/index.ts:100`; `packages/api/src/notebook/tools.ts:7` |
| `packages/api/src/notebook/tools.ts` | `packages/api/src/agents/initialize.ts:2` |
| `packages/api/src/todo/handlers.ts` | `packages/api/src/index.ts:99` |
| `packages/data-provider/src/auth-lifetime.ts` | `packages/data-provider/src/index.ts:43`; `packages/data-provider/src/request.ts:7` |
| `packages/data-provider/src/communitycontacts.ts` | `packages/api/src/leaf/contacts/archive.ts:4`; `packages/api/src/leaf/contacts/community.ts:3`; `client/src/data-provider/Leaf/communityContacts.ts:6` |
| `packages/data-provider/src/contacts.ts` | `packages/data-provider/src/index.ts:77`; `packages/api/src/leaf/contacts/registry.ts:5`; `packages/api/src/leaf/contacts/registry.ts:11` |
| `packages/data-provider/src/leaf-composer.ts` | `packages/data-provider/src/index.ts:69`; `packages/api/src/leaf/login/composer.ts:2`; `packages/api/src/leaf/login/composer.ts:11` |
| `packages/data-provider/src/leaf.ts` | `packages/data-provider/src/index.ts:68`; `packages/data-provider/src/data-service.ts:28` |
| `packages/data-provider/src/notebook.ts` | `packages/data-provider/src/index.ts:53`; `packages/data-provider/src/data-service.ts:13`; `packages/data-provider/src/data-service.ts:21` |
| `packages/data-provider/src/todo.ts` | `packages/data-provider/src/index.ts:52`; `packages/data-provider/src/data-service.ts:12` |
| `packages/data-provider/src/whatsapp.ts` | `packages/data-provider/src/index.ts:70`; `packages/data-provider/src/whatsappSend.ts:1`; `packages/api/src/leaf/whatsapp/store.ts:21` |
| `packages/data-provider/src/whatsappConnection.ts` | `packages/data-provider/src/index.ts:73`; `packages/api/src/leaf/whatsapp/connection.ts:6`; `packages/api/src/leaf/whatsapp/connectionRegistry.ts:5` |
| `packages/data-provider/src/whatsappGroup.ts` | `packages/data-provider/src/index.ts:72`; `packages/api/src/leaf/whatsapp/store.ts:12`; `packages/api/src/leaf/whatsapp/groups.ts:3` |
| `packages/data-provider/src/whatsappSearch.ts` | `packages/data-provider/src/index.ts:71`; `packages/api/src/leaf/whatsapp/store.ts:11`; `packages/api/src/leaf/whatsapp/http.ts:6` |
| `packages/data-provider/src/whatsappSend.ts` | `packages/data-provider/src/index.ts:75`; `packages/api/src/leaf/whatsapp/sendProvider.ts:7`; `packages/api/src/leaf/whatsapp/uploads.ts:10` |
| `packages/data-provider/src/whatsappSummary.ts` | `packages/data-provider/src/index.ts:74`; `packages/api/src/leaf/whatsapp/summary.ts:5` |
| `packages/data-provider/src/workorders.ts` | `packages/data-provider/src/index.ts:76`; `packages/data-provider/src/data-service.ts:2`; `packages/api/src/leaf/workorders/service.ts:3` |
| `packages/data-schemas/src/models/notebook.ts` | `packages/data-schemas/src/models/index.ts:43` |
| `packages/data-schemas/src/models/todo.ts` | `packages/data-schemas/src/models/index.ts:42` |
| `packages/data-schemas/src/schema/notebook.ts` | `packages/data-schemas/src/models/notebook.ts:4` |
| `packages/data-schemas/src/schema/todo.ts` | `packages/data-schemas/src/schema/index.ts:40`; `packages/data-schemas/src/models/todo.ts:4` |
| `packages/data-schemas/src/types/notebook.ts` | `packages/data-schemas/src/types/index.ts:50`; `packages/data-schemas/src/models/notebook.ts:2`; `packages/data-schemas/src/schema/notebook.ts:3` |
| `packages/data-schemas/src/types/todo.ts` | `packages/data-schemas/src/types/index.ts:34`; `packages/data-schemas/src/schema/todo.ts:2`; `packages/data-schemas/src/models/todo.ts:2` |

## B. Detached application modules: retain source, do not claim runtime implementation

| Exact path | Disposition / gap |
|---|---|
| `packages/api/src/leaf/contacts/discovery.ts` | Imported by detached profiles source; no tracked runtime entrypoint reaches either module. Retain with profiles. |
| `packages/api/src/leaf/contacts/profiles.ts` | Imports discovery and shared communitycontacts types; profile enrichment/HTTP wiring is not demonstrated. Contacts owner must disposition source-only status. |
| `packages/api/src/leaf/foundation/index.ts` | Public barrel over foundation source/migration; current leaf entry imports concrete modules. Retain source, not a new runtime entrypoint claim. |
| `packages/api/src/todo/wake.ts` | Trigger preparation/dispatch guard exists but no tracked production importer. Do not call ToDo scheduled wake functional. Trigger/schedule owner must accept dormant source or separately authorize wiring. |

All literal project-relative dependencies of these four modules are in existing tracked source or the proposed list; no separate missing new dependency was found.

## C. Extra imports and resource closure

| Exact file | Verified caller | Purpose / coupled owner scope |
|---|---|
| `packages/api/src/auth/diagnostics.ts` | API index:94; AuthController imports/calls observeAuthRefresh | Native refresh metadata; couple controller/service/shared session changes. |
| `client/src/components/Nav/Settings/LeafAccessStatus.tsx` | settings/registry.tsx:53 | LEAF lifecycle/refresh/composer status; uses Leaf lifecycle/provider/hooks. |
| `client/src/components/Nav/Settings/Connections.tsx` | settings/registry.tsx:54 | Owned WA connection, participation and summary settings. qrcode.react is external, not missing project source. |
| `client/src/routes/Layouts/Auth.tsx` | routes/index.tsx:18; its line 5 | AuthContext and LeafLifecycleProvider; required routing wrapper. |
| `client/src/locales/englishOnly.ts` | main.jsx:4; System/LanguageSync.tsx:10 | Startup language policy, coupled to i18n/selector/build deployment policy. |
| `client/src/utils/date.ts` | Leaf/WorkDate.tsx:4; Leaf and generic UI consumers | Locale date formatting; i18next external. Generic callers make this mixed frontend scope. |
| `client/src/components/UnifiedSidebar/width.ts` | UnifiedSidebar.tsx:26 | Shared sidebar behavior, coupled to modified sidebar. |
| `client/src/voice/Option.tsx` | ToolsDropdown.tsx:22; voice/Settings.tsx:2 | Required voice selection UI module. |
| `client/src/voice/Settings.tsx` | settings/registry.tsx:55 | Required voice settings UI and Option dependency. |
| `client/public/assets/leaf-logo.png` | components/Auth/AuthLayout.tsx:68 | Production /assets resource, not an import. post-build.cjs copies public/assets. Propose addition. |
| `client/public/assets/leaf-logo.source.txt` | Public asset provenance sidecar | Propose retaining provenance. Read sidecar; no download or browser/image verification performed. |

## D. Exact tracked production/build source modifications

Whole-working-tree reproduction candidate, not authorization to commit another owner's changes. Preserve complete current file diffs until owners approve the combined snapshot or authorize and verify a reduced release. LEAF-only hunk selection is not proof of equivalence to current working source.

Signals are lexical matches in changed lines, NOT semantic review or authoritative ownership: LEAF, NOTEBOOK_TODO, PERMISSION, AUTH, VOICE_WA, SCHEDULE, AGENT_TOOL, UI_THEME_LANGUAGE, BUILD_RUNTIME. Counts cover all changes; ranges show only the first three hunks in Git old/new coordinates. No values or raw diff bodies are printed.

| Exact tracked path | Added / removed | Total hunks; first ranges | Change signals |
|---|---:|---|---|
| `api/server/controllers/AuthController.js` | 6 / 1 | 4; `-11,0 +12`; `-65,0 +67,3`; `-155,0 +160` | AUTH |
| `api/server/controllers/agents/request.js` | 21 / 1 | 5; `-11,0 +12`; `-32,0 +34`; `-344 +345,0` | LEAF, AGENT_TOOL, BUILD_RUNTIME |
| `api/server/controllers/agents/resume.js` | 13 / 1 | 6; `-5,0 +6`; `-61,0 +63`; `-521 +522,0` | LEAF |
| `api/server/controllers/auth/LogoutController.js` | 9 / 0 | 1; `-51,0 +52,9` | LEAF, AUTH |
| `api/server/experimental.js` | 4 / 1 | 1; `-73 +73,4` | — |
| `api/server/index.js` | 8 / 2 | 4; `-72,0 +73`; `-83 +84,4`; `-255 +259` | LEAF, NOTEBOOK_TODO |
| `api/server/middleware/buildEndpointOption.js` | 14 / 0 | 2; `-6,0 +7`; `-28,0 +30,13` | LEAF |
| `api/server/routes/agents/index.js` | 8 / 1 | 7; `-3,0 +4`; `-108,0 +110,2`; `-124,0 +128` | LEAF |
| `api/server/routes/agents/openai.js` | 7 / 1 | 2; `-19,0 +20`; `-61 +62,6` | LEAF, AGENT_TOOL |
| `api/server/routes/agents/responses.js` | 2 / 1 | 2; `-22,0 +23`; `-84 +85` | LEAF, AGENT_TOOL |
| `api/server/routes/assistants/chatV1.js` | 2 / 0 | 2; `-1,0 +2`; `-26,0 +28` | LEAF |
| `api/server/routes/assistants/chatV2.js` | 2 / 0 | 2; `-1,0 +2`; `-26,0 +28` | LEAF |
| `api/server/routes/auth.js` | 3 / 1 | 2; `-30,0 +31,2`; `-42 +44` | LEAF, AUTH |
| `api/server/routes/config.js` | 1 / 0 | 1; `-72,0 +73` | LEAF |
| `api/server/routes/convos.js` | 8 / 0 | 8; `-27,0 +28`; `-36,0 +38`; `-73,0 +76` | LEAF |
| `api/server/routes/files/index.js` | 39 / 0 | 4; `-8,0 +9`; `-18,0 +20`; `-27,0 +30` | LEAF, AUTH, VOICE_WA |
| `api/server/routes/files/multer.js` | 4 / 1 | 1; `-66 +66,4` | VOICE_WA, BUILD_RUNTIME |
| `api/server/routes/index.js` | 4 / 0 | 2; `-20,0 +21,2`; `-73,0 +76,2` | NOTEBOOK_TODO |
| `api/server/routes/messages.js` | 35 / 2 | 12; `-28,0 +29`; `-31,0 +33`; `-63,0 +66` | LEAF, AUTH |
| `api/server/routes/schedules.js` | 2 / 2 | 2; `-51 +51`; `-65 +65` | — |
| `api/server/services/AuthService.js` | 9 / 2 | 3; `-651,0 +652`; `-654 +655,7`; `-663 +670` | AUTH |
| `api/server/services/Config/loadCustomConfig.js` | 3 / 4 | 2; `-5 +5`; `-166,3 +166,2` | BUILD_RUNTIME |
| `api/server/services/Files/Audio/STTService.js` | 52 / 0 | 4; `-124,0 +125`; `-224,0 +226,34`; `-317,0 +353,11` | VOICE_WA, UI_THEME_LANGUAGE |
| `api/server/services/ToolService.js` | 2 / 0 | 2; `-38,0 +39`; `-1709,0 +1711` | LEAF, AGENT_TOOL |
| `api/strategies/jwtStrategy.js` | 14 / 1 | 2; `-1 +1,5`; `-50,0 +55,9` | LEAF |
| `client/scripts/post-build.cjs` | 5 / 3 | 2; `-1,0 +2,2`; `-5,3 +7,3` | — |
| `client/src/App.jsx` | 25 / 21 | 3; `-1 +1`; `-9 +9,2`; `-22,19 +23,22` | — |
| `client/src/common/types.ts` | 2 / 1 | 2; `-499 +499`; `-506,0 +507` | — |
| `client/src/components/Agents/AgentCard.tsx` | 1 / 1 | 1; `-3 +3` | — |
| `client/src/components/Agents/AgentContact.tsx` | 1 / 1 | 1; `-1 +1` | — |
| `client/src/components/Agents/AgentDetail.tsx` | 1 / 1 | 1; `-19 +19` | — |
| `client/src/components/Agents/AgentDetailContent.tsx` | 1 / 1 | 1; `-13 +13` | — |
| `client/src/components/Agents/AgentGrid.tsx` | 1 / 1 | 1; `-4 +4` | — |
| `client/src/components/Agents/CategoryTabs.tsx` | 1 / 1 | 1; `-3 +3` | — |
| `client/src/components/Agents/Marketplace.tsx` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/components/Agents/VirtualizedAgentGrid.tsx` | 1 / 1 | 1; `-6 +6` | — |
| `client/src/components/Appearance/Selectors.tsx` | 3 / 0 | 3; `-52,0 +53`; `-58,0 +60`; `-134,0 +137` | — |
| `client/src/components/Artifacts/ArtifactCodeEditor.tsx` | 1 / 1 | 1; `-425 +425` | — |
| `client/src/components/Auth/ApiErrorWatcher.tsx` | 16 / 11 | 4; `-1 +1`; `-3 +3`; `-6,8 +6,3` | UI_THEME_LANGUAGE |
| `client/src/components/Auth/AuthLayout.tsx` | 8 / 9 | 5; `-63 +63`; `-66 +66`; `-68,3 +68,3` | LEAF, AUTH, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/Auth/Login.tsx` | 6 / 3 | 4; `-20 +20`; `-104 +104`; `-106 +106,3` | LEAF, AUTH, BUILD_RUNTIME |
| `client/src/components/Auth/LoginForm.tsx` | 22 / 6 | 5; `-15,0 +16`; `-18 +19,7`; `-174 +181,3` | AUTH, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/Chat/ChatView.tsx` | 33 / 32 | 14; `-1 +1`; `-7,0 +8`; `-19 +19,0` | LEAF, BUILD_RUNTIME |
| `client/src/components/Chat/Footer.tsx` | 39 / 32 | 6; `-7,0 +8`; `-22,0 +24`; `-39,8 +41,9` | LEAF, AUTH, UI_THEME_LANGUAGE |
| `client/src/components/Chat/Header.tsx` | 10 / 1 | 4; `-18,0 +19`; `-37,0 +39`; `-69,0 +72,2` | LEAF, AUTH |
| `client/src/components/Chat/Input/BadgeRow.tsx` | 1 / 1 | 1; `-333 +333` | VOICE_WA, AGENT_TOOL |
| `client/src/components/Chat/Input/ToolsDropdown.tsx` | 11 / 5 | 5; `-21,0 +22`; `-27,0 +29`; `-34 +36` | VOICE_WA, AGENT_TOOL |
| `client/src/components/Chat/Messages/Content/MessageContent.tsx` | 5 / 3 | 3; `-44 +44,3`; `-48 +50`; `-53 +55` | — |
| `client/src/components/Chat/Messages/Content/ToolCall.tsx` | 4 / 0 | 2; `-22,0 +23`; `-339,0 +341,3` | LEAF, NOTEBOOK_TODO |
| `client/src/components/Conversations/Conversations.tsx` | 1 / 0 | 1; `-369,0 +370` | — |
| `client/src/components/Conversations/Convo.tsx` | 4 / 9 | 1; `-162,9 +162,4` | — |
| `client/src/components/Input/SetKeyDialog/utils.ts` | 2 / 1 | 2; `-2,0 +3`; `-7 +8` | — |
| `client/src/components/Leaf/WhatsApp/Conversation.tsx` | 588 / 39 | 54; `-2,3 +2,24`; `-5,0 +27`; `-8,0 +31` | LEAF, AUTH, VOICE_WA, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/Leaf/WhatsApp/Media.tsx` | 142 / 8 | 6; `-3 +3`; `-6,0 +7`; `-16,0 +18` | VOICE_WA, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/Leaf/WhatsApp/photoGroups.ts` | 5 / 1 | 2; `-1 +1`; `-22,0 +23,4` | VOICE_WA |
| `client/src/components/Nav/Settings/Dialog.tsx` | 7 / 3 | 3; `-16 +16,5`; `-20 +24`; `-22 +26` | — |
| `client/src/components/Nav/Settings/context.tsx` | 3 / 0 | 3; `-33,0 +34`; `-55,0 +57`; `-72,0 +75` | LEAF |
| `client/src/components/Nav/Settings/controls.tsx` | 11 / 1 | 4; `-7,0 +8`; `-9,0 +11`; `-36,0 +39,2` | LEAF, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/Nav/Settings/registry.tsx` | 29 / 0 | 3; `-52,0 +53,3`; `-56,0 +60,17`; `-153,0 +174,9` | LEAF, VOICE_WA |
| `client/src/components/Nav/Settings/types.ts` | 21 / 1 | 8; `-2 +2`; `-8,0 +9,2`; `-17,0 +20,2` | LEAF, VOICE_WA |
| `client/src/components/Nav/SettingsTabs/Account/BackupCodesItem.tsx` | 3 / 2 | 3; `-28,0 +29`; `-128 +129`; `-159 +160` | — |
| `client/src/components/Nav/SettingsTabs/ApiKeys/utils.ts` | 2 / 1 | 2; `-3,0 +4`; `-35 +36` | — |
| `client/src/components/Nav/SettingsTabs/Balance/AutoRefillSettings.tsx` | 3 / 2 | 3; `-8,0 +9`; `-68 +69`; `-88 +89` | — |
| `client/src/components/Projects/ProjectChatList.tsx` | 2 / 1 | 2; `-20,0 +21`; `-85 +86` | — |
| `client/src/components/Projects/ProjectsView.tsx` | 17 / 7 | 5; `-22,0 +23`; `-61 +62`; `-201,5 +202,6` | UI_THEME_LANGUAGE |
| `client/src/components/Prompts/display/PromptVersions.tsx` | 2 / 1 | 2; `-6,0 +7`; `-145 +146` | — |
| `client/src/components/QueryDevtoolsGate.tsx` | 1 / 2 | 2; `-19 +18,0`; `-21 +20` | AGENT_TOOL |
| `client/src/components/Share/ShareView.tsx` | 7 / 1 | 7; `-32,0 +33`; `-43,0 +45`; `-185,0 +188` | LEAF, UI_THEME_LANGUAGE |
| `client/src/components/SidePanel/Agents/AgentPanel.tsx` | 28 / 7 | 9; `-8,0 +9`; `-21 +22`; `-63 +64` | AGENT_TOOL, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/SidePanel/Agents/AgentSelect.tsx` | 26 / 28 | 5; `-14,0 +15,18`; `-50,9 +67,0`; `-81,2 +90` | AGENT_TOOL, BUILD_RUNTIME |
| `client/src/components/SidePanel/Agents/Version/VersionItem.tsx` | 2 / 1 | 2; `-13,0 +14`; `-63 +64` | — |
| `client/src/components/SidePanel/Files/PanelTable.tsx` | 1 / 1 | 1; `-344 +344` | — |
| `client/src/components/SidePanel/Memories/MemoryCard.tsx` | 2 / 1 | 2; `-3,0 +4`; `-12 +13` | — |
| `client/src/components/SidePanel/Memories/MemoryEditDialog.tsx` | 2 / 1 | 2; `-17,0 +18`; `-29 +30` | — |
| `client/src/components/SidePanel/Schedules/ScheduleDialog.tsx` | 43 / 3 | 10; `-52,0 +53`; `-59,0 +61`; `-76,0 +79` | SCHEDULE, UI_THEME_LANGUAGE |
| `client/src/components/SidePanel/Schedules/cadence.ts` | 7 / 0 | 1; `-45,0 +46,7` | SCHEDULE, UI_THEME_LANGUAGE |
| `client/src/components/Skills/forms/SkillForm.tsx` | 13 / 2 | 1; `-156,2 +156,13` | UI_THEME_LANGUAGE |
| `client/src/components/Skills/layouts/SkillsView.tsx` | 18 / 3 | 4; `-1 +1,2`; `-112,0 +114,2`; `-118,2 +121,4` | UI_THEME_LANGUAGE |
| `client/src/components/System/LanguageSync.tsx` | 32 / 4 | 7; `-3 +3,6`; `-4,0 +10`; `-8,0 +15,8` | LEAF, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/components/UnifiedSidebar/ExpandedPanel.tsx` | 11 / 6 | 3; `-142,0 +143,9`; `-177,5 +186`; `-187 +192` | LEAF, NOTEBOOK_TODO, BUILD_RUNTIME |
| `client/src/components/UnifiedSidebar/UnifiedSidebar.tsx` | 45 / 17 | 17; `-19,0 +20`; `-21,0 +23`; `-24,5 +26` | LEAF, NOTEBOOK_TODO, AUTH, VOICE_WA, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/data-provider/Agents/queries.ts` | 6 / 1 | 3; `-8 +8`; `-29,0 +30`; `-31,0 +33,4` | — |
| `client/src/data-provider/Auth/mutations.ts` | 84 / 31 | 8; `-8,0 +9,8`; `-19,9 +27,30`; `-29 +58` | LEAF, AUTH |
| `client/src/data-provider/Auth/queries.ts` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/data-provider/Endpoints/queries.ts` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/data-provider/Files/mutations.ts` | 2 / 0 | 2; `-14,0 +15`; `-46,0 +48` | LEAF, BUILD_RUNTIME |
| `client/src/data-provider/Files/queries.ts` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/data-provider/Leaf/composer-provider.tsx` | 66 / 6 | 6; `-1 +1,8`; `-11,0 +19`; `-25,0 +34` | LEAF, AUTH, BUILD_RUNTIME |
| `client/src/data-provider/Leaf/composer.ts` | 28 / 4 | 8; `-67,0 +68`; `-256,0 +258,7`; `-309 +317,3` | LEAF, BUILD_RUNTIME |
| `client/src/data-provider/Leaf/whatsappConnection.ts` | 3 / 2 | 3; `-8,0 +9`; `-72 +73`; `-93 +94` | VOICE_WA |
| `client/src/data-provider/Leaf/whatsappMedia.ts` | 69 / 9 | 19; `-6,0 +7,3`; `-32 +35`; `-41,0 +45,2` | LEAF, AUTH |
| `client/src/data-provider/Misc/queries.ts` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/data-provider/Tools/queries.ts` | 1 / 1 | 1; `-4 +4` | — |
| `client/src/data-provider/index.ts` | 2 / 0 | 1; `-1,0 +2,2` | NOTEBOOK_TODO |
| `client/src/data-provider/prompts.ts` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/data-provider/queries.ts` | 1 / 1 | 1; `-32 +32` | — |
| `client/src/hooks/ApiErrorBoundaryContext.tsx` | 14 / 6 | 5; `-2 +2`; `-5,2 +5,2`; `-8 +8,9` | AUTH |
| `client/src/hooks/AuthContext.tsx` | 269 / 59 | 44; `-10,0 +11,2`; `-18,0 +21,2`; `-30 +34` | LEAF, PERMISSION, AUTH, SCHEDULE, AGENT_TOOL, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/hooks/Chat/useSteering.ts` | 4 / 1 | 2; `-27,0 +28`; `-635 +636,3` | LEAF, BUILD_RUNTIME |
| `client/src/hooks/Conversations/useNavigateToConvo.tsx` | 40 / 13 | 12; `-1 +1`; `-4,0 +5`; `-28,0 +30,3` | LEAF, AUTH |
| `client/src/hooks/Conversations/useUpdateTagsInConvo.ts` | 1 / 1 | 1; `-5 +5` | — |
| `client/src/hooks/Files/useFileHandling.ts` | 49 / 2 | 15; `-34,0 +35,8`; `-46,0 +55,2`; `-63,0 +74` | LEAF, AUTH, BUILD_RUNTIME |
| `client/src/hooks/Input/useAskAnswerMode.ts` | 16 / 1 | 4; `-14 +14,6`; `-227,0 +233,8`; `-232,0 +246` | LEAF, BUILD_RUNTIME |
| `client/src/hooks/Input/useAutoSave.ts` | 125 / 28 | 28; `-25,0 +26,5`; `-56,0 +62,6`; `-65,2 +76,2` | LEAF, AUTH, BUILD_RUNTIME |
| `client/src/hooks/Input/useQueryParams.ts` | 13 / 3 | 8; `-49,0 +50`; `-51,0 +53`; `-225 +227,6` | — |
| `client/src/hooks/Input/useSpeechToTextBrowser.ts` | 17 / 12 | 8; `-0,0 +1,2`; `-42 +43,0`; `-92 +93` | VOICE_WA, BUILD_RUNTIME |
| `client/src/hooks/Input/useTextarea.ts` | 22 / 3 | 17; `-36,0 +37,2`; `-44,0 +47`; `-53,0 +57` | LEAF, AUTH, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/hooks/Nav/useUnifiedSidebarLinks.ts` | 115 / 6 | 8; `-3 +3,10`; `-6 +15,6`; `-10,0 +25` | LEAF, NOTEBOOK_TODO, PERMISSION, AUTH, VOICE_WA, BUILD_RUNTIME |
| `client/src/hooks/SSE/useEventHandlers.ts` | 31 / 10 | 5; `-25,0 +26,2`; `-690 +692,5`; `-723 +729,6` | LEAF, BUILD_RUNTIME |
| `client/src/hooks/SSE/useResumableSSE.ts` | 91 / 11 | 15; `-43,0 +44`; `-79,0 +81,8`; `-635 +644` | LEAF, AUTH, BUILD_RUNTIME |
| `client/src/hooks/SSE/useSSE.ts` | 35 / 6 | 15; `-4,0 +5`; `-25,0 +27,8`; `-43 +52,2` | LEAF, AUTH, BUILD_RUNTIME |
| `client/src/locales/i18n.ts` | 9 / 2 | 3; `-7,0 +8,3`; `-331,2 +334,2`; `-333,0 +337,4` | LEAF, UI_THEME_LANGUAGE |
| `client/src/main.jsx` | 13 / 2 | 2; `-3 +3,2`; `-22 +23,11` | LEAF, UI_THEME_LANGUAGE |
| `client/src/routes/ChatRoute.tsx` | 115 / 26 | 19; `-4 +4`; `-26,0 +27`; `-40,0 +42` | LEAF, AUTH, AGENT_TOOL, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/routes/Layouts/Dashboard.tsx` | 2 / 1 | 2; `-2,0 +3`; `-8 +9` | AUTH |
| `client/src/routes/Layouts/Startup.tsx` | 13 / 0 | 3; `-2,0 +3`; `-24,0 +26`; `-73,0 +76,11` | LEAF, UI_THEME_LANGUAGE, BUILD_RUNTIME |
| `client/src/routes/Root.tsx` | 3 / 2 | 3; `-26,0 +27`; `-64 +65`; `-101 +102` | AUTH |
| `client/src/routes/index.tsx` | 101 / 14 | 8; `-1 +1,2`; `-7 +7,0`; `-14 +13,0` | LEAF, NOTEBOOK_TODO, PERMISSION, AUTH, VOICE_WA |
| `client/src/utils/agents.tsx` | 1 / 1 | 1; `-4 +4` | — |
| `client/src/utils/drafts.ts` | 100 / 47 | 24; `-3,17 +3,16`; `-270 +269,6`; `-272,0 +277,6` | LEAF, BUILD_RUNTIME |
| `client/src/utils/getLoginError.ts` | 11 / 1 | 3; `-4 +4`; `-10,0 +11,6`; `-18,0 +25,4` | LEAF, AUTH |
| `client/vite.config.ts` | 24 / 17 | 4; `-21,9 +21,6`; `-33 +30`; `-55,2 +52,2` | AUTH |
| `packages/api/src/admin/roles.ts` | 29 / 1 | 4; `-1 +1,7`; `-18,0 +25,16`; `-263,0 +286,4` | LEAF, PERMISSION |
| `packages/api/src/admin/secrets.ts` | 1 / 0 | 1; `-38,0 +39` | VOICE_WA |
| `packages/api/src/agents/initialize.ts` | 74 / 3 | 5; `-1,0 +2,9`; `-116,2 +125`; `-614,0 +623,26` | LEAF, NOTEBOOK_TODO, PERMISSION, AUTH, AGENT_TOOL |
| `packages/api/src/agents/load.ts` | 4 / 1 | 2; `-3,0 +4`; `-177 +178,3` | AGENT_TOOL |
| `packages/api/src/agents/run.ts` | 1 / 1 | 1; `-268 +268` | — |
| `packages/api/src/auth/exchange.ts` | 1 / 1 | 1; `-7 +7` | — |
| `packages/api/src/index.ts` | 13 / 0 | 2; `-93,0 +94`; `-95,0 +97,12` | LEAF, NOTEBOOK_TODO, PERMISSION, AUTH, AGENT_TOOL |
| `packages/api/src/schedules/cadence.ts` | 17 / 0 | 4; `-17,0 +18,8`; `-33,0 +42,4`; `-54,0 +67,4` | SCHEDULE |
| `packages/api/src/schedules/fire.ts` | 3 / 1 | 1; `-342 +342,3` | SCHEDULE |
| `packages/api/src/schedules/handlers.ts` | 29 / 9 | 11; `-4 +4,2`; `-27 +28,5`; `-116,0 +122` | SCHEDULE |
| `packages/api/src/schedules/service.ts` | 6 / 3 | 3; `-20 +20`; `-493 +493`; `-499 +499,4` | SCHEDULE |
| `packages/api/src/schedules/types.ts` | 14 / 1 | 3; `-7,0 +8`; `-139,0 +141,8`; `-166 +175,5` | SCHEDULE |
| `packages/api/src/types/http.ts` | 1 / 0 | 1; `-9,0 +10` | — |
| `packages/client/src/theme/themes/dark.ts` | 2 / 0 | 1; `-45,0 +46,2` | — |
| `packages/client/src/theme/themes/default.ts` | 2 / 0 | 1; `-45,0 +46,2` | — |
| `packages/client/src/theme/types/index.ts` | 6 / 0 | 3; `-43,0 +44,2`; `-138,0 +141,2`; `-225,0 +230,2` | — |
| `packages/client/src/theme/utils/createTailwindColors.js` | 2 / 0 | 1; `-101,0 +102,2` | — |
| `packages/data-provider/src/actions.ts` | 1 / 1 | 1; `-834 +834` | — |
| `packages/data-provider/src/api-endpoints.ts` | 48 / 0 | 2; `-21,0 +22,3`; `-166,0 +170,45` | LEAF, NOTEBOOK_TODO, AUTH |
| `packages/data-provider/src/config.ts` | 11 / 1 | 5; `-1333,0 +1334,6`; `-1337,0 +1344`; `-1687,0 +1695` | LEAF, VOICE_WA |
| `packages/data-provider/src/data-service.ts` | 187 / 2 | 4; `-1,0 +2,45`; `-31,0 +77,29`; `-207,2 +281,61` | LEAF, NOTEBOOK_TODO |
| `packages/data-provider/src/index.ts` | 13 / 0 | 3; `-42,0 +43`; `-50,0 +52,2`; `-64,0 +68,10` | LEAF, NOTEBOOK_TODO, AUTH, VOICE_WA, BUILD_RUNTIME |
| `packages/data-provider/src/keys.ts` | 22 / 0 | 2; `-1,0 +2,12`; `-103,0 +116,10` | LEAF, NOTEBOOK_TODO |
| `packages/data-provider/src/permissions.ts` | 45 / 0 | 5; `-6,0 +7,8`; `-82,0 +91,8`; `-143,0 +160` | LEAF, NOTEBOOK_TODO, PERMISSION, VOICE_WA |
| `packages/data-provider/src/request.ts` | 117 / 34 | 37; `-2 +2`; `-6,0 +7,6`; `-17 +23` | AUTH, BUILD_RUNTIME |
| `packages/data-provider/src/roles.ts` | 52 / 0 | 2; `-146,0 +147,44`; `-227,0 +272,8` | LEAF, PERMISSION |
| `packages/data-provider/src/types.ts` | 3 / 0 | 2; `-132,0 +133,2`; `-605,0 +608` | LEAF |
| `packages/data-provider/src/types/agents.ts` | 1 / 1 | 1; `-4 +4` | — |
| `packages/data-provider/src/types/assistants.ts` | 4 / 3 | 3; `-2 +2`; `-7 +7`; `-340 +340,2` | AGENT_TOOL |
| `packages/data-provider/src/types/schedules.ts` | 23 / 12 | 2; `-3 +3`; `-25,11 +25,22` | SCHEDULE |
| `packages/data-provider/src/utils.ts` | 2 / 2 | 1; `-57,2 +57,2` | — |
| `packages/data-schemas/src/methods/conversation.ts` | 12 / 1 | 7; `-139,0 +140`; `-146,0 +148`; `-1007,0 +1010` | — |
| `packages/data-schemas/src/methods/session.ts` | 22 / 3 | 4; `-33 +33`; `-227 +227,2`; `-229 +230,4` | AUTH |
| `packages/data-schemas/src/models/index.ts` | 6 / 0 | 4; `-41,0 +42,2`; `-47,0 +50`; `-89,0 +93` | NOTEBOOK_TODO |
| `packages/data-schemas/src/schema/index.ts` | 1 / 0 | 1; `-39,0 +40` | NOTEBOOK_TODO |
| `packages/data-schemas/src/schema/role.ts` | 56 / 0 | 1; `-9,0 +10,56` | LEAF, PERMISSION |
| `packages/data-schemas/src/schema/schedule.ts` | 10 / 1 | 2; `-38 +38`; `-42,0 +43,9` | SCHEDULE |
| `packages/data-schemas/src/types/index.ts` | 2 / 0 | 2; `-33,0 +34`; `-48,0 +50` | NOTEBOOK_TODO |
| `packages/data-schemas/src/types/role.ts` | 2 / 1 | 2; `-2,0 +3`; `-9 +10` | LEAF, PERMISSION |

### Non-JS/TS tracked application/build inputs

| Exact path | Added / removed | Treatment |
|---|---:|---|
| `.env.example` | 12 / 5 | Owner-reviewed template only; never actual env/private secrets. No template values printed. |
| `Dockerfile.multi` | 6 / 1 | Alternate recipe, build/startup-owner retention/retirement decision. Native README uses root Dockerfile. |
| `client/index.html` | 3 / 1 | Current build/application input; full owner review required. |
| `client/src/locales/en/translation.json` | 502 / 8 | Current build/application input; full owner review required. |
| `client/src/style.css` | 4 / 0 | Current build/application input; full owner review required. |
| `client/tsconfig.json` | 4 / 0 | Current build/application input; full owner review required. |
| `package-lock.json` | 196 / 166 | Current build/application input; full owner review required. |
| `package.json` | 2 / 2 | Current build/application input; full owner review required. |
| `packages/api/package.json` | 5 / 0 | Current build/application input; full owner review required. |
| `packages/api/src/schedules/FOLLOWUPS.md` | 4 / 1 | Schedule-owner documentation, not executable; preserve wiring limitations. |
| `packages/api/tsconfig.json` | 1 / 1 | Current build/application input; full owner review required. |

Manifest-specific inspection: packages/api/package.json adds pg, ajv, cookie-parser and related type dependencies; package-lock.json must remain paired. Root package.json's current hunk changes e2e helper URLs, not the native backend entry. API TS target changes to ES2020; client tsconfig adds source/type mappings. client/scripts/post-build.cjs changes output-directory/resource copy behavior and states that service-worker precache is not revalidated.

## E. Mixed-owner integration boundaries

| Boundary | Concrete coupled caller/diff scope | Required disposition |
|---|---|---|
| Backend entry | API index:97–108 exports LEAF/features/Notebook/ToDo. server index:73 imports leaf; :352–353 mounts ToDo/Notebook. auth:31–32 and routes index:21–22 load new source. | Backend owner integrates exports, wrappers and shared models as a set. |
| Chat/history/model authority | agents/request.js and resume.js call allowLeafGeneration/captureConversation/addConversationWorkContext; agents/index.js, convos.js and messages.js load leaf; buildEndpointOption consumes model gate. | Chat/history owners approve full generation/Group/owner/access changes, not just leaf directory. |
| AI tools / background / triggers | initialize.ts imports Notebook/features/work tools; ToolService resolves execution tools. Modified load/run/schedule and generic approval/background/subagent source may be coupled. | Agent/schedule owners approve their full diffs and tests. No generic-tool refactor or correctness certification here. |
| WA owned STT / media | files/index.js:50 calls authorizeWhatsAppTranscription; multer and STTService also changed; connection/settings/media span all layers. | WA owner preserves ownership/opt-in/scope/response behavior; account/session stores remain outside Git. No calls performed. |
| Native auth/session | AuthController observes refresh and forwards exact token; AuthService forwards it to shared session methods; jwtStrategy consumes disabled-LEAF/cleanup guards; AuthContext and provider request lifetime changes. | Auth owner accepts full controller/service/session/client/cache diff. Diagnostics alone is insufficient. No user/role writes. |
| Permissions/admin | provider permissions/roles; role schema/types; API admin/roles; client gates/sidebar/routes; external admin patch. | Main role/admin owner approves contracts/defaults/validation and companion tests. No grant/migration acceptance inferred. |
| Frontend/theme/voice/language | registry adds Connections/LeafAccessStatus/voice Settings; routes adds Auth; main/LanguageSync adds englishOnly; login references logo; sidebar adds width; generic UI consumes date and modified themes/styles. | Frontend/theme/voice owners approve full shared changes, not silently trimmed LEAF-only hunks. |
| Build/startup | Root Dockerfile copies manifests, uses npm ci and npm run frontend/backend. Changed API manifest/lockfile and TS mappings affect clean compilation. | Main startup/build owner maintains one native route and pins artifacts. No build or boot performed. |

## F. Dynamic, generated and external boundaries

### Dynamic loaders

- `api/server/services/start/tools.js:51`: directory-driven require. Config/app.js:15–18 supplies paths.structuredTools; api/config/paths.js:12 resolves api/app/clients/tools/structured. Zero untracked files were found in that directory. Its executable files are tracked and their literal imports were scanned. Admin filtered/included tool configuration was not read.
- `packages/api/src/agents/hitl/hookLoader.ts:72`: imports administrator-configured modules. Loader is tracked; external hook modules cannot be derived from static imports. Config/secret files were not read. Owner must enumerate configured trusted modules or explicitly attest none are release requirements. Current configuration is UNVERIFIED.
- `packages/api/src/agents/testHook.ts:30`: LIBRECHAT_TEST_RUN_HOOK loads an e2e fake-model extension if configured. No current environment inspection; owner must ensure it is unset in production or disposition its module. No hook/harness execution.

### Generated outputs: resolved source boundary, not missing untracked source

- main.jsx:6 uses @librechat/client/style.css. Package exports map to packages/client/dist/style.css; tsdown.config.mjs extracts CSS from tracked component source. That generated file exists locally. Do not commit dist or equate existence with a clean-build result.
- VectorStorePreview.tsx:4, FileSidePanel.tsx:4, FilePreview.tsx:2 use provider dist types. packages/data-provider/dist/types/index.d.ts exists; declared provider build emits declarations using tsconfig.build.json. These were initial simple-resolver misses, not missing new application source.
- No unresolved literal project-relative untracked production source remains unlisted in the examined scopes. Third-party packages, configured modules, resources and semantics have the explicit separate boundaries above.

### Paired official admin source recipe

Separate admin-owner proposed additions:

```text
infrastructure/admin-panel/README.md
infrastructure/admin-panel/riverchat-features.patch
```

README pins ClickHouse/librechat-admin-panel revision `64bc4b6151894b080694f5953f7b31aa99bc2cc4`. Patch header inventory covers exactly:

```text
src/components/access/RolePermissionsPanel.tsx
src/constants/role.ts
src/locales/en/translation.json
src/types/role.ts
src/constants/role.test.ts
src/components/access/RolePermissionsPanel.test.tsx
```

Pinned upstream plus versioned patch/provenance is the proposed official admin reproduction recipe, not proof of the current admin image. Only patch headers were inventoried here; full patch content review/applicability/build remains admin-owner work. Do not publish a .codex-temp checkout as the remedy.

Native Compose has five services: api, web, admin-panel, mongodb, leaf-postgres. All are image-only (no build sections). Compose has zero .codex-temp literal references. It consumes prepared images; root Dockerfile/native README supply the application build recipe, not Compose itself. The wacli.Dockerfile, native preflight and WA relocation source are already tracked at this HEAD. External image/binary digests and admin build provenance remain release-owner requirements.

## G. Catalog private-literal inspection: codes and counts only

Parsed the two imported JSON catalogs and traversed every value in memory. No catalog strings, IDs, payloads, credentials or addresses are printed. Rules cover credential-named scalar values, common tokens, private-key headers, JWTs, URL userinfo, private/loopback IPv4/localhost, Windows/user-home paths, email literals and high-entropy standalone strings. Unknown secret formats/proprietary wording/all PII are not certified absent by this bounded rule scan.

| Catalog | Parse | STRING_COUNT | CREDENTIAL_VALUE | TOKEN_PATTERN | PRIVATE_KEY | JWT | URL_USERINFO | PRIVATE_NETWORK_LITERAL | WINDOWS_OR_PROFILE_PATH | EMAIL_LITERAL | HIGH_ENTROPY_CANDIDATE | CREDENTIAL_SCHEMA_KEYS |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `packages/api/src/leaf/mcp/pms.json` | VALID_JSON | 256 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `packages/api/src/leaf/mcp/wiki.json` | VALID_JSON | 261 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Catalog disposition: imported schemas/tool catalogs are production inputs, included in A. Zero rule hits; no token disclosure needed. This does not extend to private runtime files or unrestricted security review.

## H. Explicit exclusions and test-source boundary

- Never commit actual env/private secret mounts, account/session/DPAPI credentials, WA SQLite/messages/media/uploads, PG/Mongo data/dumps/volumes, logs, node_modules/dist/coverage, or any .codex-temp (including nested schema/provider outputs). No private-file contents read.
- Test/fixture source, not production authority: foundation/fixtures.ts, Leaf/whatsappUpload.fixture.tsx, specs/tests/Jest configs and test-utils/leaf-history-local.js. Preserve these with owners' test commits. Source-only tsc configs that include tests also need companion test dependencies; this production graph is not test-harness closure.
- The untracked root pnpm lock/workspace files were not part of the native Dockerfile npm recipe; the root package pins npm and no runtime/build entry point uses pnpm. They were archived outside this repository on 2026-10-16 after SHA-256 verification. Two stopped login-foundation frontend error logs were moved outside the repository to `D:/LIN_RD/_records/LibreChat/dirty-cleanup-20261016/login-foundation-logs/` after verifying their hashes: `frontend.stderr.log` (947,682,792 bytes; SHA-256 `1E69D90DFAD76FD87600BCCFE892B9F2EE2614BBE11F19112A3B3855C0E950AB`) and `frontend-v5.stderr.log` (608,568,545 bytes; SHA-256 `73F28084F304F2B5E5C19C2B46F1C12E9E0DDFB64C7E1977A7126E76D927513F`). Only those exact ignored log files were moved; launch scripts, manifests, configuration and secrets remain in place. Historical records may still mention their old paths. The two nested `notebook-organization` package-output directories contained only 20 generated JS/CJS/MJS and source-map files (11,062,125 bytes); they were moved to `D:/LIN_RD/_records/LibreChat/dirty-cleanup-20261016/nested-package-builds/notebook-organization/` after every file's SHA-256 was verified. Their source modules remain in place. The unused Jest transform cache (2,627 files, 51,354,688 bytes) was archived at `D:/LIN_RD/_records/LibreChat/dirty-cleanup-20261016/jest-cache/jest`, with all file hashes verified; no active test process was found. The transitional admin restore/unify scripts and legacy unified Compose override were inspected and physically deleted on 2026-10-09; formal startup does not use them. The infrastructure/code-interpreter checkout still requires separate ownership/dependency review.
- `leaf-notebook-candidate-v3-20261007` was a 530-file, 5,922,677-byte duplicate of v4: every relative file had the same SHA-256 as v4 before moving and again after the same-volume move. No registered Git worktree or active process command line referenced v3. It is recoverably archived at `D:/LIN_RD/_records/LibreChat/dirty-cleanup-20261016/duplicate-candidates/leaf-notebook-candidate-v3-20261007/`; v4 remains in the repository. `fsutil hardlink list` on the archived `packages/api/package.json` confirmed the archive path still shares its NTFS hard link with `D:/LIN_RD/.tmp.driveupload/7902277`. This proves content equality and preserved bytes, not that no share-delete-compatible Windows handle existed.
- The empty `.codex-temp/jest-voice-reconnect` directory was moved, with no file content, to `D:/LIN_RD/_records/LibreChat/dirty-cleanup-20261016/empty-directories/jest-voice-reconnect/`.
- Follow-up on 2026-10-16: 35 exact nested generated-output directories (3,360 files; 512,440,231 bytes) were moved, not deleted, to `D:/LIN_RD/_records/LibreChat/dirty-cleanup-20261016/generated-bundles/`, preserving each original relative path. A read-only audit found no tracked-code path references or active process/container mounts for these bundles. Every file's SHA-256 and relative path/size manifest was compared before and after the same-volume move; all matched. The potentially registered Admin feature-permissions candidate was intentionally excluded. Archived paths:

```text
.codex-temp/leaf-all-mcp-candidate-20261006/packages/api/dist
.codex-temp/leaf-community-context-candidate-20261006/packages/api/dist
.codex-temp/leaf-contacts-backend-20261008/frontend-dist
.codex-temp/leaf-contacts-runtime-20261007/frontend-dist
.codex-temp/leaf-mcp-execution-candidate-20261006/packages/api/dist
.codex-temp/leaf-mcp-skills-candidate-20261005/packages/api/dist
.codex-temp/leaf-native-groups-candidate-20261007/packages/api/dist
.codex-temp/leaf-notebook-candidate-20261007/packages/api/dist
.codex-temp/leaf-notebook-candidate-v2-20261007/packages/api/dist
.codex-temp/leaf-notebook-candidate-v4-20261007/packages/api/dist
.codex-temp/leaf-notebook-organization-20261007/frontend-dist
.codex-temp/leaf-official-pms-candidate-20261006-v1/packages/api/dist
.codex-temp/leaf-official-pms-candidate-20261006-v2/packages/api/dist
.codex-temp/leaf-official-pms-candidate-20261006-v3/packages/api/dist
.codex-temp/leaf-paired-build-provider-20261008-a/api-dist
.codex-temp/leaf-paired-build-provider-20261008-a/client-dist
.codex-temp/leaf-paired-build-provider-20261008-a/dist
.codex-temp/leaf-paired-build-provider-20261008-a/frontend-dist
.codex-temp/leaf-paired-build-provider-20261008-a/schemas-dist
.codex-temp/leaf-provider-verify-20261008/dist
.codex-temp/leaf-quality-runtime-v4-20261007/frontend-dist
.codex-temp/leaf-record-limits-candidate-20261006/packages/api/dist
.codex-temp/leaf-subtask-workorder-frontend-v11-20261008/frontend-dist
.codex-temp/leaf-todo-candidate-20261007/packages/api/dist
.codex-temp/leaf-todo-recurring-20261007/frontend-dist
.codex-temp/leaf-work-demo-candidate-20260930-v4/packages/api/dist
.codex-temp/leaf-work-demo-candidate-20261001-v5/packages/api/dist
.codex-temp/leaf-work-demo-candidate-20261005-v6/packages/api/dist
.codex-temp/leaf-work-demo-candidate-20261005-v7/packages/api/dist
.codex-temp/leaf-work-demo-candidate-20261005-v8/packages/api/dist
.codex-temp/leaf-work-order-runtime-v2-20261007/frontend-dist
.codex-temp/leaf-work-order-workspace-20261007/frontend-dist
.codex-temp/leaf-work-sync-candidate-20261006/packages/api/dist
.codex-temp/leaf-workdates-frontend-v13-20261008/frontend-dist
.codex-temp/leaf-workorder-tasklinks-frontend-v12-20261008/frontend-dist
```
- Follow-up on 2026-10-16: the tracked source barrels `packages/data-provider/src/index.ts` and `packages/data-schemas/src/schema/index.ts` gained the `communitycontacts` and `notebookSchema` public exports. Normal `build:data-provider` and `build:data-schemas` both passed; generated declarations were confirmed to expose `CommunityContactsSnapshot` and `notebookSchema`; the offline notebook-schema Jest spec passed 4/4 using the package's guarded `config/junit.cjs` processor. `git diff --check` passed. An API consumer build and full owner integration are not yet complete; these edits are not released or committed.
- Further follow-up on 2026-10-16: guarded, explicit-path client Jest runs from `client/` passed the 14-suite auth/session batch (159 tests), the 32-suite WhatsApp batch (618 tests), the 27-suite voice batch (260 tests), and the 4-suite chat selection/reply batch (45 tests). The auth lifecycle test was tightened to await the open refresh and check immediately before the 12-hour boundary, then at the boundary; its suite passes 14/14. The voice spec now asserts the rendered `aria-pressed`/`aria-checked` state instead of an absent `title="Listening"`, and no longer expects removed `Off` text. An initial voice run exposed those 18 stale assertions plus one stale text assertion; the corrected Provider suite passed 36/36 before the complete voice rerun. Both adjusted test files passed ESLint from the repository root. All are offline candidate-source tests; they do not prove live voice service connectivity or authorize deployment.
- Work-order identity follow-up on 2026-10-16: reviewed the updated candidate tool and runtime. The tool instruction now says never to ask the user for their own LEAF ID/name, to fail clearly when the authenticated session cannot be verified, and that a coworker name is only a search condition. `userId` tool input is rejected; the runtime derives `is_current_user` from the authenticated request's LEAF session. The exact assistant-tools, SQL-worker and login/runtime suites passed 27 tests with 1 skip. The skipped runtime DB integration means no end-to-end authenticated-Alice HTTP assertion is established; the source owner was asked to add that when the task-owned test DB is available. No production deployment was made.
- Follow-up on 2026-10-16: the user confirmed the assistant must never ask a user to supply their own identity; only the authenticated SSO/session identity may resolve "me". If that identity cannot be verified, the assistant must say so and must not accept a user-provided ID/name, guessed value, or cached identity. A coworker name remains a separate search filter. This confirms the existing candidate rule; it does not close the missing end-to-end SSO-to-tool test or establish production deployment.
- Identity-name follow-up on 2026-10-16: current auth context evidence confirms `leafUserId`, but does not yet establish a verified SSO display-name field reaching the assistant. The owner was asked to bind both ID and name exclusively to the current authenticated session; where SSO does not provide a verified name, the assistant must state that it cannot confirm it, never request it from the user or substitute an assignee/contact name. This remains an acceptance item, not a completed identity-name feature.
- Session-token regression closure on 2026-10-16: the independent `packages/data-schemas/src/methods/session.spec.ts` exercises refresh-token concurrency, preservation of existing token claims, and fail-closed behavior for absent/arbitrary/different-session/expired/deleted/revoked tokens. Guarded Jest run passed 8/8; ESLint passed. The spec is paired with the tracked session method and is committed separately from the LEAF API candidate work.
- Auth diagnostics closure on 2026-10-16: tracked `api/server/controllers/AuthController.js` calls `observeAuthRefresh`, and tracked `packages/api/src/index.ts` exports it; the missing untracked implementation and spec form a two-file runtime closure. Its guarded Jest test passed 1/1, ESLint passed, and isolated strict TypeScript no-emit checking passed. This does not substitute for a full API build, release verification or deployment.
- Schedule attachment-hold test closure on 2026-10-16: the untracked `packages/api/src/schedules/attachment-hold.spec.ts` covers the tracked `scheduleFileHold` contract for weekly defaults, monthly missing-date gaps, and the existing maximum lifetime. Guarded Jest passed 2/2 and ESLint passed. This adds regression coverage only; it makes no production behavior change.
- Guarded JUnit processor closure on 2026-10-16: `config/junit.cjs` is referenced by tracked package Jest configurations and was exercised by the guarded test runs recorded above. A direct non-writing smoke check confirmed it rejects Windows-reserved `NUL`, `COM1`, `LPT9` paths (including extensions) and accepts a regular `junit.xml` path (5 assertions). No test report was directed to a reserved path.
- `.codex-temp` inventory follow-up on 2026-10-16: a read-only audit enumerated 190 immediate child directories and hashed 14,087 eligible source/test files (152,902,894 bytes); no whole child directory was proven identical. Preserve tracked launch scripts, unregistered nested Git metadata, mixed/opaque trees and reparse points. Nine children contain only visible generated output (113,004,963 bytes total), but no build provenance was found and no directory was approved for archival. No Node command line referenced `.codex-temp`, but local Windows handle inspection is unavailable (`openfiles` requires a global system flag and returned access denied); that is insufficient evidence that outputs are not in use. The global flag was not changed. A separate generated-output-only WhatsApp v1 directory is referenced by tracked OpenSpec tasks and remains in place. No `.codex-temp` content was moved or deleted in this audit.
- Backlog count correction and current snapshot on 2026-10-16: Git quotes two Unicode-named audio/fixture paths, so the earlier PowerShell prefix grouping misclassified them as top-level `other`; both actually reside under `.codex-temp/leaf-whatsapp-live-acceptance-20261008` and their contents were not read. After commits `2be3b2703` and `0d8aab643`, the corrected snapshot was 23,621 untracked paths: 22,866 under `.codex-temp`, 755 outside it (225 API, 242 client, 198 OpenSpec, 42 docs, 18 scripts, 8 config, 8 infrastructure, 12 deliverables/skill/design-QA files, and 2 retained historical voice tarballs). After commits `ac03f90ea` and `ac4ca88d5`, the current snapshot is 23,618 paths: 22,866 under `.codex-temp` and 752 outside (222 API, 242 client, and 288 OpenSpec/docs/scripts/config/infrastructure/deliverables/skills/vendor/QA items). These are point-in-time inventory counts, not a deletion or submission recommendation; all feature groups remain subject to the closure and ownership reviews recorded above.
- Package-closure follow-up on 2026-10-16: the `packages/data-provider` source/export closure (21 files, 2,263 insertions) was committed as `a0cb51635` (`Add LEAF data provider contracts`); targeted Jest passed 77 tests with 4 skipped across the provider source and auth-lifetime suites, and `npm run build` passed. The dependent `packages/data-schemas` Notebook/To-Do closure (9 files, 411 insertions; excluding the independent `methods/session.spec.ts`) was committed as `dc91083c8` (`Add notebook and todo data schemas`); targeted Jest passed 22/22 and `npm run build` passed. Both package builds are source-only validation; client/API integration, full release acceptance and production deployment remain outstanding. After these commits, the repository had 760 untracked non-`.codex-temp` paths (snapshot count), including 225 under `api/` and `packages/api/`, 239 under `client/`, and 1 remaining under `packages/data-schemas/`; do not treat these as safe to delete or submit wholesale.
- Voice package-closure follow-up on 2026-10-16: the active client manifest and lockfile already reference `vendor/voice/leaf-voice-text-bridge-0.1.9.tgz`; its source package also declares 0.1.9, but the package README heading was stale at 0.1.8. Updated the source README, compiled the bridge with its TypeScript project, and packed the current package. Replaced only the repository's 0.1.9 tarball directory entry after making and hash-verifying a separate backup; the original tarball's `.tmp.driveupload` hardlink remained byte-identical. New tarball SHA-256: `AD9B04ED95A4FA4F970611E510348456ABFE9750390B87CBAEA6952636E1CBCD`; old archive and upload backing were preserved. The tarball now contains the 0.1.9 README. This validates package build/packing only, not live voice connectivity, full client acceptance, or production deployment.
- Existing modified conventional tests in the same diff follow. Pair with owner integration; not run, not claimed passed, not automatically approved. New owner specs likewise need a portable test-source integration plan; this audit does not authorize retaining temporary configs as production dependencies.

```text
api/server/controllers/AuthController.spec.js
api/server/controllers/agents/__tests__/resume.spec.js
api/server/middleware/buildEndpointOption.spec.js
api/server/routes/__tests__/convos-duplicate-ratelimit.spec.js
api/server/routes/__tests__/convos-import.spec.js
api/server/routes/__tests__/convos.spec.js
api/server/routes/__tests__/messages-content-edit.spec.js
api/server/routes/__tests__/messages-delete.spec.js
api/server/routes/__tests__/messages-feedback.spec.js
api/server/routes/__tests__/messages-get-real-validation.spec.js
api/server/routes/__tests__/messages-get.spec.js
api/server/routes/__tests__/messages-subagent-thread.spec.js
api/server/routes/files/index.limiters.test.js
api/server/routes/files/index.tenant.test.js
api/server/routes/files/multer.spec.js
api/server/services/AuthService.spec.js
api/server/services/Config/loadCustomConfig.spec.js
api/server/services/Files/Audio/STTService.spec.js
api/strategies/jwtStrategy.spec.js
client/src/components/Agents/tests/AgentCard.spec.tsx
client/src/components/Agents/tests/AgentDetail.spec.tsx
client/src/components/Agents/tests/AgentGrid.integration.spec.tsx
client/src/components/Agents/tests/CategoryTabs.spec.tsx
client/src/components/Agents/tests/VirtualizedAgentGrid.test.tsx
client/src/components/Appearance/LangSelector.spec.tsx
client/src/components/Auth/__tests__/Login.spec.tsx
client/src/components/Auth/__tests__/LoginForm.spec.tsx
client/src/components/Chat/__tests__/ChatView.spec.tsx
client/src/components/Chat/__tests__/ChatView.subagent.spec.tsx
client/src/components/Chat/__tests__/Footer.spec.tsx
client/src/components/Conversations/__tests__/Conversations.test.tsx
client/src/components/Conversations/__tests__/Convo.touch.spec.tsx
client/src/components/Leaf/WhatsApp/Media.auto.spec.tsx
client/src/components/Leaf/WhatsApp/Media.spec.tsx
client/src/components/Leaf/WhatsApp/components.spec.tsx
client/src/components/Leaf/WhatsApp/photoGroups.spec.ts
client/src/components/Nav/Settings/__tests__/Sidebar.spec.tsx
client/src/components/Nav/Settings/__tests__/registry.spec.ts
client/src/components/SidePanel/Agents/__tests__/AgentPanel.helpers.spec.ts
client/src/components/SidePanel/Files/__tests__/PanelTable.spec.tsx
client/src/components/SidePanel/Schedules/__tests__/ScheduleDialog.spec.tsx
client/src/components/Skills/layouts/__tests__/SkillsView.spec.tsx
client/src/components/__tests__/QueryDevtoolsGate.spec.tsx
client/src/data-provider/Agents/__tests__/queries.test.ts
client/src/data-provider/Leaf/composer-provider.spec.tsx
client/src/data-provider/Leaf/composer.spec.ts
client/src/hooks/Agents/__tests__/useMCPToolOptions.spec.ts
client/src/hooks/Files/__tests__/useFileHandling.test.ts
client/src/hooks/Input/useAutoSave.spec.ts
client/src/hooks/Input/useQueryParams.spec.ts
client/src/hooks/Input/useTextarea.spec.tsx
client/src/hooks/SSE/__tests__/useResumableSSE.spec.ts
client/src/hooks/__tests__/AuthContext.spec.tsx
client/src/locales/Translation.spec.ts
client/src/routes/__tests__/StartupLayout.spec.tsx
client/src/routes/__tests__/skillsRoutes.spec.tsx
client/src/utils/__tests__/agents.spec.tsx
packages/api/src/admin/roles.spec.ts
packages/api/src/admin/secrets.integration.spec.ts
packages/api/src/admin/secrets.spec.ts
packages/api/src/agents/__tests__/initialize.test.ts
packages/api/src/agents/load.spec.ts
packages/api/src/schedules/cadence.spec.ts
packages/api/src/schedules/fire.spec.ts
packages/api/src/schedules/handlers.spec.ts
packages/client/src/theme/utils/createTailwindColors.spec.js
packages/data-provider/specs/api-endpoints.spec.ts
packages/data-provider/specs/config-schemas.spec.ts
packages/data-provider/src/roles.spec.ts
packages/data-schemas/src/methods/conversation.spec.ts
packages/data-schemas/src/methods/role.methods.spec.ts
packages/data-schemas/src/methods/schedule.methods.spec.ts
```

## I. Commit proposal and concrete remaining gates

1. Backend/shared: A's API/shared/wrapper files with complete corresponding D diffs. Retain B only with accurate dormant/source-only status and owner approval. Couple permission/auth/history/tool/WA contracts and companion tests.
2. Frontend: A's client files plus logo/provenance and complete corresponding D/non-code changes. Include settings/auth/language/date/voice/sidebar extras; their dependency edges are verified.
3. Admin: pinned upstream patch/provenance in an explicit separate owner-approved integration commit, paired to backend/provider/schema/frontend contracts.
4. Build/startup: main owns the single native route, lockfile/manifests, alternate Dockerfile/tooling disposition, external artifacts and configured hook inventory. No duplicate startup or temporary production dependency added here.
5. Recheck HEAD and both fingerprints after concurrent owners finish. This document does not freeze a shared dirty checkout and does not authorize staging.

Remaining gates are concrete: full mixed-owner diff approval; dormant contact profiles and ToDo wake disposition; external configured hook inventory; full admin patch applicability/content review and image provenance; lockfile/native artifact readiness; a clean authorized install/build/typecheck/test of the integrated official recipe. No missing literal untracked production source remains unlisted in scope. Repeated filename discovery is complete; owner integration and reproducible-release verification are not.

Rollback: documentation-only change in this task. Any later source-release rollback must preserve retained PG/Mongo/WA data and mounts. No migrations were run or certified.
