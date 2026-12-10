import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  FORM_TEMPLATES,
  MAX_EXTRA_FIELDS,
  aiFormPrompt,
  scopeLabels,
  validateForm,
  type Condition,
  type ConditionOperator,
  type Field,
  type FormDefinition,
  type FormIssue,
} from "../shared/form";
import { AnswerFields, type SlotView } from "./_answer-form";
import { checkDraft, reconcileDraft, type Draft } from "./_answer-draft";
import type { Candidate } from "./_candidate-picker";
import { jstToday } from "./_candidate-picker";
import {
  ADDABLE_TYPES,
  COMPONENT_NAMES,
  OPERATOR_NAMES,
  TYPE_NAMES,
  addField,
  addSection,
  addText,
  canAddElement,
  canAddField,
  canonical,
  componentsFor,
  conditionParts,
  conditionTargets,
  containerOf,
  defaultCondition,
  freshOptionValue,
  fromModel,
  isStandardForm,
  issuesFor,
  makeCondition,
  moveNode,
  operatorsFor,
  relocate,
  removeNode,
  toModel,
  updateNode,
  type BuilderField,
  type BuilderItem,
  type BuilderModel,
  type BuilderSection,
  type BuilderText,
} from "./_form-builder-model";
import { Notice, Visibility } from "./_ui";

/** What the create page sends: nothing for the standard form, else the checked definition. */
export type FormChoice =
  | { ok: true; form: FormDefinition | undefined; checked: FormDefinition }
  | { ok: false; reason: string };

type Source =
  | { mode: "builder"; model: BuilderModel }
  | {
      mode: "json";
      text: string;
      /** Builder model the JSON came from and its text; unchanged text returns to it. */
      origin?: { model: BuilderModel; text: string };
      /** Text of a template opened directly as JSON (version 2), to know whether it was edited. */
      baseline?: string;
    };

export type Evaluated =
  | { kind: "valid"; raw: unknown; form: FormDefinition; jsonOnly?: string }
  | { kind: "invalid"; issues: FormIssue[] };

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

/** Parses and validates JSON text exactly as the server would see it. */
export function evaluateJson(text: string): Evaluated {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return {
      kind: "invalid",
      issues: [
        {
          path: "",
          message: text.trimStart().startsWith("```")
            ? "コードブロックの「```」を外し、JSON本体だけを貼り付けてください。"
            : `JSONとして読めません（${e instanceof Error ? e.message : "構文エラー"}）。`,
        },
      ],
    };
  }
  const checked = validateForm(raw);
  if (!checked.ok) return { kind: "invalid", issues: checked.issues };
  const model = toModel(checked.form);
  return { kind: "valid", raw, form: checked.form, jsonOnly: model.ok ? undefined : model.reason };
}
export function evaluateModel(model: BuilderModel): Evaluated {
  const raw = fromModel(model);
  const checked = validateForm(raw);
  return checked.ok
    ? { kind: "valid", raw, form: checked.form }
    : { kind: "invalid", issues: checked.issues };
}
/** The create request's `form`: omitted when the result is the standard form. */
export function choiceOf(evaluated: Evaluated): FormChoice {
  if (evaluated.kind === "invalid")
    return { ok: false, reason: "回答フォームにエラーがあります。直してから作成してください。" };
  return {
    ok: true,
    form: isStandardForm(evaluated.form) ? undefined : (evaluated.raw as FormDefinition),
    checked: evaluated.form,
  };
}

/** Templates the builder cannot show (version 2 with computed values) open as JSON. */
export function templateSource(id: string): { source: Source; applied: string } {
  const template = FORM_TEMPLATES.find((t) => t.id === id)!;
  if (template.form.version === 1) {
    const model = templateModel(id);
    return { source: { mode: "builder", model }, applied: canonical(fromModel(model)) };
  }
  const checked = validateForm(template.form);
  if (!checked.ok) throw new Error(`template ${id} is invalid`);
  const text = pretty(template.form);
  return { source: { mode: "json", text, baseline: text }, applied: canonical(checked.form) };
}

function templateModel(id: string): BuilderModel {
  const template = FORM_TEMPLATES.find((t) => t.id === id)!;
  const checked = validateForm(template.form);
  if (!checked.ok) throw new Error(`template ${id} is invalid`);
  const result = toModel(checked.form);
  if (!result.ok) throw new Error(`template ${id}: ${result.reason}`);
  return result.model;
}

