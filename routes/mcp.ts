import { defineHandler } from "void";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { SchedulingService } from "../server/service";
import {
  AppError,
  createSchema,
  responseSchema,
  updateSchema,
  stateSchema,
  keySchema,
  slotsUpdateSchema,
} from "../server/rules";
import { answerJsonSchema } from "../shared/form";
const handler = defineHandler(async (c) => {
  if (c.req.method !== "POST") {
    c.header("Allow", "POST");
    return c.json({ error: "このMCPサーバーはPOSTのみ対応しています。" }, 405);
  }
  const service = new SchedulingService(c.env.DB, c.get("ownerId")),
    server = new McpServer({ name: "awaseru", version: "1.0.0" });
  const output = async (fn: () => Promise<unknown>) => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] };
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: e instanceof AppError ? `${e.status}: ${e.message}` : "操作に失敗しました。",
          },
        ],
      };
    }
  };
  server.registerTool(
    "create_poll",
    {
      description:
        "候補日時(JST)で日程調整を作成。時間帯はslotsに開始、任意のslotEndsに同じ順の終了日時（同日で開始より後）を指定。adminKeyはクライアントで生成した32byte乱数のbase64url(43字)。必ず保管し再送も同一キー。任意のformは回答フォーム定義（version 1: fields・ui、または計算項目を使う version 2: fields・ui・computed・任意のpricing）で、省略時は候補ごとの○△×。version 2 の computed は計算IDごとの {expr, decimalPlaces(0〜6、円の価格を使う時は0)}。exprは {literal:整数}・{field:数値項目ID}・{selectedPrice:選択項目ID, 任意のifHidden:0}・{op:add|subtract|multiply|divide, args:[左,右]} の入れ子（深さ8・32ノードまで、計算は10個まで）で、各計算IDを ComputedValue 部品 {label, value:{$computed: /計算ID}, unit?} で1回表示する。pricing は {currency: JPY, amounts:{項目ID:{選択肢の値:0〜1000000の整数円}}}（価格表のある項目は全選択肢に金額が必要）。計算結果は保存せず、回答から毎回計算する。参照する項目や表示条件に主催者のみの項目があれば結果も主催者のみ。不正な定義は422。作成後は変更できない。共有URL所持者に名前・コメントと公開範囲public（リンクを知っている人）の回答項目が見え、organizer（主催者のみ）の項目は主催者と回答者本人だけが見られることを利用者へ明示。戻り値のidから /p/id を共有。",
      inputSchema: createSchema,
    },
    (b) => output(() => service.create(b)),
  );
  server.registerTool(
    "get_poll",
    {
      description:
        "共有IDの日程調整と回答を取得。秘密情報は含まない。slots・slotEnds・slotIdsは同じ順。formは回答フォーム定義、valuesSchemaは回答のvaluesの入力スキーマ。主催者のみの項目の値は、この日程の所有者本人か正しいadminKeyを渡した時だけ含め（access: organizer）、それ以外は含めない（access: public）。version 2 の定義では各回答の computed に計算IDごとの結果 {status: ok, value: 固定小数点の文字列} / {status: unavailable}（任意の入力が空で未計算）/ {status: error} を返す。適用されない計算と、主催者のみの計算（access: public の時）は含めない。誤ったadminKeyは403。",
      inputSchema: z.object({ id: z.string().uuid(), adminKey: keySchema.optional() }),
    },
    (b) =>
      output(async () => {
        const { poll, access } = await service.mcpView(b.id, b.adminKey);
        return { ...poll, access, valuesSchema: answerJsonSchema(poll.form, poll.slotIds) };
      }),
  );
  server.registerTool(
    "submit_response",
    {
      description:
        "回答を送信。valuesはget_pollのvaluesSchemaに従う項目IDごとの値（主項目は候補IDごとの選択）。旧形式のanswers（候補順の主項目の値、標準はyes/maybe/no）も可。answersとvaluesの同時指定は422。全候補への明示回答が必要。pollRevisionが古いと409。editKeyはクライアント生成32byte乱数base64urlで本人が保管。名前・コメントと公開範囲publicの項目はURL所持者に公開、organizerの項目は主催者と本人だけ。戻り値のownResponseは本人の全項目（version 2 では computed に本人が読める計算結果）。計算項目の値は送らない（valuesに計算IDを入れると422）。適用される計算が0除算や上限超過になる回答は422。",
      inputSchema: responseSchema.extend({ id: z.string().uuid() }),
    },
    ({ id, ...b }) => output(() => service.submit(id, b)),
  );
  server.registerTool(
    "update_response",
    {
      description:
        "本人のeditKeyで回答編集。取得した最新の回答revisionとpollRevisionが必要（古いと409）。valuesかanswers（旧形式）のどちらか一方を指定。valuesで編集した時はpoll（共有用）・responseId・ownResponse（本人の全項目）を返し、answersで編集した時は共有用の日程を返す。",
      inputSchema: updateSchema.extend({
        id: z.string().uuid(),
        responseId: z.string().uuid(),
        editKey: keySchema,
      }),
    },
    ({ id, responseId, editKey, ...b }) =>
      output(async () => {
        const saved = await service.update(id, responseId, b, editKey);
        return b.answers === undefined ? saved : saved.poll;
      }),
  );
  server.registerTool(
    "set_poll_state",
    {
      description:
        "管理キーで締切closed・確定finalized・再開open。最新event revision必須。確定時はそのイベントのselectedSlot必須。",
      inputSchema: stateSchema.extend({ id: z.string().uuid(), adminKey: keySchema }),
    },
    ({ id, adminKey, ...b }) => output(() => service.state(id, b, adminKey)),
  );
  server.registerTool(
    "update_slots",
    {
      description:
        "open・closedの日程の候補を追加・削除（finalizedは不可）。この日程の所有者本人か、正しいadminKeyを渡した時だけ実行できる（誤ったadminKeyや別の利用者は403）。slotsは変更後の候補の全体を並び順どおりに指定。残す候補はget_pollのslotIdsのidと、保存済みと同じstart（とend）を付ける。idのない候補は新しい候補で、既存の回答者には未回答になる。時刻の変更は削除と追加として扱う。開始のみの日程はstartだけ、開始終了の日程は全候補にend（同日で開始より後）が必要。候補は1〜30件、開始日時の重複は不可。削除した候補の回答は集計と表示から外れ、別の候補へ引き継がない。revisionはget_pollの最新値で、古いと409。戻り値は主催者向けの日程（主催者のみの項目を含む）。",
      inputSchema: slotsUpdateSchema.extend({
        id: z.string().uuid(),
        adminKey: keySchema.optional(),
      }),
    },
    ({ id, adminKey, ...b }) => output(() => service.mcpSlots(id, b, adminKey)),
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: 32768,
  });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});
export const POST = handler;
export const GET = handler;
export const DELETE = handler;
