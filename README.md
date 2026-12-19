This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

---

## 근무표 MCP 서버 (프로토타입)

기존 월간 근무표 앱에 Streamable HTTP MCP 엔드포인트 `/api/mcp`를 추가한
로컬 프로토타입이다. 읽기 전용 도구 6개를 제공한다.

| 도구 | 설명 |
| --- | --- |
| `get_shift` | 이름+날짜 근무 조회. 구분(주간/야간/휴무/비번), 출근·퇴근 시각, 근무 내용 요약. 비번 날은 전날 야간 아침 퇴근 연결 |
| `search_schedule` | 기간(최대 62일) 근무표 검색. 이름 부분 일치·직종 필터 |
| `find_by_turn` | 특정 날짜에 특정 근무 코드를 맡은 사람 찾기 |
| `next_day_off` | 다음 휴무일 찾기 (비번은 건너뜀) |
| `explain_shift_code` | 근무 코드 설명. 날짜를 주면 토·일·공휴일 31~37 전환 반영 |
| `get_shift_detail` | `dia` 시간표 상세 (출근, 전반/후반사업, 열차 번호, 퇴근, 총근무/야간시간, 다이어그램 URL) |

### 구현 방식

공식 `@modelcontextprotocol/sdk` 대신 의존성 없는 JSON-RPC 2.0 구현을 택했다.
프로토타입 단계에서는 Next.js route handler에 stateless POST만으로 붙이는 편이
단순하고, 세션·SSE가 필요해지는 시점에 SDK로 교체하기 쉽기 때문이다.
`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`을 지원한다.

근무 분류 규칙과 시간표 테이블 선택(주간 평일/토/휴일, 야간 평평·평휴·휴평·휴휴·
토휴·휴토·평토, 공휴일 판정이 토요일보다 우선)은 `lib/mcp/shift.ts`에 있고,
도구 로직은 `lib/mcp/tools.ts`, Supabase 접근은 `lib/mcp/data.ts`에 있다.

### 환경변수

| 변수 | 설명 |
| --- | --- |
| `SUPABASE_URL` | 서버용 Supabase URL (없으면 `NEXT_PUBLIC_SUPABASE_URL` 폴백) |
| `SUPABASE_SERVICE_ROLE_KEY` | 서버 전용 키. 클라이언트에 노출 금지 (없으면 anon 키 폴백) |
| `MCP_API_KEYS` | 콤마로 구분한 Bearer API 키 목록. 미설정 시 로컬 개발만 경고와 함께 허용, production은 거부. OAuth 로그인 키로도 쓰임 |
| `OAUTH_SIGNING_SECRET` | (선택) OAuth 토큰 서명 비밀. 없으면 `MCP_API_KEYS`에서 파생하므로, 키를 교체하면 발급된 토큰이 모두 무효화됨 |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 기존 프론트엔드용 |

실제 키는 `.env.local`에만 넣고 커밋하지 않는다 (`.gitignore`가 `.env*`를 막고 있다).

### 로컬 실행

```bash
npm install
npm run dev   # http://localhost:3000/api/mcp
npm test      # 분류·테이블 선택·파싱·도구 단위 테스트 (Supabase 없이 fixture로 실행)
npm run lint
npm run build
```

### curl 테스트

```bash
export MCP_KEY="발급받은-키"   # 로컬에서 MCP_API_KEYS를 설정한 경우

# initialize
curl -s -X POST http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $MCP_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'

# tools/list
curl -s -X POST http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $MCP_KEY" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# tools/call (예: 특정 날짜 근무 조회)
curl -s -X POST http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $MCP_KEY" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_shift","arguments":{"name":"홍길동","date":"2026-12-21"}}}'
```

### 클라이언트 연결 예시

배포 후 주소는 `https://dongseoung-month-cowoker.vercel.app/api/mcp`가 된다.
Streamable HTTP를 지원하는 MCP 클라이언트(Claude, ChatGPT, Cursor, VS Code Copilot 등)에서
원격 MCP 서버로 등록하고 `Authorization: Bearer <키>` 헤더를 설정한다.
클라이언트별 요금제·워크스페이스 정책에 따라 커스텀 MCP 등록이 막힐 수 있다.

```json
{
  "mcpServers": {
    "dongseoung-schedule": {
      "url": "https://dongseoung-month-cowoker.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer <발급받은-키>" }
    }
  }
}
```

### OAuth 인증 (모바일 앱 커스텀 커넥터용)

Claude/ChatGPT/Gemini 모바일 앱은 API 키 헤더 입력란이 없고 OAuth만 지원하므로,
MCP Authorization 스펙(2025-06-18)에 맞춘 OAuth 2.1을 API 키 방식과 병행한다.
로그인 수단은 발급받은 API 키 입력이다. DB 없는 stateless 구현으로,
토큰은 HMAC 서명 JWT(HS256)다 (`lib/mcp/oauth.ts`).

| 엔드포인트 | 설명 |
| --- | --- |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 메타데이터 (`/api/mcp` 경로 변형도 지원) |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 메타데이터 |
| `POST /api/oauth/register` | Dynamic Client Registration. 저장 없이 client_id 발급 (public client, PKCE 필수) |
| `GET /api/oauth/authorize` | API 키 입력 로그인 페이지 |
| `POST /api/oauth/authorize` | 키 검증 후 authorization code(5분)를 redirect |
| `POST /api/oauth/token` | code 교환(PKCE S256 검증) / refresh_token 갱신(회전) |

- access_token 1시간, refresh_token 30일. stateless라 refresh 회전 후에도
  옛 토큰은 만료까지 유효하다 (서버 폐기 불가).
- `/api/mcp`는 Bearer에 API 키 또는 OAuth access_token 둘 다 받는다.
  401 응답에는 `WWW-Authenticate: Bearer resource_metadata="..."`가 붙어
  클라이언트 디스커버리가 동작한다.
- redirect_uri는 https만 허용한다 (localhost만 http 예외).
- `client_secret_post` 클라이언트(Gemini 등)용으로 등록 시 client_id에서
  파생한 secret을 발급하고 token 교환 때 검증한다.

### 남은 결정·다음 단계

- **조회 범위**: 전체 동료 조회 허용 여부, 본인만/직종 내 등 범위 확정 필요
- **키 발급·전달**: 누가 발급하고 어떻게 전달·회수할지 (현재는 env 목록 방식)
- **anon 키/RLS 점검**: `dia`, `holidays`, RPC가 anon 키로 직접 읽히는지 확인하고,
  읽힌다면 RLS/RPC 권한을 조인 뒤 service role로만 접근하게 해야 한다
- 대체공휴일이 `holidays` 테이블에 포함되는지 데이터로 확인 필요
