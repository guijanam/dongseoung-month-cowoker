// RFC 7591 Dynamic Client Registration (stateless: client_id만 발급)
import { CORS_HEADERS, handleRegister } from "@/lib/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "invalid_client_metadata", error_description: "JSON 본문이 필요합니다." },
      { status: 400, headers: CORS_HEADERS }
    );
  }
  const result = handleRegister(body);
  return Response.json(result.body, { status: result.status, headers: CORS_HEADERS });
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
