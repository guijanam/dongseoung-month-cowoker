// 근무 분류·시간표 테이블 선택·dia 구간 파싱 (순수 로직, DB 의존 없음)

export type ShiftCategory = "주간" | "야간" | "휴무" | "비번" | "미등록";
export type DayKind = "평일" | "토요일" | "휴일";

export interface ScheduleRecordLike {
  name: string;
  date: string;
  turn: string;
  staff_position: string;
  leave?: boolean | null;
  override_kind?: "input" | "swap" | "vacation" | null;
}

export interface DiaRow {
  dia_id: string;
  office_name?: string | null;
  type_name: string;
  work_time?: string | null;
  first_time?: string | null;
  second_time?: string | null;
  num_tr1?: string | null;
  num_tr2?: string | null;
  total_time?: string | null;
  night_time?: string | null;
  third_time?: string | null;
}

export interface Classification {
  category: ShiftCategory;
  /** 정규화된 근무 코드 (예: "39", "대11"). 없으면 null */
  code: string | null;
  reason: string;
  note?: string;
}

// ---------- 날짜 유틸 (타임존 영향 없이 yyyy-MM-dd 처리) ----------

export function parseDate(dateStr: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) throw new Error(`날짜 형식이 올바르지 않습니다 (yyyy-MM-dd): ${dateStr}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
}

export function formatDate(d: Date): string {
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

export function addDays(dateStr: string, days: number): string {
  const d = parseDate(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return formatDate(d);
}

/** 0=일 ... 6=토 */
export function dayOfWeek(dateStr: string): number {
  return parseDate(dateStr).getUTCDay();
}

export function isValidDateStr(s: unknown): s is string {
  if (typeof s !== "string") return false;
  try {
    return formatDate(parseDate(s)) === s.trim();
  } catch {
    return false;
  }
}

// ---------- 날짜 종류 판정: 공휴일 > 토요일 > 평일, 일요일은 휴일 ----------

export function dayKind(dateStr: string, holidays: ReadonlySet<string>): DayKind {
  if (holidays.has(dateStr)) return "휴일";
  const dow = dayOfWeek(dateStr);
  if (dow === 0) return "휴일";
  if (dow === 6) return "토요일";
  return "평일";
}

/** 토·일·공휴일 여부 (31~37 휴무 전환 판정용) */
export function isWeekendOrHoliday(
  dateStr: string,
  holidays: ReadonlySet<string>
): boolean {
  const dow = dayOfWeek(dateStr);
  return dow === 0 || dow === 6 || holidays.has(dateStr);
}

// ---------- 근무 코드 추출 ----------

export function extractCode(turn: string): string | null {
  const m = /(대\d+|\d+)/.exec(turn ?? "");
  return m ? m[1] : null;
}

const DAY_CODES = new Set<string>([
  ...Array.from({ length: 37 }, (_, i) => String(i + 1)),
  "대1",
  "대2",
  "대3",
]);
const DAY_RESERVE_CODES = new Set(["대4", "대5"]); // dia 추가 대비 행
const NIGHT_CODES = new Set<string>([
  ...Array.from({ length: 61 - 39 + 1 }, (_, i) => String(39 + i)),
  "대11",
  "대12",
  "대13",
  "대14",
]);
const WEEKEND_OFF_CODES = new Set(["31", "32", "33", "34", "35", "36", "37"]);

/**
 * 분류 순서: 휴가 → 비번 → 토·일·공휴일 31~37 전환 → 주간/야간 → 미등록
 */
export function classifyShift(
  turn: string,
  dateStr: string,
  holidays: ReadonlySet<string>,
  overrideKind?: string | null
): Classification {
  const raw = (turn ?? "").trim();
  const code = extractCode(raw);

  if (overrideKind === "vacation") {
    return { category: "휴무", code, reason: "휴가(오버레이)로 등록된 근무" };
  }
  if (raw.includes("휴")) {
    return { category: "휴무", code, reason: "휴/휴가 표시가 있는 근무" };
  }
  if (raw.includes("~")) {
    return {
      category: "비번",
      code,
      reason: "전날 야간 근무 후 비번 (그날 자체도 근무 단위, 보통 아침 퇴근)",
    };
  }
  if (code && WEEKEND_OFF_CODES.has(code) && isWeekendOrHoliday(dateStr, holidays)) {
    return {
      category: "휴무",
      code,
      reason: `토·일·공휴일에는 ${code}번이 휴무로 전환됨`,
    };
  }
  if (code && DAY_CODES.has(code)) {
    return { category: "주간", code, reason: "주간 근무 코드 (1~37, 대1~대3)" };
  }
  if (code && DAY_RESERVE_CODES.has(code)) {
    return {
      category: "주간",
      code,
      reason: "주간 근무 코드",
      note: `${code}는 dia에 추가 대비로 미리 있는 행입니다. 실제 운용 코드인지 확인이 필요합니다.`,
    };
  }
  if (code && NIGHT_CODES.has(code)) {
    return { category: "야간", code, reason: "야간 근무 코드 (39~61, 대11~대14)" };
  }
  return {
    category: "미등록",
    code,
    reason:
      code === "38"
        ? "38번은 존재하지 않는 번호입니다. 데이터 오류 또는 미등록 코드로 보입니다."
        : `알 수 없는 근무 코드입니다: ${raw || "(빈 값)"}`,
  };
}

// ---------- 시간표 테이블(type_name) 선택 ----------

/**
 * 주간: 평일→"평일", 토요일→"토", 휴일(일·공휴일)→"휴일"
 * 야간: 시작일+다음날 조합 (평/휴/토). 공휴일 판정이 토요일보다 우선하므로
 *       공휴일인 토요일 야간은 휴휴, 다음날 토요일이 공휴일인 금요일 야간은 평휴.
 */
export function selectTypeName(
  category: "주간" | "야간",
  dateStr: string,
  holidays: ReadonlySet<string>
): string {
  const kind = dayKind(dateStr, holidays);
  if (category === "주간") {
    if (kind === "평일") return "평일";
    if (kind === "토요일") return "토";
    return "휴일";
  }
  const short = (k: DayKind) => (k === "평일" ? "평" : k === "토요일" ? "토" : "휴");
  const nextKind = dayKind(addDays(dateStr, 1), holidays);
  return `${short(kind)}${short(nextKind)}`;
}

// ---------- dia 구간 문자열 파싱 ----------

const MARKERS: Array<[string, string]> = [
  ["🔽", "내선입고"],
  ["🔻", "외선입고"],
  ["🟡", "내선출고"],
  ["🔴", "외선출고"],
  ["👋", "승조바뀜"],
  ["성", "성수역 교대"],
  ["신", "신도림역 교대"],
];

export interface Segment {
  raw: string;
  start: string | null;
  end: string | null;
  /** 내선(#) / 외선(-) / null */
  direction: "내선" | "외선" | null;
  markers: string[];
  trains: string[];
  summary: string;
}

function clean(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = String(v).trim();
  return t === "" || t.toLowerCase() === "null" ? null : t;
}

export function parseSegment(
  timeStr: string | null | undefined,
  trainsStr: string | null | undefined,
  label: string
): Segment | null {
  const raw = clean(timeStr);
  if (!raw) return null;
  const times = raw.match(/\d{1,2}:\d{2}/g) ?? [];
  const markers = MARKERS.filter(([sym]) => raw.includes(sym)).map(([, name]) => name);
  let direction: Segment["direction"] = null;
  if (raw.includes("#")) direction = "내선";
  else if (times.length >= 2 && raw.includes("-")) direction = "외선";
  const trains = (clean(trainsStr) ?? "").split(/\s+/).filter(Boolean);

  const parts: string[] = [label];
  if (times.length >= 2) parts.push(`${times[0]}~${times[times.length - 1]}`);
  else if (times.length === 1) parts.push(times[0]);
  if (direction) parts.push(direction);
  if (trains.length) parts.push(`열차 ${trains.join("·")}`);
  if (markers.length) parts.push(markers.join(", "));

  return {
    raw,
    start: times[0] ?? null,
    end: times.length ? times[times.length - 1] : null,
    direction,
    markers,
    trains,
    summary: parts.join(" "),
  };
}

export interface DiaDetail {
  type_name: string;
  dia_id: string;
  report_time: string | null; // 출근시간 (work_time)
  first_segment: Segment | null; // 전반사업
  second_segment: Segment | null; // 후반사업
  end_time: string | null; // 퇴근시간 = 후반사업 끝 시각
  total_time: string | null;
  night_time: string | null;
  diagram_url: string | null;
  summary: string;
}

export function parseDia(row: DiaRow): DiaDetail {
  const first = parseSegment(row.first_time, row.num_tr1, "전반사업");
  const second = parseSegment(row.second_time, row.num_tr2, "후반사업");
  const report = clean(row.work_time);
  const end = second?.end ?? null;
  const total = clean(row.total_time);
  const night = clean(row.night_time);

  const bits: string[] = [`[${row.type_name} 테이블 ${row.dia_id}번]`];
  if (report) bits.push(`출근 ${report}`);
  if (first) bits.push(first.summary);
  if (second) bits.push(second.summary);
  if (end) bits.push(`퇴근 ${end}`);
  if (!first && !clean(row.num_tr1) && !clean(row.num_tr2)) {
    bits.push("정해진 열차 없이 대기하는 대근으로 보입니다");
  }
  if (total) bits.push(`총근무시간 ${total}`);
  if (night) bits.push(`야간시간 ${night}`);

  return {
    type_name: row.type_name,
    dia_id: row.dia_id,
    report_time: report,
    first_segment: first,
    second_segment: second,
    end_time: end,
    total_time: total,
    night_time: night,
    diagram_url: clean(row.third_time),
    summary: bits.join(", "),
  };
}
