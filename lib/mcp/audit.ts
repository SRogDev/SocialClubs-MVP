import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function recordMcpMutation(
  db: SupabaseClient,
  input: {
    actorId: string;
    clientId: string;
    toolName: string;
    communityId?: string | null;
    resourceId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const { error } = await db.from("mcp_audit_logs").insert({
    actor_id: input.actorId,
    oauth_client_id: input.clientId,
    tool_name: input.toolName,
    community_id: input.communityId ?? null,
    resource_id: input.resourceId ?? null,
    outcome: "success",
    metadata: input.metadata ?? {},
  });
  if (error) {
    // The user action has already succeeded. Surface the audit failure to
    // server monitoring without falsely reporting that the mutation failed.
    console.error("[socialclubs-mcp] mutation audit insert failed:", error.message);
  }
}
