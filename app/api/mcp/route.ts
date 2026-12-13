import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpServiceClient } from "@/lib/mcp/db";
import { getAllowedMcpOrigins, getMcpResourceUrl, verifyMcpBearerToken } from "@/lib/mcp/auth";
import { registerSocialClubsTools, requirePrincipal } from "@/lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handler = createMcpHandler(({ authInfo }) => {
  const server = new McpServer({ name: "socialclubs", version: "1.0.0" });
  const userId = typeof authInfo?.extra?.userId === "string" ? authInfo.extra.userId : undefined;
  const principal = requirePrincipal(userId, authInfo?.clientId ?? "unknown");
  registerSocialClubsTools(server, createMcpServiceClient(), principal);
  return server;
});

function allowedOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const allowed = getAllowedMcpOrigins();
  const resourceOrigin = new URL(getMcpResourceUrl()).origin;
  return allowed.has(origin) || origin === resourceOrigin ? origin : null;
}

function addCors(response: Response, origin: string | null): Response {
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name");
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.append("Vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function unauthorizedResponse(): Response {
  const resourceMetadata = new URL("/.well-known/oauth-protected-resource", getMcpResourceUrl()).toString();
  return Response.json(
    { error: "unauthorized", error_description: "A valid SocialClubs OAuth access token is required." },
    {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": 'Bearer resource_metadata="' + resourceMetadata + '"',
      },
    },
  );
}

async function handleMcpRequest(request: Request): Promise<Response> {
  try {
    const expectedHost = new URL(getMcpResourceUrl()).host.toLowerCase();
    const requestHost = request.headers.get("host")?.toLowerCase();
    if (!requestHost || requestHost !== expectedHost) {
      return new Response("Invalid host", { status: 403 });
    }

    const origin = allowedOrigin(request);
    if (request.headers.has("origin") && !origin) {
      return new Response("Origin not allowed", { status: 403 });
    }

    const authorization = request.headers.get("authorization");
    const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const authInfo: AuthInfo | undefined = await verifyMcpBearerToken(bearer);
    if (!authInfo) return addCors(unauthorizedResponse(), origin);

    if (request.method !== "POST") {
      return addCors(new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "POST, OPTIONS" },
      }), origin);
    }

    return addCors(await handler.fetch(request, { authInfo }), origin);
  } catch (error) {
    console.error("[socialclubs-mcp] request failed:", error);
    return Response.json({ error: "MCP service unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  return handleMcpRequest(request);
}

export async function GET(request: Request) {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request) {
  return handleMcpRequest(request);
}

export async function OPTIONS(request: Request) {
  const origin = allowedOrigin(request);
  if (request.headers.has("origin") && !origin) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
      "Access-Control-Max-Age": "86400",
      ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
    },
  });
}
