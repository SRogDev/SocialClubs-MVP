import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { handleEventCreatedSafe } from "@/lib/ai/agents/experience-director";
import { recordMcpMutation } from "@/lib/mcp/audit";
import { requireClubRole, requireEventAccess, type ClubRole } from "@/lib/mcp/db";

type Principal = { userId: string; clientId: string };
const memberRoles: ClubRole[] = ["owner", "admin", "moderator", "member"];
const staffRoles: ClubRole[] = ["owner", "admin", "moderator"];
const managerRoles: ClubRole[] = ["owner", "admin"];

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function requirePrincipal(userId: string | undefined, clientId: string): Principal {
  if (!userId) throw new Error("Missing authenticated SocialClubs user");
  return { userId, clientId };
}

function requireRow<T>(data: T | null, error: { message: string } | null, label: string): T {
  if (error) {
    console.error("[socialclubs-mcp] " + label + " failed: " + error.message);
    throw new Error("Unable to " + label.toLowerCase());
  }
  if (data === null) throw new Error(label + " not found");
  return data;
}

export function registerSocialClubsTools(server: McpServer, db: SupabaseClient, principal: Principal) {
  const actorId = principal.userId;
  const clientId = principal.clientId;

  server.registerTool("get_my_profile", {
    title: "Get my SocialClubs profile",
    description: "Get the authenticated member's basic public profile. Does not return email, phone or private account data.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => {
    const { data, error } = await db.from("users")
      .select("id, name, username, avatar_url, created_at")
      .eq("id", actorId).maybeSingle();
    return result(requireRow(data, error, "Get profile"));
  });

  server.registerTool("list_my_communities", {
    title: "List my communities",
    description: "List communities the authenticated person owns or belongs to, including their own role and points.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => {
    const { data: memberships, error } = await db.from("users_clubs")
      .select("club_id, role, points, created_at").eq("user_id", actorId);
    if (error) throw new Error("Unable to list your community memberships");

    const { data: owned, error: ownedError } = await db.from("clubs")
      .select("id").eq("creator", actorId);
    if (ownedError) throw new Error("Unable to list communities you own");

    const membershipByClub = new Map((memberships ?? []).map((row) => [row.club_id, row]));
    const ownedIds = new Set((owned ?? []).map((row) => row.id));
    const ids = [...new Set([
      ...(memberships ?? []).map((row) => row.club_id),
      ...(owned ?? []).map((row) => row.id),
    ])];
    if (!ids.length) return result({ communities: [] });

    const { data: clubs, error: clubsError } = await db.from("clubs")
      .select("id, name, bio, logo, total_members, created_at").in("id", ids);
    if (clubsError) throw new Error("Unable to load your communities");

    return result({
      communities: (clubs ?? []).map((club) => {
        const membership = membershipByClub.get(club.id);
        return {
          ...club,
          role: ownedIds.has(club.id) ? "owner" : membership?.role ?? "member",
          points: membership?.points ?? 0,
          joined_at: membership?.created_at ?? null,
        };
      }),
    });
  });

  server.registerTool("get_community_capabilities", {
    title: "Get my community permissions",
    description: "Resolve the caller's current role and available capabilities in one community.",
    inputSchema: z.object({ community_id: z.string().uuid() }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id }) => {
    const role = await requireClubRole(db, actorId, community_id, memberRoles);
    const staff = staffRoles.includes(role);
    const manager = managerRoles.includes(role);
    return result({
      community_id, role,
      capabilities: {
        read_feed: true, search_content: true, read_events: true, rsvp_to_events: true,
        read_own_membership: true, read_own_notifications: true,
        read_member_directory: staff, read_creator_dashboard: manager,
        manage_events: manager, moderate_content: staff,
        manage_ai_staff: manager, manage_integrations: manager,
      },
    });
  });

  server.registerTool("get_community_overview", {
    title: "Get community overview",
    description: "Read the profile and public-facing details of a community the caller belongs to.",
    inputSchema: z.object({ community_id: z.string().uuid() }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id }) => {
    await requireClubRole(db, actorId, community_id, memberRoles);
    const { data, error } = await db.from("clubs")
      .select("id, name, bio, logo, color, level, total_members, created_at")
      .eq("id", community_id).maybeSingle();
    return result(requireRow(data, error, "Get community overview"));
  });

  server.registerTool("get_community_feed", {
    title: "Get community feed",
    description: "Read a paginated feed from a community the caller belongs to.",
    inputSchema: z.object({
      community_id: z.string().uuid(),
      limit: z.number().int().min(1).max(50).default(20),
      before: z.string().datetime().optional(),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id, limit, before }) => {
    await requireClubRole(db, actorId, community_id, memberRoles);
    let query = db.from("posts").select("id, club_id, type, content, created_at")
      .eq("club_id", community_id).order("created_at", { ascending: false }).limit(limit);
    if (before) query = query.lt("created_at", before);
    const { data, error } = await query;
    if (error) throw new Error("Unable to load the community feed");
    const posts = data ?? [];
    return result({ posts, next_before: posts.length === limit ? posts[posts.length - 1]?.created_at ?? null : null });
  });

  server.registerTool("search_community_content", {
    title: "Search community content",
    description: "Search recent posts visible to the caller in one community.",
    inputSchema: z.object({
      community_id: z.string().uuid(),
      query: z.string().trim().min(2).max(160),
      limit: z.number().int().min(1).max(20).default(10),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id, query, limit }) => {
    await requireClubRole(db, actorId, community_id, memberRoles);
    const { data, error } = await db.from("posts")
      .select("id, club_id, type, content, created_at")
      .eq("club_id", community_id).order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error("Unable to search community content");
    const needle = query.toLocaleLowerCase();
    const matches = (data ?? []).filter((post) =>
      JSON.stringify(post.content ?? "").toLocaleLowerCase().includes(needle),
    ).slice(0, limit);
    return result({ query, matches, searched_recent_posts: data?.length ?? 0 });
  });

  server.registerTool("get_post_comments", {
    title: "Get post comments",
    description: "Read comments on a post in a community the caller belongs to. Commenter identifiers are omitted.",
    inputSchema: z.object({
      post_id: z.string().uuid(),
      limit: z.number().int().min(1).max(100).default(50),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ post_id, limit }) => {
    const { data: post, error: postError } = await db.from("posts")
      .select("id, club_id").eq("id", post_id).maybeSingle();
    const row = requireRow(post, postError, "Get post");
    await requireClubRole(db, actorId, row.club_id, memberRoles);
    const { data, error } = await db.from("post_comments")
      .select("id, content, parent_comment_id, created_at")
      .eq("post_id", post_id).order("created_at", { ascending: true }).limit(limit);
    if (error) throw new Error("Unable to load post comments");
    return result({ comments: data ?? [] });
  });

  server.registerTool("list_community_events", {
    title: "List community events",
    description: "List published events for members. Owners and admins can also inspect draft and cancelled events.",
    inputSchema: z.object({
      community_id: z.string().uuid(),
      status: z.enum(["draft", "published", "cancelled"]).optional(),
      upcoming_only: z.boolean().default(false),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id, status, upcoming_only, limit }) => {
    const role = await requireClubRole(db, actorId, community_id, memberRoles);
    const manager = managerRoles.includes(role);
    if (!manager && status && status !== "published") throw new Error("Members can only view published events");

    let query = db.from("events")
      .select("id, club_id, title, description, starts_at, ends_at, timezone, capacity, status, created_at")
      .eq("club_id", community_id).order("starts_at", { ascending: true }).limit(limit);
    query = manager && status ? query.eq("status", status) : query.eq("status", "published");
    if (upcoming_only) query = query.gte("ends_at", new Date().toISOString());
    const { data, error } = await query;
    if (error) throw new Error("Unable to list community events");
    const events = data ?? [];
    if (!events.length) return result({ events: [] });

    const { data: ownRsvps, error: rsvpError } = await db.from("event_rsvps")
      .select("event_id, status").eq("user_id", actorId)
      .in("event_id", events.map((event) => event.id));
    if (rsvpError) throw new Error("Unable to load your event RSVPs");
    const rsvpByEvent = new Map((ownRsvps ?? []).map((rsvp) => [rsvp.event_id, rsvp.status]));
    return result({ events: events.map((event) => ({ ...event, my_rsvp: rsvpByEvent.get(event.id) ?? null })) });
  });

  server.registerTool("get_event_details", {
    title: "Get event details",
    description: "Get details and your own RSVP. Attendee identities are never exposed by this tool.",
    inputSchema: z.object({ event_id: z.string().uuid() }),
    annotations: { readOnlyHint: true },
  }, async ({ event_id }) => {
    const { event, role } = await requireEventAccess(db, actorId, event_id, memberRoles);
    if (event.status !== "published" && !managerRoles.includes(role)) throw new Error("This event is not visible to members");
    const { data, error } = await db.from("events")
      .select("id, club_id, title, description, starts_at, ends_at, timezone, capacity, status, created_at")
      .eq("id", event_id).maybeSingle();
    const fullEvent = requireRow(data, error, "Get event");
    const { data: ownRsvp, error: rsvpError } = await db.from("event_rsvps")
      .select("status").eq("event_id", event_id).eq("user_id", actorId).maybeSingle();
    if (rsvpError) throw new Error("Unable to load your RSVP");
    return result({ ...fullEvent, my_rsvp: ownRsvp?.status ?? null });
  });

  server.registerTool("get_my_membership", {
    title: "Get my membership",
    description: "Get the authenticated user's own role, join date and points in one community.",
    inputSchema: z.object({ community_id: z.string().uuid() }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id }) => {
    const role = await requireClubRole(db, actorId, community_id, memberRoles);
    const { data, error } = await db.from("users_clubs")
      .select("role, points, created_at").eq("user_id", actorId)
      .eq("club_id", community_id).maybeSingle();
    if (error) throw new Error("Unable to load your membership");
    return result({
      community_id, role, points: data?.points ?? 0,
      joined_at: data?.created_at ?? null,
      is_implicit_creator_membership: !data && role === "owner",
    });
  });

  server.registerTool("get_my_notifications", {
    title: "Get my notifications",
    description: "Read only the authenticated user's own notifications.",
    inputSchema: z.object({
      unread_only: z.boolean().default(false),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ unread_only, limit }) => {
    let query = db.from("notifications")
      .select("id, type, title, body, read, created_at, club_id, action_url, category")
      .eq("user_id", actorId).order("created_at", { ascending: false }).limit(limit);
    if (unread_only) query = query.eq("read", false);
    const { data, error } = await query;
    if (error) throw new Error("Unable to load your notifications");
    return result({ notifications: data ?? [] });
  });

  server.registerTool("mark_my_notification_read", {
    title: "Mark my notification as read",
    description: "Mark one of the authenticated user's own notifications as read.",
    inputSchema: z.object({ notification_id: z.string().uuid() }),
  }, async ({ notification_id }) => {
    const { data, error } = await db.from("notifications").update({ read: true })
      .eq("id", notification_id).eq("user_id", actorId)
      .select("id, read").maybeSingle();
    if (error) throw new Error("Unable to update notification");
    if (!data) throw new Error("Notification not found");
    await recordMcpMutation(db, { actorId, clientId, toolName: "mark_my_notification_read", resourceId: notification_id });
    return result(data);
  });

  server.registerTool("rsvp_to_event", {
    title: "RSVP to an event",
    description: "Create or update the authenticated user's own RSVP. Requires community membership and a published event.",
    inputSchema: z.object({
      event_id: z.string().uuid(),
      status: z.enum(["going", "interested", "not_going"]).default("going"),
    }),
  }, async ({ event_id, status }) => {
    const { event } = await requireEventAccess(db, actorId, event_id, memberRoles);
    if (event.status !== "published") throw new Error("Only published events accept RSVPs");
    if (status === "going" && event.capacity !== null) {
      const { count, error } = await db.from("event_rsvps")
        .select("id", { count: "exact", head: true })
        .eq("event_id", event_id).eq("status", "going");
      if (error) throw new Error("Unable to check event capacity");
      if ((count ?? 0) >= event.capacity) throw new Error("This event is full");
    }
    const { data, error } = await db.from("event_rsvps")
      .upsert({ event_id, user_id: actorId, status }, { onConflict: "event_id,user_id" })
      .select("id, event_id, status, created_at").single();
    if (error) throw new Error("Unable to save your RSVP");
    await recordMcpMutation(db, { actorId, clientId, toolName: "rsvp_to_event", communityId: event.club_id, resourceId: event_id, metadata: { status } });
    return result(data);
  });

  server.registerTool("cancel_event_rsvp", {
    title: "Cancel my event RSVP",
    description: "Remove only the authenticated user's own RSVP.",
    inputSchema: z.object({ event_id: z.string().uuid() }),
  }, async ({ event_id }) => {
    const { event } = await requireEventAccess(db, actorId, event_id, memberRoles);
    const { error } = await db.from("event_rsvps").delete()
      .eq("event_id", event_id).eq("user_id", actorId);
    if (error) throw new Error("Unable to cancel your RSVP");
    await recordMcpMutation(db, { actorId, clientId, toolName: "cancel_event_rsvp", communityId: event.club_id, resourceId: event_id });
    return result({ event_id, cancelled: true });
  });

  server.registerTool("get_creator_dashboard", {
    title: "Get creator dashboard",
    description: "Read high-level operational metrics for a community the caller owns or administers.",
    inputSchema: z.object({ community_id: z.string().uuid() }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id }) => {
    await requireClubRole(db, actorId, community_id, managerRoles);
    const [members, posts, events, club] = await Promise.all([
      db.from("users_clubs").select("id", { count: "exact", head: true }).eq("club_id", community_id),
      db.from("posts").select("id", { count: "exact", head: true }).eq("club_id", community_id),
      db.from("events").select("id", { count: "exact", head: true }).eq("club_id", community_id),
      db.from("clubs").select("id, name, total_members, created_at").eq("id", community_id).maybeSingle(),
    ]);
    if (members.error || posts.error || events.error || club.error) throw new Error("Unable to load creator dashboard metrics");
    return result({
      community: club.data,
      metrics: {
        registered_members: members.count ?? 0,
        posts: posts.count ?? 0,
        events: events.count ?? 0,
      },
    });
  });

  server.registerTool("list_community_members", {
    title: "List community members",
    description: "List minimal member directory information. Requires moderator, admin or owner privileges. No email, phone or payment details.",
    inputSchema: z.object({
      community_id: z.string().uuid(),
      limit: z.number().int().min(1).max(100).default(50),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ community_id, limit }) => {
    await requireClubRole(db, actorId, community_id, staffRoles);
    const { data: memberships, error } = await db.from("users_clubs")
      .select("user_id, role, points, created_at").eq("club_id", community_id)
      .order("created_at", { ascending: false }).limit(limit);
    if (error) throw new Error("Unable to list community members");
    const ids = [...new Set((memberships ?? []).map((row) => row.user_id).filter(Boolean))];
    const { data: users, error: usersError } = ids.length
      ? await db.from("users").select("id, name, username, avatar_url").in("id", ids)
      : { data: [], error: null };
    if (usersError) throw new Error("Unable to load member profiles");
    const profileById = new Map((users ?? []).map((user) => [user.id, user]));
    return result({
      members: (memberships ?? []).map((membership) => ({
        ...membership, profile: profileById.get(membership.user_id) ?? null,
      })),
    });
  });

  server.registerTool("create_community_event", {
    title: "Create community event",
    description: "Create a draft event in a community the caller owns or administers. It is not published automatically.",
    inputSchema: z.object({
      community_id: z.string().uuid(),
      title: z.string().trim().min(1).max(160),
      description: z.string().max(5000).optional(),
      starts_at: z.string().datetime(),
      ends_at: z.string().datetime(),
      timezone: z.string().max(80).default("UTC"),
      capacity: z.number().int().positive().nullable().optional(),
    }).refine((input) => new Date(input.ends_at) > new Date(input.starts_at), {
      message: "ends_at must be after starts_at", path: ["ends_at"],
    }),
  }, async ({ community_id, title, description, starts_at, ends_at, timezone, capacity }) => {
    await requireClubRole(db, actorId, community_id, managerRoles);
    const { data, error } = await db.from("events").insert({
      club_id: community_id, title, description: description ?? null,
      starts_at, ends_at, timezone, capacity: capacity ?? null,
      status: "draft", created_by: actorId,
    }).select("id, club_id, title, description, starts_at, ends_at, timezone, capacity, status, created_at").single();
    if (error) throw new Error("Unable to create community event");
    void handleEventCreatedSafe(data.id);
    await recordMcpMutation(db, { actorId, clientId, toolName: "create_community_event", communityId: community_id, resourceId: data.id, metadata: { status: "draft" } });
    return result({ ...data, note: "Created as draft. Review and publish it in SocialClubs." });
  });

  server.registerTool("update_community_event", {
    title: "Update community event",
    description: "Update an event in a community the caller administers. Publishing requires explicit confirmation.",
    inputSchema: z.object({
      event_id: z.string().uuid(),
      title: z.string().trim().min(1).max(160).optional(),
      description: z.string().max(5000).nullable().optional(),
      starts_at: z.string().datetime().optional(),
      ends_at: z.string().datetime().optional(),
      timezone: z.string().max(80).optional(),
      capacity: z.number().int().positive().nullable().optional(),
      publish: z.boolean().default(false),
      confirm_publish: z.boolean().default(false),
    }),
  }, async ({ event_id, title, description, starts_at, ends_at, timezone, capacity, publish, confirm_publish }) => {
    const { event } = await requireEventAccess(db, actorId, event_id, managerRoles);
    const start = starts_at ?? event.starts_at;
    const end = ends_at ?? event.ends_at;
    if (new Date(end) <= new Date(start)) throw new Error("ends_at must be after starts_at");
    if (publish && !confirm_publish) throw new Error("Set confirm_publish=true to publish this event");
    const patch: Record<string, unknown> = {};
    if (title !== undefined) patch.title = title;
    if (description !== undefined) patch.description = description;
    if (starts_at !== undefined) patch.starts_at = starts_at;
    if (ends_at !== undefined) patch.ends_at = ends_at;
    if (timezone !== undefined) patch.timezone = timezone;
    if (capacity !== undefined) patch.capacity = capacity;
    if (publish) patch.status = "published";
    const { data, error } = await db.from("events").update(patch)
      .eq("id", event_id).eq("club_id", event.club_id)
      .select("id, club_id, title, description, starts_at, ends_at, timezone, capacity, status, created_at").single();
    if (error) throw new Error("Unable to update community event");
    await recordMcpMutation(db, { actorId, clientId, toolName: "update_community_event", communityId: event.club_id, resourceId: event_id, metadata: { published: publish } });
    return result(data);
  });

  server.registerTool("cancel_community_event", {
    title: "Cancel community event",
    description: "Cancel an event in a community the caller administers. Requires explicit confirm=true.",
    inputSchema: z.object({ event_id: z.string().uuid(), confirm: z.literal(true) }),
  }, async ({ event_id }) => {
    const { event } = await requireEventAccess(db, actorId, event_id, managerRoles);
    const { data, error } = await db.from("events").update({ status: "cancelled" })
      .eq("id", event_id).eq("club_id", event.club_id)
      .select("id, club_id, title, status").single();
    if (error) throw new Error("Unable to cancel community event");
    await recordMcpMutation(db, { actorId, clientId, toolName: "cancel_community_event", communityId: event.club_id, resourceId: event_id, metadata: { status: "cancelled" } });
    return result(data);
  });
}

export { requirePrincipal };
