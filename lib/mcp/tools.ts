// MCP 도구 6개 (읽기 전용). 데이터 소스를 주입받아 테스트 가능하게 한다.
import type { McpDataSource } from "./data";
import {
  addDays,
  classifyShift,
  extractCode,
  isValidDateStr,
  parseDia,
  selectTypeName,
  type Classification,
  type DiaDetail,
  type ScheduleRecordLike,
} from "./shift";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const dateProp = (desc: string) => ({ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: desc });
const positionProp = {
  type: "string",
  enum: ["기관사", "차장"],
  description: "직종 (선택). 생략하면 두 직종 모두 조회",
};

export const TOOL_DEFS: ToolDef[] = [
  {
    name: "get_shift",
    description:
      "특정 인물의 특정 날짜 근무를 조회한다. 근무 구분(주간/야간/휴무/비번), 출근·퇴근 시각, 근무 내용 요약을 함께 반환한다. 비번인 날은 전날 야간 근무의 아침 퇴근 시각을 찾아준다.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "이름 (정확히 일치 우선, 없으면 부분 일치)" },
        date: dateProp("조회 날짜 yyyy-MM-dd"),
        position: positionProp,
      },
      required: ["name", "date"],
    },
  },
  {
    name: "search_schedule",
    description: "기간 내 근무표를 검색한다. 이름 부분 일치와 직종으로 거를 수 있다. 최대 62일.",
    inputSchema: {
      type: "object",
      properties: {
        start_date: dateProp("시작 날짜 yyyy-MM-dd"),
        end_date: dateProp("종료 날짜 yyyy-MM-dd"),
        name: { type: "string", description: "이름 부분 일치 (선택)" },
        position: positionProp,
      },
      required: ["start_date", "end_date"],
    },
  },
  {
    name: "find_by_turn",
    description: "특정 날짜에 특정 근무 코드(예: 39, 대11)를 맡은 사람을 찾는다.",
    inputSchema: {
      type: "object",
      properties: {
        turn: { type: "string", description: "근무 코드 (예: 39, 대11)" },
        date: dateProp("조회 날짜 yyyy-MM-dd"),
        position: positionProp,
      },
      required: ["turn", "date"],
    },
  },
  {
    name: "next_day_off",
    description:
      "특정 인물의 다음 휴무일을 찾는다. 비번은 쉬는 날로 세지 않고 건너뛰며, 진짜 휴무(휴가 표시, 토·일·공휴일 31~37 전환 포함)만 찾는다.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "이름" },
        from_date: dateProp("탐색 시작 날짜 yyyy-MM-dd"),
        position: positionProp,
        search_days: { type: "integer", minimum: 1, maximum: 180, description: "탐색 기간(일), 기본 60" },
      },
      required: ["name", "from_date"],
    },
  },
  {
    name: "explain_shift_code",
    description:
      "근무 코드가 무슨 근무인지 설명한다. 날짜를 주면 토·일·공휴일 31~37 휴무 전환과 적용 시간표 테이블까지 반영한다.",
    inputSchema: {
      type: "object",
      properties: {
        turn: { type: "string", description: "근무 코드 또는 표기 (예: 31, 대11, ~)" },
        date: dateProp("기준 날짜 yyyy-MM-dd (선택)"),
      },
      required: ["turn"],
    },
  },
  {
    name: "get_shift_detail",
    description:
      "근무 코드와 날짜로 시간표(dia) 상세를 조회한다. 출근시간, 전반/후반사업 구간과 열차 번호, 퇴근시간, 총근무시간, 야간시간, 다이어그램 이미지 URL을 반환한다.",
    inputSchema: {
      type: "object",
      properties: {
        turn: { type: "string", description: "근무 코드 (예: 39, 대11)" },
        date: dateProp("근무 시작 날짜 yyyy-MM-dd"),
      },
      required: ["turn", "date"],
    },
  },
];

// ---------- 공통 헬퍼 ----------

type Args = Record<string, unknown>;

function reqString(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || v.trim() === "") throw new Error(`필수 인자 누락: ${key}`);
  return v.trim();
}

function reqDate(args: Args, key: string): string {
  const v = reqString(args, key);
  if (!isValidDateStr(v)) throw new Error(`날짜 형식이 올바르지 않습니다 (yyyy-MM-dd): ${key}=${v}`);
  return v;
}

function optPosition(args: Args): string | null {
  const v = args["position"];
  if (v == null || v === "") return null;
  if (v !== "기관사" && v !== "차장") throw new Error(`position은 기관사 또는 차장만 가능합니다: ${String(v)}`);
  return v;
}

function matchName(records: ScheduleRecordLike[], name: string): ScheduleRecordLike[] {
  const exact = records.filter((r) => r.name === name);
  if (exact.length) return exact;
  return records.filter((r) => r.name.includes(name));
}

interface ShiftResult {
  name: string;
  date: string;
  position: string;
  turn: string;
  category: Classification["category"];
  code: string | null;
  reason: string;
  note?: string;
  leave?: boolean | null;
  override_kind?: string | null;
  timetable?: DiaDetail | { type_name: string; registered: false; message: string };
  previous_night?: Record<string, unknown>;
  summary: string;
}

