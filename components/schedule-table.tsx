"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  getDayName,
  getDayColorClass,
  getCellColorClass,
  OVERRIDE_KIND_STYLES,
} from "@/lib/schedule-utils";
import type { ScheduleCell } from "@/lib/types";

interface ScheduleTableProps {
  names: string[];
  dateRange: string[];
  scheduleMap: Map<string, Map<string, ScheduleCell>>;
  leaveNames: Set<string>;
  isLoading: boolean;
  error: string | null;
  emptyMessage: string | null;
  holidays: Set<string>;
}

export function ScheduleTable({
  names,
  dateRange,
  scheduleMap,
  leaveNames,
  isLoading,
  error,
  emptyMessage,
  holidays,
}: ScheduleTableProps) {
  if (isLoading) {
    return (
      <div className="p-4 space-y-3">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full p-4">
        <p className="text-destructive font-bold text-sm">{error}</p>
      </div>
    );
  }

  if (emptyMessage) {
    return (
      <div className="flex items-center justify-center h-full p-4">
        <p className="text-muted-foreground font-bold text-sm">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full gap-1">
    <div className="flex items-center justify-end gap-3 text-[11px] text-muted-foreground">
      {Object.entries(OVERRIDE_KIND_STYLES).map(([kind, { label, className }]) => (
        <span key={kind} className="flex items-center gap-1">
          <span className={cn("inline-block w-3 h-3 rounded-sm border", className)} />
          {label}
        </span>
      ))}
    </div>
    <div className="overflow-auto flex-1 min-h-0 border rounded-md">
      <Table className="min-w-max">
        <TableHeader>
          <TableRow>
            <TableHead
              className="sticky top-0 left-0 z-20 bg-background font-bold text-center min-w-[70px]"
            >
              이름
            </TableHead>
            {dateRange.map((date) => (
              <TableHead
                key={date}
                className={cn(
                  "sticky top-0 z-10 bg-background text-center text-xs whitespace-nowrap px-2",
                  getDayColorClass(date, holidays)
                )}
              >
                {date.slice(5)}
                <br />
                ({getDayName(date)})
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {names.map((name) => (
            <TableRow key={name}>
              <TableCell
                className={cn(
                  "sticky left-0 z-[5] bg-background font-bold text-center text-xs whitespace-nowrap",
                  leaveNames.has(name) && "opacity-40"
                )}
              >
                {name}
              </TableCell>
              {dateRange.map((date) => {
                const cell = scheduleMap.get(name)?.get(date);
                const turn = cell?.turn || "-";
                return (
                  <TableCell
                    key={date}
                    className={cn(
                      "text-center text-xs whitespace-nowrap px-2",
                      getCellColorClass(cell, date, holidays)
                    )}
                  >
                    {turn}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
    </div>
  );
}
