# SocialClubs MCP — Unified Agent Interface

Status: implemented initial TypeScript MCP endpoint and first member/creator tool surface. See docs/MCP_DEPLOYMENT.md for environment and OAuth prerequisites.

## Product decision

SocialClubs exposes **one MCP server and one remote endpoint**. Creator and Member are authorization contexts within the same server, not separate integrations. A person may be a creator in one club and a member in several others.

The server must derive the caller from a verified access token. It must never accept a caller-supplied user ID as identity. Every tool resolves the target club/resource and checks the caller's current role or membership at execution time. Tool discovery may be filtered by role, but tool execution always re-checks authorization.

## Current repository findings

- A unified MCP endpoint now lives at app/api/mcp/route.ts and uses the official TypeScript MCP SDK v2. The OAuth authorization server remains Supabase Auth and must be enabled/configured separately.
- `docs/INTEGRATIONS.md` describes an MCP-shaped provider abstraction and Composio Tool Router as a possible transport for **creator-connected external apps**. That is not a SocialClubs MCP server.
- Existing service-level authorization exists in `lib/authz.ts` (`requireClubRole`, `requirePostAccess`). Event services enforce owner/admin for event management and membership for RSVP.
- The event service is a relatively clean MCP integration seam: `createEvent`, `updateEvent`, `cancelEvent`, `getEvent`, `listClubEvents`, `rsvpEvent`, `unrsvpEvent`.
- Posts, comments and interactions have service functions, but several mutations in `postService.ts` do not themselves enforce club membership/role. They must be hardened before MCP exposes them.
- Some read APIs are not sufficient authorization boundaries: e.g. club posts and single-post routes call read services without an explicit member check. MCP must not reuse those routes as its security model.
- `getClubMembers` returns user records and must be restricted to creator/staff contexts with field minimization. Member agents must never receive the club member directory.
- Creator AI surfaces include draft-only Copilot, moderation review, AI Inbox/actions, cost and staff analytics, daily briefing, knowledge, widgets, minigames and integrations. Their existing human-approval boundaries must remain intact.
- Stripe docs explicitly identify live-money end-to-end verification as outstanding. MCP must not claim payment/payout verification or expose raw payment mutation paths.

## Identity, authorization and transport

1. One endpoint: `/api/mcp` using MCP Streamable HTTP.
2. Authenticate every request with a verified bearer token issued for the SocialClubs MCP resource. Supabase browser/session access tokens must not simply be forwarded as MCP bearer tokens: the MCP authorization flow must issue or exchange for a token whose audience is this MCP resource.
3. Bind the verified subject to one SocialClubs user. Never accept `userId`, `creatorId`, or role claims from tool arguments as authority.
4. Resolve roles per club at call time. A user can be owner/admin/moderator/member in different clubs.
5. Apply the same service-layer authorization used by the web app. Any missing service guard is a blocker, not a reason to bypass it.
6. Enforce scopes and least privilege. Suggested scopes: `profile:read`, `communities:read`, `community:participate`, `community:manage`, `community:moderate`, `community:analytics`, `community:billing:read`, `community:integrations`.
7. Never expose service-role keys, raw database access, Composio credentials, Stripe secrets, private member signals, private DMs, or cross-club profiles.
8. Audit all mutations with actor, club, tool, resource, timestamp, outcome, approval state and correlation ID. Do not log access tokens or full private content unnecessarily.
9. Destructive, financial, privacy-sensitive and externally visible actions require explicit user confirmation and/or the existing AI Inbox approval path. MCP tool invocation itself is not proof of human consent.
10. Return concise, typed results with stable IDs, timestamps, pagination cursors and explicit partial/approval states.

## Tool catalogue

The server registers one catalogue. Tools are discoverable only when the verified identity has the relevant capability; every call re-checks permissions. Names below are proposed stable public tool names.

### Shared identity and discovery

- `get_my_profile` — the authenticated person's basic profile.
- `list_my_communities` — communities where the person has an active membership or creator/owner relationship, including their role and membership status.
- `get_community_overview` — public/member-visible community profile, rules, channels/features and the caller's own role/entitlements.
- `get_community_capabilities` — what this caller can read/do in this specific community.
- `search_community_content` — search only content the caller is entitled to see.

### Member: consume and participate

- `get_community_feed` — paginated feed for a community the caller belongs to.
- `get_community_updates` — changes since a cursor/time: new posts, announcements, events and relevant activity visible to the caller. This is the pull primitive for personal-agent digests; MCP alone does not guarantee proactive push.
- `get_post`, `get_post_comments`, `get_poll_details` — member-visible content only.
- `create_post` — publish as the caller where community policy permits; never impersonate the creator.
- `create_comment`, `delete_my_comment` — create or remove the caller's own comment.
- `react_to_post`, `remove_post_reaction` — like/superlike as the caller.
- `list_community_events`, `get_event_details` — published events visible to the caller.
- `rsvp_to_event`, `cancel_event_rsvp` — only the caller's own RSVP.
- `get_my_membership` — caller's own status, tier/benefits, renewal metadata where available, and entitlement summary.
- `list_my_memberships` — all of the caller's own memberships across clubs.
- `get_my_notifications`, `mark_my_notification_read`, `mark_all_my_notifications_read` — caller's own notifications only.
- `get_my_activity` — caller's own activity in a club, only from member-visible records.
- `get_my_points_and_rewards`, `get_community_leaderboard` — gamification, with public/club-visible fields only.
- `leave_community` — explicit confirmation required; explain loss of access before execution.
- `get_my_saved_content` — only if saved/bookmark functionality exists; otherwise do not register it.

### Creator and staff: operate communities

