import { eachDayOfInterval, format, getDay, parse, startOfMonth, endOfMonth, addDays } from "date-fns";
import type { ScheduleRecord, ScheduleCell, OverrideKind } from "./types";

const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
const WEEKEND_HOLIDAY_TURNS = ["31", "32", "33", "34", "35", "36", "37"];

export function getTodayDateStr(): string {
  return format(new Date(), "yyyy-MM-dd");
}

export function getTodayMonthStr(): string {
  return format(new Date(), "yyyy-MM");
}

export function generateDateRange(start: string, end: string): string[] {
  const startDate = parse(start, "yyyy-MM-dd", new Date());
  const endDate = parse(end, "yyyy-MM-dd", new Date());
  return eachDayOfInterval({ start: startDate, end: endDate }).map((d) =>
    format(d, "yyyy-MM-dd")
  );
}

export function getDayName(dateString: string): string {
  const date = parse(dateString, "yyyy-MM-dd", new Date());
  return DAY_NAMES[getDay(date)];
}

export function getDayColorClass(dateString: string, holidays?: Set<string>): string {
  if (holidays?.has(dateString)) return "text-red-500";
  const dayName = getDayName(dateString);
  if (dayName === "토") return "text-blue-500";
  if (dayName === "일") return "text-red-500";
  return "";
}

export function getTurnColorClass(turnText: string, dateString: string, holidays?: Set<string>): string {
  const dayName = getDayName(dateString);
  const isHoliday = dayName === "토" || dayName === "일" || !!holidays?.has(dateString);

  if (isHoliday && WEEKEND_HOLIDAY_TURNS.includes(turnText)) {
    return "bg-red-100 dark:bg-red-900/40";
  }
  if (turnText.includes("휴")) return "bg-red-100 dark:bg-red-900/40";
  if (turnText.includes("대")) return "bg-green-100 dark:bg-green-900/40";
  if (turnText.includes("~")) return "bg-gray-200 dark:bg-gray-700";

  return "";
}

// 사용자가 입력한 오버레이 근무의 배경색. 기본근무 색(-100)보다 진하게 해서 구분한다.
export const OVERRIDE_KIND_STYLES: Record<OverrideKind, { label: string; className: string }> = {
  input: { label: "충당", className: "bg-sky-200 dark:bg-sky-700/60" },
  swap: { label: "교체", className: "bg-orange-200 dark:bg-orange-700/60" },
  vacation: { label: "휴가", className: "bg-red-300 dark:bg-red-700/70" },
};

export function getCellColorClass(
  cell: ScheduleCell | undefined,
  dateString: string,
  holidays?: Set<string>
): string {
  if (cell?.kind) {
    return OVERRIDE_KIND_STYLES[cell.kind]?.className ?? "bg-violet-200 dark:bg-violet-700/60";
  }
  return getTurnColorClass(cell?.turn ?? "-", dateString, holidays);
}

export function computeScheduleRange(
  monthValue: string
): { start: string; end: string } | null {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [year, month] = monthValue.split("-").map(Number);
  const selectedStart = startOfMonth(new Date(year, month - 1));
  const selectedEnd = endOfMonth(new Date(year, month - 1));

  if (selectedEnd < today) return null;

  const queryStart = selectedStart < today ? today : selectedStart;

  return {
    start: format(queryStart, "yyyy-MM-dd"),
    end: format(selectedEnd, "yyyy-MM-dd"),
  };
}

export function computeInitialRange(): { start: string; end: string } {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = addDays(today, 30);
  return {
    start: format(today, "yyyy-MM-dd"),
    end: format(end, "yyyy-MM-dd"),
  };
}

export function buildScheduleMap(
  data: ScheduleRecord[],
  position: string,
  searchFilter: string
): {
  names: string[];
  scheduleMap: Map<string, Map<string, ScheduleCell>>;
  leaveNames: Set<string>;
} {
  const trimmedPosition = position.trim();
  const search = searchFilter.trim().toLowerCase();

  const filtered = data.filter(
    (record) =>
      record.staff_position?.trim() === trimmedPosition &&
      record.name.toLowerCase().includes(search)
  );

  const nameMap = new Map<string, Map<string, ScheduleCell>>();
  const leaveNames = new Set<string>();
  for (const item of filtered) {
    if (!nameMap.has(item.name)) {
      nameMap.set(item.name, new Map());
    }
    if (item.leave) {
      leaveNames.add(item.name);
    }
    const dateStr = item.date ? format(new Date(item.date), "yyyy-MM-dd") : "";
    if (dateStr) {
      nameMap.get(item.name)!.set(dateStr, {
        turn: item.turn,
        kind: item.override_kind ?? null,
      });
    }
  }

  const names = [...nameMap.keys()].sort();
  return { names, scheduleMap: nameMap, leaveNames };
}
