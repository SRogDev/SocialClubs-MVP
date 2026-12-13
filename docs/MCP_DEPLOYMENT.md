# SocialClubs MCP deployment and OAuth setup

The application exposes one remote MCP endpoint:

POST https://<socialclubs-domain>/api/mcp

It uses the official TypeScript MCP SDK v2 createMcpHandler with stateless Streamable HTTP. The handler is created per request, so it works with horizontally scaled Next.js/Vercel functions without in-memory sessions or Redis.

## Required Vercel environment variables

- NEXT_PUBLIC_SUPABASE_URL: existing Supabase project URL.
- NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: existing publishable/anon key.
- SUPABASE_SERVICE_ROLE_KEY: server-only service role key. Never prefix with NEXT_PUBLIC_.
- MCP_RESOURCE_URL: canonical full MCP URL, e.g. https://socialclubs.example.com/api/mcp. The OAuth JWT aud claim must exactly match this value.
- MCP_ALLOWED_ORIGINS: comma-separated browser origins allowed to call the endpoint, e.g. https://chatgpt.com,https://claude.ai. Non-browser MCP clients normally send no Origin header.

Do not enable the endpoint until these variables and the OAuth settings below are configured.

## Supabase Auth OAuth 2.1

SocialClubs is an OAuth resource server; Supabase Auth is the authorization server. The MCP endpoint does not issue tokens or collect passwords.

1. In Supabase Auth, enable the OAuth 2.1 authorization server and dynamic client registration for compatibility with clients that still require DCR.
2. Configure the OAuth authorization/consent URL to a SocialClubs consent screen. Users must see which client is requesting access and approve/revoke the grant. Do not skip consent.
3. Configure an asymmetric JWT signing key (ES256 or RS256) for Supabase Auth.
4. Configure a Custom Access Token Hook for OAuth authorization-code grants so the resulting access token's aud is exactly MCP_RESOURCE_URL. Do not change the audience of ordinary SocialClubs browser sessions.
5. Confirm the Supabase authorization-server metadata advertises the OAuth endpoints and client-registration mechanism supported by the clients you intend to test.
6. Test the full PKCE flow with MCP Inspector and at least one real client. Verify unauthenticated requests get 401, a valid audience-bound OAuth token works, and a normal browser session token is rejected.

The OAuth consent screen and custom access-token hook are deployment prerequisites. The server intentionally rejects ordinary Supabase browser-session tokens. Protected-resource metadata is available at /.well-known/oauth-protected-resource.

## Security model

- The OAuth subject is the only source of the actor's SocialClubs user ID. No tool accepts a user ID, creator ID, role, or owner claim as authority.
- Supabase Auth verifies the JWT signature/current user; the server also checks the exact issuer, expiration and resource audience.
- Database access uses a server-only service-role client because several legacy SocialClubs tables (including events) intentionally have no authenticated RLS policies. Each tool therefore performs an explicit server-side community-role check before accessing community data.
- The authorization helper fails closed on lookup errors. Member tools are restricted to the caller's own membership, notifications and RSVP. Staff tools require the relevant role in the specific community.
- No member-facing tool returns the member directory, creator analytics, moderation queue, payment data or private messages.
- Event creation produces a draft. Publishing requires explicit confirmation; cancellation requires confirm=true. MCP event creation does not yet trigger the Experience Director announcement-draft hook. Member/creator mutations are written to the service-role-only mcp_audit_logs table (migration 20261213000001_mcp_audit_logs.sql).
- The MCP endpoint does not forward its bearer token to Composio, Stripe or any other upstream service.

## Initial tool surface

Shared/member:
- get_my_profile
- list_my_communities
- get_community_capabilities
- get_community_overview
- get_community_feed
- search_community_content
- get_post_comments
- list_community_events
- get_event_details
- get_my_membership
- get_my_notifications
- mark_my_notification_read
- rsvp_to_event
- cancel_event_rsvp

Creator/staff:
- get_creator_dashboard
- list_community_members
- create_community_event
- update_community_event
- cancel_community_event

This is the first functional surface, not a claim that every Creator AI surface is already exposed. MCP-created events currently skip the Experience Director's follow-up announcement draft; this needs a request-context-safe service adapter. Moderation, AI Inbox, integrations, content publishing, revenue, subscriptions, knowledge, widgets and games require dedicated service adapters and permission/approval reviews before registration.

## Local verification

Run after configuring local Supabase OAuth and the environment variables:

pnpm install --frozen-lockfile
pnpm exec tsc --noEmit
pnpm build

Connect MCP Inspector to http://localhost:3000/api/mcp. The local MCP_RESOURCE_URL and OAuth token audience must use that exact local URL.
