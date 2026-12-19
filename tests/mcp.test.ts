import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyShift,
  dayKind,
  parseDia,
  parseSegment,
  selectTypeName,
} from "../lib/mcp/shift";
import { callTool } from "../lib/mcp/tools";
import type { McpDataSource } from "../lib/mcp/data";
import type { DiaRow, ScheduleRecordLike } from "../lib/mcp/shift";

const NONE = new Set<string>();

// 2026-12-18 금, 19 토, 20 일, 21 월

test("분류: 주간/야간/대근/38 미등록", () => {
  assert.equal(classifyShift("1", "2026-12-21", NONE).category, "주간");
  assert.equal(classifyShift("37", "2026-12-21", NONE).category, "주간");
  assert.equal(classifyShift("대3", "2026-12-21", NONE).category, "주간");
  assert.equal(classifyShift("39", "2026-12-21", NONE).category, "야간");
  assert.equal(classifyShift("61", "2026-12-21", NONE).category, "야간");
  assert.equal(classifyShift("대14", "2026-12-21", NONE).category, "야간");
  assert.equal(classifyShift("38", "2026-12-21", NONE).category, "미등록");
  const reserve = classifyShift("대4", "2026-12-21", NONE);
  assert.equal(reserve.category, "주간");
  assert.ok(reserve.note?.includes("추가 대비"));
});

test("분류: 휴가 오버레이와 휴 표시가 최우선", () => {
  assert.equal(classifyShift("39", "2026-12-21", NONE, "vacation").category, "휴무");
  assert.equal(classifyShift("휴", "2026-12-21", NONE).category, "휴무");
  assert.equal(classifyShift("12휴", "2026-12-21", NONE).category, "휴무");
});

test("분류: 비번은 휴무와 별도", () => {
  assert.equal(classifyShift("~", "2026-12-21", NONE).category, "비번");
  assert.equal(classifyShift("45~", "2026-12-21", NONE).category, "비번");
});

test("분류: 토·일·공휴일 31~37 휴무 전환", () => {
  assert.equal(classifyShift("31", "2026-12-19", NONE).category, "휴무"); // 토
  assert.equal(classifyShift("37", "2026-12-20", NONE).category, "휴무"); // 일
  assert.equal(classifyShift("31", "2026-12-21", NONE).category, "주간"); // 월
  const holiday = new Set(["2026-12-21"]);
  assert.equal(classifyShift("31", "2026-12-21", holiday).category, "휴무");
  assert.equal(classifyShift("30", "2026-12-19", NONE).category, "주간"); // 30은 전환 없음
});

test("날짜 종류: 공휴일 > 토요일, 일요일은 휴일", () => {
  assert.equal(dayKind("2026-12-19", NONE), "토요일");
  assert.equal(dayKind("2026-12-19", new Set(["2026-12-19"])), "휴일");
  assert.equal(dayKind("2026-12-20", NONE), "휴일");
  assert.equal(dayKind("2026-12-21", NONE), "평일");
});

test("테이블 선택: 주간 평일/토/휴일", () => {
  assert.equal(selectTypeName("주간", "2026-12-21", NONE), "평일");
  assert.equal(selectTypeName("주간", "2026-12-19", NONE), "토");
  assert.equal(selectTypeName("주간", "2026-12-20", NONE), "휴일");
  assert.equal(selectTypeName("주간", "2026-12-19", new Set(["2026-12-19"])), "휴일");
});

test("테이블 선택: 야간 조합과 경계 경우", () => {
  assert.equal(selectTypeName("야간", "2026-12-21", NONE), "평평"); // 월→화
  assert.equal(selectTypeName("야간", "2026-12-18", NONE), "평토"); // 금→토
  assert.equal(selectTypeName("야간", "2026-12-19", NONE), "토휴"); // 토→일
  assert.equal(selectTypeName("야간", "2026-12-20", NONE), "휴평"); // 일→월
  // 공휴일인 토요일 야간은 토휴가 아니라 휴휴
  assert.equal(
    selectTypeName("야간", "2026-12-19", new Set(["2026-12-19"])),
    "휴휴"
  );
  // 다음날 토요일이 공휴일인 금요일 야간은 평토가 아니라 평휴
  assert.equal(
    selectTypeName("야간", "2026-12-18", new Set(["2026-12-19"])),
    "평휴"
  );
  // 평일 공휴일 전날 야간
  assert.equal(
    selectTypeName("야간", "2026-12-21", new Set(["2026-12-22"])),
    "평휴"
  );
});

test("구간 파싱: 기호와 방향", () => {
  const seg = parseSegment("06:54-09:46🔽", "2043 2077 1927", "전반사업")!;
  assert.equal(seg.start, "06:54");
  assert.equal(seg.end, "09:46");
  assert.equal(seg.direction, "외선");
  assert.deepEqual(seg.markers, ["내선입고"]);
  assert.deepEqual(seg.trains, ["2043", "2077", "1927"]);

  const seg2 = parseSegment("성09:19#11:39신", "2108 2146", "전반사업")!;
  assert.equal(seg2.direction, "내선");
  assert.deepEqual(seg2.markers, ["성수역 교대", "신도림역 교대"]);

  const seg3 = parseSegment("🟡05:49#07:13", "2926 2030", "후반사업")!;
  assert.deepEqual(seg3.markers, ["내선출고"]);
  assert.equal(seg3.end, "07:13");

  assert.equal(parseSegment(null, null, "전반사업"), null);
  assert.equal(parseSegment("", "", "전반사업"), null);
  assert.equal(parseSegment("null", "null", "전반사업"), null);
});