async function buildShiftResult(
  ds: McpDataSource,
  record: ScheduleRecordLike,
  holidays: ReadonlySet<string>,
  withTimetable: boolean
): Promise<ShiftResult> {
  const cls = classifyShift(record.turn, record.date, holidays, record.override_kind);
  const result: ShiftResult = {
    name: record.name,
    date: record.date,
    position: record.staff_position,
    turn: record.turn,
    category: cls.category,
    code: cls.code,
    reason: cls.reason,
    note: cls.note,
    leave: record.leave ?? null,
    override_kind: record.override_kind ?? null,
    summary: "",
  };

  if (withTimetable && (cls.category === "주간" || cls.category === "야간") && cls.code) {
    const typeName = selectTypeName(cls.category, record.date, holidays);
    const row = await ds.getDia(typeName, cls.code);
    result.timetable = row
      ? parseDia(row)
      : {
          type_name: typeName,
          registered: false,
          message: `${typeName} 테이블에 ${cls.code}번 시간표가 등록되어 있지 않습니다. 시각을 추정하지 마세요.`,
        };
  }

  if (withTimetable && cls.category === "비번") {
    const prevDate = addDays(record.date, -1);
    const prevHolidays = await ds.getHolidays(addDays(prevDate, -1), addDays(prevDate, 1));
    const prevRecords = await ds.getSchedule(prevDate, prevDate);
    const prev = prevRecords.find(
      (r) => r.name === record.name && r.staff_position === record.staff_position
    );
    if (prev) {
      const prevCls = classifyShift(prev.turn, prevDate, prevHolidays, prev.override_kind);
      const info: Record<string, unknown> = {
        date: prevDate,
        turn: prev.turn,
        category: prevCls.category,
        code: prevCls.code,
      };
      if (prevCls.category === "야간" && prevCls.code) {
        const typeName = selectTypeName("야간", prevDate, prevHolidays);
        const row = await ds.getDia(typeName, prevCls.code);
        if (row) {
          const detail = parseDia(row);
          info.timetable = detail;
          info.morning_end_time = detail.end_time;
        } else {
          info.timetable = {
            type_name: typeName,
            registered: false,
            message: `${typeName} 테이블에 ${prevCls.code}번 시간표가 없습니다.`,
          };
        }
      }
      result.previous_night = info;
    } else {
      result.previous_night = {
        date: prevDate,
        message: "전날 근무 기록을 찾지 못해 아침 퇴근 시각을 확인할 수 없습니다.",
      };
    }
  }

  const bits = [`${record.date} ${record.name}(${record.staff_position}) ${record.turn}번: ${cls.category}`];
  if (result.timetable && "summary" in result.timetable) bits.push(result.timetable.summary);
  const morning = result.previous_night?.morning_end_time;
  if (typeof morning === "string") bits.push(`아침 ${morning} 퇴근 (전날 야간)`);
  result.summary = bits.join(" — ");
  return result;
}

// ---------- 도구 핸들러 ----------

