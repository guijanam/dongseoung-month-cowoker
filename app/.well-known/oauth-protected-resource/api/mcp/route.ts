// RFC 9728 경로 변형: /.well-known/oauth-protected-resource/api/mcp
// 리소스 URI(https://<host>/api/mcp) 뒤에 well-known을 붙이는 클라이언트용.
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
