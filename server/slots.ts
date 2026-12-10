import { AppError, type SlotInput } from "./rules";

/** Stored slots of one poll, aligned by position. `slotEnds` is null for start-only polls. */
export type StoredSlots = { slots: string[]; slotEnds: string[] | null; slotIds: string[] };
export type SlotPlan = StoredSlots & { changed: boolean };

const ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
/** Opaque ID of a new slot: `k` + 10 random characters (never a legacy `sN`). */
export function newSlotId(): string {
  // 64 symbols, so `byte & 63` is uniform.
  return (
    "k" +
    Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ID_ALPHABET[b & 63]).join("")
  );
}

const invalid = (message: string) => new AppError(422, message, "invalid_slots");

/**
 * Checks a requested slot list against the stored one (R1, R13, R22) and
 * returns the slots to store. Kept slots (with `id`) keep their ID, including
 * legacy `sN` IDs, so stored answers stay attached; new slots get new opaque
 * IDs and start unanswered. A time change is a delete plus an add, so a kept
 * slot must keep its stored start and end. The range format of the poll
 * (start-only or start–end) does not change.
 */
export function planSlotChange(
  current: StoredSlots,
  requested: readonly SlotInput[],
  makeId: () => string = newSlotId,
): SlotPlan {
  const ranged = current.slotEnds !== null;
  for (const s of requested) {
    if (ranged && s.end === undefined)
      throw invalid("この日程の候補にはすべて終了日時を指定してください。");
    if (!ranged && s.end !== undefined)
      throw invalid("この日程の候補は開始日時だけです。終了日時は指定できません。");
    if (s.end !== undefined && (s.end.slice(0, 10) !== s.start.slice(0, 10) || s.end <= s.start))
      throw invalid("終了日時は同じ日の開始日時より後にしてください。");
  }
  if (new Set(requested.map((s) => s.start)).size !== requested.length)
    throw invalid("候補日時が重複しています。");
  const position = new Map(current.slotIds.map((id, i) => [id, i]));
  const kept = new Set<string>();
  for (const s of requested) {
    if (s.id === undefined) continue;
    if (kept.has(s.id)) throw invalid("同じ候補IDが重複しています。");
    kept.add(s.id);
    const i = position.get(s.id);
    if (i === undefined)
      throw invalid("この日程にない候補IDです。最新の候補を読み込み直してください。");
    if (current.slots[i] !== s.start || (ranged && current.slotEnds![i] !== s.end))
      throw invalid(
        "既存の候補の日時は変更できません。時刻を変える時は削除して新しい候補として追加してください。",
      );
  }
  // A new slot identical to a stored one would silently drop its answers; it
  // must be sent with its ID instead.
  for (const s of requested)
    if (
      s.id === undefined &&
      current.slots.some(
        (start, i) => start === s.start && (!ranged || current.slotEnds![i] === s.end),
      )
    )
      throw invalid("既存の候補と同じ日時の候補は、その候補のIDを付けて指定してください。");
  const used = new Set(current.slotIds);
  const slotIds = requested.map((s) => {
    if (s.id !== undefined) return s.id;
    let id = makeId();
    // Collisions are practically impossible; a few draws bound the loop.
    for (let tries = 0; used.has(id); tries++) {
      if (tries >= 8) throw new Error("候補IDを生成できませんでした。");
      id = makeId();
    }
    used.add(id);
    return id;
  });
  const slots = requested.map((s) => s.start);
  const slotEnds = ranged ? requested.map((s) => s.end!) : null;
  const changed =
    JSON.stringify([slots, slotEnds, slotIds]) !==
    JSON.stringify([current.slots, current.slotEnds, current.slotIds]);
  return { slots, slotEnds, slotIds, changed };
}
