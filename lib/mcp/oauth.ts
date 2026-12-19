// OAuth 2.1 인증 (MCP Authorization 스펙 2025-06-18)
// Claude/ChatGPT/Gemini 모바일 앱 커스텀 커넥터가 OAuth로 연결할 수 있게 한다.
// 기존 API 키 Bearer 인증과 병행한다.
//
// 설계: DB 없는 stateless 구현.
// - 로그인 수단은 "발급받은 API 키 입력"이다 (MCP_API_KEYS 중 하나).
// - authorization code / access_token / refresh_token은 HMAC 서명 JWT(HS256)다.
// - Dynamic Client Registration은 client_id만 발급하고 저장하지 않는다.
//   public client로 취급하며 PKCE(S256)가 필수라 client_secret 없이도 안전하다.
//   client_secret_post를 요구하는 클라이언트(Gemini 등)를 위해, 등록 시
//   client_id에서 파생한 secret을 함께 발급하고 token 교환 때 검증한다.
// - CSRF: 로그인 폼은 세션 쿠키가 없고 code 발급 자체가 API 키 입력으로
//   보호되므로 별도 CSRF 토큰이 필요 없다. 공격자가 자기 키로 code를 만들어
//   피해자 브라우저를 redirect시키는 경우에도 피해자 계정이 아니라 공격자
//   키 권한의 토큰이 클라이언트에 연결될 뿐이다.
// - rate limit은 범위 외다. 키가 길고 무차별 대입이 현실적이지 않지만,
//   필요해지면 Vercel 방화벽이나 미들웨어에서 로그인 POST를 제한하면 된다.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "crypto";

export const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1시간
export const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 60 * 60; // 30일
export const AUTH_CODE_TTL_SEC = 5 * 60; // 5분
export const DEFAULT_SCOPE = "mcp";

// ---------- 환경변수 / 키 ----------

