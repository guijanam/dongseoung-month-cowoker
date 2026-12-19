// OAuth authorize: API 키 입력 로그인 페이지 (GET 폼, POST 검증 후 code redirect)
import {
  errorPageHtml,
  issueAuthCode,
  loginPageHtml,
  oauthConfigured,
  originFromRequest,
  parseAuthorizeParams,
  redirectWithParams,
  validateAuthorizeParams,
} from "@/lib/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };

export async function GET(req: Request): Promise<Response> {
  const origin = originFromRequest(req);
  const url = new URL(req.url);
  const params = parseAuthorizeParams((name) => url.searchParams.get(name));

  if (!oauthConfigured()) {
    return new Response(
      errorPageHtml("연결할 수 없습니다", "서버에 MCP_API_KEYS가 설정되지 않았습니다."),
      { status: 503, headers: HTML_HEADERS }
    );
  }

  const validation = validateAuthorizeParams(params, origin);
  if (!validation.ok) {
    if (validation.canRedirect) {
      const target = redirectWithParams(params.redirectUri, {
        error: validation.error,
        error_description: validation.description,
        state: params.state,
        iss: origin,
      });
      return Response.redirect(target, 302);
    }
    return new Response(errorPageHtml("잘못된 요청", validation.description), {
      status: 400,
      headers: HTML_HEADERS,
    });
  }

  return new Response(loginPageHtml(params), { headers: HTML_HEADERS });
}

export async function POST(req: Request): Promise<Response> {
  const origin = originFromRequest(req);
  const form = await req.formData();
  const params = parseAuthorizeParams((name) => {
    const v = form.get(name);
    return typeof v === "string" ? v : null;
  });

  if (!oauthConfigured()) {
    return new Response(
      errorPageHtml("연결할 수 없습니다", "서버에 MCP_API_KEYS가 설정되지 않았습니다."),
      { status: 503, headers: HTML_HEADERS }
    );
  }

  const validation = validateAuthorizeParams(params, origin);
  if (!validation.ok) {
    return new Response(errorPageHtml("잘못된 요청", validation.description), {
      status: 400,
      headers: HTML_HEADERS,
    });
  }

  const apiKey = form.get("api_key");
  const target = issueAuthCode(
    params,
    typeof apiKey === "string" ? apiKey : "",
    origin
  );
  if (!target) {
    return new Response(
      loginPageHtml(params, "API 키가 올바르지 않습니다. 다시 확인해 주세요."),
      { status: 401, headers: HTML_HEADERS }
    );
  }
  return Response.redirect(target, 302);
}
