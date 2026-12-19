// RFC 8414 Authorization Server Metadata
import {
  CORS_HEADERS,
  authorizationServerMetadata,
  originFromRequest,
} from "@/lib/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return Response.json(authorizationServerMetadata(originFromRequest(req)), {
    headers: CORS_HEADERS,
  });
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
