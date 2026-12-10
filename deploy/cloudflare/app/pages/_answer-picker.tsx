import { Fragment, useState } from "react";
import { AnswerMark, answerNames, dateLabel } from "./_ui";
import { dayLabel } from "./_candidate-picker";

export type Answer = "" | "yes" | "maybe" | "no";
const CHOICES = ["yes", "maybe", "no"] as const;
const SHORT = { yes: "参加", maybe: "調整", no: "不可" } as const;

/** Candidate start "2026-12-14T19:00:00+09:00" → its Japan date "2026-12-14". */
function slotDate(slot: string) {
  return slot.slice(0, 10);
}
function addDays(date: string, days: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function weekStart(date: string) {
  return addDays(date, -new Date(date + "T00:00:00Z").getUTCDay());
}

export type CalendarRow =
  | { kind: "month"; month: string }
  | { kind: "gap"; weeks: number }
  | { kind: "week"; days: { date: string; slots: number[] }[] };

/**
 * Only the weeks holding candidates, in order. A month heading starts each month's first
 * candidate week and longer empty stretches collapse to one row, so no candidate sits on a
 * month the respondent has to page to.
 */
export function answerCalendar(slots: string[]): CalendarRow[] {
  const byDate = new Map<string, number[]>();
  slots.forEach((slot, i) => {
    const list = byDate.get(slotDate(slot)) ?? [];
    list.push(i);
    byDate.set(slotDate(slot), list);
  });
  for (const list of byDate.values()) list.sort((a, b) => slots[a].localeCompare(slots[b]));
  const dates = [...byDate.keys()].sort();
  const weeks = [...new Set(dates.map(weekStart))].sort();
  const rows: CalendarRow[] = [];
  let previousWeek = "",
    previousMonth = "";
  for (const week of weeks) {
    if (previousWeek) {
      const gap = Math.round((Date.parse(week) - Date.parse(previousWeek)) / 6048e5) - 1;
      if (gap > 0) rows.push({ kind: "gap", weeks: gap });
    }
    const month = dates.find((d) => d >= week)!.slice(0, 7);
    if (month !== previousMonth) rows.push({ kind: "month", month });
    rows.push({
      kind: "week",
      days: Array.from({ length: 7 }, (_, k) => {
        const date = addDays(week, k);
        return { date, slots: byDate.get(date) ?? [] };
      }),
    });
    previousWeek = week;
    previousMonth = month;
  }
  return rows;
}
/** Pressing a candidate gives it the chosen answer; pressing it again with the same one clears it. */
export function paintSlot(answers: string[], index: number, brush: Answer) {
  return answers.map((a, i) => (i === index ? (a === brush ? "" : brush) : a));
}
/** Pressing a date gives every candidate on it the chosen answer. */
export function paintDate(answers: string[], slots: string[], date: string, brush: Answer) {
  return answers.map((a, i) => (slotDate(slots[i]) === date ? brush : a));
}
/** The explicit "rest are ×" action: only unanswered candidates change. */
export function fillUnanswered(answers: string[], value: Answer = "no") {
  return answers.map((a) => a || value);
}
export function distinctDates(slots: string[]) {
  return new Set(slots.map(slotDate)).size;
}
function timeRange(slot: string, end?: string) {
  return slot.slice(11, 16) + (end ? "–" + end.slice(11, 16) : "");
}

export function AnswerPicker({
  slots,
  slotEnds,
  answers,
  onChange,
  showMissing,
  choices = CHOICES,
}: {
  /** The ○△× marks the definition offers, in its order (○× polls drop △). */
  choices?: readonly (typeof CHOICES)[number][];
  slots: string[];
  slotEnds?: string[];
  answers: string[];
  /** Receives an updater so rapid taps each build on the latest answers. */
  onChange: (update: (answers: string[]) => string[]) => void;
  showMissing: boolean;
}) {
  const calendarFits = distinctDates(slots) > 1;
  const [view, setView] = useState<"calendar" | "list">("calendar");
  const [brush, setBrush] = useState<Answer>(choices[0] ?? "yes");
  const shown = calendarFits ? view : "list";
  const answered = answers.filter(Boolean).length;
  const missing = (i: number) => showMissing && !answers[i];
  return (
    <fieldset className="answer-options">
      <legend>
        候補日時 <span className="field-unit">日本時間</span>
      </legend>
      <div className="answer-toolbar">
        {shown === "calendar" && (
          <div className="answer-brush" role="radiogroup" aria-labelledby="answer-brush-label">
            <span id="answer-brush-label">付ける回答</span>
            {choices.map((v) => (
              <label key={v} className={brush === v ? "chosen" : ""}>
                <input
                  type="radio"
                  name="answer-brush"
                  className="visually-hidden"
                  checked={brush === v}
                  onChange={() => setBrush(v)}
                />
                <AnswerMark value={v} size={18} />
                {SHORT[v]}
              </label>
            ))}
          </div>
        )}
        {calendarFits && (
          <div className="answer-view" role="group" aria-label="候補の表示">
            {(["calendar", "list"] as const).map((v) => (
              <button
                type="button"
                key={v}
                aria-pressed={shown === v}
                className={shown === v ? "chosen" : ""}
                onClick={() => setView(v)}
              >
                {v === "calendar" ? "カレンダー" : "リスト"}
              </button>
            ))}
          </div>
        )}
      </div>
      {shown === "calendar" ? (
        <>
          <div className="answer-calendar">
            {answerCalendar(slots).map((row, r) =>
              row.kind === "month" ? (
                <Fragment key={`m-${row.month}`}>
                  <h3 className="answer-month">
                    {Number(row.month.slice(0, 4))}年{Number(row.month.slice(5))}月
                  </h3>
                  <div className="answer-weekdays" aria-hidden="true">
                    {["日", "月", "火", "水", "木", "金", "土"].map((d) => (
                      <span key={d}>{d}</span>
                    ))}
                  </div>
                </Fragment>
              ) : row.kind === "gap" ? (
                <p className="answer-gap" key={`g-${r}`}>
                  {row.weeks}週間 候補なし
                </p>
              ) : (
                <div className="answer-week" key={`w-${row.days[0].date}`}>
                  {row.days.map(({ date, slots: day }) =>
                    day.length ? (
                      <div className="answer-day" key={date}>
                        <button
                          type="button"
                          className="answer-date"
                          aria-label={`${dayLabel(date)}の候補すべてを${answerNames[brush as keyof typeof answerNames]}にする`}
                          onClick={() => onChange((prev) => paintDate(prev, slots, date, brush))}
                        >
                          {Number(date.slice(8))}
                        </button>
                        {day.map((i) => {
                          const a = answers[i];
                          return (
                            <button
                              type="button"
                              key={slots[i]}
                              data-missing={missing(i) || undefined}
                              className={`answer-chip ${a}`}
                              aria-label={`${dateLabel(slots[i], slotEnds?.[i])} ${a ? answerNames[a as keyof typeof answerNames] : "未回答"}`}
                              onClick={() => onChange((prev) => paintSlot(prev, i, brush))}
                            >
                              {a ? (
                                <AnswerMark value={a} size={15} />
                              ) : (
                                <span className="answer-chip-empty">未</span>
                              )}
                              <span className="answer-chip-time">
                                {slots[i].slice(11, 16)}
                                {slotEnds?.[i] && (
                                  <span className="time-chip-end">
                                    –{slotEnds[i].slice(11, 16)}
                                  </span>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="answer-day empty" key={date} aria-hidden="true">
                        <span className="answer-date">{Number(date.slice(8))}</span>
                      </span>
                    ),
                  )}
                </div>
              ),
            )}
          </div>
        </>
      ) : (
        <div className="answer-list">
          <div
            className="answer-columns"
            aria-hidden="true"
            style={{ gridTemplateColumns: `repeat(${choices.length}, 48px)` }}
          >
            {choices.map((v) => (
              <span key={v}>{SHORT[v]}</span>
            ))}
          </div>
          {slots.map((s, i) => {
            const day = slotDate(s);
            const label = dateLabel(s, slotEnds?.[i]);
            return (
              <div key={s}>
                {(i === 0 || slotDate(slots[i - 1]) !== day) && (
                  <h3 className="answer-list-date">{dayLabel(day)}</h3>
                )}
                <div className="answer-option-row" data-missing={missing(i) || undefined}>
                  <span id={`answer-${i}`}>
                    {timeRange(s, slotEnds?.[i])}
                    {missing(i) && <span className="missing-label">未回答</span>}
                  </span>
                  <div className="choices" role="group" aria-label={label}>
                    {choices.map((v) => (
                      <button
                        type="button"
                        key={v}
                        aria-label={`${label} ${answerNames[v]}`}
                        aria-pressed={answers[i] === v}
                        className={answers[i] === v ? "chosen" : ""}
                        onClick={() =>
                          onChange((prev) => prev.map((old, j) => (i === j ? v : old)))
                        }
                      >
                        <AnswerMark value={v} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="answer-progress">
        <span role="status">
          回答済み <strong>{answered}</strong> / {slots.length}
        </span>
        {answered < slots.length && choices.includes("no") && (
          <button type="button" className="text-button" onClick={() => onChange(fillUnanswered)}>
            未回答をすべて×にする
          </button>
        )}
      </div>
    </fieldset>
  );
}
