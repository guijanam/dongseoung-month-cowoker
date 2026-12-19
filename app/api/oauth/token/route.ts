// OAuth token: authorization_code 교환(PKCE) / refresh_token 갱신
import {
  CORS_HEADERS,
  handleTokenRequest,
  originFromRequest,
} from "@/lib/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const origin = originFromRequest(req);
  const contentType = req.headers.get("content-type") ?? "";
  let params: URLSearchParams;
  if (contentType.includes("application/json")) {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      params = new URLSearchParams(
        Object.entries(body).map(([k, v]) => [k, String(v)])
      );
    } catch {
      return Response.json(
        { error: "invalid_request", error_description: "본문을 읽을 수 없습니다." },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  } else {
    params = new URLSearchParams(await req.text());
  }

  const result = handleTokenRequest(params, origin);
  return Response.json(result.body, {
    status: result.status,
    headers: { ...CORS_HEADERS, "Cache-Control": "no-store" },
  });
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