test("dia 파싱: 야간 39번 예시", () => {
  const row: DiaRow = {
    dia_id: "39",
    type_name: "평평",
    work_time: "16:19",
    first_time: "16:49#20:16🔻",
    num_tr1: "2286 2324 2378 2931",
    second_time: "🟡05:49#07:13",
    num_tr2: "2926 2030",
    total_time: "11:56",
    night_time: "04:32",
    third_time: "http://example.invalid/diagram.jpeg",
  };
  const d = parseDia(row);
  assert.equal(d.report_time, "16:19");
  assert.equal(d.end_time, "07:13");
  assert.equal(d.first_segment?.direction, "내선");
  assert.deepEqual(d.first_segment?.markers, ["외선입고"]);
  assert.ok(d.summary.includes("평평"));
});

test("dia 파싱: 대근 빈 값 (null/빈 문자열)", () => {
  const d = parseDia({
    dia_id: "대11",
    type_name: "평평",
    work_time: "17:00",
    first_time: "",
    num_tr1: "",
    num_tr2: null,
    second_time: "07:30",
    total_time: null,
    night_time: "04:00",
    third_time: null,
  });
  assert.equal(d.first_segment, null);
  assert.equal(d.end_time, "07:30");
  assert.ok(d.summary.includes("대기"));
});

// ---------- 도구 테스트 (fixture 데이터 소스) ----------

const SCHEDULE: ScheduleRecordLike[] = [
  { name: "가나다", date: "2026-12-21", turn: "39", staff_position: "기관사" },
  { name: "가나다", date: "2026-12-22", turn: "~", staff_position: "기관사" },
  { name: "가나다", date: "2026-12-23", turn: "휴", staff_position: "기관사" },
  { name: "라마바", date: "2026-12-21", turn: "31", staff_position: "차장" },
  { name: "라마바", date: "2026-12-19", turn: "31", staff_position: "차장" },
];

const DIA: Record<string, DiaRow> = {
  "평평:39": {
    dia_id: "39",
    type_name: "평평",
    work_time: "16:19",
    first_time: "16:49#20:16🔻",
    num_tr1: "2286 2324",
    second_time: "🟡05:49#07:13",
    num_tr2: "2926 2030",
    total_time: "11:56",
    night_time: "04:32",
    third_time: null,
  },
};

const fakeDs: McpDataSource = {
  async getSchedule(start, end) {
    return SCHEDULE.filter((r) => r.date >= start && r.date <= end);
  },
  async getHolidays() {
    return new Set<string>();
  },
  async getDia(typeName, diaId) {
    return DIA[`${typeName}:${diaId}`] ?? null;
  },
};

test("get_shift: 야간 근무와 시간표 요약", async () => {
  const res = (await callTool(fakeDs, "get_shift", {
    name: "가나다",
    date: "2026-12-21",
  })) as { found: boolean; shifts: Array<Record<string, unknown>> };
  assert.equal(res.found, true);
  assert.equal(res.shifts[0].category, "야간");
  const tt = res.shifts[0].timetable as Record<string, unknown>;
  assert.equal(tt.type_name, "평평");
  assert.equal(tt.report_time, "16:19");
  assert.equal(tt.end_time, "07:13");
});

test("get_shift: 비번 날 전날 야간 아침 퇴근 연결", async () => {
  const res = (await callTool(fakeDs, "get_shift", {
    name: "가나다",
    date: "2026-12-22",
  })) as { shifts: Array<Record<string, unknown>> };
  assert.equal(res.shifts[0].category, "비번");
  const prev = res.shifts[0].previous_night as Record<string, unknown>;
  assert.equal(prev.morning_end_time, "07:13");
});

test("next_day_off: 비번을 건너뛰고 휴무를 찾음", async () => {
  const res = (await callTool(fakeDs, "next_day_off", {
    name: "가나다",
    from_date: "2026-12-21",
  })) as Record<string, unknown>;
  assert.equal(res.found, true);
  assert.equal(res.next_day_off, "2026-12-23"); // 22일 비번은 제외
});

test("find_by_turn / explain_shift_code / get_shift_detail", async () => {
  const found = (await callTool(fakeDs, "find_by_turn", {
    turn: "39",
    date: "2026-12-21",
  })) as Record<string, unknown>;
  assert.equal(found.count, 1);

  const sat = (await callTool(fakeDs, "explain_shift_code", {
    turn: "31",
    date: "2026-12-19",
  })) as Record<string, unknown>;
  assert.equal(sat.category, "휴무");

  const detail = (await callTool(fakeDs, "get_shift_detail", {
    turn: "39",
    date: "2026-12-21",
  })) as Record<string, unknown>;
  assert.equal(detail.type_name, "평평");

  const missing = (await callTool(fakeDs, "get_shift_detail", {
    turn: "40",
    date: "2026-12-21",
  })) as { timetable: Record<string, unknown> };
  assert.equal(missing.timetable.registered, false);
});
