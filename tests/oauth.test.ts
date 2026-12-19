import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "crypto";
import {
  authorizationServerMetadata,
  checkBearer,
  handleRegister,
  handleTokenRequest,
  issueAuthCode,
  loginPageHtml,
  parseAuthorizeParams,
  protectedResourceMetadata,
  signToken,
  validateAuthorizeParams,
  verifyToken,
  wwwAuthenticateHeader,
  type AuthorizeParams,
} from "../lib/mcp/oauth";

const ORIGIN = "https://example.test";
const TEST_KEY = "test-key-for-unit-tests-only";
process.env.MCP_API_KEYS = `${TEST_KEY},second-test-key`;
delete process.env.OAUTH_SIGNING_SECRET;

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function authorizeParams(challenge: string): AuthorizeParams {
  return {
    responseType: "code",
    clientId: "mcp-test-client",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    state: "state-123",
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
    scope: "mcp",
    resource: `${ORIGIN}/api/mcp`,
  };
}

function bearerReq(token?: string): Request {
  return new Request(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("메타데이터: protected resource / authorization server", () => {
  const pr = protectedResourceMetadata(ORIGIN);
  assert.equal(pr.resource, `${ORIGIN}/api/mcp`);
  assert.deepEqual(pr.authorization_servers, [ORIGIN]);

  const as = authorizationServerMetadata(ORIGIN);
  assert.equal(as.issuer, ORIGIN);
  assert.equal(as.authorization_endpoint, `${ORIGIN}/api/oauth/authorize`);
  assert.equal(as.token_endpoint, `${ORIGIN}/api/oauth/token`);
  assert.equal(as.registration_endpoint, `${ORIGIN}/api/oauth/register`);
  assert.deepEqual(as.response_types_supported, ["code"]);
  assert.deepEqual(as.grant_types_supported, ["authorization_code", "refresh_token"]);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ["none", "client_secret_post"]);

  assert.equal(
    wwwAuthenticateHeader(ORIGIN),
    `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`
  );
});

test("register: client_id 발급, 잘못된 redirect_uri 거부", () => {
  const ok = handleRegister({
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    client_name: "Claude",
    token_endpoint_auth_method: "none",
  });
  assert.equal(ok.status, 201);
  assert.ok(typeof ok.body.client_id === "string" && ok.body.client_id.length > 0);
  assert.equal(ok.body.client_secret, undefined);

  const confidential = handleRegister({
    redirect_uris: ["https://gemini.google.com/callback"],
    token_endpoint_auth_method: "client_secret_post",
  });
  assert.equal(confidential.status, 201);
  assert.ok(typeof confidential.body.client_secret === "string");

  const bad = handleRegister({ redirect_uris: ["http://evil.example/cb"] });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "invalid_redirect_uri");

  const localhost = handleRegister({ redirect_uris: ["http://localhost:3000/cb"] });
  assert.equal(localhost.status, 201);
});

test("authorize 파라미터 검증: PKCE 필수, resource 확인", () => {
  const { challenge } = pkce();
  assert.equal(validateAuthorizeParams(authorizeParams(challenge), ORIGIN).ok, true);

  const noPkce = { ...authorizeParams(challenge), codeChallenge: "", codeChallengeMethod: "" };
  const v1 = validateAuthorizeParams(noPkce, ORIGIN);
  assert.equal(v1.ok, false);

  const badRedirect = { ...authorizeParams(challenge), redirectUri: "http://evil.example/cb" };
  const v2 = validateAuthorizeParams(badRedirect, ORIGIN);
  assert.equal(v2.ok, false);
  if (!v2.ok) assert.equal(v2.canRedirect, false);

  const badResource = { ...authorizeParams(challenge), resource: "https://other.example/api/mcp" };
  assert.equal(validateAuthorizeParams(badResource, ORIGIN).ok, false);
});

test("로그인 폼: 키 입력란과 hidden 파라미터, 오류 표시", () => {
  const { challenge } = pkce();
  const html = loginPageHtml(authorizeParams(challenge), "API 키가 올바르지 않습니다.");
  assert.ok(html.includes('name="api_key"'));
  assert.ok(html.includes('name="code_challenge"'));
  assert.ok(html.includes("올바르지 않습니다"));
  assert.ok(!html.includes(TEST_KEY));
});