- `create_community`, `update_community_profile` — owner-level actions; deletion is deliberately not a first-wave MCP tool.
- `get_community_dashboard` — creator's own high-level metrics.
- `list_community_members`, `get_member_summary` — owner/admin/moderator only, minimum necessary fields. No bulk export of sensitive personal data by default.
- `invite_member`, `remove_member`, `ban_member`, `unban_member`, `change_member_role` — role-gated; owner-only role elevation; destructive actions require confirmation.
- `list_community_posts`, `create_community_announcement`, `update_community_post`, `delete_community_post`, `pin_community_post` — staff permissions and audit.
- `list_moderation_cases`, `get_moderation_case`, `resolve_moderation_case` — review queue only; preserve the current human decision boundary. AI may recommend, not silently hide/delete.
- `create_community_event`, `update_community_event`, `cancel_community_event` — owner/admin; cancellation must clearly notify/affect attendees only through the established product flow.
- `get_event_attendance` — staff-only attendee list; member tools expose only the caller's RSVP and aggregate counts.
- `get_community_analytics`, `get_ai_staff_analytics`, `get_ai_cost_summary`, `get_community_briefing` — owner/admin only; no cross-club analytics.
- `get_ai_inbox`, `approve_ai_action`, `reject_ai_action` — creator/staff review. Approval must bind to the exact pending action and show its effects; never accept an arbitrary action payload as an approval.
- `draft_community_post`, `improve_community_post`, `suggest_post_tags`, `suggest_community_event`, `suggest_community_widget` — draft-only outputs; publishing remains a separate explicit operation.
- `get_community_knowledge`, `search_community_knowledge`, `rebuild_community_knowledge` — creator knowledge sources only; no ingestion of private member DMs or private member data.
- `list_connected_apps`, `list_external_app_actions`, `request_external_app_action` — creator's own connected apps, club binding enforced, risk/approval metadata preserved. No credential or token exposure.
- `list_community_games`, `draft_community_game`, `publish_community_game`, `list_community_widgets`, `draft_community_widget`, `publish_community_widget` — use existing sandbox, static validation and creator approval. Never expose arbitrary code execution to member agents.
- `get_community_revenue_summary`, `get_membership_plan_summary`, `get_payout_status` — creator's own read-only financial summaries, only after verifying field-level authorization and data correctness. No create/refund/payout tools in first release.

## Explicitly excluded

- Reading private messages or DMs unless a separate, explicit product permission model is designed.
- Cross-club member profiling or member-signal access by a member's personal agent.
- Member directory, private member emails, payment instruments, raw Stripe objects, payout initiation, refunds, changing subscription ownership.
- Arbitrary SQL, Supabase service-role access, arbitrary Composio tool execution, or arbitrary code execution.
- Silent moderation, silent publishing, silent event cancellation, silent member removal/ban, or unconfirmed membership cancellation.
- Claiming push notifications from MCP. `get_community_updates` supports pull/digest; proactive delivery needs a separate notification/polling/subscription integration supported by the client.

## Implemented first server slice\n\nThe first server registers 19 tools across shared identity, member consumption/participation, and creator operations. It is intentionally not a complete export of all AI Staff, moderation, integrations, billing, knowledge, widget and game capabilities. See docs/MCP_DEPLOYMENT.md for the exact implemented names and setup requirements.\n\n## Implementation order

### Phase 0 — security and seams (required before endpoint)
- Select/integrate an OAuth 2.1 authorization server that supports Authorization Code + PKCE, refresh tokens, resource indicators/audience binding, discovery metadata and consent. Supabase remains the user identity/data platform; do not assume its ordinary session JWT is audience-bound to this MCP resource.
- Publish Protected Resource Metadata (RFC 9728) and Authorization Server Metadata (RFC 8414) / OIDC discovery. Validate issuer, signature, expiry, audience/resource and scopes on every request; never accept tokens issued for another resource or pass MCP tokens through to upstream APIs.
- Add a request-scoped Supabase client authenticated as the verified user; do not rely on browser cookies for remote MCP clients and do not use the service-role key to make MCP work.
- Refactor service functions that use the cookie-bound Supabase client so MCP calls run in the authenticated request context, or add explicit client injection.
- Harden post read/write services with role/entitlement checks; scope feed/search to active club membership and content entitlement.
- Add an audit service and idempotency strategy for mutation tools.

### Phase 1 — useful Member MVP
- Identity/discovery, communities, overview, feed, search, updates, posts/comments/reactions, events/RSVP, own membership summary, notifications and own activity.
- Member MCP integration tests must prove cross-club isolation, premium-content entitlement, own-resource-only mutations and denied staff operations.

### Phase 2 — Creator operations
- Community profile, posts/announcements, events, member management, moderation queue, AI Inbox, analytics, knowledge, integrations, games/widgets and read-only monetization summaries.
- Every creator tool must map to an existing service or have a reviewed service-level implementation. Existing approvals are not bypassed.

### Phase 3 — richer agent experience
- Resources for community profile/rules, member's own membership context and update feeds; prompts for weekly digest, event discovery and community operations.
- Optional webhook/subscription delivery for proactive updates, independently of the MCP request/response protocol.

## Acceptance criteria

- Exactly one SocialClubs MCP endpoint and one server identity.
- A user who is creator in Club A and member in Club B receives creator capabilities only for A and member capabilities for B.
- A member agent cannot enumerate members, access creator analytics, moderation cases, AI Inbox, billing details of other people, or private content without entitlement.
- All tool handlers verify identity and current authorization server-side; hiding a tool from discovery is not considered authorization.
- Mutations are attributable, audited, idempotent where appropriate, and explicit about approval/confirmation.
- Tests cover authorization matrix, cross-club isolation, entitlement leakage, pagination, errors, rate limits and approval-required actions.
- MCP transport is tested with at least one real MCP client; AI evals are separate from deterministic protocol/unit tests.
