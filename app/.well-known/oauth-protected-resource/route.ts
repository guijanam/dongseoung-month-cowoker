// RFC 9728 Protected Resource Metadata (MCP 디스커버리)
import {
  CORS_HEADERS,
  originFromRequest,
  protectedResourceMetadata,
} from "@/lib/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return Response.json(protectedResourceMetadata(originFromRequest(req)), {
    headers: CORS_HEADERS,
  });
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
