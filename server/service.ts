import {
  AppError,
  createSchema,
  responseSchema,
  updateSchema,
  stateSchema,
  claimSchema,
  cursorSchema,
  listCursorSchema,
  deleteSchema,
  ownerStateSchema,
  slotsUpdateSchema,
  hash,
  parse,
} from "./rules";
import {
  STANDARD_FORM,
  answerReader,
  computeAll,
  computedErrors,
  computedScopes,
  projectComputed,
  encodeAnswer,
  legacyAnswersToValues,
  normalizeAnswer,
  redactValues,
  resolveSlotIds,
  validateForm,
  type AnswerValues,
  type ComputedResults,
  type FormDefinition,
  type Viewer,
} from "../shared/form";
import { planSlotChange } from "./slots";
type PollRow = {
  id: string;
  owner_id: string | null;
  title: string;
  description: string;
  slots: string;
  slot_ends: string | null;
  form: string | null;
  slot_ids: string | null;
  status: string;
  selected_slot: string | null;
  revision: number;
  admin_hash: string;
  create_key: string;
  payload_hash: string;
  created_at: string;
};
type ResponseRow = {
  id: string;
  poll_id: string;
  name: string;
  comment: string;
  answers: string;
  edit_hash: string;
  revision: number;
  request_key: string;
  payload_hash: string;
};
/**
 * One answer as a viewer may read it. `answers` is the legacy projection kept
 * for the shipped calendar UI and WebMCP: the primary field's option value per
 * slot, aligned with `slots` (`""` for a slot without an answer). `values` holds
 * every field the viewer may read, keyed by field ID (primary values keyed by
 * slot ID). `computed` (form version 2 only, R23) holds the results computed
 * now from the stored raw values with the current slots and conditions:
 * results that do not apply and results the viewer may not read are absent,
 * and errors never carry their cause.
 */
export type ResponseView = {
  id: string;
  name: string;
  comment: string;
  answers: string[];
  values: AnswerValues;
  computed?: ComputedResults;
  revision: number;
};
/**
 * A poll with answers. `slots`, `slotEnds` and `slotIds` are aligned by
 * position. `form` is the whole definition (labels are not secret); values of
 * organizer-only fields appear only in the organizer view (R20).
 */