export async function callTool(
  ds: McpDataSource,
  name: string,
  args: Args
): Promise<Record<string, unknown>> {
  switch (name) {
    case "get_shift": {
      const person = reqString(args, "name");
      const date = reqDate(args, "date");
      const position = optPosition(args);
      const [records, holidays] = await Promise.all([
        ds.getSchedule(date, date),
        ds.getHolidays(addDays(date, -1), addDays(date, 1)),
      ]);
      let matched = matchName(records, person);
      if (position) matched = matched.filter((r) => r.staff_position === position);
      if (!matched.length)
        return { found: false, message: `${date}에 '${person}' 근무 기록이 없습니다.` };
      const names = [...new Set(matched.map((r) => r.name))];
      if (names.length > 1)
        return { found: false, ambiguous: true, candidates: names, message: "이름이 여러 명과 일치합니다. 정확한 이름을 알려주세요." };
      const shifts = await Promise.all(matched.map((r) => buildShiftResult(ds, r, holidays, true)));
      return { found: true, shifts };
    }

    case "search_schedule": {
      const start = reqDate(args, "start_date");
      const end = reqDate(args, "end_date");
      if (end < start) throw new Error("end_date가 start_date보다 빠릅니다.");
      if (addDays(start, 62) < end) throw new Error("조회 기간은 최대 62일입니다.");
      const person = typeof args["name"] === "string" ? args["name"].trim() : "";
      const position = optPosition(args);
      const [records, holidays] = await Promise.all([
        ds.getSchedule(start, end),
        ds.getHolidays(start, end),
      ]);
      const filtered = records
        .filter((r) => !person || r.name.includes(person))
        .filter((r) => !position || r.staff_position === position)
        .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
      const capped = filtered.slice(0, 500);
      const shifts = await Promise.all(capped.map((r) => buildShiftResult(ds, r, holidays, false)));
      return {
        count: filtered.length,
        truncated: filtered.length > capped.length,
        shifts: shifts.map((s) => {
          const copy: Record<string, unknown> = { ...s };
          delete copy.timetable;
          delete copy.previous_night;
          return copy;
        }),
      };
    }

    case "find_by_turn": {
      const turn = reqString(args, "turn");
      const date = reqDate(args, "date");
      const position = optPosition(args);
      const code = extractCode(turn);
      const [records, holidays] = await Promise.all([
        ds.getSchedule(date, date),
        ds.getHolidays(date, date),
      ]);
      const matched = records
        .filter((r) => (code ? extractCode(r.turn) === code : r.turn.includes(turn)))
        .filter((r) => !position || r.staff_position === position);
      const shifts = await Promise.all(matched.map((r) => buildShiftResult(ds, r, holidays, true)));
      return { date, turn, count: shifts.length, shifts };
    }

    case "next_day_off": {
      const person = reqString(args, "name");
      const from = reqDate(args, "from_date");
      const position = optPosition(args);
      const daysRaw = args["search_days"];
      const days = typeof daysRaw === "number" && daysRaw >= 1 ? Math.min(180, Math.floor(daysRaw)) : 60;
      const end = addDays(from, days - 1);
      const [records, holidays] = await Promise.all([
        ds.getSchedule(from, end),
        ds.getHolidays(from, end),
      ]);
      let mine = matchName(records, person);
      if (position) mine = mine.filter((r) => r.staff_position === position);
      const names = [...new Set(mine.map((r) => r.name))];
      if (names.length > 1)
        return { found: false, ambiguous: true, candidates: names, message: "이름이 여러 명과 일치합니다." };
      mine = mine.sort((a, b) => a.date.localeCompare(b.date));
      for (const r of mine) {
        const cls = classifyShift(r.turn, r.date, holidays, r.override_kind);
        if (cls.category === "휴무") {
          return {
            found: true,
            name: r.name,
            position: r.staff_position,
            next_day_off: r.date,
            turn: r.turn,
            reason: cls.reason,
            searched_from: from,
          };
        }
        // 비번은 쉬는 날로 세지 않고 건너뛴다
      }
      return {
        found: false,
        message: `${from}부터 ${days}일 안에 휴무를 찾지 못했습니다. (비번은 제외하고 찾습니다)`,
        searched_from: from,
        search_days: days,
      };
    }

    case "explain_shift_code": {
      const turn = reqString(args, "turn");
      const date = typeof args["date"] === "string" && args["date"] ? reqDate(args, "date") : null;
      // 날짜가 없으면 평일 기준으로 분류만 설명한다 (2026-12-21은 월요일)
      const refDate = date ?? "2026-12-21";
      const holidays = date ? await ds.getHolidays(date, date) : new Set<string>();
      const cls = classifyShift(turn, refDate, holidays, null);
      const out: Record<string, unknown> = {
        turn,
        code: cls.code,
        category: cls.category,
        reason: cls.reason,
        note: cls.note,
        basis_date: date,
      };
      if (!date && cls.code && ["31", "32", "33", "34", "35", "36", "37"].includes(cls.code)) {
        out.note = "토·일·공휴일에는 이 코드가 휴무로 바뀝니다. 날짜를 주면 그날 기준으로 판정합니다.";
      }
      if (date && (cls.category === "주간" || cls.category === "야간") && cls.code) {
        const typeName = selectTypeName(cls.category, date, holidays);
        out.type_name = typeName;
        const row = await ds.getDia(typeName, cls.code);
        out.timetable = row
          ? parseDia(row)
          : { type_name: typeName, registered: false, message: `${typeName} 테이블에 ${cls.code}번 시간표가 없습니다.` };
      }
      return out;
    }

    case "get_shift_detail": {
      const turn = reqString(args, "turn");
      const date = reqDate(args, "date");
      const holidays = await ds.getHolidays(addDays(date, -1), addDays(date, 1));
      const cls = classifyShift(turn, date, holidays, null);
      const out: Record<string, unknown> = {
        turn,
        date,
        code: cls.code,
        category: cls.category,
        reason: cls.reason,
        note: cls.note,
      };
      if ((cls.category === "주간" || cls.category === "야간") && cls.code) {
        const typeName = selectTypeName(cls.category, date, holidays);
        out.type_name = typeName;
        const row = await ds.getDia(typeName, cls.code);
        out.timetable = row
          ? parseDia(row)
          : {
              type_name: typeName,
              registered: false,
              message: `${typeName} 테이블에 ${cls.code}번 시간표가 등록되어 있지 않습니다. 시각을 추정하지 마세요.`,
            };
      } else if (cls.category === "휴무") {
        out.message = "휴무라 시간표가 없습니다.";
      } else if (cls.category === "비번") {
        out.message = "비번 날 아침 퇴근 시각은 전날 야간 근무 코드로 조회해야 합니다. get_shift를 사용하세요.";
      }
      return out;
    }

    default:
      throw new Error(`알 수 없는 도구: ${name}`);
  }
}