test("전체 흐름: authorize → code → token → access_token 인증 → refresh 회전", () => {
  const { verifier, challenge } = pkce();
  const params = authorizeParams(challenge);

  // 잘못된 키는 code를 발급하지 않는다
  assert.equal(issueAuthCode(params, "wrong-key", ORIGIN), null);

  const redirect = issueAuthCode(params, TEST_KEY, ORIGIN);
  assert.ok(redirect);
  const url = new URL(redirect);
  assert.equal(url.searchParams.get("state"), "state-123");
  assert.equal(url.searchParams.get("iss"), ORIGIN);
  const code = url.searchParams.get("code")!;
  assert.ok(code);
  assert.ok(!code.includes(TEST_KEY));

  const tokenRes = handleTokenRequest(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
      code_verifier: verifier,
    }),
    ORIGIN
  );
  assert.equal(tokenRes.status, 200);
  assert.equal(tokenRes.body.token_type, "Bearer");
  assert.equal(tokenRes.body.expires_in, 3600);
  const access = tokenRes.body.access_token as string;
  const refresh = tokenRes.body.refresh_token as string;

  // access_token으로 /api/mcp 인증 통과
  const auth = checkBearer(bearerReq(access));
  assert.equal(auth.ok, true);
  if (auth.ok) assert.equal(auth.via, "oauth");

  // refresh 회전
  const refreshed = handleTokenRequest(
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: params.clientId,
    }),
    ORIGIN
  );
  assert.equal(refreshed.status, 200);
  assert.notEqual(refreshed.body.refresh_token, refresh);
  assert.equal(checkBearer(bearerReq(refreshed.body.access_token as string)).ok, true);
});

test("잘못된 PKCE verifier / redirect_uri 불일치 거부", () => {
  const { challenge } = pkce();
  const params = authorizeParams(challenge);
  const redirect = issueAuthCode(params, TEST_KEY, ORIGIN)!;
  const code = new URL(redirect).searchParams.get("code")!;

  const badVerifier = handleTokenRequest(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
      code_verifier: randomBytes(32).toString("base64url"),
    }),
    ORIGIN
  );
  assert.equal(badVerifier.status, 400);
  assert.equal(badVerifier.body.error, "invalid_grant");

  const { verifier } = pkce();
  const badRedirect = handleTokenRequest(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: "https://claude.ai/other",
      client_id: params.clientId,
      code_verifier: verifier,
    }),
    ORIGIN
  );
  assert.equal(badRedirect.status, 400);
});

test("만료 토큰 / 위조 토큰 / 용도 불일치 거부", () => {
  const now = Math.floor(Date.now() / 1000);
  const expired = signToken(
    { iss: ORIGIN, sub: "abc", aud: `${ORIGIN}/api/mcp`, token_use: "access" },
    -10,
    now
  )!;
  assert.equal(verifyToken(expired, "access", now), null);
  assert.equal(checkBearer(bearerReq(expired)).ok, false);

  const refresh = signToken(
    { iss: ORIGIN, sub: "abc", aud: `${ORIGIN}/api/mcp`, token_use: "refresh" },
    3600,
    now
  )!;
  // refresh_token을 access_token 자리에 쓰면 거부
  assert.equal(checkBearer(bearerReq(refresh)).ok, false);

  const [h, p] = refresh.split(".");
  const forged = `${h}.${p}.${randomBytes(32).toString("base64url")}`;
  assert.equal(verifyToken(forged, "refresh", now), null);

  // 다른 리소스용 access_token 거부
  const otherAud = signToken(
    { iss: ORIGIN, sub: "abc", aud: "https://other.example/api/mcp", token_use: "access" },
    3600,
    now
  )!;
  assert.equal(checkBearer(bearerReq(otherAud)).ok, false);
});

test("기존 API 키 Bearer 인증 회귀", () => {
  const ok = checkBearer(bearerReq(TEST_KEY));
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.via, "api_key");

  assert.equal(checkBearer(bearerReq("second-test-key")).ok, true);

  const missing = checkBearer(bearerReq());
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.status, 401);

  const wrong = checkBearer(bearerReq("not-a-key"));
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.equal(wrong.status, 401);
});

test("client_secret_post: 파생 secret 검증", () => {
  const reg = handleRegister({
    redirect_uris: ["https://gemini.google.com/callback"],
    token_endpoint_auth_method: "client_secret_post",
  });
  const clientId = reg.body.client_id as string;
  const clientSecret = reg.body.client_secret as string;

  const { verifier, challenge } = pkce();
  const params = { ...authorizeParams(challenge), clientId, redirectUri: "https://gemini.google.com/callback" };
  const code = new URL(issueAuthCode(params, TEST_KEY, ORIGIN)!).searchParams.get("code")!;

  const badSecret = handleTokenRequest(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: params.redirectUri,
      client_id: clientId,
      client_secret: "wrong-secret",
      code_verifier: verifier,
    }),
    ORIGIN
  );
  assert.equal(badSecret.status, 401);
  assert.equal(badSecret.body.error, "invalid_client");

  const good = handleTokenRequest(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: params.redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: verifier,
    }),
    ORIGIN
  );
  assert.equal(good.status, 200);
});

test("parseAuthorizeParams: 쿼리 파싱 기본값", () => {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: "c1",
    redirect_uri: "https://claude.ai/cb",
    code_challenge: "abc",
    code_challenge_method: "S256",
  });
  const p = parseAuthorizeParams((n) => q.get(n));
  assert.equal(p.clientId, "c1");
  assert.equal(p.scope, "mcp");
  assert.equal(p.state, "");
});
