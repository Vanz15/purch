"use client";

import { Bell, Plus, X } from "lucide-react";

const SUGGESTED = ["08:00", "09:00", "12:00", "15:00", "18:00", "20:00", "21:30", "22:30"];
const MAX_REMINDERS = 8;

/** Friendly multi-time picker for "remind me to log transactions". */
export function ReminderTimesEditor({
  value,
  onChange,
  disabled = false,
}: {
  value: string[];
  onChange: (times: string[]) => void;
  disabled?: boolean;
}) {
  const times = Array.isArray(value) ? value : [];
  const used = new Set(times);
  const nextSuggested = SUGGESTED.find((t) => !used.has(t)) ?? "";
  const canAdd = !disabled && times.length < MAX_REMINDERS && !!nextSuggested;

  function addTime() {
    if (!canAdd) return;
    onChange([...times, nextSuggested]);
  }

  function updateTime(index: number, next: string) {
    onChange(times.map((t, i) => (i === index ? next : t)));
  }

  function removeTime(index: number) {
    onChange(times.filter((_, i) => i !== index));
  }

  return (
    <div>
      {times.length === 0 ? (
        <div className="flex items-start gap-2.5 rounded-2xl bg-[#f7f6ff] px-3.5 py-3">
          <Bell size={16} className="mt-0.5 shrink-0 text-[#5b4bc4]" aria-hidden="true" />
          <p className="m-0 text-[12.5px] leading-relaxed text-[#55555f]">
            No reminders yet. Add a time for a friendly nudge to log your transactions.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {times.map((time, index) => (
            <div key={index} className="relative w-full min-w-0 max-w-full overflow-hidden rounded-[14px]">
              <input
                className="m-input block w-full min-w-0 max-w-full"
                style={{ boxSizing: "border-box", width: "100%", maxWidth: "100%", paddingRight: 52 }}
                type="time"
                step={300}
                value={time}
                disabled={disabled}
                aria-label={`Reminder ${index + 1} time`}
                onChange={(e) => updateTime(index, e.target.value)}
              />
              <button
                type="button"
                onClick={() => removeTime(index)}
                disabled={disabled}
                aria-label={`Remove reminder ${index + 1}`}
                className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-[#f0f0f3] text-[#5f5f6e] disabled:opacity-40"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="mt-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={addTime}
          disabled={!canAdd}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#e4e4ea] bg-white px-3.5 py-2 text-[12.5px] font-semibold text-[#3c3c49] disabled:opacity-40"
        >
          <Plus size={14} aria-hidden="true" /> Add Reminder
        </button>
        {times.length > 0 && (
          <span className="text-[11.5px] text-[#7a7a87]">
            {times.length} of {MAX_REMINDERS}
          </span>
        )}
      </div>
    </div>
  );
}
