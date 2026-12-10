import {
  computedElements,
  computedEntries,
  computedLabel,
  computedScopes,
  formatComputedValue,
  optionPrice,
  primaryFieldId,
  summarize,
  type AnswerValue,
  type ComputedResult,
  type Field,
  type FormDefinition,
} from "../shared/form";
import type { PublicPoll, ResponseView } from "../server/service";
import { primaryField } from "./_answer-draft";
import { AnswerMark, answerNames, dateLabel } from "./_ui";

const MARKS: Record<string, string> = { yes: "○", maybe: "△", no: "×" };

/** A computed result as text; absent (does not apply) is empty. */
export function formatComputed(result: ComputedResult | undefined, unit?: string): string {
  if (!result) return "";
  if (result.status === "ok") return `${formatComputedValue(result.value)}${unit ?? ""}`;
  return result.status === "error" ? "計算できません" : "未計算";
}

/** One stored value as text for read-only views (with prices when the form has them). */
export function formatValue(
  field: Field,
  value: AnswerValue | undefined,
  form?: FormDefinition,
  fieldId?: string,
): string {
  if (value === undefined || value === null) return "";
  const label = (o: { value: string; label: string }) => {
    const price = form && fieldId !== undefined ? optionPrice(form, fieldId, o.value) : undefined;
    return price === undefined ? o.label : `${o.label}（${price.toLocaleString("ja-JP")}円）`;
  };
  switch (field.type) {
    case "singleChoice": {
      const option = field.options.find((o) => o.value === value);
      return option ? label(option) : "";
    }
    case "multiChoice":
      return Array.isArray(value)
        ? field.options
            .filter((o) => value.includes(o.value))
            .map(label)
            .join("・")
        : "";
    case "number":
      return typeof value === "number" ? `${value.toLocaleString("ja-JP")}${field.unit ?? ""}` : "";
    case "boolean":
      return value === true ? "はい" : value === false ? "いいえ" : "";
    case "text":
      return typeof value === "string" ? value : "";
    default:
      return "";
  }
}

/**
 * Read-only totals and answers (R18, R20). `poll` is either the shared view or,
 * for the organizer, the organizer view; values the viewer may not read are
 * already absent from it. Organizer-only fields are summarised only in the
 * organizer view.
 */