/** Three example candidates (tomorrow on) when none are entered yet. */
function exampleSlots(): SlotView[] {
  const today = new Date(jstToday() + "T00:00:00Z");
  return [1, 1, 2].map((offset, i) => {
    const day = new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);
    const [start, end] = i === 1 ? ["13:00", "14:00"] : ["19:00", "20:00"];
    return { id: `s${i}`, start: `${day}T${start}:00+09:00`, end: `${day}T${end}:00+09:00` };
  });
}

export function FormBuilder({
  candidates,
  onChange,
  disabled,
}: {
  candidates: Candidate[];
  onChange: (choice: FormChoice) => void;
  disabled: boolean;
}) {
  const [source, setSource] = useState<Source>(() => ({
    mode: "builder",
    model: templateModel("standard"),
  }));
  const [template, setTemplate] = useState("standard");
  /** Canonical definition of the last applied template, to know whether edits would be lost. */
  const [applied, setApplied] = useState(() => canonical(fromModel(templateModel("standard"))));
  const [replaceSource, setReplaceSource] = useState<Source | null>(null);
  const confirmReplace = replaceSource === source;
  const [switchError, setSwitchError] = useState("");
  const evaluated = useMemo(
    () => (source.mode === "builder" ? evaluateModel(source.model) : evaluateJson(source.text)),
    [source],
  );
  const choice = useMemo(() => choiceOf(evaluated), [evaluated]);
  const notify = useRef(onChange);
  notify.current = onChange;
  useEffect(() => notify.current(choice), [choice]);

  const dirty =
    source.mode === "json"
      ? source.text !== (source.origin?.text ?? source.baseline ?? "") ||
        (evaluated.kind === "valid" && canonical(evaluated.form) !== applied)
      : canonical(fromModel(source.model)) !== applied;

  function applyTemplate() {
    if (dirty && !confirmReplace) {
      setReplaceSource(source);
      return;
    }
    const next = templateSource(template);
    setSource(next.source);
    setApplied(next.applied);
    setReplaceSource(null);
    setSwitchError("");
  }
  function toJson() {
    if (source.mode === "json") return;
    const text = pretty(fromModel(source.model));
    setSource({ mode: "json", text, origin: { model: source.model, text } });
    setSwitchError("");
  }
  function toBuilder() {
    if (source.mode === "builder") return;
    // Untouched JSON goes back to the exact builder state it came from.
    if (source.origin && source.text === source.origin.text) {
      setSource({ mode: "builder", model: source.origin.model });
      setSwitchError("");
      return;
    }
    if (evaluated.kind === "invalid") {
      setSwitchError(
        "JSONのエラーを直すまで組み立てに切り替えられません。JSONはそのまま残しています。",
      );
      return;
    }
    const model = toModel(evaluated.form);
    if (!model.ok) {
      setSwitchError(`この定義は組み立てで表せないため、JSONでだけ編集できます。${model.reason}`);
      return;
    }
    setSource({ mode: "builder", model: model.model });
    setSwitchError("");
  }

  const issues = evaluated.kind === "invalid" ? evaluated.issues : [];
  const jsonOnly = evaluated.kind === "valid" ? evaluated.jsonOnly : undefined;
  return (
    <fieldset className="form-builder" disabled={disabled} aria-labelledby="form-builder-legend">
      <legend id="form-builder-legend">回答フォーム</legend>
      <div className="builder-template">
        <label className="field">
          テンプレート
          <select
            value={template}
            onChange={(e) => {
              setTemplate(e.target.value);
              setReplaceSource(null);
            }}
          >
            {FORM_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}：{t.description}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={confirmReplace ? "secondary danger-confirm" : "secondary"}
          onClick={applyTemplate}
        >
          {confirmReplace ? "置き換える" : "このテンプレートにする"}
        </button>
      </div>
      {confirmReplace && (
        <p className="notice" role="status">
          今のフォームの変更は失われます。もう一度押すと置き換えます。
        </p>
      )}
      <div className="builder-modes">
        <div className="answer-view" role="group" aria-label="編集方法">
          <button
            type="button"
            aria-pressed={source.mode === "builder"}
            className={source.mode === "builder" ? "chosen" : ""}
            onClick={toBuilder}
            aria-disabled={jsonOnly ? true : undefined}
            aria-describedby={jsonOnly ? "builder-json-only" : undefined}
          >
            組み立て
          </button>
          <button
            type="button"
            aria-pressed={source.mode === "json"}
            className={source.mode === "json" ? "chosen" : ""}
            onClick={toJson}
          >
            JSONで編集
          </button>
        </div>
        <AiPromptCopy />
      </div>
      {jsonOnly && source.mode === "json" && (
        <p className="notice json-only" id="builder-json-only" role="status">
          <strong>JSONだけで編集できる定義</strong>
          <span>{jsonOnly}</span>
        </p>
      )}
      <Notice error={switchError} />
      {source.mode === "builder" ? (
        <BuilderEditor
          model={source.model}
          issues={issues}
          onChange={(update) =>
            setSource((s) =>
              s.mode === "builder" ? { mode: "builder", model: update(s.model) } : s,
            )
          }
        />
      ) : (
        <JsonEditor
          text={source.text}
          issues={issues}
          onChange={(text) => {
            setSwitchError("");
            setSource((s) => (s.mode === "json" ? { ...s, text } : s));
          }}
        />
      )}
      {issues.length > 0 && (
        <div className="notice error builder-issues" role="alert">
          <strong>回答フォームのエラー {issues.length}件</strong>
          <ul>
            {issues.map((i, n) => (
              <li key={n}>
                {i.path && <code>{i.path}</code>} {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <FormPreview
        form={evaluated.kind === "valid" ? evaluated.form : undefined}
        candidates={candidates}
      />
    </fieldset>
  );
}

function AiPromptCopy() {
  const [request, setRequest] = useState("");
  const [computed, setComputed] = useState(false);
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState("");
  return (
    <details className="ai-prompt">
      <summary>AIで作る</summary>
      <label className="field">
        作りたいフォーム
        <textarea
          rows={2}
          maxLength={1000}
          value={request}
          placeholder="例：出欠と、懇親会に参加するかを聞きたい"
          onChange={(e) => setRequest(e.target.value)}
        />
      </label>
      <label className="option">
        <input type="checkbox" checked={computed} onChange={(e) => setComputed(e.target.checked)} />
        合計金額などの計算項目を使う（version 2。JSONでだけ編集できます）
      </label>
      <button
        type="button"
        className="secondary"
        onClick={async () => {
          const text = aiFormPrompt(request, { computed });
          try {
            await navigator.clipboard.writeText(text);
            setFallback("");
            setStatus("コピーしました。AIが返したJSONを「JSONで編集」に貼り付けてください。");
          } catch {
            setFallback(text);
            setStatus("コピーできませんでした。下の指示を選択してコピーしてください。");
          }
        }}
      >
        AI用の指示をコピー
      </button>
      <p className="hint" role="status">
        {status}
      </p>
      {fallback && (
        <textarea
          className="json-editor"
          aria-label="AI用の指示"
          readOnly
          rows={8}
          value={fallback}
          onFocus={(e) => e.target.select()}
        />
      )}
    </details>
  );
}

function JsonEditor({
  text,
  issues,
  onChange,
}: {
  text: string;
  issues: FormIssue[];
  onChange: (text: string) => void;
}) {
  return (
    <label className="field">
      定義のJSON
      <textarea
        className="json-editor"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={16}
        value={text}
        aria-invalid={issues.length > 0 || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

type ModelUpdate = (update: (model: BuilderModel) => BuilderModel) => void;

function BuilderEditor({
  model,
  issues,
  onChange,
}: {
  model: BuilderModel;
  issues: FormIssue[];
  onChange: ModelUpdate;
}) {
  const [addType, setAddType] = useState<(typeof ADDABLE_TYPES)[number]["type"]>("singleChoice");
  const extra = model.blocks
    .flatMap((b) => (b.kind === "section" ? b.items : [b]))
    .filter((i) => i.kind === "field" && i.field.type !== "perSlot.choice").length;
  return (
    <div className="builder">
      <ol className="builder-list">
        {model.blocks.map((block, i) => (
          <li key={block.elementId} className={`builder-node ${block.kind}`}>
            {block.kind === "section" ? (
              <SectionEditor
                model={model}
                section={block}
                index={i}
                count={model.blocks.length}
                issues={issues}
                onChange={onChange}
              />
            ) : (
              <ItemEditor
                model={model}
                item={block}
                index={i}
                count={model.blocks.length}
                issues={issues}
                onChange={onChange}
              />
            )}
          </li>
        ))}
      </ol>
      <div className="builder-add" role="group" aria-label="追加">
        <select
          aria-label="追加する項目の種類"
          value={addType}
          onChange={(e) => setAddType(e.target.value as typeof addType)}
        >
          {ADDABLE_TYPES.map((t) => (
            <option key={t.type} value={t.type}>
              {t.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="secondary"
          disabled={!canAddField(model)}
          onClick={() => onChange((m) => addField(m, addType))}
        >
          項目を追加
        </button>
        <button
          type="button"
          className="text-button"
          disabled={!canAddElement(model)}
          onClick={() => onChange(addSection)}
        >
          セクションを追加
        </button>
        <button
          type="button"
          className="text-button"
          disabled={!canAddElement(model)}
          onClick={() => onChange((m) => addText(m))}
        >
          文章を追加
        </button>
        <span className="field-count">
          追加項目 {extra} / {MAX_EXTRA_FIELDS}
        </span>
      </div>
    </div>
  );
}

function NodeIssues({ issues }: { issues: FormIssue[] }) {
  return issues.length ? (
    <ul className="node-issues">
      {issues.map((i, n) => (
        <li key={n}>{i.message}</li>
      ))}
    </ul>
  ) : null;
}

function MoveButtons({
  name,
  index,
  count,
  onMove,
  onRemove,
}: {
  name: string;
  index: number;
  count: number;
  onMove: (delta: -1 | 1) => void;
  onRemove?: () => void;
}) {
  return (
    <span className="node-actions">
      <button
        type="button"
        className="icon-button"
        aria-label={`「${name}」を上へ`}
        disabled={index === 0}
        onClick={() => onMove(-1)}
      >
        <Arrow up />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={`「${name}」を下へ`}
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      >
        <Arrow />
      </button>
      {onRemove && (
        <button
          type="button"
          className="icon-button danger"
          aria-label={`「${name}」を削除`}
          onClick={onRemove}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
            <path
              d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.6 8.5h4.8l.6-8.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </span>
  );
}
function Arrow({ up = false }: { up?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
      <path
        d={up ? "M8 13V3m-4 4 4-4 4 4" : "M8 3v10m-4-4 4 4 4-4"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SectionEditor({
  model,
  section,
  index,
  count,
  issues,
  onChange,
}: {
  model: BuilderModel;
  section: BuilderSection;
  index: number;
  count: number;
  issues: FormIssue[];
  onChange: ModelUpdate;
}) {
  const hasPrimary = section.items.some(
    (i) => i.kind === "field" && i.field.type === "perSlot.choice",
  );
  const set = (patch: Partial<BuilderSection>) =>
    onChange((m) => updateNode<BuilderSection>(m, section.elementId, (s) => ({ ...s, ...patch })));
  return (
    <div className="builder-section">
      <div className="node-head">
        <span className="node-kind">セクション</span>
        <input
          aria-label="セクションの見出し"
          maxLength={60}
          value={section.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <MoveButtons
          name={section.title}
          index={index}
          count={count}
          onMove={(d) => onChange((m) => moveNode(m, section.elementId, d))}
          onRemove={
            hasPrimary ? undefined : () => onChange((m) => removeNode(m, section.elementId))
          }
        />
      </div>
      <NodeIssues issues={issuesFor(issues, section)} />
      <details className="node-settings">
        <summary>セクションの設定</summary>
        <label className="field">
          説明
          <textarea
            rows={2}
            maxLength={300}
            value={section.description ?? ""}
            onChange={(e) => set({ description: e.target.value || undefined })}
          />
        </label>
        <ConditionEditor
          model={model}
          elementId={section.elementId}
          value={section.visible}
          onChange={(visible) => set({ visible })}
        />
        {section.items.length === 0 && <p className="hint">項目がありません。</p>}
      </details>
      <ol className="builder-list nested">
        {section.items.map((item, i) => (
          <li key={item.elementId} className={`builder-node ${item.kind}`}>
            <ItemEditor
              model={model}
              item={item}
              index={i}
              count={section.items.length}
              issues={issues}
              onChange={onChange}
            />
          </li>
        ))}
      </ol>
      <div className="builder-add" role="group" aria-label={`「${section.title}」に追加`}>
        <button
          type="button"
          className="text-button"
          disabled={!canAddField(model)}
          onClick={() => onChange((m) => addField(m, "singleChoice", section.elementId))}
        >
          このセクションに項目を追加
        </button>
        <button
          type="button"
          className="text-button"
          disabled={!canAddElement(model)}
          onClick={() => onChange((m) => addText(m, section.elementId))}
        >
          文章を追加
        </button>
      </div>
    </div>
  );
}

function ItemEditor(props: {
  model: BuilderModel;
  item: BuilderItem;
  index: number;
  count: number;
  issues: FormIssue[];
  onChange: ModelUpdate;
}) {
  return props.item.kind === "text" ? (
    <TextEditor {...props} item={props.item} />
  ) : (
    <FieldEditor {...props} item={props.item} />
  );
}

function Placement({
  model,
  elementId,
  onChange,
}: {
  model: BuilderModel;
  elementId: string;
  onChange: ModelUpdate;
}) {
  const sections = model.blocks.filter((b): b is BuilderSection => b.kind === "section");
  if (!sections.length) return null;
  const current = containerOf(model, elementId) ?? "";
  return (
    <label className="field">
      置き場所
      <select
        value={current}
        onChange={(e) => onChange((m) => relocate(m, elementId, e.target.value || undefined))}
      >
        <option value="">セクションの外（最後）</option>
        {sections.map((s) => (
          <option key={s.elementId} value={s.elementId}>
            {s.title}（最後）
          </option>
        ))}
      </select>
    </label>
  );
}

function TextEditor({
  model,
  item,
  index,
  count,
  issues,
  onChange,
}: {
  model: BuilderModel;
  item: BuilderText;
  index: number;
  count: number;
  issues: FormIssue[];
  onChange: ModelUpdate;
}) {
  const set = (patch: Partial<BuilderText>) =>
    onChange((m) => updateNode<BuilderText>(m, item.elementId, (t) => ({ ...t, ...patch })));
  return (
    <div>
      <div className="node-head">
        <span className="node-kind">文章</span>
        <input
          aria-label="表示する文章"
          maxLength={500}
          value={item.content}
          onChange={(e) => set({ content: e.target.value })}
        />
        <MoveButtons
          name={item.content}
          index={index}
          count={count}
          onMove={(d) => onChange((m) => moveNode(m, item.elementId, d))}
          onRemove={() => onChange((m) => removeNode(m, item.elementId))}
        />
      </div>
      <NodeIssues issues={issuesFor(issues, item)} />
      <details className="node-settings">
        <summary>文章の設定</summary>
        <Placement model={model} elementId={item.elementId} onChange={onChange} />
        <ConditionEditor
          model={model}
          elementId={item.elementId}
          value={item.visible}
          onChange={(visible) => set({ visible })}
        />
      </details>
    </div>
  );
}

function FieldEditor({
  model,
  item,
  index,
  count,
  issues,
  onChange,
}: {
  model: BuilderModel;
  item: BuilderField;
  index: number;
  count: number;
  issues: FormIssue[];
  onChange: ModelUpdate;
}) {
  const field = item.field;
  const primary = field.type === "perSlot.choice";
  const set = (patch: Partial<BuilderField>) =>
    onChange((m) => updateNode<BuilderField>(m, item.elementId, (f) => ({ ...f, ...patch })));
  const setField = (patch: Partial<Field>) =>
    onChange((m) =>
      updateNode<BuilderField>(m, item.elementId, (f) => {
        const next = { ...f.field, ...patch } as Field;
        // A text field's component follows `multiline` (TextInput ⇔ TextArea).
        const components = componentsFor(next);
        return {
          ...f,
          field: next,
          component: components.includes(f.component) ? f.component : components[0]!,
        };
      }),
    );
  const nodeIssues = issuesFor(issues, item);
  return (
    <div>
      <div className="node-head">
        <span className="node-kind">{TYPE_NAMES[field.type]}</span>
        <input
          aria-label="項目名"
          maxLength={60}
          value={field.label}
          aria-invalid={nodeIssues.length > 0 || undefined}
          onChange={(e) => setField({ label: e.target.value })}
        />
        <MoveButtons
          name={field.label}
          index={index}
          count={count}
          onMove={(d) => onChange((m) => moveNode(m, item.elementId, d))}
          onRemove={primary ? undefined : () => onChange((m) => removeNode(m, item.elementId))}
        />
      </div>
      <p className="node-meta">
        {field.visibility === "organizer" ? (
          <span className="scope-badge">主催者のみ</span>
        ) : (
          <span className="scope-badge">リンクを知っている人</span>
        )}
        {field.required && !primary && <span className="scope-badge">必須</span>}
        {item.visible && <span className="scope-badge">条件つき</span>}
        <span className="node-id">ID {item.fieldId}</span>
      </p>
      <NodeIssues issues={nodeIssues} />
      <details className="node-settings">
        <summary>項目の設定</summary>
        <label className="field">
          説明
          <input
            maxLength={200}
            value={field.help ?? ""}
            onChange={(e) => setField({ help: e.target.value || undefined })}
          />
        </label>
        <div className="settings-row">
          <label className="field">
            表示部品
            <select
              value={item.component}
              onChange={(e) => set({ component: e.target.value as BuilderField["component"] })}
            >
              {componentsFor(field).map((c) => (
                <option key={c} value={c}>
                  {COMPONENT_NAMES[c]}
                </option>
              ))}
            </select>
          </label>
          {!primary && (
            <label className="field">
              公開範囲
              <select
                value={field.visibility}
                onChange={(e) => setField({ visibility: e.target.value as "public" | "organizer" })}
              >
                <option value="public">リンクを知っている人</option>
                <option value="organizer">主催者のみ</option>
              </select>
            </label>
          )}
        </div>
        {!primary && (
          <label className="option">
            <input
              type="checkbox"
              checked={field.required}
              onChange={(e) => setField({ required: e.target.checked })}
            />
            {field.type === "boolean" ? "チェックを必須にする" : "必須にする"}
          </label>
        )}
        <TypeSettings item={item} setField={setField} set={set} />
        {!primary && <Placement model={model} elementId={item.elementId} onChange={onChange} />}
        {!primary && (
          <ConditionEditor
            model={model}
            elementId={item.elementId}
            value={item.visible}
            onChange={(visible) => set({ visible })}
          />
        )}
      </details>
    </div>
  );
}

const intOrUndefined = (text: string) => {
  if (text.trim() === "") return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
};

function TypeSettings({
  item,
  setField,
  set,
}: {
  item: BuilderField;
  setField: (patch: Partial<Field>) => void;
  set: (patch: Partial<BuilderField>) => void;
}) {
  const field = item.field;
  const placeholder =
    field.type === "text" || field.type === "number" ? (
      <label className="field">
        入力例（placeholder）
        <input
          maxLength={100}
          value={item.placeholder ?? ""}
          onChange={(e) => set({ placeholder: e.target.value || undefined })}
        />
      </label>
    ) : null;
  switch (field.type) {
    case "perSlot.choice":
    case "singleChoice":
    case "multiChoice":
      return (
        <>
          <OptionsEditor field={field} setField={setField} />
          {field.type === "multiChoice" && (
            <div className="settings-row">
              <NumberSetting
                label="最少選択数"
                value={field.minSelected}
                min={1}
                max={20}
                onChange={(minSelected) => setField({ minSelected })}
              />
              <NumberSetting
                label="最大選択数"
                value={field.maxSelected}
                min={1}
                max={20}
                onChange={(maxSelected) => setField({ maxSelected })}
              />
            </div>
          )}
        </>
      );
    case "text":
      return (
        <>
          <div className="settings-row">
            <NumberSetting
              label="最大文字数"
              value={field.maxLength}
              min={1}
              max={1000}
              onChange={(maxLength) => setField({ maxLength: maxLength ?? 1 })}
            />
          </div>
          <label className="option">
            <input
              type="checkbox"
              checked={field.multiline}
              onChange={(e) => setField({ multiline: e.target.checked })}
            />
            複数行で入力する
          </label>
          {placeholder}
        </>
      );
    case "number":
      return (
        <>
          <div className="settings-row">
            <NumberSetting label="最小値" value={field.min} onChange={(min) => setField({ min })} />
            <NumberSetting label="最大値" value={field.max} onChange={(max) => setField({ max })} />
            <label className="field">
              単位
              <input
                maxLength={8}
                value={field.unit ?? ""}
                onChange={(e) => setField({ unit: e.target.value || undefined })}
              />
            </label>
          </div>
          {placeholder}
        </>
      );
    case "boolean":
      return null;
  }
}

/** Keeps the typed text so "-" or "" mid-edit is not lost; reports integers only. */
function NumberSetting({
  label,
  value,
  min,
  max,
  className,
  onChange,
}: {
  label: string;
  value: number | undefined;
  min?: number;
  max?: number;
  className?: string;
  onChange: (value: number | undefined) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  useEffect(() => {
    if (intOrUndefined(text) !== value) setText(value === undefined ? "" : String(value));
    // Only follow outside changes; typing keeps its own text.
  }, [value]); // oxlint-disable-line react-hooks/exhaustive-deps
  const input = (
    <input
      className={className}
      aria-label={className ? label : undefined}
      type="number"
      inputMode="numeric"
      step={1}
      min={min}
      max={max}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(intOrUndefined(e.target.value));
      }}
    />
  );
  if (className) return input;
  return (
    <label className="field">
      {label}
      {input}
    </label>
  );
}

function OptionsEditor({
  field,
  setField,
}: {
  field: Extract<Field, { options: unknown }>;
  setField: (patch: Partial<Field>) => void;
}) {
  const primary = field.type === "perSlot.choice";
  const options = field.options as { value: string; label: string; score?: number }[];
  const max = primary ? 7 : 20;
  const update = (next: typeof options) => setField({ options: next } as Partial<Field>);
  return (
    <fieldset className="options-editor">
      <legend>選択肢</legend>
      <ol>
        {options.map((o, i) => (
          <li key={o.value}>
            <input
              aria-label={`選択肢${i + 1}の表示名`}
              maxLength={primary ? 8 : 40}
              value={o.label}
              onChange={(e) =>
                update(options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
              }
            />
            {primary && (
              <NumberSetting
                className="score-input"
                label={`選択肢${i + 1}の点数`}
                min={-10}
                max={10}
                value={o.score}
                onChange={(score) => update(options.map((x, j) => (j === i ? { ...x, score } : x)))}
              />
            )}
            <span className="node-id" title="保存される値">
              {o.value}
            </span>
            <span className="node-actions">
              <button
                type="button"
                className="icon-button"
                aria-label={`選択肢「${o.label}」を上へ`}
                disabled={i === 0}
                onClick={() => {
                  const next = [...options];
                  [next[i - 1], next[i]] = [next[i]!, next[i - 1]!];
                  update(next);
                }}
              >
                <Arrow up />
              </button>
              <button
                type="button"
                className="icon-button danger"
                aria-label={`選択肢「${o.label}」を削除`}
                disabled={options.length <= 2}
                onClick={() => update(options.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          </li>
        ))}
      </ol>
      {primary && <p className="hint">点数の合計が最も高い候補に「最多」が付きます。</p>}
      <button
        type="button"
        className="text-button"
        disabled={options.length >= max}
        onClick={() => {
          const value = freshOptionValue(options);
          update([
            ...options,
            primary
              ? { value, label: `選択${options.length + 1}`.slice(0, 8), score: 0 }
              : { value, label: `選択肢${options.length + 1}` },
          ]);
        }}
      >
        選択肢を追加
      </button>
    </fieldset>
  );
}

function ConditionEditor({
  model,
  elementId,
  value,
  onChange,
}: {
  model: BuilderModel;
  elementId: string;
  value: Condition | undefined;
  onChange: (value: Condition | undefined) => void;
}) {
  const id = useId();
  const targets = conditionTargets(model, elementId);
  const parts = value ? conditionParts(value) : undefined;
  const target = parts ? targets.find((t) => t.fieldId === parts.fieldId) : undefined;
  // A stored condition that is no longer allowed here stays visible (and is reported by validation).
  const stale = parts && !target;
  if (!targets.length && !value) return null;
  return (
    <fieldset className="condition-editor">
      <legend>表示条件</legend>
      <div className="settings-row">
        <label className="field">
          <span className="visually-hidden">条件にする項目</span>
          <select
            id={`${id}-field`}
            value={parts?.fieldId ?? ""}
            onChange={(e) => {
              const next = targets.find((t) => t.fieldId === e.target.value);
              onChange(next ? defaultCondition(next.fieldId, next.field) : undefined);
            }}
          >
            <option value="">常に表示</option>
            {stale && <option value={parts.fieldId}>{parts.fieldId}（使えない参照）</option>}
            {targets.map((t) => (
              <option key={t.fieldId} value={t.fieldId}>
                「{t.field.label}」
              </option>
            ))}
          </select>
        </label>
        {parts && target && (
          <label className="field">
            <span className="visually-hidden">条件の種類</span>
            <select
              value={parts.operator}
              onChange={(e) => {
                const operator = e.target.value as ConditionOperator;
                const start = defaultCondition(target.fieldId, target.field)!;
                const operand = conditionParts(start).operand;
                onChange(makeCondition(target.fieldId, operator, operand));
              }}
            >
              {operatorsFor(target.field).map((op) => (
                <option key={op} value={op}>
                  {OPERATOR_NAMES[op]}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {parts && target && (
        <OperandEditor
          field={target.field}
          operator={parts.operator}
          operand={parts.operand}
          onChange={(operand) => onChange(makeCondition(target.fieldId, parts.operator, operand))}
        />
      )}
      {stale && (
        <button type="button" className="text-button" onClick={() => onChange(undefined)}>
          条件を外す
        </button>
      )}
    </fieldset>
  );
}

function OperandEditor({
  field,
  operator,
  operand,
  onChange,
}: {
  field: Field;
  operator: ConditionOperator;
  operand: string | number | boolean | string[];
  onChange: (operand: string | number | boolean | string[]) => void;
}): ReactNode {
  if (operator === "in" && "options" in field) {
    const list = Array.isArray(operand) ? operand : [];
    return (
      <div className="option-list" role="group" aria-label="条件の選択肢">
        <p className="hint">条件にする選択肢を1つ以上選んでください。</p>
        {field.options.map((o) => (
          <label key={o.value} className="option">
            <input
              type="checkbox"
              checked={list.includes(o.value)}
              disabled={list.length === 1 && list.includes(o.value)}
              onChange={(e) => {
                const next = e.target.checked
                  ? field.options
                      .map((x) => x.value)
                      .filter((v) => v === o.value || list.includes(v))
                  : list.filter((v) => v !== o.value);
                if (next.length) onChange(next);
              }}
            />
            {o.label}
          </label>
        ))}
      </div>
    );
  }
  if ("options" in field)
    return (
      <label className="field">
        <span className="visually-hidden">条件の値</span>
        <select value={String(operand)} onChange={(e) => onChange(e.target.value)}>
          {!field.options.some((o) => o.value === operand) && (
            <option value={String(operand)}>{String(operand)}（削除済み）</option>
          )}
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  if (field.type === "boolean")
    return (
      <label className="field">
        <span className="visually-hidden">条件の値</span>
        <select value={String(operand)} onChange={(e) => onChange(e.target.value === "true")}>
          <option value="true">チェックあり</option>
          <option value="false">チェックなし</option>
        </select>
      </label>
    );
  return (
    <NumberSetting
      label="条件の値"
      value={typeof operand === "number" ? operand : undefined}
      onChange={(n) => onChange(n ?? 0)}
    />
  );
}

function FormPreview({
  form,
  candidates,
}: {
  form: FormDefinition | undefined;
  candidates: Candidate[];
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const example = candidates.length === 0;
  const slots = useMemo<SlotView[]>(
    () =>
      example
        ? exampleSlots()
        : candidates.map((c) => ({
            id: `${c.start}/${c.end}`,
            start: c.start + ":00+09:00",
            end: c.end ? c.end + ":00+09:00" : undefined,
          })),
    [candidates, example],
  );
  useEffect(() => {
    if (form) {
      const ids = slots.map((slot) => slot.id);
      setDraft((current) => reconcileDraft(form, ids, current));
    }
    setCheck(null);
  }, [form, slots]);
  const labels = (visibility: "public" | "organizer") =>
    form ? scopeLabels(form, visibility) : [];
  return (
    <section className="form-preview" aria-labelledby="form-preview-heading">
      <h2 id="form-preview-heading">
        プレビュー
        {example && <span className="scope-badge">例の候補日時</span>}
      </h2>
      {form ? (
        <>
          <AnswerFields
            form={form}
            slots={slots}
            draft={draft}
            onChange={(update) => {
              setCheck(null);
              setDraft(update);
            }}
            showMissing={check?.ok === false}
          />
          <Visibility publicLabels={labels("public")} organizerLabels={labels("organizer")} />
          <div className="preview-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const result = checkDraft(
                  form,
                  slots.map((s) => s.id),
                  draft,
                );
                setCheck(
                  result.ok
                    ? { ok: true, text: "この入力で送信できます。" }
                    : { ok: false, text: result.errors.join(" ") },
                );
              }}
            >
              入力を確かめる
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setDraft({});
                setCheck(null);
              }}
            >
              入力を消す
            </button>
          </div>
          {check && (
            <p className={check.ok ? "notice success" : "notice error"} role="status">
              {check.text}
            </p>
          )}
        </>
      ) : (
        <p className="notice" role="status">
          定義にエラーがあるため表示できません。
        </p>
      )}
    </section>
  );
}
