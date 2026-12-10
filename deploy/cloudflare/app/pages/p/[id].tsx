import { useEffect, useRef, useState } from "react";
import type { calendarLinks } from "../../server/calendar-links";
import type { PublicPoll, ResponseView, SavedResponse } from "../../server/service";
import type { Props } from "./[id].server";
import {
  evaluateVisibility,
  hasValue,
  requiredMessage,
  unansweredSlotIds,
  type AnswerValues,
  type FormDefinition,
} from "../../shared/form";
import { api, secret, dateLabel, Copy, Notice, saveKey, readKey, Visibility } from "../_ui";
import { AnswerFields } from "../_answer-form";
import { AnswerResults } from "../_answer-results";
import {
  checkDraft,
  draftFromValues,
  draftValues,
  primaryField,
  reconcileDraft,
  type Draft,
} from "../_answer-draft";
import { CandidatePicker, type Candidate } from "../_candidate-picker";
import { pickerCandidates, removedSlotIds, sameSlots, slotRequest } from "../_slot-edit";
import {
  agentResponse,
  answerContext,
  applyAnswerFill,
  checkAgentSubmit,
  fillInputSchema,
  hasOrganizerFields,
  registerWebMcpTools,
  SUBMIT_ON_SCREEN,
  type AnswerForm,
} from "../_webmcp";
type SaveResult =
  | { saved: true; message: string; poll: PublicPoll; responseId: string }
  | { saved: false; message: string };
type Status = { status?: number; code?: string };
/** Organizer view (organizer-only values). Kept apart from `poll`, which WebMCP reads. */
type OrganizerData = { source: PublicPoll; poll: PublicPoll };

function fieldLabels(form: FormDefinition, visibility: "public" | "organizer") {
  return Object.values(form.fields)
    .filter((f) => f.visibility === visibility && f.type !== "perSlot.choice")
    .map((f) => f.label);
}
/** Unanswered slots plus required fields shown now but left empty. */
function missingCount(form: FormDefinition, slotIds: string[], draft: Draft) {
  const values = draftValues(form, draft);
  const shown = evaluateVisibility(form, values, slotIds).fields;
  const fields = Object.entries(form.fields).filter(
    ([id, f]) =>
      f.type !== "perSlot.choice" &&
      f.required &&
      shown.get(id) &&
      (!hasValue(f, values[id], slotIds) || (f.type === "boolean" && values[id] !== true)),
  ).length;
  return unansweredSlotIds(form, slotIds, values as AnswerValues).length + fields;
}