export type PublicPoll = {
  id: string;
  title: string;
  description: string;
  slots: string[];
  slotEnds?: string[];
  slotIds: string[];
  form: FormDefinition;
  status: string;
  selectedSlot: string | null;
  revision: number;
  createdAt: string;
  responses: ResponseView[];
};
/** Result of a submit, a valid submit replay and an edit (the respondent's own answer in full). */
export type SavedResponse = { poll: PublicPoll; responseId: string; ownResponse: ResponseView };
type PollContext = {
  form: FormDefinition;
  slots: string[];
  slotIds: string[];
  reader: ReturnType<typeof answerReader>;
  scopes: ReturnType<typeof computedScopes>;
};
export type OwnedPoll = {
  id: string;
  title: string;
  status: string;
  selectedSlot: string | null;
  createdAt: string;
  responseCount: number;
  revision: number;
  selectedSlotEnd?: string;
};
export type OwnedPollPage = { items: OwnedPoll[]; nextCursor: string | null };
export class SchedulingService {
  constructor(
    private db: D1Database,
    private ownerId?: string,
  ) {}
  private owner() {
    if (!this.ownerId) throw new AppError(401, "ログインが必要です。", "auth_required");
    return this.ownerId;
  }
  async poll(id: string) {
    const p = await this.db
      .prepare("SELECT * FROM polls WHERE id = ? AND status != 'deleted'")
      .bind(id)
      .first<PollRow>();
    if (!p) throw new AppError(404, "この日程調整は見つかりません。");
    return p;
  }
  private context(p: PollRow): PollContext {
    // Stored definitions were validated on create; NULL is the standard form (R17).
    const form = p.form === null ? STANDARD_FORM : (JSON.parse(p.form) as FormDefinition);
    const slots = JSON.parse(p.slots) as string[];
    const slotIds = resolveSlotIds(p.slot_ids, slots.length);
    return {
      form,
      slots,
      slotIds,
      reader: answerReader(form, slotIds),
      scopes: computedScopes(form),
    };
  }
  private pollStatement(id: string) {
    return this.db.prepare("SELECT * FROM polls WHERE id = ? AND status != 'deleted'").bind(id);
  }
  private ownRowStatement(id: string, rid: string) {
    return this.db.prepare("SELECT * FROM responses WHERE id = ? AND poll_id = ?").bind(rid, id);
  }
  /**
   * The poll row and its response rows read in one D1 batch (one transaction),
   * so response rows written after a slot change are never paired with the old
   * slot IDs. `extra` (e.g. one response row with its edit hash) joins the
   * same snapshot. No retries: callers authorize on this snapshot and project
   * it once.
   */
  private async snapshot(id: string, extra?: D1PreparedStatement) {
    const [polls, rows, more] = await this.db.batch<Record<string, unknown>>([
      this.pollStatement(id),
      this.db
        .prepare(
          "SELECT id,name,comment,answers,revision FROM responses WHERE poll_id = ? ORDER BY rowid",
        )
        .bind(id),
      ...(extra ? [extra] : []),
    ]);
    const p = polls?.results[0] as PollRow | undefined;
    if (!p) throw new AppError(404, "この日程調整は見つかりません。");
    return {
      p,
      rows: (rows?.results ?? []) as Pick<
        ResponseRow,
        "id" | "name" | "comment" | "answers" | "revision"
      >[],
      extra: more?.results[0] as ResponseRow | undefined,
    };
  }
  private responseView(
    ctx: PollContext,
    row: Pick<ResponseRow, "id" | "name" | "comment" | "answers" | "revision">,
    viewer: Viewer,
  ): ResponseView {
    const values = ctx.reader.read(row.answers);
    const primary = values[ctx.reader.primaryFieldId] as Record<string, string> | undefined;
    // Computed on read from raw values only; never throws (errors become a status).
    const computed = projectComputed(
      ctx.form,
      computeAll(ctx.form, ctx.slotIds, values),
      viewer,
      ctx.scopes,
    );
    return {
      id: row.id,
      name: row.name,
      comment: row.comment,
      answers: ctx.slotIds.map((slotId) =>
        primary && Object.hasOwn(primary, slotId) ? primary[slotId]! : "",
      ),
      values: redactValues(ctx.form, values, viewer),
      ...(computed ? { computed } : {}),
      revision: row.revision,
    };
  }
  /** The only projection of a poll; every output path passes its viewer here. */
  private view(
    p: PollRow,
    ctx: PollContext,
    rows: Pick<ResponseRow, "id" | "name" | "comment" | "answers" | "revision">[],
    viewer: Exclude<Viewer, "self">,
  ): PublicPoll {
    return {
      id: p.id,
      title: p.title,
      description: p.description,
      slots: ctx.slots,
      ...(p.slot_ends ? { slotEnds: JSON.parse(p.slot_ends) } : {}),
      slotIds: ctx.slotIds,
      form: ctx.form,
      status: p.status,
      selectedSlot: p.selected_slot,
      revision: p.revision,
      createdAt: p.created_at,
      responses: rows.map((row) => this.responseView(ctx, row, viewer)),
    };
  }
  private async load(id: string, viewer: Exclude<Viewer, "self">) {
    const { p, rows } = await this.snapshot(id);
    return this.view(p, this.context(p), rows, viewer);
  }
  /** Shared view: organizer-only values are removed (R20). */
  async get(id: string): Promise<PublicPoll> {
    return this.load(id, "public");
  }
  /** Organizer view with the management key (Bearer). */
  async organizerView(id: string, secret: string): Promise<PublicPoll> {
    const { p, rows } = await this.snapshot(id);
    // Authorized on the same snapshot before anything is projected.
    if (!secret || p.admin_hash !== (await hash(secret)))
      throw new AppError(403, "管理キーが正しくありません。");
    return this.view(p, this.context(p), rows, "organizer");
  }
  /** Organizer view for the signed-in owner. */
  async ownerView(id: string): Promise<PublicPoll> {
    const owner = this.owner(),
      { p, rows } = await this.snapshot(id);
    if (p.owner_id !== owner) throw new AppError(403, "この日程調整を管理する権限がありません。");
    return this.view(p, this.context(p), rows, "organizer");
  }
  /**
   * MCP read: a given management key must be correct and grants the organizer
   * view; otherwise the stored owner gets it; everyone else gets the shared view.
   */
  async mcpView(
    id: string,
    adminKey?: string,
  ): Promise<{ poll: PublicPoll; access: "organizer" | "public" }> {
    if (adminKey !== undefined)
      return { poll: await this.organizerView(id, adminKey), access: "organizer" };
    const { p, rows } = await this.snapshot(id);
    const organizer = Boolean(this.ownerId) && p.owner_id === this.ownerId;
    return {
      poll: this.view(p, this.context(p), rows, organizer ? "organizer" : "public"),
      access: organizer ? "organizer" : "public",
    };
  }
  /** The respondent's own answer in full, authorized by its edit key (Bearer). */
  async readOwn(id: string, rid: string, secret: string) {
    const { p, rows, extra: r } = await this.snapshot(id, this.ownRowStatement(id, rid));
    if (!r) throw new AppError(404, "回答が見つかりません。");
    if (!secret || r.edit_hash !== (await hash(secret)))
      throw new AppError(403, "回答の編集キーが正しくありません。");
    const ctx = this.context(p);
    return {
      poll: this.view(p, ctx, rows, "public"),
      ownResponse: this.responseView(ctx, r, "self"),
    };
  }
  /** Shared view plus the respondent's own answer, after the caller proved the edit key. */
  private async saved(id: string, rid: string): Promise<SavedResponse> {
    const { p, rows } = await this.snapshot(id),
      ctx = this.context(p),
      own = rows.find((r) => r.id === rid);
    if (!own) throw new AppError(404, "回答が見つかりません。");
    return {
      poll: this.view(p, ctx, rows, "public"),
      responseId: rid,
      ownResponse: this.responseView(ctx, own, "self"),
    };
  }
  /** Calendar exports require the event owner or its management capability. */
  async calendarPoll(id: string, secret?: string): Promise<PublicPoll> {
    const p = await this.poll(id);
    const owner = this.ownerId && p.owner_id === this.ownerId;
    if (!owner && (!secret || p.admin_hash !== (await hash(secret))))
      throw new AppError(403, "カレンダーの追加は管理者のみ利用できます。");
    return this.get(id);
  }
  async create(input: unknown) {
    const owner = this.owner();
    const b = parse(createSchema, input),
      payload = await hash(JSON.stringify(b)),
      id = crypto.randomUUID();
    let form: string | null = null;
    if (b.form !== undefined) {
      const checked = validateForm(b.form);
      if (!checked.ok)
        throw new AppError(
          422,
          checked.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join(" / "),
          "invalid_form",
        );
      form = JSON.stringify(checked.form);
    }
    // slot_ids stays NULL (creation positions) until the slots are first edited.
    await this.db
      .prepare(
        "INSERT INTO polls (id,owner_id,title,description,slots,slot_ends,form,status,revision,admin_hash,create_key,payload_hash,created_at) VALUES (?,?,?,?,?,?,?,'open',0,?,?,?,?) ON CONFLICT(create_key) DO NOTHING",
      )
      .bind(
        id,
        owner,
        b.title,
        b.description,
        JSON.stringify(b.slots),
        b.slotEnds ? JSON.stringify(b.slotEnds) : null,
        form,
        await hash(b.adminKey),
        b.idempotencyKey,
        payload,
        new Date().toISOString(),
      )
      .run();
    const p = await this.db
      .prepare("SELECT * FROM polls WHERE create_key = ?")
      .bind(b.idempotencyKey)
      .first<PollRow>();
    if (!p || p.payload_hash !== payload || (p.owner_id !== null && p.owner_id !== owner))
      throw new AppError(409, "再送キーが別の内容で使われています。");
    return this.get(p.id);
  }
  async list(cursor?: unknown): Promise<OwnedPollPage> {
    const owner = this.owner();
    let after: { createdAt: string; id: string } | undefined;
    if (cursor !== undefined) {
      const encoded = parse(cursorSchema, cursor);
      try {
        after = JSON.parse(atob(encoded));
      } catch {
        throw new AppError(422, "ページの位置が無効です。再読み込みしてください。");
      }
      after = parse(listCursorSchema, after);
    }
    const statement = this.db.prepare(
      after
        ? `SELECT p.id,p.title,p.status,p.selected_slot,p.created_at,p.revision,p.slots,p.slot_ends,
          (SELECT COUNT(*) FROM responses r WHERE r.poll_id = p.id) AS response_count
          FROM polls p WHERE p.owner_id = ? AND p.status != 'deleted'
          AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))
          ORDER BY p.created_at DESC,p.id DESC LIMIT 51`
        : `SELECT p.id,p.title,p.status,p.selected_slot,p.created_at,p.revision,p.slots,p.slot_ends,
          (SELECT COUNT(*) FROM responses r WHERE r.poll_id = p.id) AS response_count
          FROM polls p WHERE p.owner_id = ? AND p.status != 'deleted'
          ORDER BY p.created_at DESC,p.id DESC LIMIT 51`,
    );
    const rows = await statement
      .bind(owner, ...(after ? [after.createdAt, after.createdAt, after.id] : []))
      .all<{
        id: string;
        title: string;
        status: string;
        selected_slot: string | null;
        created_at: string;
        response_count: number;
        revision: number;
        slots: string;
        slot_ends: string | null;
      }>();
    const items = rows.results.slice(0, 50).map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      selectedSlot: p.selected_slot,
      createdAt: p.created_at,
      responseCount: p.response_count,
      revision: p.revision,
      ...(p.slot_ends && p.selected_slot
        ? { selectedSlotEnd: JSON.parse(p.slot_ends)[JSON.parse(p.slots).indexOf(p.selected_slot)] }
        : {}),
    }));
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.results.length > 50 && last
          ? btoa(JSON.stringify({ createdAt: last.createdAt, id: last.id }))
          : null,
    };
  }
  async claim(input: unknown) {
    const owner = this.owner(),
      b = parse(claimSchema, input);
    const changed = await this.db
      .prepare(
        "UPDATE polls SET owner_id = ? WHERE id = ? AND status != 'deleted' AND admin_hash = ? AND (owner_id IS NULL OR owner_id = ?)",
      )
      .bind(owner, b.id, await hash(b.adminKey), owner)
      .run();
    if (!changed.meta.changes)
      throw new AppError(403, "管理リンクを確認してください。この日程調整は追加できません。");
    return { id: b.id };
  }
  async manage(id: string) {
    const owner = this.owner(),
      p = await this.poll(id);
    if (p.owner_id !== owner) throw new AppError(403, "この日程調整を管理する権限がありません。");
    return { id: p.id, canManage: true };
  }
  async ownerManageState(id: string, input: unknown) {
    const owner = this.owner(),
      b = parse(stateSchema, input);
    await this.manage(id);
    const p = await this.poll(id);
    if (
      b.status === "finalized" &&
      (!b.selectedSlot || !JSON.parse(p.slots).includes(b.selectedSlot))
    )
      throw new AppError(422, "このイベントの候補を選んでください。");
    const changed = await this.db
      .prepare(
        "UPDATE polls SET status=?,selected_slot=?,revision=revision+1 WHERE id=? AND owner_id=? AND revision=? AND status!='deleted' AND (? != 'finalized' OR EXISTS (SELECT 1 FROM json_each(polls.slots) WHERE value = ?))",
      )
      .bind(
        b.status,
        b.status === "finalized" ? b.selectedSlot : null,
        id,
        owner,
        b.revision,
        b.status,
        b.selectedSlot || "",
      )
      .run();
    if (!changed.meta.changes)
      throw new AppError(409, "受付状態が変わりました。再読み込みしてください。", "state_changed");
    return this.get(id);
  }
  async ownerState(id: string, input: unknown) {
    const owner = this.owner(),
      b = parse(ownerStateSchema, input);
    const changed = await this.db
      .prepare(
        "UPDATE polls SET status=?,revision=revision+1 WHERE id=? AND owner_id=? AND revision=? AND status=? AND selected_slot IS NULL",
      )
      .bind(b.status, id, owner, b.revision, b.status === "closed" ? "open" : "closed")
      .run();
    if (!changed.meta.changes)
      throw new AppError(
        409,
        "受付状態を変更できません。最新の一覧を確認してください。",
        "state_changed",
      );
    return { id, status: b.status, revision: b.revision + 1 };
  }
  async delete(id: string, input: unknown) {
    const owner = this.owner(),
      b = parse(deleteSchema, input);
    const changed = await this.db
      .prepare(
        "UPDATE polls SET status='deleted',revision=revision+1 WHERE id=? AND owner_id=? AND revision=? AND status!='deleted'",
      )
      .bind(id, owner, b.revision)
      .run();
    if (!changed.meta.changes)
      throw new AppError(409, "削除できません。最新の一覧を確認してください。");
    return { id };
  }
  async submit(id: string, input: unknown): Promise<SavedResponse> {
    const b = parse(responseSchema, input);
    oneAnswerForm(b);
    // The hash covers the request as sent (legacy `answers` before reading it as values).
    const payload = await hash(JSON.stringify({ id, ...b }));
    const old = await this.db
      .prepare("SELECT * FROM responses WHERE request_key = ?")
      .bind(b.idempotencyKey)
      .first<ResponseRow>();
    if (old) {
      if (old.payload_hash !== payload)
        throw new AppError(409, "再送キーが別の内容で使われています。");
      // The payload (including editKey) matches, so the caller holds the edit key.
      return this.saved(id, old.id);
    }
    const p = await this.poll(id);
    // Stale revisions are reported before checking against the current slots.
    if (p.status !== "open" || p.revision !== b.pollRevision)
      throw new AppError(
        409,
        "受付状態が変わりました。最新の回答を確認して、もう一度送信してください。",
        "state_changed",
      );
    const values = answerValues(this.context(p), b);
    const rid = crypto.randomUUID();
    // The revision match also pins the slot IDs and the definition the values were checked with.
    await this.db
      .prepare(
        "INSERT INTO responses (id,poll_id,name,comment,answers,edit_hash,revision,request_key,payload_hash) SELECT ?,?,?,?,?,?,0,?,? FROM polls WHERE id = ? AND status = 'open' AND revision = ? ON CONFLICT(request_key) DO NOTHING",
      )
      .bind(
        rid,
        id,
        b.name,
        b.comment,
        encodeAnswer(values),
        await hash(b.editKey),
        b.idempotencyKey,
        payload,
        id,
        b.pollRevision,
      )
      .run();
    const saved = await this.db
      .prepare("SELECT * FROM responses WHERE request_key = ?")
      .bind(b.idempotencyKey)
      .first<ResponseRow>();
    if (!saved)
      throw new AppError(
        409,
        "受付状態が変わりました。最新の回答を確認して、もう一度送信してください。",
        "state_changed",
      );
    if (saved.payload_hash !== payload)
      throw new AppError(409, "再送キーが別の内容で使われています。");
    return this.saved(id, saved.id);
  }
  async update(id: string, rid: string, input: unknown, secret: string): Promise<SavedResponse> {
    const b = parse(updateSchema, input);
    oneAnswerForm(b);
    const p = await this.poll(id);
    const r = await this.db
      .prepare("SELECT * FROM responses WHERE id = ? AND poll_id = ?")
      .bind(rid, id)
      .first<ResponseRow>();
    if (!r) throw new AppError(404, "回答が見つかりません。");
    if (r.edit_hash !== (await hash(secret)))
      throw new AppError(403, "回答の編集キーが正しくありません。");
    if (p.status !== "open" || p.revision !== b.pollRevision)
      throw new AppError(
        409,
        "回答または受付状態が変わりました。再読み込みしてください。",
        "state_changed",
      );
    const values = answerValues(this.context(p), b);
    const changed = await this.db
      .prepare(
        "UPDATE responses SET name=?,comment=?,answers=?,revision=revision+1 WHERE id=? AND poll_id=? AND edit_hash=? AND revision=? AND EXISTS (SELECT 1 FROM polls WHERE id=? AND status='open' AND revision=?)",
      )
      .bind(
        b.name,
        b.comment,
        encodeAnswer(values),
        rid,
        id,
        await hash(secret),
        b.revision,
        id,
        b.pollRevision,
      )
      .run();
    if (!changed.meta.changes)
      throw new AppError(
        409,
        "回答または受付状態が変わりました。再読み込みしてください。",
        "state_changed",
      );
    return this.saved(id, rid);
  }
  /** Slot edit with the management key (Bearer). Returns the organizer view. */
  async slots(id: string, input: unknown, secret: string): Promise<PublicPoll> {
    const secretHash = secret ? await hash(secret) : "";
    return this.changeSlots(id, input, { column: "admin_hash", value: secretHash }, (p) => {
      if (!secret || p.admin_hash !== secretHash)
        throw new AppError(403, "管理キーが正しくありません。");
    });
  }
  /** Slot edit by the signed-in owner. Returns the organizer view. */
  async ownerSlots(id: string, input: unknown): Promise<PublicPoll> {
    const owner = this.owner();
    return this.changeSlots(id, input, { column: "owner_id", value: owner }, (p) => {
      if (p.owner_id !== owner) throw new AppError(403, "この日程調整を管理する権限がありません。");
    });
  }
  /** MCP slot edit: a given management key must be correct; otherwise the stored owner. */
  async mcpSlots(id: string, input: unknown, adminKey?: string): Promise<PublicPoll> {
    return adminKey !== undefined ? this.slots(id, input, adminKey) : this.ownerSlots(id, input);
  }
  /**
   * Adds and deletes slots of an open or closed poll (R22). Order: body (422),
   * poll (404), authorization (403), revision and state (409), slot checks
   * (422), then one guarded UPDATE that writes `slots`, `slot_ends` and
   * `slot_ids` together and increments the revision. Stored answers are not
   * rewritten: answers on deleted slots drop out on read, and new slots are
   * unanswered. The higher revision rejects answers sent for the old slots.
   */
  private async changeSlots(
    id: string,
    input: unknown,
    guard: { column: "admin_hash" | "owner_id"; value: string },
    authorize: (p: PollRow) => void,
  ): Promise<PublicPoll> {
    const b = parse(slotsUpdateSchema, input),
      p = await this.poll(id);
    authorize(p);
    if (p.revision !== b.revision)
      throw new AppError(
        409,
        "候補または受付状態が変わりました。再読み込みして最新の候補を確認してください。",
        "state_changed",
      );
    if (p.status !== "open" && p.status !== "closed")
      throw new AppError(
        409,
        "確定した日程の候補は変更できません。確定を解除してから変更してください。",
        "state_changed",
      );
    const slots = JSON.parse(p.slots) as string[];
    const plan = planSlotChange(
      {
        slots,
        slotEnds: p.slot_ends === null ? null : (JSON.parse(p.slot_ends) as string[]),
        slotIds: resolveSlotIds(p.slot_ids, slots.length),
      },
      b.slots,
    );
    if (plan.changed) {
      const changed = await this.db
        .prepare(
          "UPDATE polls SET slots=?,slot_ends=?,slot_ids=?,revision=revision+1 WHERE id=? AND revision=? AND status IN ('open','closed') AND (admin_hash=? OR owner_id=?)",
        )
        .bind(
          JSON.stringify(plan.slots),
          plan.slotEnds === null ? null : JSON.stringify(plan.slotEnds),
          JSON.stringify(plan.slotIds),
          id,
          b.revision,
          guard.column === "admin_hash" ? guard.value : null,
          guard.column === "owner_id" ? guard.value : null,
        )
        .run();
      if (!changed.meta.changes)
        throw new AppError(
          409,
          "候補または受付状態が変わりました。再読み込みして最新の候補を確認してください。",
          "state_changed",
        );
    }
    // Authorized above; the admin hash and a set owner never change afterwards.
    const { p: saved, rows } = await this.snapshot(id);
    return this.view(saved, this.context(saved), rows, "organizer");
  }
  async state(id: string, input: unknown, secret: string) {
    const b = parse(stateSchema, input),
      p = await this.poll(id);
    if (p.admin_hash !== (await hash(secret)))
      throw new AppError(403, "管理キーが正しくありません。");
    if (
      b.status === "finalized" &&
      (!b.selectedSlot || !JSON.parse(p.slots).includes(b.selectedSlot))
    )
      throw new AppError(422, "このイベントの候補を選んでください。");
    const changed = await this.db
      .prepare(
        "UPDATE polls SET status=?,selected_slot=?,revision=revision+1 WHERE id=? AND admin_hash=? AND revision=? AND status!='deleted' AND (? != 'finalized' OR EXISTS (SELECT 1 FROM json_each(polls.slots) WHERE value = ?))",
      )
      .bind(
        b.status,
        b.status === "finalized" ? b.selectedSlot : null,
        id,
        await hash(secret),
        b.revision,
        b.status,
        b.selectedSlot || "",
      )
      .run();
    if (!changed.meta.changes)
      throw new AppError(409, "受付状態が変わりました。再読み込みしてください。");
    return this.get(id);
  }
}

