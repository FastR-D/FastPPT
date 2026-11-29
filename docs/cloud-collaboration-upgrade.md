# Cloud collaboration upgrade

FastPPT now resolves personal, explicit-project, team-inherited, and site-admin access through one capability model. PostgreSQL is the canonical project file store; renderer directories are disposable caches. No third-party Go dependencies were added.

## Verification

| Check | Result |
| --- | --- |
| `go test ./...` | Pass without `TEST_DATABASE_URL` |
| `TEST_DATABASE_URL=… go test ./...` | Pass against an isolated PostgreSQL 17 database |
| `pnpm run build:server` | Pass |
| `pnpm --filter @fastppt/web typecheck` | Pass |
| `pnpm --filter @fastppt/web lint` | Pass; zero warnings |
| `pnpm --filter @fastppt/web test` | Pass; 13 files, 64 tests |
| `pnpm --filter @fastppt/web build` | Pass; no build warnings |
| `git diff --check` | Pass |

Browser smoke checks use the production build with mocked API responses. They cover project creation, team management, shared slides and guest feedback, collaboration members, a non-editable CodeMirror editor for viewers, and dark-theme contrast. Live FastCAS and Harness deployments were not exercised. PostgreSQL integration tests exercise actual HTTP handlers, schema idempotency, permission denial, token lifecycle, cloud persistence/hydration, binary assets, checkpoint restoration and backup, project cleanup, and simultaneous writes from separate App instances.

## Changed files

| File | Change |
| --- | --- |
| `apps/web/src/api/useGatewayClient.ts` | Central request guards, readable cloud errors, and read-only slide identity reads. |
| `apps/web/src/components/editor/MarkdownEditor.vue` | Live CodeMirror read-only mode and disabled save/format shortcuts. |
| `apps/web/src/components/workspace/AgentWorkspace.vue` | Read-only editor wiring and disabled AI controls. |
| `apps/web/src/components/workspace/AnimationTimelinePanel.vue` | Read-only animation controls. |
| `apps/web/src/components/workspace/CollaborationPanel.vue` | Discussion, guest feedback, members/requests/invitations, and checkpoint history tabs. |
| `apps/web/src/components/workspace/CreationWizardPanel.vue` | Project-scoped resumable wizard reference. |
| `apps/web/src/components/workspace/DiagramEditorPanel.vue` | Read-only diagram controls. |
| `apps/web/src/components/workspace/InviteDialog.vue` | Role/email/message invitations with copyable acceptance links. |
| `apps/web/src/components/workspace/PreviewPanel.vue` | Cloud-native preview wording. |
| `apps/web/src/components/workspace/ShareDialog.vue` | Expiring read/comment links, copying, and revocation. |
| `apps/web/src/components/workspace/SpeakerNotesPanel.vue` | Permission-aware notes editing with read-only navigation. |
| `apps/web/src/components/workspace/WorkspaceCommandPalette.vue` | Hide unavailable cloud theme import and editing commands for readers. |
| `apps/web/src/components/workspace/WorkspaceHeader.vue` | Cloud status, team/role badges, collaborators, account menu, and quick actions. |
| `apps/web/src/components/workspace/WorkspaceSidebar.vue` | Permission-aware AI session controls. |
| `apps/web/src/product/AccessRequestView.vue` | Authenticated access requests with FastCAS return paths. |
| `apps/web/src/product/Portal.vue` | Scoped project navigation, team creation destinations, invitation acceptance, and project actions. |
| `apps/web/src/product/ProjectActionModal.vue` | Role-aware rename, transfer, invite, share, archive/restore, and deletion. |
| `apps/web/src/product/SharedDeckView.vue` | Unauthenticated parsed-slide/file viewing and guest feedback. |
| `apps/web/src/product/TeamsPanel.vue` | Team creation, member administration, invitations, rename, and deletion dialogs. |
| `apps/web/src/product/api.ts` | Typed project/collaboration contracts and request helpers. |
| `apps/web/src/product/collaboration.css` | Responsive collaboration surfaces using FastUI theme variables. |
| `apps/web/src/product/permissions.ts` | Shared live access state and client mutation authorization. |
| `apps/web/src/product/portal.css` | Project filter counts and table layout. |
| `apps/web/src/router.ts` | Public share/access routes and workspace access redirects. |
| `apps/web/src/stores/collaboration.ts` | Collaboration loading, presence heartbeats, event subscriptions, and mutations. |
| `apps/web/src/stores/files.ts` | Read-only save/edit guards and whole-workspace restore resynchronization. |
| `apps/web/src/stores/preview.ts` | Cloud-native connectivity messages. |
| `apps/web/src/stores/sessions.ts` | Permission-aware session resume and cloud service messages. |
| `apps/web/src/stores/workspace.ts` | Cloud-native connectivity messages. |
| `apps/web/src/views/WorkspaceView.vue` | Collaboration mode, presence context, lifecycle, and permission-aware actions. |
| `apps/web/src/workspace/navigation.ts` | Collaboration activity and commands. |
| `apps/web/tests/api/permissions.test.ts` | Viewer/commenter mutation denial and live role revocation regression tests. |
| `internal/product/cloudfiles.go` | Canonical PostgreSQL files, legacy migration, hydration, checksums, and optimistic writes. |
| `internal/product/collaboration.go` | Presence, discussions, external feedback, access requests, shares, and checkpoints. |
| `internal/product/collaboration_test.go` | PostgreSQL lifecycle, invitations, shares, restore, hydration, and concurrent-write tests. |
| `internal/product/control.go` | Cloud-backed file writes and image uploads; permission-aware workspace metadata. |
| `internal/product/events.go` | Merged monotonic event sequences and periodic access revalidation. |
| `internal/product/projects.go` | Scoped project listing, creation, updates, transfers, archive handling, and deletion. |
| `internal/product/rbac.go` | Role precedence, capabilities, enriched project metadata, and gateway authorization. |
| `internal/product/rbac_test.go` | Database-independent role, permission, presence, and materialization tests. |
| `internal/product/render.go` | Hydration before rendering and persistence of renderer-originated mutations. |
| `internal/product/schema.sql` | Idempotent collaboration tables, indexes, and cloud initialization marker. |
| `internal/product/server.go` | Public/authenticated route dispatch and consistent project authorization. |
| `internal/product/teams.go` | Teams, membership administration, invitation issuance, rotation, acceptance, and revocation. |
| `internal/product/turns.go` | Cloud-aware Harness writeback and conflict detection; separate cloud/Harness snapshot bounds. |
| `docs/cloud-collaboration-upgrade.md` | Changed-file inventory and verification record. |

## Runtime behavior

- Schema additions apply through the existing server startup migration. Legacy disk files migrate on first hydration; the initialization marker prevents empty restored projects from resurrecting stale cache files.
- File and checkpoint operations lock the project row in PostgreSQL. File writes compare revisions; Harness results are checked against current cloud content. Restores create a `pre_restore` checkpoint before replacing the complete file set.
- Invitations and shares store token hashes. Invitation regeneration invalidates the previous token. Guest feedback is restricted to its own share, and expiry, revocation, archive state, and bound invitation email are checked server-side.
- Presence intentionally remains process-local with a 35-second TTL, as specified. Persistent collaboration events use `product_events`; the WebSocket combines them with renderer events using a single connection sequence.
- UI preferences remain browser preferences; project data, resources, and history use cloud persistence. The local wizard reference is scoped to the project.
