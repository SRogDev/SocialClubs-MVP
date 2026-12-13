import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import type { AuthInfo } from "@modelcontextprotocol/server";

type JwtClaims = {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  scope?: string | string[];
  client_id?: string;
};

function decodeClaims(token: string): JwtClaims | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(normalized, "base64").toString("utf8")) as JwtClaims;
  } catch {
    return null;
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing required environment variable: " + name);
  return value;
}

function hasAudience(aud: JwtClaims["aud"], resource: string): boolean {
  return Array.isArray(aud) ? aud.includes(resource) : aud === resource;
}

/**
 * Supabase Auth verifies the JWT signature and current user. We only trust
 * decoded claims after getUser succeeds, then enforce the MCP resource aud.
 * OAuth access-token hooks must set aud to MCP_RESOURCE_URL for OAuth grants.
 */
export async function verifyMcpBearerToken(bearerToken?: string): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;

  const supabase = createSupabaseClient(
    requiredEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requiredEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } },
  );
  const resourceUrl = new URL(requiredEnv("MCP_RESOURCE_URL")).toString().replace(/\/$/, "");
  const expectedIssuer = new URL("/auth/v1", requiredEnv("NEXT_PUBLIC_SUPABASE_URL")).toString().replace(/\\/$/, "");
  const claims = decodeClaims(bearerToken);
  if (!claims?.sub || claims.iss !== expectedIssuer || !hasAudience(claims.aud, resourceUrl)) return undefined;

  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= now || (claims.nbf && claims.nbf > now)) return undefined;

  const { data, error } = await supabase.auth.getUser(bearerToken);
  if (error || !data.user || data.user.id !== claims.sub) return undefined;

  const scopes = Array.isArray(claims.scope)
    ? claims.scope
    : typeof claims.scope === "string"
      ? claims.scope.split(/\s+/).filter(Boolean)
      : [];

  return {
    token: bearerToken,
    scopes,
    clientId: claims.client_id ?? "supabase-oauth-client",
    extra: { userId: data.user.id },
  };
}

export function getMcpResourceUrl(): string {
  const resource = new URL(requiredEnv("MCP_RESOURCE_URL"));
  if (resource.protocol !== "https:" && resource.hostname !== "localhost") {
    throw new Error("MCP_RESOURCE_URL must use HTTPS outside localhost");
  }
  return resource.toString().replace(/\/$/, "");
}

export function getMcpAuthorizationServerUrl(): string {
  const supabaseUrl = new URL(requiredEnv("NEXT_PUBLIC_SUPABASE_URL"));
  return new URL("/auth/v1", supabaseUrl).toString().replace(/\/$/, "");
}

export function getAllowedMcpOrigins(): Set<string> {
  return new Set(
    (process.env.MCP_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
      .map((origin) => new URL(origin).origin),
  );
}
