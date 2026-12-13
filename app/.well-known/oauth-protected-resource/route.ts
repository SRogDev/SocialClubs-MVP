import { getMcpAuthorizationServerUrl, getMcpResourceUrl } from "@/lib/mcp/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({
      resource: getMcpResourceUrl(),
      authorization_servers: [getMcpAuthorizationServerUrl()],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "profile", "email"],
    }, {
      headers: {
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch {
    return Response.json(
      { error: "MCP OAuth metadata is not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Max-Age": "86400",
    },
  });
}
