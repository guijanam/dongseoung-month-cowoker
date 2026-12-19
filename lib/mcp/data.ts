// 서버 전용 데이터 접근 계층. service role 키는 절대 클라이언트로 내보내지 않는다.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { DiaRow, ScheduleRecordLike } from "./shift";

export interface McpDataSource {
  getSchedule(startDate: string, endDate: string): Promise<ScheduleRecordLike[]>;
  getHolidays(startDate: string, endDate: string): Promise<Set<string>>;
  getDia(typeName: string, diaId: string): Promise<DiaRow | null>;
}

function normalizeDate(v: unknown): string {
  const s = String(v ?? "").trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return s.slice(0, 10);
}

let cached: SupabaseClient | null = null;

function serverClient(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      "Supabase 환경변수가 없습니다. SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY(또는 NEXT_PUBLIC_ 폴백)를 설정하세요."
    );
  }
  cached = createClient(url, key, { auth: { persistSession: false } });
  return cached;
}

export const supabaseDataSource: McpDataSource = {
  async getSchedule(startDate, endDate) {
    const { data, error } = await serverClient().rpc("get_schedule_by_range", {
      p_start_date: startDate,
      p_end_date: endDate,
    });
    if (error) throw new Error(`근무표 조회 실패: ${error.message}`);
    return (data ?? []).map((r: Record<string, unknown>) => ({
      name: String(r.name ?? ""),
      date: normalizeDate(r.date),
      turn: String(r.turn ?? ""),
      staff_position: String(r.staff_position ?? ""),
      leave: (r.leave as boolean | null) ?? null,
      override_kind: (r.override_kind as ScheduleRecordLike["override_kind"]) ?? null,
    }));
  },

  async getHolidays(startDate, endDate) {
    const { data, error } = await serverClient()
      .from("holidays")
      .select("locdate")
      .eq("is_holiday", "Y")
      .gte("locdate", startDate)
      .lte("locdate", endDate);
    if (error) throw new Error(`공휴일 조회 실패: ${error.message}`);
    return new Set((data ?? []).map((h: { locdate: unknown }) => normalizeDate(h.locdate)));
  },

  async getDia(typeName, diaId) {
    const { data, error } = await serverClient()
      .from("dia")
      .select(
        "dia_id, office_name, type_name, work_time, first_time, second_time, num_tr1, num_tr2, total_time, night_time, third_time"
      )
      .eq("office_name", "동대문승무소")
      .eq("type_name", typeName)
      .eq("dia_id", diaId)
      .maybeSingle();
    if (error) throw new Error(`시간표(dia) 조회 실패: ${error.message}`);
    return (data as DiaRow | null) ?? null;
  },
};
