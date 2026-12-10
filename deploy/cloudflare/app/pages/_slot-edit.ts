import type { Candidate } from "./_candidate-picker";

/** Stored slots of a poll, aligned by position (as the public API returns them). */
export type CurrentSlots = { slots: string[]; slotEnds?: string[]; slotIds: string[] };
export type SlotRequest = { id?: string; start: string; end?: string };

/** "2026-12-14T19:00:00+09:00" → the picker's local "2026-12-14T19:00". */
const local = (slot: string) => slot.slice(0, 16);

/** The poll's candidates in the CandidatePicker's form. */
export function pickerCandidates(current: CurrentSlots): Candidate[] {
  return current.slots.map((start, i) => ({
    start: local(start),
    end: local(current.slotEnds?.[i] ?? start),
  }));
}

/**
 * The slot-edit body for the picked candidates (R22). A candidate whose start
 * and end equal a stored slot's is sent with that slot's ID and its stored
 * strings, so answers stay attached even if the organizer deleted the slot and
 * added the same time again. Anything else (a changed date, start or end) is
 * new and sent without an ID: the server treats a time change as delete + add.
 */
export function slotRequest(current: CurrentSlots, picked: readonly Candidate[]): SlotRequest[] {
  const used = new Set<number>();
  const ends = current.slotEnds;
  return [...picked]
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((c) => {
      const i = current.slots.findIndex(
        (start, j) =>
          !used.has(j) && local(start) === c.start && (!ends || local(ends[j] ?? "") === c.end),
      );
      if (i >= 0) {
        used.add(i);
        return {
          id: current.slotIds[i]!,
          start: current.slots[i]!,
          ...(ends ? { end: ends[i]! } : {}),
        };
      }
      return {
        start: `${c.start}:00+09:00`,
        ...(ends ? { end: `${c.end}:00+09:00` } : {}),
      };
    });
}

/** Stored slot IDs the request drops. */
export function removedSlotIds(current: CurrentSlots, request: readonly SlotRequest[]): string[] {
  const kept = new Set(request.flatMap((s) => (s.id ? [s.id] : [])));
  return current.slotIds.filter((id) => !kept.has(id));
}

/** Whether the stored slots already equal the request (e.g. after a 409 on a retried save). */
export function sameSlots(current: CurrentSlots, request: readonly SlotRequest[]): boolean {
  return (
    current.slots.length === request.length &&
    request.every(
      (s, i) => current.slots[i] === s.start && (current.slotEnds?.[i] ?? undefined) === s.end,
    )
  );
}
