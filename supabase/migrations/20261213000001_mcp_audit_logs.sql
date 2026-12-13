-- MCP mutation audit trail.
-- MCP accesses legacy tables through a server-only service-role client because
-- several community tables intentionally have no authenticated RLS policies.
-- This table is service-role only; never expose it through member tools.

CREATE TABLE IF NOT EXISTS public.mcp_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    oauth_client_id TEXT,
    tool_name TEXT NOT NULL,
    community_id UUID REFERENCES public.clubs(id) ON DELETE SET NULL,
    resource_id TEXT,
    outcome TEXT NOT NULL DEFAULT 'success'
        CHECK (outcome IN ('success', 'denied', 'error')),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_actor_created
    ON public.mcp_audit_logs (actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_community_created
    ON public.mcp_audit_logs (community_id, created_at DESC);

ALTER TABLE public.mcp_audit_logs ENABLE ROW LEVEL SECURITY;
-- No authenticated policies by design. Only the server-side service role may read/write.
REVOKE ALL ON TABLE public.mcp_audit_logs FROM anon, authenticated;
GRANT ALL ON TABLE public.mcp_audit_logs TO service_role;