type AnswerInput = { answers?: string[]; values?: unknown };
/** Exactly one of the legacy `answers` array and `values`. */
function oneAnswerForm(b: AnswerInput) {
  if (b.answers !== undefined && b.values !== undefined)
    throw new AppError(422, "answers（旧形式）と values は同時に指定できません。");
  if (b.answers === undefined && b.values === undefined)
    throw new AppError(422, "回答（values）を指定してください。");
}
/** Checks the answer against the stored definition and current slots (R19). */
function answerValues(ctx: PollContext, b: AnswerInput): AnswerValues {
  let input = b.values;
  if (b.answers !== undefined) {
    const legacy = legacyAnswersToValues(ctx.form, ctx.slotIds, b.answers);
    if (!legacy.ok) throw new AppError(422, legacy.errors.join(" / "));
    input = legacy.values;
  }
  const result = normalizeAnswer(ctx.form, ctx.slotIds, input);
  if (!result.ok) throw new AppError(422, result.errors.join(" / "));
  // Required fields are checked first; then computed values that apply must
  // not fail (R23). Only raw values are stored; results are computed on read.
  const failed = computedErrors(ctx.form, computeAll(ctx.form, ctx.slotIds, result.values));
  if (failed.length) throw new AppError(422, failed.join(" / "), "invalid_computed");
  return result.values;
}