export function getApiKeys(): string[] {
  return (process.env.MCP_API_KEYS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

/** 키 원본을 토큰에 넣지 않기 위한 식별자 (해시 앞부분). */
export function keyIdOf(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

function sha256Buf(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

/** timing-safe 키 비교. 일치하면 키 식별자, 아니면 null. */
export function matchApiKey(candidate: string): string | null {
  if (!candidate) return null;
  const candHash = sha256Buf(candidate);
  for (const key of getApiKeys()) {
    if (timingSafeEqual(sha256Buf(key), candHash)) return keyIdOf(key);
  }
  return null;
}

/**
 * 토큰 서명 비밀. OAUTH_SIGNING_SECRET 우선, 없으면 MCP_API_KEYS에서 파생.
 * 키를 교체하면 기존 토큰이 모두 무효화되는 부수효과가 있다 (의도된 동작).
 * 둘 다 없으면 null (production에서는 OAuth 비활성).
 */
function signingSecret(): Buffer | null {
  const explicit = process.env.OAUTH_SIGNING_SECRET?.trim();
  if (explicit) return sha256Buf(`dongseoung-oauth:${explicit}`);
  const keys = getApiKeys();
  if (keys.length > 0) return sha256Buf(`dongseoung-oauth:${keys.join(",")}`);
  if (process.env.NODE_ENV !== "production") {
    return sha256Buf("dongseoung-oauth:local-dev-only");
  }
  return null;
}

export function oauthConfigured(): boolean {
  return signingSecret() !== null && getApiKeys().length > 0;
}

// ---------- 요청 origin ----------

/** issuer/리소스 URI는 요청 Host에서 도출한다 (프록시 헤더 우선). */
export function originFromRequest(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
    url.protocol.replace(":", "");
  // Host 헤더 인젝션 방지: 호스트명 문자만 허용
  if (!/^[A-Za-z0-9.\-:\[\]]+$/.test(host)) return url.origin;
  return `${proto}://${host}`;
}

export function resourceUri(origin: string): string {
  return `${origin}/api/mcp`;
}

// ---------- 메타데이터 ----------

export function protectedResourceMetadata(origin: string) {
  return {
    resource: resourceUri(origin),
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: [DEFAULT_SCOPE],
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    scopes_supported: [DEFAULT_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

export function wwwAuthenticateHeader(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

// ---------- JWT (HS256 직접 구현) ----------

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export interface TokenClaims {
  iss: string;
  sub: string; // 키 식별자 (원본 키 아님)
  aud?: string;
  client_id?: string;
  scope?: string;
  token_use: "code" | "access" | "refresh";
  iat: number;
  exp: number;
  jti: string;
  // authorization code 전용
  redirect_uri?: string;
  code_challenge?: string;
}

export function signToken(
  claims: Omit<TokenClaims, "iat" | "exp" | "jti">,
  ttlSec: number,
  nowSec = Math.floor(Date.now() / 1000)
): string | null {
  const secret = signingSecret();
  if (!secret) return null;
  const header = b64url(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload: TokenClaims = {
    ...claims,
    iat: nowSec,
    exp: nowSec + ttlSec,
    jti: randomBytes(16).toString("hex"),
  };
  const body = `${header}.${b64url(Buffer.from(JSON.stringify(payload)))}`;
  const sig = createHmac("sha256", secret).update(body).digest();
  return `${body}.${b64url(sig)}`;
}

export function verifyToken(
  token: string,
  expectedUse: TokenClaims["token_use"],
  nowSec = Math.floor(Date.now() / 1000)
): TokenClaims | null {
  const secret = signingSecret();
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payloadPart, sigPart] = parts;
  let headerObj: { alg?: string };
  let claims: TokenClaims;
  try {
    headerObj = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (headerObj.alg !== "HS256") return null;
  const expected = createHmac("sha256", secret).update(`${header}.${payloadPart}`).digest();
  const given = Buffer.from(sigPart, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (claims.token_use !== expectedUse) return null;
  if (typeof claims.exp !== "number" || claims.exp <= nowSec) return null;
  return claims;
}

// ---------- Bearer 인증 (API 키 또는 OAuth access_token) ----------

export type BearerResult =
  | { ok: true; via: "api_key" | "oauth" | "dev"; keyId?: string }
  | { ok: false; status: 401 | 503; message: string };

export function checkBearer(req: Request): BearerResult {
  const keys = getApiKeys();
  if (keys.length === 0) {
    if (process.env.NODE_ENV === "production") {
      return { ok: false, status: 503, message: "MCP_API_KEYS가 설정되지 않아 production에서는 거부합니다." };
    }
    console.warn("[mcp] MCP_API_KEYS 미설정: 로컬 개발 모드로 인증 없이 허용합니다.");
    return { ok: true, via: "dev" };
  }

  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return { ok: false, status: 401, message: "Bearer 인증이 필요합니다." };

  const keyId = matchApiKey(token);
  if (keyId) return { ok: true, via: "api_key", keyId };

  const claims = verifyToken(token, "access");
  if (claims) {
    const origin = originFromRequest(req);
    // aud는 이 MCP 리소스를 가리켜야 한다 (다른 서비스용 토큰 재사용 방지)
    if (claims.aud === resourceUri(origin) && claims.iss === origin) {
      return { ok: true, via: "oauth", keyId: claims.sub };
    }
  }
  return { ok: false, status: 401, message: "유효하지 않은 인증 토큰입니다." };
}

// ---------- Dynamic Client Registration ----------

export function isValidRedirectUri(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  // 로컬 개발용 localhost만 http 허용
  if (
    u.protocol === "http:" &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]")
  ) {
    return true;
  }
  return false;
}

/** client_id에서 파생한 secret. 저장 없이 token 교환 때 재계산해 검증한다. */
function derivedClientSecret(clientId: string): string | null {
  const secret = signingSecret();
  if (!secret) return null;
  return createHmac("sha256", secret).update(`client-secret:${clientId}`).digest("base64url");
}

export interface RegisterResult {
  status: number;
  body: Record<string, unknown>;
}

export function handleRegister(input: Record<string, unknown>): RegisterResult {
  const redirectUris = input.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    !redirectUris.every((u) => typeof u === "string" && isValidRedirectUri(u))
  ) {
    return {
      status: 400,
      body: {
        error: "invalid_redirect_uri",
        error_description: "redirect_uris는 https URI 목록이어야 합니다 (localhost만 http 허용).",
      },
    };
  }
  const authMethod =
    typeof input.token_endpoint_auth_method === "string"
      ? input.token_endpoint_auth_method
      : "none";
  if (authMethod !== "none" && authMethod !== "client_secret_post") {
    return {
      status: 400,
      body: {
        error: "invalid_client_metadata",
        error_description: `지원하지 않는 token_endpoint_auth_method: ${authMethod}`,
      },
    };
  }

  const clientId = `mcp-${randomBytes(16).toString("hex")}`;
  const body: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: authMethod,
    scope: DEFAULT_SCOPE,
  };
  if (typeof input.client_name === "string") body.client_name = input.client_name;
  if (authMethod === "client_secret_post") {
    const secret = derivedClientSecret(clientId);
    if (secret) {
      body.client_secret = secret;
      body.client_secret_expires_at = 0;
    }
  }
  return { status: 201, body };
}

// ---------- Authorize ----------

export interface AuthorizeParams {
  responseType: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  resource: string;
}

export function parseAuthorizeParams(
  get: (name: string) => string | null
): AuthorizeParams {
  return {
    responseType: get("response_type") ?? "",
    clientId: get("client_id") ?? "",
    redirectUri: get("redirect_uri") ?? "",
    state: get("state") ?? "",
    codeChallenge: get("code_challenge") ?? "",
    codeChallengeMethod: get("code_challenge_method") ?? "",
    scope: get("scope") ?? DEFAULT_SCOPE,
    resource: get("resource") ?? "",
  };
}

/**
 * authorize 파라미터 검증.
 * redirect_uri 자체가 잘못되면 redirect 없이 오류를 보여줘야 하고(오픈 리다이렉트 방지),
 * 나머지는 redirect_uri로 error를 돌려보낼 수 있다.
 */
export function validateAuthorizeParams(
  p: AuthorizeParams,
  origin: string
): { ok: true } | { ok: false; error: string; description: string; canRedirect: boolean } {
  if (!p.redirectUri || !isValidRedirectUri(p.redirectUri)) {
    return {
      ok: false,
      error: "invalid_request",
      description: "redirect_uri가 없거나 https가 아닙니다.",
      canRedirect: false,
    };
  }
  const bad = (error: string, description: string) =>
    ({ ok: false, error, description, canRedirect: true }) as const;
  if (p.responseType !== "code") return bad("unsupported_response_type", "response_type=code만 지원합니다.");
  if (!p.clientId) return bad("invalid_request", "client_id가 필요합니다.");
  if (!p.codeChallenge || p.codeChallengeMethod !== "S256") {
    return bad("invalid_request", "PKCE code_challenge(S256)가 필요합니다.");
  }
  if (p.resource) {
    const normalized = p.resource.replace(/\/$/, "");
    if (normalized !== resourceUri(origin) && normalized !== origin) {
      return bad("invalid_target", "resource가 이 MCP 서버를 가리키지 않습니다.");
    }
  }
  return { ok: true };
}

export function redirectWithParams(
  redirectUri: string,
  params: Record<string, string>
): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v) u.searchParams.set(k, v);
  }
  return u.toString();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 로그인 페이지: 발급받은 API 키 입력 폼. */
export function loginPageHtml(p: AuthorizeParams, errorMessage?: string): string {
  const hidden = (
    [
      ["response_type", p.responseType],
      ["client_id", p.clientId],
      ["redirect_uri", p.redirectUri],
      ["state", p.state],
      ["code_challenge", p.codeChallenge],
      ["code_challenge_method", p.codeChallengeMethod],
      ["scope", p.scope],
      ["resource", p.resource],
    ] as const
  )
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("\n      ");
  const error = errorMessage
    ? `<p style="color:#c0392b;margin:0 0 12px">${escapeHtml(errorMessage)}</p>`
    : "";
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>근무표 MCP 연결</title>
</head>
<body style="font-family:-apple-system,'Segoe UI',sans-serif;display:flex;justify-content:center;padding:48px 16px;margin:0;background:#f6f7f9">
<main style="background:#fff;border:1px solid #e2e4e8;border-radius:12px;padding:28px;max-width:360px;width:100%">
  <h1 style="font-size:18px;margin:0 0 8px">근무표 MCP 연결</h1>
  <p style="color:#555;font-size:14px;margin:0 0 20px">발급받은 API 키를 입력하면 이 앱이 근무표를 조회할 수 있게 연결됩니다.</p>
  ${error}
  <form method="post" action="/api/oauth/authorize">
      ${hidden}
    <label style="display:block;font-size:13px;color:#333;margin-bottom:6px" for="api_key">API 키</label>
    <input id="api_key" name="api_key" type="password" required autocomplete="off"
      style="width:100%;box-sizing:border-box;padding:10px;border:1px solid #ccc;border-radius:8px;font-size:14px">
    <button type="submit"
      style="width:100%;margin-top:16px;padding:11px;border:0;border-radius:8px;background:#1a56db;color:#fff;font-size:15px;cursor:pointer">연결하기</button>
  </form>
</main>
</body>
</html>`;
}

export function errorPageHtml(title: string, description: string): string {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body style="font-family:-apple-system,'Segoe UI',sans-serif;padding:48px 16px">
<h1 style="font-size:18px">${escapeHtml(title)}</h1>
<p style="color:#555">${escapeHtml(description)}</p>
</body></html>`;
}

/** 키 검증 후 authorization code 발급. 성공하면 redirect URL, 실패하면 null. */
export function issueAuthCode(
  p: AuthorizeParams,
  apiKey: string,
  origin: string
): string | null {
  const keyId = matchApiKey(apiKey.trim());
  if (!keyId) return null;
  const code = signToken(
    {
      iss: origin,
      sub: keyId,
      aud: resourceUri(origin),
      client_id: p.clientId,
      scope: p.scope || DEFAULT_SCOPE,
      token_use: "code",
      redirect_uri: p.redirectUri,
      code_challenge: p.codeChallenge,
    },
    AUTH_CODE_TTL_SEC
  );
  if (!code) return null;
  return redirectWithParams(p.redirectUri, {
    code,
    state: p.state,
    iss: origin,
  });
}

// ---------- Token ----------

export interface TokenResult {
  status: number;
  body: Record<string, unknown>;
}

function tokenError(error: string, description: string): TokenResult {
  return { status: 400, body: { error, error_description: description } };
}

function issueTokenPair(
  origin: string,
  sub: string,
  clientId: string,
  scope: string
): TokenResult {
  const access = signToken(
    {
      iss: origin,
      sub,
      aud: resourceUri(origin),
      client_id: clientId,
      scope,
      token_use: "access",
    },
    ACCESS_TOKEN_TTL_SEC
  );
  const refresh = signToken(
    {
      iss: origin,
      sub,
      aud: resourceUri(origin),
      client_id: clientId,
      scope,
      token_use: "refresh",
    },
    REFRESH_TOKEN_TTL_SEC
  );
  if (!access || !refresh) {
    return { status: 503, body: { error: "server_error", error_description: "OAuth가 설정되지 않았습니다." } };
  }
  return {
    status: 200,
    body: {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SEC,
      refresh_token: refresh,
      scope,
    },
  };
}

function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = createHash("sha256").update(verifier).digest("base64url");
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function handleTokenRequest(
  params: URLSearchParams,
  origin: string
): TokenResult {
  // client_secret_post 클라이언트면 파생 secret 검증 (public client는 생략 가능)
  const clientId = params.get("client_id") ?? "";
  const clientSecret = params.get("client_secret");
  if (clientSecret !== null) {
    const expected = derivedClientSecret(clientId);
    const a = Buffer.from(clientSecret);
    const b = Buffer.from(expected ?? "");
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
      return {
        status: 401,
        body: { error: "invalid_client", error_description: "client_secret이 올바르지 않습니다." },
      };
    }
  }

  const grantType = params.get("grant_type") ?? "";

  if (grantType === "authorization_code") {
    const code = params.get("code") ?? "";
    const claims = verifyToken(code, "code");
    if (!claims) return tokenError("invalid_grant", "authorization code가 유효하지 않거나 만료됐습니다.");
    if (claims.iss !== origin) return tokenError("invalid_grant", "issuer가 다릅니다.");
    if (clientId && claims.client_id !== clientId) {
      return tokenError("invalid_grant", "client_id가 code 발급 때와 다릅니다.");
    }
    const redirectUri = params.get("redirect_uri") ?? "";
    if (redirectUri !== claims.redirect_uri) {
      return tokenError("invalid_grant", "redirect_uri가 code 발급 때와 다릅니다.");
    }
    const verifier = params.get("code_verifier") ?? "";
    if (!claims.code_challenge || !verifyPkce(verifier, claims.code_challenge)) {
      return tokenError("invalid_grant", "PKCE code_verifier 검증에 실패했습니다.");
    }
    return issueTokenPair(origin, claims.sub, claims.client_id ?? clientId, claims.scope ?? DEFAULT_SCOPE);
  }

  if (grantType === "refresh_token") {
    const claims = verifyToken(params.get("refresh_token") ?? "", "refresh");
    if (!claims) return tokenError("invalid_grant", "refresh_token이 유효하지 않거나 만료됐습니다.");
    if (claims.iss !== origin) return tokenError("invalid_grant", "issuer가 다릅니다.");
    if (clientId && claims.client_id !== clientId) {
      return tokenError("invalid_grant", "client_id가 토큰 발급 때와 다릅니다.");
    }
    // 회전: 새 refresh_token을 발급한다. stateless라 옛 토큰을 서버에서
    // 폐기할 수는 없고 만료(30일)까지 유효하다.
    return issueTokenPair(origin, claims.sub, claims.client_id ?? clientId, claims.scope ?? DEFAULT_SCOPE);
  }

  return tokenError("unsupported_grant_type", `지원하지 않는 grant_type: ${grantType || "(없음)"}`);
}

// ---------- 공통 응답 헤더 ----------

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
};
