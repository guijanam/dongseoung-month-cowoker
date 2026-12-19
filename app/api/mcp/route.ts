// Streamable HTTP MCP 엔드포인트 (JSON-RPC 2.0, 의존성 없는 구현)
// 프로토타입: stateless 모드. 세션/SSE 없이 POST 요청-응답만 처리한다.
// 인증: Bearer에 API 키(MCP_API_KEYS) 또는 OAuth access_token (lib/mcp/oauth.ts).
import { supabaseDataSource } from "@/lib/mcp/data";
import { TOOL_DEFS, callTool } from "@/lib/mcp/tools";
import {
  checkBearer,
  originFromRequest,
  wwwAuthenticateHeader,
} from "@/lib/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "dongseoung-schedule-mcp", version: "0.1.0" };

function authFailure(req: Request): Response | null {
  const auth = checkBearer(req);
  if (auth.ok) return null;
  const headers: Record<string, string> = {};
  if (auth.status === 401) {
    // MCP 클라이언트가 OAuth 디스커버리를 시작할 수 있게 메타데이터 위치를 알린다.
    headers["WWW-Authenticate"] = wwwAuthenticateHeader(originFromRequest(req));
  }
  return Response.json(rpcError(null, -32001, auth.message), {
    status: auth.status,
    headers,
  });
}

// ---------- JSON-RPC 처리 ----------

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: JsonRpcRequest["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function handleOne(req: JsonRpcRequest): Promise<object | null> {
  const { id, method, params } = req;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case "initialize": {
      const clientVersion = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
      return rpcResult(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(clientVersion)
          ? clientVersion
          : "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          "동대문승무소 근무표 조회 MCP입니다. 이름과 날짜로 근무 구분·출근/퇴근 시각·근무 내용을 조회할 수 있습니다. 시간표가 미등록이면 시각을 추정하지 마세요.",
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOL_DEFS });
    case "tools/call": {
      const toolName = typeof params?.name === "string" ? params.name : "";
      const args = (params?.arguments as Record<string, unknown>) ?? {};
      if (!TOOL_DEFS.some((t) => t.name === toolName)) {
        return rpcError(id, -32602, `알 수 없는 도구: ${toolName}`);
      }
      try {
        const result = await callTool(supabaseDataSource, toolName, args);
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
          isError: false,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return rpcResult(id, {
          content: [{ type: "text", text: `오류: ${message}` }],
          isError: true,
        });
      }
    }
    default:
      if (isNotification) return null;
      return rpcError(id, -32601, `지원하지 않는 메서드: ${method ?? "(없음)"}`);
  }
}

export async function POST(req: Request): Promise<Response> {
  const failure = authFailure(req);
  if (failure) return failure;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(rpcError(null, -32700, "JSON 파싱 오류"), { status: 400 });
  }

  const requests = Array.isArray(body) ? body : [body];
  const responses: object[] = [];
  for (const r of requests) {
    const res = await handleOne(r as JsonRpcRequest);
    if (res) responses.push(res);
  }
  if (responses.length === 0) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? responses : responses[0]);
}

export async function GET(req: Request): Promise<Response> {
  // 인증 없는 GET 프로브에도 401 + WWW-Authenticate를 돌려줘 디스커버리를 돕는다.
  const failure = authFailure(req);
  if (failure) return failure;
  return Response.json(
    rpcError(null, -32000, "이 프로토타입은 stateless POST만 지원합니다 (SSE 없음)."),
    { status: 405 }
  );
}