export default function PollPage({ id }: Props) {
  const [poll, setPollState] = useState<PublicPoll | null>(null),
    [error, setError] = useState(""),
    [admin, setAdmin] = useState(""),
    [origin, setOrigin] = useState(""),
    [name, setName] = useState(""),
    [comment, setComment] = useState(""),
    [draft, setDraft] = useState<Draft>({}),
    [editing, setEditing] = useState<{ id: string; key: string; revision: number } | null>(null),
    [pending, setPending] = useState(false),
    [success, setSuccess] = useState(""),
    [selected, setSelected] = useState(""),
    [adminMessage, setAdminMessage] = useState(""),
    [adminError, setAdminError] = useState(""),
    [armed, setArmed] = useState<"finalized" | "closed" | null>(null),
    [missingCheck, setMissingCheck] = useState(false),
    [organizer, setOrganizer] = useState<OrganizerData | null>(null);
  /** Every public poll goes through here so the draft follows the current slots. */
  function applyPoll(p: PublicPoll) {
    setPollState(p);
    setDraft((d) => reconcileDraft(p.form, p.slotIds, d));
  }
  const [ownerAccess, setOwnerAccess] = useState<{ id: string; revision: number } | null>(null);
  const isOwner = ownerAccess?.id === id && ownerAccess.revision === poll?.revision;
  const canManage = !!admin || isOwner;
  useEffect(() => {
    let cancelled = false;
    setOwnerAccess(null);
    if (!poll || poll.id !== id) return;
    const revision = poll.revision;
    void fetch(`/api/create/polls/${id}/manage`, { redirect: "error" })
      .then(async (response) => {
        if (!response.ok) return;
        const result = (await response.json()) as { id?: string; canManage?: boolean };
        if (!cancelled && result.id === id && result.canManage === true)
          setOwnerAccess({ id, revision });
      })
      .catch(() => {
        /* Participants stay on the public page without a login prompt. */
      });
    return () => {
      cancelled = true;
    };
  }, [id, poll?.revision]);
  // The organizer view is fetched only with management rights and never replaces `poll`.
  useEffect(() => {
    let cancelled = false;
    if (!poll || poll.id !== id || !canManage) return;
    const revision = poll.revision;
    void (async () => {
      try {
        const response = isOwner
          ? await fetch(`/api/create/polls/${id}/organizer-view`, {
              redirect: "error",
              cache: "no-store",
            })
          : await fetch(`/api/polls/${id}/organizer-view`, {
              method: "POST",
              headers: { Authorization: `Bearer ${admin}` },
              redirect: "error",
              cache: "no-store",
            });
        if (!response.ok) return;
        const view = (await response.json()) as PublicPoll;
        if (!cancelled && view.id === id && view.revision === revision)
          setOrganizer({ source: poll, poll: view });
      } catch {
        /* The shared view stays on screen. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, admin, isOwner, canManage, poll]);
  const [calendarAccess, setCalendarAccess] = useState<{
    revision: number;
    id: string;
    requestedAdmin: string;
    links: NonNullable<ReturnType<typeof calendarLinks>>;
    adminKey: string;
  } | null>(null);
  const [calendarPending, setCalendarPending] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setCalendarAccess(null);
    if (poll?.status !== "finalized") return;
    const revision = poll.revision;
    async function load() {
      const paths = [
        ...(admin ? [{ path: `/api/polls/${id}/calendar-links`, key: admin }] : []),
        { path: `/api/create/polls/${id}/calendar-links`, key: "" },
      ];
      for (const { path, key } of paths) {
        try {
          const response = await fetch(path, {
            headers: key ? { Authorization: `Bearer ${key}` } : {},
            redirect: "error",
          });
          if (!response.ok) continue;
          const links = (await response.json()) as NonNullable<ReturnType<typeof calendarLinks>>;
          if (!cancelled)
            setCalendarAccess({ revision, id, requestedAdmin: admin, links, adminKey: key });
          return;
        } catch {
          /* Public participants never receive a login prompt. */
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id, admin, poll?.revision, poll?.status]);
  async function downloadCalendar() {
    if (!calendarAccess) return;
    setCalendarPending(true);
    setError("");
    try {
      const response = await fetch(calendarAccess.links.ics, {
        headers: calendarAccess.adminKey
          ? { Authorization: `Bearer ${calendarAccess.adminKey}` }
          : {},
        redirect: "error",
      });
      if (!response.ok)
        throw new Error("カレンダーを取得できませんでした。管理者として再読み込みしてください。");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `awaseru-${id}.ics`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCalendarPending(false);
    }
  }
  const [assistNotice, setAssistNotice] = useState("");
  const [loadingOwn, setLoadingOwn] = useState(false);
  const ownRead = useRef({ sequence: 0, pending: false });
  const saving = useRef(false);
  // Agent tools are registered once per poll and read the latest page state from here. Only the
  // shared poll is kept here; the organizer view and the slot-edit response never are.
  const live = useRef({ poll, editing, name, comment, draft });
  live.current = { poll, editing, name, comment, draft };
  const saveRef = useRef<(form: AnswerForm) => Promise<SaveResult>>(async () => ({
    saved: false,
    message: "日程調整を読み込んでいます。",
  }));
  const loaded = poll?.id === id;
  useEffect(() => {
    // The definition never changes after creation, so the schemas are built once per poll.
    const form = live.current.poll?.form;
    if (!loaded || !form) return;
    const controller = new AbortController();
    const screenOnly = hasOrganizerFields(form);
    const fillForm = (result: AnswerForm) => {
      live.current = { ...live.current, ...result };
      setName(result.name);
      setComment(result.comment);
      setDraft(result.draft);
    };
    registerWebMcpTools(
      [
        {
          name: "get_poll_for_answer",
          title: "日程調整の候補を確認",
          description:
            "この日程調整の題名・説明・受付状態・revision・候補日時（日本時間）と候補ID・候補ごとの回答の選択肢別人数、リンクを知っている人に公開される回答項目の定義と、回答フォームの入力中の内容を返します。fill_answer_form の candidate にはここで返す番号を使います。",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          annotations: { readOnlyHint: true, untrustedContentHint: true },
          async execute() {
            const { poll, editing, name, comment, draft } = live.current;
            if (!poll) throw new Error("日程調整を読み込んでいます。");
            return answerContext(
              poll,
              { mode: editing ? "edit" : "new", name, comment, draft },
              dateLabel,
            );
          },
        },
        {
          name: "fill_answer_form",
          title: "回答フォームに入力",
          description:
            "回答フォームに名前・コメント・候補ごとの回答と、公開される回答項目の値を入力します。保存はしません。回答者が画面で確認して送信するか、回答者の同意を得て submit_answer で送信します。主催者だけが読める項目は入力できません。",
          inputSchema: fillInputSchema(form),
          async execute(input) {
            if (saving.current) throw new Error("保存しています。完了を待ってください。");
            if (ownRead.current.pending) throw new Error("回答を読み込んでいます。");
            const { poll, editing, name, comment, draft } = live.current;
            if (!poll) throw new Error("日程調整を読み込んでいます。");
            const result = applyAnswerFill(poll, { name, comment, draft }, input);
            fillForm(result.form);
            setSuccess("");
            setAssistNotice(
              "AIアシスタントが回答を入力しました。内容を確認してから送信してください。",
            );
            document
              .getElementById("answer-heading")
              ?.scrollIntoView({ behavior: scrollBehavior() });
            const incomplete = result.unansweredCandidates.length || result.missingFields.length;
            return {
              filled: true,
              submitted: false,
              mode: editing ? "edit" : "new",
              unansweredCandidates: result.unansweredCandidates,
              missingFields: result.missingFields,
              nextStep: screenOnly
                ? SUBMIT_ON_SCREEN
                : incomplete
                  ? "未入力の候補または必須項目があります。すべて入力してから送信します。"
                  : "回答者が画面で確認して送信するか、回答者の同意を得て submit_answer で送信します。",
            };
          },
        },
        {
          name: "submit_answer",
          title: "回答を送信",
          description:
            "回答フォームの内容を保存します。name・comment・answers・values を指定すると、fill_answer_form と同じ規則で入力してから保存します。保存した名前・回答・コメントと公開される回答項目は、参加URLを知っている人全員に公開されます。すべての候補に回答が必要です。回答者の同意を得てから呼んでください。" +
            (screenOnly ? ` ${SUBMIT_ON_SCREEN}` : ""),
          inputSchema: fillInputSchema(form),
          annotations: { consequentialHint: true },
          async execute(input) {
            if (saving.current) throw new Error("保存しています。完了を待ってください。");
            if (ownRead.current.pending) throw new Error("回答を読み込んでいます。");
            const { poll, editing, name, comment, draft } = live.current;
            if (!poll) throw new Error("日程調整を読み込んでいます。");
            let current: AnswerForm = { name, comment, draft };
            if (input && Object.keys(input).length) {
              current = applyAnswerFill(poll, current, input).form;
              fillForm(current);
            }
            checkAgentSubmit(poll, current);
            const result = await saveRef.current(current);
            if (!result.saved) throw new Error(result.message);
            setAssistNotice(
              "AIアシスタントが回答を送信しました。内容が違う場合は、このまま編集して更新してください。",
            );
            return {
              submitted: true,
              mode: editing ? "updated" : "created",
              message: result.message,
              response: agentResponse(result.poll, result.responseId),
            };
          },
        },
      ],
      controller.signal,
    );
    return () => controller.abort();
  }, [id, loaded]);
  const request = useRef<{ editKey: string; idempotencyKey: string } | null>(null);
  const snapshot = useRef<unknown>(null);
  const successRef = useRef<HTMLParagraphElement>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(armTimer.current), []);
  // Bring the answer confirmation (and the edit link under it) into view where the submit was pressed.
  useEffect(() => {
    if (success)
      successRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
  }, [success]);
  /** Loads the respondent's own answer in full with the edit key; never falls back to shared data. */
  async function openOwn(rid: string, key: string) {
    if (saving.current) return false;
    const sequence = ++ownRead.current.sequence;
    ownRead.current.pending = true;
    setLoadingOwn(true);
    setError("");
    setSuccess("");
    setAssistNotice("");
    try {
      const r = await api<{ poll: PublicPoll; ownResponse: ResponseView }>(
        `/api/polls/${id}/responses/${rid}/read`,
        "POST",
        undefined,
        key,
      );
      if (sequence !== ownRead.current.sequence) return false;
      applyPoll(r.poll);
      request.current = null;
      snapshot.current = null;
      setEditing({ id: rid, key, revision: r.ownResponse.revision });
      setName(r.ownResponse.name);
      setComment(r.ownResponse.comment);
      setDraft(draftFromValues(r.poll.form, r.ownResponse.values));
      setMissingCheck(false);
      return true;
    } catch (e) {
      if (sequence !== ownRead.current.sequence) return false;
      if (live.current.editing) {
        setEditing(null);
        setDraft({});
        setName("");
        setComment("");
        setMissingCheck(false);
      }
      setError(
        `回答を読み込めませんでした。編集リンクを確認してください。（${(e as Error).message}）`,
      );
      return false;
    } finally {
      if (sequence === ownRead.current.sequence) {
        ownRead.current.pending = false;
        setLoadingOwn(false);
      }
    }
  }
  useEffect(() => {
    let cancelled = false;
    setLoadingOwn(false);
    const fragment = new URLSearchParams(location.hash.slice(1));
    const a = fragment.get("admin") || readKey(`awaseru-admin-${id}`) || "";
    if (a) saveKey(`awaseru-admin-${id}`, a);
    setAdmin(a);
    const edit = fragment.get("edit"),
      rid = fragment.get("response");
    if (edit && rid) saveKey(`awaseru-edit-${id}-${rid}`, edit);
    setOrigin(location.origin);
    api<PublicPoll>(`/api/polls/${id}`)
      .then((p) => {
        if (cancelled) return;
        applyPoll(p);
        if (edit && rid) void openOwn(rid, edit);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
      ownRead.current.sequence++;
      ownRead.current.pending = false;
    };
  }, [id]);
  async function reload() {
    try {
      applyPoll(await api<PublicPoll>(`/api/polls/${id}`));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function submit(e: React.SubmitEvent) {
    e.preventDefault();
    void saveAnswer({ name, comment, draft });
  }
  /** Applies a saved answer: the shared poll for everyone, the own answer (all fields) for the form. */
  function applySaved(saved: SavedResponse, key: string) {
    applyPoll(saved.poll);
    setEditing({ id: saved.responseId, key, revision: saved.ownResponse.revision });
    setName(saved.ownResponse.name);
    setComment(saved.ownResponse.comment);
    setDraft(draftFromValues(saved.poll.form, saved.ownResponse.values));
    setMissingCheck(false);
  }
  /** Saves the given form with the existing APIs; the submit button and the agent tool share it. */
  async function saveAnswer(input: AnswerForm): Promise<SaveResult> {
    const { poll, editing } = live.current;
    if (!poll) return { saved: false, message: "日程調整を読み込んでいます。" };
    if (saving.current) return { saved: false, message: "保存しています。完了を待ってください。" };
    if (ownRead.current.pending) return { saved: false, message: "回答を読み込んでいます。" };
    setError("");
    setSuccess("");
    setAssistNotice("");
    const checked = checkDraft(poll.form, poll.slotIds, input.draft);
    if (!checked.ok) {
      const message = checked.errors.join(" / ");
      setMissingCheck(true);
      // Unanswered candidates alone are pointed out next to the submit button instead.
      if (checked.errors.some((m) => m !== requiredMessage(primaryField(poll.form))))
        setError(message);
      return { saved: false, message };
    }
    saving.current = true;
    setPending(true);
    try {
      const body = {
        name: input.name,
        comment: input.comment,
        values: checked.values,
        pollRevision: poll.revision,
      };
      if (editing) {
        const saved = await api<SavedResponse>(
          `/api/polls/${id}/responses/${editing.id}`,
          "PATCH",
          { ...body, revision: editing.revision },
          editing.key,
        );
        applySaved(saved, editing.key);
        const message = "回答を更新しました。";
        setSuccess(message);
        return { saved: true, message, poll: saved.poll, responseId: saved.responseId };
      }
      if (!request.current)
        request.current = { editKey: secret(), idempotencyKey: crypto.randomUUID() };
      if (!snapshot.current) snapshot.current = { ...body, ...request.current };
      const saved = await api<SavedResponse>(
        `/api/polls/${id}/responses`,
        "POST",
        snapshot.current,
      );
      saveKey(`awaseru-edit-${id}-${saved.responseId}`, request.current.editKey);
      applySaved(saved, request.current.editKey);
      location.hash = `response=${saved.responseId}&edit=${request.current.editKey}`;
      snapshot.current = null;
      const message = "回答しました。";
      setSuccess(message);
      return { saved: true, message, poll: saved.poll, responseId: saved.responseId };
    } catch (e) {
      const { status, code } = e as Status;
      if (status === 422 || code === "state_changed") {
        snapshot.current = null;
        request.current = null;
      }
      let message =
        (e as Error).message +
        (snapshot.current ? " 再度送信すると、前回の送信内容で保存結果を確認します。" : "");
      if (code === "state_changed") {
        // Show the current slots; answers on kept slots stay, new slots are unanswered.
        try {
          const latest = await api<PublicPoll>(`/api/polls/${id}`);
          applyPoll(latest);
          message += ` 最新の候補を読み込みました（revision ${latest.revision}）。入力は保持しています。`;
        } catch {
          /* The message above already asks for a reload. */
        }
      }
      setError(message);
      return { saved: false, message };
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  saveRef.current = saveAnswer;
  // --- Organizer: slot editor (R22) ---
  const [slotEditor, setSlotEditor] = useState<Candidate[] | null>(null),
    [slotPending, setSlotPending] = useState(false),
    [slotError, setSlotError] = useState(""),
    [removalArmed, setRemovalArmed] = useState("");
  const organizerPoll =
    canManage && poll?.id === id && organizer?.source === poll ? organizer.poll : null;
  const slotBody = poll && slotEditor ? slotRequest(poll, slotEditor) : null;
  const removedWithAnswers =
    poll && slotBody
      ? removedSlotIds(poll, slotBody).filter((slotId) => {
          const index = poll.slotIds.indexOf(slotId);
          return poll.responses.some((response) => response.answers[index]);
        })
      : [];
  const signature = removedWithAnswers.length ? JSON.stringify([poll?.revision, slotBody]) : "";
  const pendingRemoval = !!signature && removalArmed === signature;

  async function saveSlots() {
    if (!poll || !slotBody || slotPending) return;
    setSlotError("");
    if (!slotBody.length) {
      setSlotError("候補日時を1つ以上入力してください。");
      return;
    }
    if (signature && !pendingRemoval) {
      setRemovalArmed(signature);
      return;
    }
    setRemovalArmed("");
    setSlotPending(true);
    try {
      await api<PublicPoll>(
        isOwner ? `/api/create/polls/${id}/slots` : `/api/polls/${id}/slots`,
        "PUT",
        { slots: slotBody, revision: poll.revision },
        isOwner ? undefined : admin,
      );
      // The mutation response holds organizer-only values; reload the shared view separately.
      applyPoll(await api<PublicPoll>(`/api/polls/${id}`));
      setSlotEditor(null);
      setAdminMessage("候補を更新しました。追加した候補は、回答済みの人も「未回答」になります。");
    } catch (e) {
      const { code } = e as Status;
      let message = (e as Error).message;
      if (code === "state_changed") {
        try {
          const latest = await api<PublicPoll>(`/api/polls/${id}`);
          applyPoll(latest);
          message += sameSlots(latest, slotBody)
            ? " 最新の候補を読み込みました。この変更は反映済みです。"
            : " 最新の候補を読み込みました。変更はまだ反映されていません。内容を確認して、もう一度保存してください。";
        } catch {
          /* Keep the editor input; the message asks for a reload. */
        }
      }
      setSlotError(message);
    } finally {
      setSlotPending(false);
    }
  }
  async function state(status: string) {
    if (!poll) return;
    setPending(true);
    setAdminError("");
    setAdminMessage("");
    try {
      applyPoll(
        await api<PublicPoll>(
          isOwner ? `/api/create/polls/${id}/state` : `/api/polls/${id}/state`,
          "PATCH",
          {
            status,
            revision: poll.revision,
            ...(status === "finalized" ? { selectedSlot: selected } : {}),
          },
          isOwner ? undefined : admin,
        ),
      );
      setAdminMessage(
        status === "open"
          ? "回答の受付を再開しました。"
          : status === "closed"
            ? "回答の受付を締め切りました。"
            : "日程を確定しました。",
      );
    } catch (e) {
      setAdminError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  /** Irreversible-feeling actions run on a second press within 4 seconds; otherwise they disarm. */
  function confirmThen(action: "finalized" | "closed") {
    clearTimeout(armTimer.current);
    if (armed === action) {
      setArmed(null);
      void state(action);
      return;
    }
    setArmed(action);
    armTimer.current = setTimeout(() => setArmed(null), 4000);
  }
  if (!poll || poll.id !== id)
    return (
      <main className="poll-page">
        <h1>{error ? "日程調整を開けませんでした" : "読み込んでいます…"}</h1>
        <Notice error={error} />
        {error && (
          <button type="button" className="secondary" onClick={() => location.reload()}>
            再読み込み
          </button>
        )}
      </main>
    );
  const calendar =
    calendarAccess?.revision === poll.revision &&
    calendarAccess.id === id &&
    calendarAccess.requestedAdmin === admin
      ? calendarAccess.links
      : null;
  const slotViews = poll.slots.map((start, i) => ({
    id: poll.slotIds[i]!,
    start,
    ...(poll.slotEnds?.[i] ? { end: poll.slotEnds[i] } : {}),
  }));
  const unanswered = missingCount(poll.form, poll.slotIds, draft);
  const showMissing = missingCheck && unanswered > 0;
  const share = `${origin}/p/${id}`;
  const canEditSlots = poll.status === "open" || poll.status === "closed";
  const results = organizerPoll ?? poll;
  return (
    <main className="poll-page">
      <div className="poll-title">
        <div>
          <span className={`status ${poll.status}`}>
            {poll.status === "open"
              ? "回答受付中"
              : poll.status === "closed"
                ? "受付締切"
                : "日程確定"}
          </span>
          <h1>{poll.title}</h1>
          {poll.description && <p className="description">{poll.description}</p>}
        </div>
        <div className="poll-actions">
          {poll.status === "open" && (
            <a className="primary answer-jump" href="#answer-heading">
              回答する
            </a>
          )}
          <button type="button" className="text-button" onClick={reload}>
            最新の回答を確認
          </button>
        </div>
      </div>
      {poll.status === "finalized" && poll.selectedSlot && (
        <div className="final-date">
          <span>日程確定</span>
          <strong>
            {dateLabel(poll.selectedSlot, poll.slotEnds?.[poll.slots.indexOf(poll.selectedSlot)])}
          </strong>
          {calendar && (
            <details className="calendar-add">
              <summary className="secondary">カレンダーに追加</summary>
              <ul className="calendar-providers">
                {calendar.providers.map((provider) => (
                  <li key={provider.label}>
                    <a href={provider.href} target="_blank" rel="noopener noreferrer">
                      {provider.label}
                    </a>
                  </li>
                ))}
                <li>
                  <button
                    type="button"
                    className="text-button"
                    disabled={calendarPending}
                    onClick={downloadCalendar}
                  >
                    {calendarPending ? "取得中…" : "Apple カレンダー・その他（.ics）"}
                  </button>
                </li>
              </ul>
            </details>
          )}
        </div>
      )}
      <section className="share-section">
        <h2>参加リンク</h2>
        <Copy value={share} label="参加URL" />
        {admin && (
          <details>
            <summary>管理リンク（主催者専用）</summary>
            <Copy value={`${share}#admin=${admin}`} label="管理URL" />
          </details>
        )}
      </section>
      <section className="results">
        <div className="section-heading">
          <h2>
            みんなの回答 <span className="count">{results.responses.length}人</span>
          </h2>
          {organizerPoll && hasOrganizerFields(poll.form) && (
            <span className="scope-note">主催者のみの項目を含めて表示しています</span>
          )}
        </div>
        <AnswerResults
          poll={results}
          organizerView={!!organizerPoll}
          editKey={(rid) => readKey(`awaseru-edit-${id}-${rid}`)}
          onEdit={(r, key) => {
            void openOwn(r.id, key).then((ok) => {
              if (ok)
                document
                  .getElementById("answer-heading")
                  ?.scrollIntoView({ behavior: scrollBehavior() });
            });
          }}
        />
      </section>
      <Notice error={error} />
      <div className={canManage ? "bottom-grid" : "bottom-grid solo"}>
        <section className="answer-form" aria-labelledby="answer-heading">
          <h2 id="answer-heading">{editing ? "回答を編集" : "回答する"}</h2>
          {poll.status !== "open" ? (
            <span className={`status ${poll.status}`}>
              {poll.status === "closed" ? "受付締切" : "日程確定"}
            </span>
          ) : (
            <form onSubmit={submit}>
              {editing &&
                poll.responses.find((r) => r.id === editing.id)?.revision !== editing.revision && (
                  <div className="notice">
                    <p>
                      この回答は別の画面で更新されています。入力内容は保持しています。現在の回答を一覧で確認してから、この入力で更新するか選んでください。
                    </p>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        const current = poll.responses.find((r) => r.id === editing.id);
                        if (current) {
                          setEditing({ ...editing, revision: current.revision });
                          setSuccess(
                            "最新の回答を確認しました。次に「回答を更新する」を押すと、保持している入力内容で上書きします。",
                          );
                        }
                      }}
                    >
                      現在の回答を確認し、この入力で更新を続ける
                    </button>
                  </div>
                )}
              {assistNotice && (
                <p className="notice" role="status">
                  {assistNotice}
                </p>
              )}
              <label className="field">
                お名前
                <input
                  required
                  value={name}
                  maxLength={40}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <AnswerFields
                form={poll.form}
                slots={slotViews}
                draft={draft}
                onChange={(update) => {
                  setDraft(update);
                  setSuccess("");
                }}
                showMissing={showMissing}
              />
              <details className="optional-field">
                <summary>{comment ? "コメントを編集" : "コメントを追加"}</summary>
                <label className="field">
                  <span className="visually-hidden">コメント</span>
                  <textarea
                    maxLength={200}
                    rows={2}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                </label>
              </details>
              <Visibility
                publicLabels={fieldLabels(poll.form, "public")}
                organizerLabels={fieldLabels(poll.form, "organizer")}
              />
              {showMissing && (
                <p className="notice error answer-missing" role="alert">
                  未回答が{unanswered}件あります。
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      const first = document.querySelector<HTMLElement>(
                        ".answer-form [data-missing]",
                      );
                      const target = first?.matches("button, input, select, textarea")
                        ? first
                        : first?.querySelector<HTMLElement>("button, input, select, textarea");
                      target?.focus({ preventScroll: true });
                      first?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
                    }}
                  >
                    最初の未回答へ
                  </button>
                </p>
              )}
              <button className="primary full" disabled={pending || loadingOwn}>
                {loadingOwn
                  ? "回答を読み込んでいます…"
                  : pending
                    ? "保存しています…"
                    : editing
                      ? "回答を更新する"
                      : "回答を送信する"}
              </button>
              <p
                ref={successRef}
                className={success ? "answer-feedback notice success" : "answer-feedback"}
                role="status"
              >
                {success}
              </p>
              {editing && (
                <section className="edit-share" aria-labelledby="edit-share-heading">
                  <h3 id="edit-share-heading">回答編集リンク（本人用）</h3>
                  <Copy
                    value={`${share}#response=${editing.id}&edit=${editing.key}`}
                    label="回答編集URL"
                  />
                </section>
              )}
            </form>
          )}
        </section>
        {canManage && (
          <aside className="admin-panel">
            <h2>主催者の操作</h2>
            <label className="field">
              確定する日時
              <select
                value={selected}
                disabled={pending}
                onChange={(e) => {
                  clearTimeout(armTimer.current);
                  setArmed(null);
                  setSelected(e.target.value);
                }}
              >
                <option value="">候補から選択</option>
                {poll.slots.map((s, i) => (
                  <option key={poll.slotIds[i]} value={s}>
                    {dateLabel(s, poll.slotEnds?.[i])}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="primary full"
              disabled={pending || !selected}
              onClick={() => confirmThen("finalized")}
            >
              {armed === "finalized" && selected
                ? `${dateLabel(selected, poll.slotEnds?.[poll.slots.indexOf(selected)])}で確定する`
                : "日程を確定"}
            </button>
            {poll.status === "open" ? (
              <button
                type="button"
                className="secondary full"
                disabled={pending}
                onClick={() => confirmThen("closed")}
              >
                {armed === "closed" ? `「${poll.title}」を締め切る` : "締切"}
              </button>
            ) : (
              <button
                type="button"
                className="secondary full"
                disabled={pending}
                onClick={() => state("open")}
              >
                受付再開
              </button>
            )}
            {canEditSlots && (
              <button
                type="button"
                className="secondary full"
                disabled={pending || slotPending}
                aria-expanded={!!slotEditor}
                aria-controls="slot-editor"
                onClick={() => {
                  setSlotError("");
                  setRemovalArmed("");
                  setSlotEditor(slotEditor ? null : pickerCandidates(poll));
                  if (!slotEditor)
                    setTimeout(() =>
                      document
                        .getElementById("slot-editor")
                        ?.scrollIntoView({ behavior: scrollBehavior() }),
                    );
                }}
              >
                {slotEditor ? "候補の編集を閉じる" : "候補を編集"}
              </button>
            )}
            <p className="visually-hidden" role="status">
              {armed ? "4秒以内にもう一度押すと実行します。" : ""}
            </p>
            <p className="admin-feedback notice" role="status">
              {adminMessage}
            </p>
            <Notice error={adminError} />
          </aside>
        )}
      </div>
      {canManage && canEditSlots && slotEditor && (
        <section className="slot-editor" id="slot-editor" aria-labelledby="slot-editor-heading">
          <h2 id="slot-editor-heading">候補を編集</h2>
          <CandidatePicker
            value={slotEditor}
            onChange={(value) => {
              setRemovalArmed("");
              setSlotEditor(value);
            }}
            disabled={slotPending}
            startOnly={!poll.slotEnds}
          />
          {pendingRemoval && (
            <p className="notice error" role="alert">
              回答がある候補を{removedWithAnswers.length}
              件削除します。削除した候補の回答は集計から外れます。
            </p>
          )}
          <Notice error={slotError} />
          <div className="slot-editor-actions">
            <button
              type="button"
              className="secondary"
              disabled={slotPending}
              onClick={() => {
                setSlotEditor(null);
                setRemovalArmed("");
                setSlotError("");
              }}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="primary"
              disabled={slotPending}
              onClick={() => void saveSlots()}
            >
              {slotPending ? "保存しています…" : pendingRemoval ? "削除して保存" : "候補を保存"}
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
function scrollBehavior(): ScrollBehavior {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}
