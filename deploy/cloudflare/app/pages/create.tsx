import { CandidatePicker, type Candidate } from "./_candidate-picker";
import { useRef, useState } from "react";
import type { PublicPoll } from "../server/service";
import { api, secret, Notice, saveKey } from "./_ui";
import { FormBuilder, type FormChoice } from "./_form-builder";
import { createBody } from "./_create-body";
export const layout = "admin";
export default function Home() {
  const [title, setTitle] = useState(""),
    [description, setDescription] = useState(""),
    [slots, setSlots] = useState<Candidate[]>([]),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [needsLogin, setNeedsLogin] = useState(false);
  const [formChoice, setFormChoice] = useState<FormChoice | null>(null);
  const [retrying, setRetrying] = useState(false);
  const snapshot = useRef<ReturnType<typeof createBody> | null>(null);
  const sending = useRef(false);
  const locked = pending || retrying;

  async function create(e: React.SubmitEvent) {
    e.preventDefault();
    if (sending.current) return;
    setError("");
    setNeedsLogin(false);
    if (!snapshot.current) {
      if (!slots.length) {
        setError("候補日時を1つ以上入力してください。");
        return;
      }
      if (
        slots.some(
          (v) =>
            !v.start || !v.end || v.end <= v.start || v.end.slice(0, 10) !== v.start.slice(0, 10),
        )
      ) {
        setError("終了日時は同じ日の開始日時より後にしてください。");
        return;
      }
      if (!formChoice?.ok) {
        setError(formChoice?.reason ?? "回答フォームを確認しています。");
        return;
      }
      snapshot.current = createBody({
        title,
        description,
        slots,
        form: formChoice.form,
        adminKey: secret(),
        idempotencyKey: crypto.randomUUID(),
      });
    }

    const submitted = snapshot.current;
    sending.current = true;
    setPending(true);
    try {
      const p = await api<PublicPoll>("/api/create", "POST", submitted);
      saveKey(`awaseru-admin-${p.id}`, submitted.adminKey);
      location.href = `/p/${p.id}#admin=${submitted.adminKey}`;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401 || status === 403 || (e as { code?: string }).code === "auth_or_network")
        setNeedsLogin(true);
      if (status === 422) snapshot.current = null;
      setRetrying(snapshot.current !== null);
      setError(e instanceof Error ? e.message : "作成に失敗しました。");
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  return (
    <main className="create-page">
      <section className="create-form" aria-labelledby="create-heading">
        <h1 id="create-heading">日程調整をつくる</h1>
        <form id="create-poll" onSubmit={create}>
          <label className="field">
            イベント名
            <input
              required
              disabled={locked}
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <details className="optional-field">
            <summary>ひとこと・場所を追加</summary>
            <label className="field">
              <span className="visually-hidden">ひとこと・場所</span>
              <textarea
                disabled={locked}
                maxLength={1000}
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </details>
          <CandidatePicker value={slots} onChange={setSlots} disabled={locked} />
        </form>
        {/* Outside the form: the builder's inputs and the preview's required answers
            must not take part in the create form's validation or Enter submission. */}
        <FormBuilder candidates={slots} onChange={setFormChoice} disabled={locked} />
        <Notice error={error} />
        {needsLogin && (
          <a href="/create" target="_blank" rel="noopener noreferrer">
            別のタブでログイン
          </a>
        )}
        {retrying ? (
          <p className="hint form-blocked" role="status">
            前回と同じ内容を送って、作成結果を確認できます。前回の作成が完了していれば一覧に残ります。
          </p>
        ) : (
          formChoice?.ok === false && <p className="hint form-blocked">{formChoice.reason}</p>
        )}
        <button
          form="create-poll"
          className="primary full"
          disabled={pending || (!retrying && formChoice?.ok === false)}
        >
          {pending ? "作成しています…" : retrying ? "作成結果を確認する" : "日程調整をつくる"}
        </button>
        {retrying && (
          <button
            type="button"
            className="text-button"
            disabled={pending}
            onClick={() => {
              snapshot.current = null;
              setRetrying(false);
              setError("");
            }}
          >
            内容を変えてやり直す
          </button>
        )}
      </section>
    </main>
  );
}