export function AnswerResults({
  poll,
  organizerView,
  editKey,
  onEdit,
}: {
  poll: PublicPoll;
  organizerView: boolean;
  editKey: (responseId: string) => string;
  onEdit: (response: ResponseView, key: string) => void;
}) {
  const form = poll.form;
  const primaryId = primaryFieldId(form);
  const primary = primaryField(form);
  const values = poll.responses.map((r) => r.values);
  const summary = summarize(summaryForm(form, organizerView), poll.slotIds, values);
  const top = primary.options.reduce((best, o) => (o.score > best.score ? o : best));
  const markPrimary = primary.options.every((o) => MARKS[o.value] === o.label);
  const optionLabel = (value: string) =>
    markPrimary ? MARKS[value]! : (primary.options.find((o) => o.value === value)?.label ?? "");
  const extraFields = Object.entries(form.fields).filter(
    ([, f]) => f.type !== "perSlot.choice" && (organizerView || f.visibility === "public"),
  );
  // Computed values the viewer may read; their results come from the server (R23).
  const scopes = computedScopes(form);
  const displays = computedElements(form);
  const computedColumns = computedEntries(form).flatMap(([id]) =>
    organizerView || scopes.get(id) === "public"
      ? [
          {
            id,
            label: computedLabel(form, id),
            organizer: scopes.get(id) !== "public",
            unit: (form.ui.elements[displays.get(id) ?? ""]?.props as { unit?: string } | undefined)
              ?.unit,
          },
        ]
      : [],
  );
  return (
    <>
      <div className="table-scroll" role="region" aria-label="候補日時ごとの回答一覧" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">参加者</th>
              {poll.slots.map((s, i) => (
                <th key={poll.slotIds[i]} scope="col">
                  {dateLabel(s, poll.slotEnds?.[i])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="totals">
              <th scope="row">
                {markPrimary ? answerNames[top.value as keyof typeof answerNames] : top.label}
              </th>
              {summary.primary.map((slot) => {
                const topCount = slot.counts.find((c) => c.value === top.value)?.count ?? 0;
                return (
                  <td key={slot.slotId}>
                    <strong>{topCount}</strong>
                    <small>人</small>
                    {slot.best && <span className="best">最多</span>}
                    <div className="sub-count">
                      {slot.counts
                        .filter((c) => c.value !== top.value)
                        .map((c) => `${optionLabel(c.value)} ${c.count}`)
                        .join("　")}
                      {slot.unanswered > 0 && `　未回答 ${slot.unanswered}`}
                    </div>
                  </td>
                );
              })}
            </tr>
            {poll.responses.map((r) => {
              // Only rows this browser holds an edit key for offer editing.
              const key = editKey(r.id);
              const answers = r.values[primaryId] as Record<string, string> | undefined;
              return (
                <tr key={r.id}>
                  <th scope="row">
                    <span>{r.name}</span>
                    {r.comment && <small className="comment">{r.comment}</small>}
                    {key && (
                      <button type="button" className="edit-link" onClick={() => onEdit(r, key)}>
                        回答を編集
                      </button>
                    )}
                  </th>
                  {poll.slotIds.map((slotId) => {
                    const a = answers && Object.hasOwn(answers, slotId) ? answers[slotId]! : "";
                    if (!a)
                      return (
                        <td className="answer unanswered" key={slotId}>
                          <span aria-hidden="true">未</span>
                          <span className="visually-hidden">未回答</span>
                        </td>
                      );
                    return markPrimary ? (
                      <td className={`answer ${a}`} key={slotId}>
                        <AnswerMark value={a} />
                        <span className="visually-hidden">
                          {answerNames[a as keyof typeof answerNames]}
                        </span>
                      </td>
                    ) : (
                      <td className="answer custom" key={slotId}>
                        {optionLabel(a)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {(extraFields.length > 0 || computedColumns.length > 0) && (
        <div className="field-results">
          <h3>回答項目</h3>
          <dl className="field-summaries">
            {summary.fields.map((f) => {
              const field = form.fields[f.fieldId]!;
              return (
                <div key={f.fieldId}>
                  <dt>
                    {f.label}
                    {field.visibility === "organizer" && (
                      <span className="scope-badge">主催者のみ</span>
                    )}
                  </dt>
                  <dd>
                    {f.type === "number"
                      ? `合計 ${f.sum.toLocaleString("ja-JP")}${field.type === "number" ? (field.unit ?? "") : ""}（${f.count}人）`
                      : f.type === "boolean"
                        ? `チェック ${f.checked}人 / ${f.count}人`
                        : f.type === "text"
                          ? `${f.values.length}件`
                          : f.counts.map((c) => `${c.label} ${c.count}人`).join("　")}
                  </dd>
                </div>
              );
            })}
          </dl>
          {poll.responses.length > 0 && (
            <div className="table-scroll" role="region" aria-label="回答項目の一覧" tabIndex={0}>
              <table className="field-table">
                <thead>
                  <tr>
                    <th scope="col">参加者</th>
                    {extraFields.map(([id, f]) => (
                      <th key={id} scope="col">
                        {f.label}
                        {f.visibility === "organizer" && (
                          <span className="scope-badge">主催者のみ</span>
                        )}
                      </th>
                    ))}
                    {computedColumns.map((c) => (
                      <th key={`computed-${c.id}`} scope="col">
                        {c.label}
                        {c.organizer && <span className="scope-badge">主催者のみ</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {poll.responses.map((r) => (
                    <tr key={r.id}>
                      <th scope="row">{r.name}</th>
                      {extraFields.map(([id, f]) => (
                        <td key={id}>
                          {formatValue(
                            f,
                            Object.hasOwn(r.values, id) ? r.values[id] : undefined,
                            form,
                            id,
                          )}
                        </td>
                      ))}
                      {computedColumns.map((c) => (
                        <td key={`computed-${c.id}`} className="computed-cell">
                          {formatComputed(
                            r.computed && Object.hasOwn(r.computed, c.id)
                              ? r.computed[c.id]
                              : undefined,
                            c.unit,
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** `summarize` counts public fields only; the organizer view also counts organizer-only ones. */
function summaryForm(form: FormDefinition, organizerView: boolean): FormDefinition {
  if (!organizerView) return form;
  return {
    ...form,
    fields: Object.fromEntries(
      Object.entries(form.fields).map(([id, f]) => [id, { ...f, visibility: "public" as const }]),
    ),
  };
}
