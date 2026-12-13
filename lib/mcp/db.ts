import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type ClubRole = "owner" | "admin" | "moderator" | "member";

export function createMcpServiceClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error("SocialClubs MCP is missing its Supabase server configuration");
  }
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

/**
 * Service-role access is isolated behind this guard. actorId must originate
 * from the verified OAuth subject, never from MCP tool arguments.
 */
export async function requireClubRole(
  db: SupabaseClient,
  actorId: string,
  clubId: string,
  allowedRoles: ClubRole[],
): Promise<ClubRole> {
  const { data: user, error: userError } = await db
    .from("users").select("role").eq("id", actorId).maybeSingle();
  if (userError) throw new Error("Could not verify platform identity");
  if (user?.role === "admin") return "admin";

  const { data: membership, error: membershipError } = await db
    .from("users_clubs").select("role")
    .eq("user_id", actorId).eq("club_id", clubId).maybeSingle();
  if (membershipError) throw new Error("Could not verify community membership");

  if (membership?.role) {
    if (!allowedRoles.includes(membership.role as ClubRole)) {
      throw new Error("You do not have permission to perform this action");
    }
    return membership.role as ClubRole;
  }

  const { data: club, error: clubError } = await db
    .from("clubs").select("creator").eq("id", clubId).maybeSingle();
  if (clubError) throw new Error("Could not verify community ownership");
  if (club?.creator === actorId && allowedRoles.includes("owner")) return "owner";
  throw new Error("You are not a member of this community");
}

export async function requireEventAccess(
  db: SupabaseClient,
  actorId: string,
  eventId: string,
  allowedRoles: ClubRole[],
) {
  const { data: event, error } = await db
    .from("events")
    .select("id, club_id, status, capacity, starts_at, ends_at")
    .eq("id", eventId).maybeSingle();
  if (error) throw new Error("Could not read event");
  if (!event) throw new Error("Event not found");
  const role = await requireClubRole(db, actorId, event.club_id, allowedRoles);
  return { event, role };
}
