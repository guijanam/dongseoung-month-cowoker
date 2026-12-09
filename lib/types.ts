export interface ScheduleRecord {
  name: string;
  date: string;
  turn: string;
  staff_position: string;
  leave?: boolean;   // 휴직(병가/육아 등) 여부
  override_kind?: OverrideKind | null; // app_turn_overrides 로 덮어쓴 근무의 종류 (기본근무는 null)
}

export type OverrideKind = "input" | "swap" | "vacation";

export interface ScheduleCell {
  turn: string;
  kind: OverrideKind | null;
}

export type PositionTab = "기관사" | "차장";
