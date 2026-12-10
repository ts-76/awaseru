import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Hono, type Handler } from "hono";
import type { CloudEnv, CloudContext } from "void";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { accessGate } from "../server/access";
vi.mock("void", () => ({
  defineHandler: (...handlers: unknown[]) => handlers.at(-1),
  defineMiddleware: (handler: unknown) => handler,
}));
import security from "../middleware/01.security";
import { loader as pollLoader } from "../pages/p/[id].server";
import { GET as listRoute } from "../routes/api/create/polls/index";
import { PATCH as ownerStateRoute, DELETE as deleteRoute } from "../routes/api/create/polls/[id]";
import { GET as manageRoute } from "../routes/api/create/polls/[id]/manage";
import { PATCH as ownerManageStateRoute } from "../routes/api/create/polls/[id]/state";
import { POST as claimRoute } from "../routes/api/create/polls/claim";
import { SchedulingService } from "../server/service";
import { hash } from "../server/rules";
import { POST as createRoute } from "../routes/api/create";
import { POST as oldCreate } from "../routes/api/polls/index";
import { GET as getRoute } from "../routes/api/polls/[id]";
import { GET as calendarLinksRoute } from "../routes/api/polls/[id]/calendar-links";
import { GET as ownerCalendarRoute } from "../routes/api/create/polls/[id]/calendar";
import { GET as ownerCalendarLinksRoute } from "../routes/api/create/polls/[id]/calendar-links";
import { GET as calendarRoute } from "../routes/api/polls/[id]/calendar";
import { POST as respondRoute } from "../routes/api/polls/[id]/responses/index";
import { PATCH as editRoute } from "../routes/api/polls/[id]/responses/[responseId]";
import { PATCH as stateRoute } from "../routes/api/polls/[id]/state";
import { POST as mcpRoute } from "../routes/mcp";
import { POST as organizerViewRoute } from "../routes/api/polls/[id]/organizer-view";
import { GET as ownerOrganizerViewRoute } from "../routes/api/create/polls/[id]/organizer-view";
import { POST as readOwnRoute } from "../routes/api/polls/[id]/responses/[responseId]/read";
import { PUT as slotsRoute } from "../routes/api/polls/[id]/slots";
import { PUT as ownerSlotsRoute } from "../routes/api/create/polls/[id]/slots";
import { CURRY_LUNCH_FORM, FORM_TEMPLATES } from "../shared/form";
const config = {
  ACCESS_OWNER_EMAIL: "owner@example.com",
  ACCESS_TEAM_DOMAIN: "fixture.cloudflareaccess.com",
  ACCESS_CREATE_AUD: "a".repeat(64),
  ACCESS_MCP_AUD: "b".repeat(64),
};
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let resolver: ReturnType<typeof createLocalJWKSet>;
let database: DatabaseSync;
let app: Hono<CloudEnv>;
function handler(fn: (c: CloudContext) => unknown): Handler<CloudEnv> {
  return async (c) => {
    const result = await fn(c);
    if (!(result instanceof Response)) throw new Error("Expected route Response");
    return result;
  };
}
async function json(r: Response) {
  return JSON.parse(await r.text());
}
const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const body = () => ({
  title: "認証テスト",
  description: "",
  slots: ["2026-11-01T12:00:00+09:00"],
  adminKey: secret(),
  idempotencyKey: crypto.randomUUID(),
});
async function signed(overrides: JWTPayload = {}, key = pair.privateKey, alg = "RS256") {
  return new SignJWT({
    iss: "https://fixture.cloudflareaccess.com",
    aud: config.ACCESS_CREATE_AUD,
    sub: "owner",
    email: "owner@example.com",
    exp: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  })
    .setProtectedHeader({ alg, kid: "fixture" })
    .sign(key);
}
async function request(path: string, token?: string, options: RequestInit = {}) {
  return app.request(`https://scheduler.example${path}`, {
    ...options,
    headers: { ...(token ? { "Cf-Access-Jwt-Assertion": token } : {}), ...options.headers },
  });
}
async function create(token?: string, headers: Record<string, string> = {}, data = body()) {
  return request("/api/create", token, {
    method: "POST",
    headers: {
      Origin: "https://scheduler.example",
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(data),
  });
}
const count = () => Number(database.prepare("SELECT COUNT(*) AS n FROM polls").get()!.n);
beforeAll(async () => {
  pair = await generateKeyPair("RS256");
  resolver = createLocalJWKSet({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: "fixture", alg: "RS256" }],
  });
});
beforeEach(() => {
  database = new DatabaseSync(":memory:");
  for (const f of readdirSync("db/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    database.exec(readFileSync(`db/migrations/${f}`, "utf8"));
  const db = {
    prepare(sql: string) {
      let params: unknown[] = [];
      const statement = {
        bind(...v: unknown[]) {
          params = v;
          return statement;
        },
        async first() {
          return database.prepare(sql).get(...(params as [])) || null;
        },
        async all() {
          return { results: database.prepare(sql).all(...(params as [])) };
        },
        async run() {
          return {
            meta: { changes: Number(database.prepare(sql).run(...(params as [])).changes) },
          };
        },
        /** Synchronous read used by `batch`. */
        rows() {
          return database.prepare(sql).all(...(params as []));
        },
      };
      return statement;
    },
    // D1 runs a batch as one transaction; reads in it share one snapshot.
    async batch(statements: { rows(): unknown[] }[]) {
      database.exec("BEGIN");
      try {
        const results = statements.map((s) => ({ results: s.rows() }));
        database.exec("COMMIT");
        return results;
      } catch (e) {
        database.exec("ROLLBACK");
        throw e;
      }
    },
  };
  app = new Hono<CloudEnv>();
  app.use("*", async (c, next) => {
    c.env = { DB: db } as unknown as CloudEnv["Bindings"];
    await next();
  });
  app.use("*", security);
  app.use(
    "*",
    accessGate(() => config, resolver),
  );
  app.post("/api/create", handler(createRoute));
  app.get("/api/create/polls", handler(listRoute));
  app.patch("/api/create/polls/:id", handler(ownerStateRoute));
  app.delete("/api/create/polls/:id", handler(deleteRoute));
  app.get("/api/create/polls/:id/manage", handler(manageRoute));
  app.patch("/api/create/polls/:id/state", handler(ownerManageStateRoute));
  app.post("/api/create/polls/claim", handler(claimRoute));
  app.get("/create/polls", (c) => c.text("my polls"));
  app.get("/p/:id", async (c) => c.json(await pollLoader(c)));
  app.post("/api/polls", handler(oldCreate));
  app.get("/create", (c) => c.text("create form"));
  app.get("/api/polls/:id", handler(getRoute));
  app.get("/api/polls/:id/calendar", handler(calendarRoute));
  app.get("/api/polls/:id/calendar-links", handler(calendarLinksRoute));
  app.get("/api/create/polls/:id/calendar", handler(ownerCalendarRoute));
  app.get("/api/create/polls/:id/calendar-links", handler(ownerCalendarLinksRoute));
  app.post("/api/polls/:id/responses", handler(respondRoute));
  app.patch("/api/polls/:id/responses/:responseId", handler(editRoute));
  app.patch("/api/polls/:id/state", handler(stateRoute));
  app.post("/api/polls/:id/organizer-view", handler(organizerViewRoute));
  app.get("/api/create/polls/:id/organizer-view", handler(ownerOrganizerViewRoute));
  app.post("/api/polls/:id/responses/:responseId/read", handler(readOwnRoute));
  app.put("/api/polls/:id/slots", handler(slotsRoute));
  app.put("/api/create/polls/:id/slots", handler(ownerSlotsRoute));
  app.all("/mcp", handler(mcpRoute));
});
afterEach(() => database.close());
describe("管理者限定カレンダー", () => {
  it("匿名・偽装・別所有者を拒否し、管理キーと本人だけにリンク/ICSを提供する", async () => {
    const token = await signed(),
      other = await signed({ sub: "other" }),
      data = { ...body(), slotEnds: ["2026-11-01T13:00:00+09:00"] };
    const p = await json(await create(token, {}, data));
    const path = `/api/polls/${p.id}/calendar`,
      owned = `/api/create/polls/${p.id}/calendar`;
    const headers = { Authorization: `Bearer ${data.adminKey}` };
    for (const suffix of ["", "-links"]) {
      expect((await request(path + suffix, undefined, { headers })).status).toBe(409);
      expect((await request(owned + suffix, token)).status).toBe(409);
    }
    database
      .prepare("UPDATE polls SET status='finalized',selected_slot=? WHERE id=?")
      .run(data.slots[0], p.id);
    const before = snapshot();
    for (const suffix of ["", "-links"]) {
      expect((await request(path + suffix)).status).toBe(403);
      expect((await request(path + suffix, token)).status).toBe(403);
      expect(
        (
          await request(path + suffix + `?admin=${data.adminKey}`, undefined, {
            headers: { "Cf-Access-Authenticated-User-Email": "owner@example.com" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(path + suffix, undefined, {
            headers: { Authorization: `Bearer ${secret()}` },
          })
        ).status,
      ).toBe(403);
      expect((await request(owned + suffix)).status).toBe(401);
      expect((await request(owned + suffix, other, { headers })).status).toBe(403);
      for (const [url, auth, options] of [
        [path + suffix, undefined, { headers }],
        [owned + suffix, token, {}],
      ] as const) {
        const result = await request(url, auth, options);
        expect(result.status).toBe(200);
        expect(result.headers.get("Cache-Control")).toBe("no-store");
        const content = await result.text();
        for (const secret of [data.adminKey, "admin_hash", "owner_id", "owner@example.com"])
          expect(content).not.toContain(secret);
        if (!suffix) {
          expect(result.headers.get("Content-Type")).toBe("text/calendar; charset=utf-8");
          expect(content).toContain("DTEND:20261101T040000Z");
        } else {
          const value = JSON.parse(content);
          expect(value.providers).toHaveLength(3);
          expect(value.ics).toBe(url.replace(/-links$/, ""));
        }
      }
    }
    expect(snapshot()).toBe(before);
    database.prepare("UPDATE polls SET status='open',selected_slot=NULL WHERE id=?").run(p.id);
    for (const suffix of ["", "-links"]) {
      expect((await request(path + suffix, undefined, { headers })).status).toBe(409);
      expect((await request(owned + suffix, token)).status).toBe(409);
    }
    database.prepare("UPDATE polls SET status='deleted' WHERE id=?").run(p.id);
    for (const suffix of ["", "-links"]) {
      expect((await request(path + suffix, undefined, { headers })).status).toBe(404);
      expect((await request(owned + suffix, token)).status).toBe(404);
    }
  });
});
describe("Cloudflare Access origin boundary with real RSA signed fixtures", () => {
  it("accepts owner creation and keeps public read/response anonymous", async () => {
    const input = body();
    const created = await create(await signed(), {}, input);
    expect(created.status).toBe(200);
    const p = await json(created);
    expect(count()).toBe(1);
    const publicPoll = await request(`/api/polls/${p.id}`);
    expect(publicPoll.status).toBe(200);
    const editKey = secret();
    const response = await request(`/api/polls/${p.id}/responses`, undefined, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "参加者",
        comment: "",
        answers: ["yes"],
        pollRevision: 0,
        editKey,
        idempotencyKey: crypto.randomUUID(),
      }),
    });
    expect(response.status).toBe(200);
    const saved = await json(response);
    const edited = await request(`/api/polls/${p.id}/responses/${saved.responseId}`, undefined, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${editKey}` },
      body: JSON.stringify({
        name: "参加者",
        comment: "更新",
        answers: ["maybe"],
        pollRevision: 0,
        revision: 0,
      }),
    });
    expect(edited.status).toBe(200);
    expect(await json(edited)).toMatchObject({
      id: p.id,
      responses: [{ id: saved.responseId, comment: "更新", answers: ["maybe"], revision: 1 }],
    });
    const closed = await request(`/api/polls/${p.id}/state`, undefined, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.adminKey}` },
      body: JSON.stringify({ status: "closed", revision: 0 }),
    });
    expect(closed.status).toBe(200);

    expect((await json(await request(`/api/polls/${p.id}`))).responses).toHaveLength(1);
  });
  it("rejects absent JWT, spoof email header, Authorization bearer, old anonymous and authenticated endpoint; DB stays empty", async () => {
    for (const headers of [
      {},
      { "Cf-Access-Authenticated-User-Email": "owner@example.com" },
      { Authorization: `Bearer ${await signed()}` },
    ] as Record<string, string>[])
      expect((await create(undefined, headers)).status).toBe(401);
    for (const token of [undefined, await signed()])
      expect(
        (await request("/api/polls", token, { method: "POST", body: JSON.stringify(body()) }))
          .status,
      ).toBe(410);
    expect(count()).toBe(0);
  });
  it("rejects correctly signed missing/empty identity, expiry, issuer and app mismatch", async () => {
    const invalid: JWTPayload[] = [
      { exp: undefined },
      { exp: 0 },
      { sub: undefined },
      { sub: "" },
      { sub: " " },
      { email: undefined },
      { email: "" },
      { iss: "https://evil.example" },
      { aud: config.ACCESS_MCP_AUD },
    ];
    for (const claims of invalid)
      expect((await create(await signed(claims))).status, JSON.stringify(claims)).toBe(401);
    expect((await create(await signed({ email: "other@example.com" }))).status).toBe(403);
    expect(count()).toBe(0);
  });
  it("rejects wrong RSA signature and non RS256 algorithm", async () => {
    const other = await generateKeyPair("RS256");
    expect((await create(await signed({}, other.privateKey))).status).toBe(401);
    const ec = await generateKeyPair("ES256");
    expect((await create(await signed({}, ec.privateKey, "ES256"))).status).toBe(401);
    expect(count()).toBe(0);
  });
  it("requires same Origin JSON even after valid auth", async () => {
    const token = await signed();
    for (const origin of ["", "https://evil.example"])
      expect((await create(token, { Origin: origin })).status).toBe(403);
    for (const content of ["text/plain", "application/x-www-form-urlencoded"])
      expect((await create(token, { "Content-Type": content })).status).toBe(415);
    expect(count()).toBe(0);
  });
  it("gates all methods, trailing slash and encoded spellings before routing", async () => {
    for (const path of [
      "/create",
      "/create/",
      "/%63reate",
      "/api/create",
      "/api/create/",
      "/api/%63reate",
      "/mcp",
      "/mcp/",
    ])
      for (const method of ["GET", "HEAD", "POST"])
        expect((await request(path, undefined, { method })).status, `${method} ${path}`).toBe(401);
    expect(count()).toBe(0);
  });
  it("fails closed for missing config, same app audiences or invalid team; no JWKS outage bypass", async () => {
    for (const cfg of [
      {},
      { ...config, ACCESS_MCP_AUD: config.ACCESS_CREATE_AUD },
      { ...config, ACCESS_TEAM_DOMAIN: "evil.example" },
      { ...config, ACCESS_OWNER_EMAIL: undefined },
      { ...config, ACCESS_OWNER_EMAIL: "" },
      { ...config, ACCESS_OWNER_EMAIL: "not-an-email" },
    ]) {
      const isolated = new Hono()
        .use(
          "*",
          accessGate(() => cfg, resolver),
        )
        .all("*", (c) => c.text("unsafe"));
      const result = await isolated.request("https://scheduler.example/create", {
        headers: { "Cf-Access-Jwt-Assertion": await signed() },
      });
      expect(result.status).toBe(503);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
    }
    const unavailable = new Hono()
      .use(
        "*",
        accessGate(
          () => config,
          async () => {
            throw new Error("JWKS unavailable");
          },
        ),
      )
      .get("/create", (c) => c.text("unsafe"));
    expect(
      (
        await unavailable.request("https://scheduler.example/create", {
          headers: { "Cf-Access-Jwt-Assertion": await signed() },
        })
      ).status,
    ).toBe(401);
  });
  it("isolates browser and MCP audiences, initializes real SDK and lists six tools", async () => {
    expect((await request("/mcp", await signed(), { method: "POST" })).status).toBe(401);
    const token = await signed({ aud: config.ACCESS_MCP_AUD });
    expect((await create(token)).status).toBe(401);
    const rpc = async (message: unknown) =>
      request("/mcp", token, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(message),
      });
    const initialized = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "fixture", version: "1" },
      },
    });
    expect(initialized.status).toBe(200);
    expect((await json(initialized)).result.serverInfo.name).toBe("awaseru");
    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect((await json(list)).result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "create_poll",
      "get_poll",
      "set_poll_state",
      "submit_response",
      "update_response",
      "update_slots",
    ]);
    expect(count()).toBe(0);
    const input = { ...body(), slotEnds: ["2026-11-01T14:00:00+09:00"] };
    const created = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "create_poll", arguments: input },
    });
    const value = (await json(created)).result;
    expect(value.isError).not.toBe(true);
    const poll = JSON.parse(value.content[0].text);
    expect(poll.slotEnds).toEqual(input.slotEnds);
    const invalidRange = await rpc({
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: {
        name: "create_poll",
        arguments: { ...body(), slotEnds: ["2026-11-01T10:00:00+09:00"] },
      },
    });
    const invalidResult = await json(invalidRange);
    expect(invalidResult.result?.isError || !!invalidResult.error).toBe(true);
    const legacy = await rpc({
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: { name: "create_poll", arguments: body() },
    });
    const legacyValue = (await json(legacy)).result;
    expect(legacyValue.isError).not.toBe(true);
    expect(JSON.parse(legacyValue.content[0].text).slotEnds).toBeUndefined();
    expect(count()).toBe(2);
    const owned = await json(await request("/api/create/polls", await signed()));
    expect(owned.items.map((p: { id: string }) => p.id)).toContain(poll.id);
    const denied = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "set_poll_state",
        arguments: { id: poll.id, status: "closed", revision: 0, adminKey: secret() },
      },
    });
    expect((await json(denied)).result.isError).toBe(true);
    expect((await json(await request(`/api/polls/${poll.id}`))).status).toBe("open");
  });
});

const snapshot = () =>
  JSON.stringify([
    database.prepare("SELECT * FROM polls ORDER BY id").all(),
    database.prepare("SELECT * FROM responses ORDER BY id").all(),
  ]);
async function claim(id: string, adminKey: string, token?: string, extras = {}) {
  return request("/api/create/polls/claim", token, {
    method: "POST",
    headers: { Origin: "https://scheduler.example", "Content-Type": "application/json" },
    body: JSON.stringify({ id, adminKey, ...extras }),
  });
}
describe("本人一覧と既存日程の帰属", () => {
  it("signed別subを隔離しWeb/MCP同一主体で同じ一覧、body/query/header偽装で奪えない", async () => {
    const a = await signed(),
      b = await signed({ sub: "other-sub" });
    const data = body();
    const p = await json(await create(a, {}, data));
    const q = await json(await create(b));
    await request(`/api/polls/${p.id}/responses`, undefined, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "公開名",
        comment: "秘密ではない本文",
        answers: ["yes"],
        pollRevision: 0,
        editKey: secret(),
        idempotencyKey: crypto.randomUUID(),
      }),
    });
    const own = await json(
      await request("/api/create/polls?owner=other-sub", a, {
        headers: { "X-User-ID": "other-sub" },
      }),
    );
    expect(own.items.map((v: { id: string }) => v.id)).toEqual([p.id]);
    expect(own.items[0]).toMatchObject({
      title: "認証テスト",
      status: "open",
      responseCount: 1,
      selectedSlot: null,
    });
    expect(
      (await json(await request("/api/create/polls", b))).items.map((v: { id: string }) => v.id),
    ).toEqual([q.id]);
    expect(Object.keys(own.items[0]).sort()).toEqual([
      "createdAt",
      "id",
      "responseCount",
      "revision",
      "selectedSlot",
      "status",
      "title",
    ]);
    for (const text of [
      data.adminKey,
      "owner_id",
      "admin_hash",
      "edit_hash",
      "payload_hash",
      "公開名",
      "秘密ではない本文",
    ])
      expect(JSON.stringify(own)).not.toContain(text);
    const before = snapshot();
    expect(
      (await create(a, {}, { ...body(), ownerId: "other-sub" } as ReturnType<typeof body>)).status,
    ).toBe(422);
    expect((await create(b, {}, data)).status).toBe(409);
    expect((await create(b, {}, { ...data, title: "別内容" })).status).toBe(409);
    expect((await claim(p.id, data.adminKey, b)).status).toBe(403);
    expect(snapshot()).toBe(before);
    expect(
      (
        await request(`/api/polls/${p.id}/state`, a, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "closed", revision: 0 }),
        })
      ).status,
    ).toBe(403);
    expect(snapshot()).toBe(before);
  });
  it("ownerなしのservice作成/list/claimは拒否しDB不変", async () => {
    const service = new SchedulingService({} as D1Database);
    for (const call of [
      () => service.create(body()),
      () => service.list(),
      () => service.claim({ id: crypto.randomUUID(), adminKey: secret() }),
    ])
      await expect(call()).rejects.toMatchObject({ status: 401 });
    expect(count()).toBe(0);
  });
  it("新経路を未認証/偽emailで拒否、claimにもOrigin/JSON境界を適用", async () => {
    const token = await signed(),
      data = body(),
      p = await json(await create(token, {}, data)),
      before = snapshot();
    for (const path of ["/create/polls", "/api/create/polls", "/api/create/polls/claim"]) {
      expect((await request(path)).status).toBe(401);
      expect(
        (
          await request(path, undefined, {
            headers: { "Cf-Access-Authenticated-User-Email": "owner@example.com" },
          })
        ).status,
      ).toBe(401);
    }
    expect((await claim(p.id, data.adminKey)).status).toBe(401);
    for (const headers of [
      { Origin: "https://evil.example", "Content-Type": "application/json" },
      { Origin: "https://scheduler.example", "Content-Type": "text/plain" },
    ])
      expect(
        (
          await request("/api/create/polls/claim", token, {
            method: "POST",
            headers,
            body: JSON.stringify({ id: p.id, adminKey: data.adminKey }),
          })
        ).status,
      ).toBe(headers.Origin.includes("evil") ? 403 : 415);
    expect(snapshot()).toBe(before);
  });
  it("旧NULL行同内容retryは未帰属のまま、誤claim不変・同本人再追加冪等", async () => {
    const token = await signed(),
      data = body(),
      p = await json(await create(token, {}, data));
    database.prepare("UPDATE polls SET owner_id=NULL WHERE id=?").run(p.id);
    const legacy = snapshot();
    expect((await json(await create(token, {}, data))).id).toBe(p.id);
    expect(snapshot()).toBe(legacy);
    expect((await json(await request("/api/create/polls", token))).items).toEqual([]);
    expect((await claim(p.id, secret(), token)).status).toBe(403);
    expect((await claim(p.id, data.adminKey, token, { ownerId: "evil" })).status).toBe(422);
    expect(snapshot()).toBe(legacy);
    expect((await claim(p.id, data.adminKey, token)).status).toBe(200);
    const saved = snapshot();
    expect((await claim(p.id, data.adminKey, token)).status).toBe(200);
    expect(snapshot()).toBe(saved);
    const row = database.prepare("SELECT * FROM polls WHERE id=?").get(p.id)!;
    expect(row.owner_id).toBe(
      await hash(JSON.stringify(["https://fixture.cloudflareaccess.com", "owner"])),
    );
    expect({ ...row, owner_id: null }).toEqual(JSON.parse(legacy)[0][0]);
    expect((await json(await request("/api/create/polls", token))).items[0].id).toBe(p.id);
  });
  it("二主体claim競合は一方だけが帰属し、他方は上書きできない", async () => {
    const a = await signed(),
      b = await signed({ sub: "other-sub" }),
      data = body(),
      p = await json(await create(a, {}, data));
    database.prepare("UPDATE polls SET owner_id=NULL WHERE id=?").run(p.id);
    const results = await Promise.all([
      claim(p.id, data.adminKey, a),
      claim(p.id, data.adminKey, b),
    ]);
    expect(results.map((v) => v.status).sort()).toEqual([200, 403]);
    const counts = await Promise.all(
      [a, b].map(
        async (token) => (await json(await request("/api/create/polls", token))).items.length,
      ),
    );
    expect(counts.sort()).toEqual([0, 1]);
    const before = snapshot();
    expect((await claim(p.id, data.adminKey, results[0].status === 200 ? b : a)).status).toBe(403);
    expect(snapshot()).toBe(before);
  });
  it("同時刻id tieと50件境界、途中新規/改変cursorもowner条件を維持", async () => {
    const a = await signed(),
      b = await signed({ sub: "other-sub" });
    const ids: string[] = [];
    for (let n = 0; n < 53; n++) ids.push((await json(await create(a))).id);
    await create(b);
    database.prepare("UPDATE polls SET created_at=?").run("2026-10-30T00:00:00.000Z");
    const first = await json(await request("/api/create/polls", a));
    expect(first.items.map((v: { id: string }) => v.id)).toEqual(
      [...ids].sort().reverse().slice(0, 50),
    );
    expect(first.nextCursor).toBeTypeOf("string");
    const newest = await json(await create(a));
    const next = await json(
      await request(`/api/create/polls?cursor=${encodeURIComponent(first.nextCursor)}`, a),
    );
    expect(next.items.map((v: { id: string }) => v.id)).toEqual(
      [...ids].sort().reverse().slice(50),
    );
    expect(next.nextCursor).toBe(null);
    expect(next.items.map((v: { id: string }) => v.id)).not.toContain(newest.id);
    const other = await json(
      await request(`/api/create/polls?cursor=${encodeURIComponent(first.nextCursor)}`, b),
    );
    for (const p of other.items) expect(ids).not.toContain(p.id);
    for (const cursor of [
      "!",
      "a".repeat(513),
      btoa("{}"),
      btoa(JSON.stringify({ createdAt: "garbage", id: ids[0] })),
      btoa(JSON.stringify({ createdAt: "2026-10-30T00:00:00.000Z", id: "bad" })),
    ])
      expect(
        (await request(`/api/create/polls?cursor=${encodeURIComponent(cursor)}`, a)).status,
      ).toBe(422);
    expect(count()).toBe(55);
  });
});

describe("所有者削除の実HTTP境界", () => {
  it("匿名/別sub/owner偽装/Origin/JSON/revisionを拒否し本人削除後は全公開から消える", async () => {
    const token = await signed(),
      other = await signed({ sub: "other" }),
      input = body(),
      p = await json(await create(token, {}, input));
    const remove = (auth?: string, revision = 0, extras = {}, headers = {}) =>
      request(`/api/create/polls/${p.id}`, auth, {
        method: "DELETE",
        headers: {
          Origin: "https://scheduler.example",
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ revision, ...extras }),
      });
    const before = snapshot();
    expect((await remove()).status).toBe(401);
    expect((await remove(other)).status).toBe(409);
    expect((await remove(token, 0, { ownerId: "owner" })).status).toBe(422);
    expect((await remove(token, 1)).status).toBe(409);
    expect((await remove(token, 0, {}, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await remove(token, 0, {}, { "Content-Type": "text/plain" })).status).toBe(415);
    expect(snapshot()).toBe(before);
    expect((await request(`/p/${p.id}`)).status).toBe(200);
    expect(await json(await request(`/p/${p.id}`))).toEqual({ id: p.id });
    expect((await remove(token)).status).toBe(200);
    expect((await request(`/p/${p.id}`)).status).toBe(404);
    expect((await request(`/api/polls/${p.id}`)).status).toBe(404);
    expect((await json(await request("/api/create/polls", token))).items).toEqual([]);
    const deleted = snapshot();
    expect((await claim(p.id, input.adminKey, token)).status).toBe(403);
    expect((await create(token, {}, input)).status).toBe(404);
    expect((await remove(token)).status).toBe(409);
    expect(snapshot()).toBe(deleted);
  });
});

describe("所有者の締切・再開のHTTP境界", () => {
  it("本人のみ締切と再開でき、回答も停止し、不正な更新で保存値を変えない", async () => {
    const token = await signed(),
      other = await signed({ sub: "other" }),
      input = body(),
      p = await json(await create(token, {}, input));
    const change = (
      auth = token,
      data: unknown = { status: "closed", revision: 0 },
      headers = {},
      path = `/api/create/polls/${p.id}`,
    ) =>
      request(path, auth, {
        method: "PATCH",
        headers: {
          Origin: "https://scheduler.example",
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(data),
      });
    const before = snapshot();
    expect((await change("")).status).toBe(401);
    expect((await change(other)).status).toBe(409);
    for (const data of [
      null,
      [],
      {},
      { status: "finalized", revision: 0 },
      { status: "closed", revision: 0, selectedSlot: input.slots[0] },
      { status: "closed", revision: 0, ownerId: "owner" },
    ])
      expect((await change(token, data)).status).toBe(422);
    for (const revision of [1, -1])
      expect((await change(token, { status: "closed", revision })).status).toBe(
        revision < 0 ? 422 : 409,
      );
    expect((await change(token, undefined, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await change(token, undefined, { "Content-Type": "text/plain" })).status).toBe(415);
    expect(
      (
        await request(`/api/polls/${p.id}/state`, token, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "closed", revision: 0 }),
        })
      ).status,
    ).toBe(403);
    expect(snapshot()).toBe(before);
    database.prepare("UPDATE polls SET owner_id=NULL WHERE id=?").run(p.id);
    expect((await change()).status).toBe(409);
    database
      .prepare("UPDATE polls SET owner_id=? WHERE id=?")
      .run(await hash(JSON.stringify(["https://fixture.cloudflareaccess.com", "owner"])), p.id);
    const editKey = secret();
    const saved = await json(
      await request(`/api/polls/${p.id}/responses`, undefined, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "回答済み",
          answers: ["yes"],
          editKey,
          idempotencyKey: crypto.randomUUID(),
          pollRevision: 0,
        }),
      }),
    );
    const results = await Promise.all([change(), change()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await json(results.find((r) => r.status === 200)!)).toEqual({
      id: p.id,
      status: "closed",
      revision: 1,
    });
    const r = {
      name: "山田",
      answers: ["yes"],
      editKey: secret(),
      idempotencyKey: crypto.randomUUID(),
      pollRevision: 1,
    };
    expect(
      (
        await request(`/api/polls/${p.id}/responses`, undefined, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(r),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(`/api/polls/${p.id}/responses/${saved.responseId}`, undefined, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${editKey}` },
          body: JSON.stringify({ name: "変更", answers: ["no"], pollRevision: 1, revision: 0 }),
        })
      ).status,
    ).toBe(409);
    expect((await change(token, { status: "open", revision: 0 })).status).toBe(409);
    expect((await change(token, { status: "open", revision: 1 })).status).toBe(200);
    expect((await json(await request(`/api/polls/${p.id}`))).status).toBe("open");
    database
      .prepare("UPDATE polls SET status='finalized',selected_slot=?,revision=3 WHERE id=?")
      .run(input.slots[0], p.id);
    const finalized = snapshot();
    for (const status of ["open", "closed"])
      expect((await change(token, { status, revision: 3 })).status).toBe(409);
    expect(snapshot()).toBe(finalized);
    database.prepare("UPDATE polls SET status='deleted' WHERE id=?").run(p.id);
    const deleted = snapshot();
    expect((await change(token, { status: "open", revision: 3 })).status).toBe(409);
    expect(snapshot()).toBe(deleted);
  });
});

describe("ログイン所有者の詳細管理", () => {
  it("所有者だけが確定・再開でき、偽装・候補外・競合・削除を拒否して保存値を保持", async () => {
    const token = await signed(),
      other = await signed({ sub: "other" }),
      input = body();
    const p = await json(await create(token, {}, input));
    const path = `/api/create/polls/${p.id}`;
    const change = (
      auth: string | undefined = token,
      data: unknown = { status: "finalized", selectedSlot: input.slots[0], revision: 0 },
      headers = {},
    ) =>
      request(path + "/state", auth, {
        method: "PATCH",
        headers: {
          Origin: "https://scheduler.example",
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(data),
      });
    const before = snapshot();
    for (const auth of [undefined, other]) {
      expect((await request(path + "/manage", auth)).status).toBe(auth ? 403 : 401);
    }
    expect((await change("")).status).toBe(401);
    expect((await change(other)).status).toBe(403);
    expect(
      (
        await request(path + "/manage", undefined, {
          headers: { "Cf-Access-Authenticated-User-Email": "owner@example.com" },
        })
      ).status,
    ).toBe(401);
    expect(
      (await change("", undefined, { Authorization: `Bearer ${input.adminKey}` })).status,
    ).toBe(401);
    for (const data of [
      { status: "finalized", revision: 0 },
      { status: "finalized", revision: 0, selectedSlot: "outside" },
      { status: "finalized", revision: 0, selectedSlot: input.slots[0], ownerId: "owner" },
    ])
      expect((await change(token, data)).status).toBe(422);
    expect(
      (await change(token, { status: "finalized", selectedSlot: input.slots[0], revision: 1 }))
        .status,
    ).toBe(409);
    expect((await change(token, undefined, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await change(token, undefined, { "Content-Type": "text/plain" })).status).toBe(415);
    expect(snapshot()).toBe(before);
    const access = await request(path + "/manage", token);
    expect(access.headers.get("Cache-Control")).toBe("no-store");
    expect(await json(access)).toEqual({ id: p.id, canManage: true });
    const results = await Promise.all([change(), change()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const final = await json(await request(`/api/polls/${p.id}`));
    expect(final).toMatchObject({ status: "finalized", selectedSlot: input.slots[0], revision: 1 });
    const finalized = snapshot();
    expect((await change()).status).toBe(409);
    expect(snapshot()).toBe(finalized);
    expect((await request(path + "/manage", token)).status).toBe(200);
    expect((await change(token, { status: "open", revision: 1 })).status).toBe(200);
    expect(await json(await request(`/api/polls/${p.id}`))).toMatchObject({
      status: "open",
      selectedSlot: null,
      revision: 2,
    });
    database.prepare("UPDATE polls SET status='deleted' WHERE id=?").run(p.id);
    const deleted = snapshot();
    expect((await request(path + "/manage", token)).status).toBe(404);
    expect((await change(token, { status: "closed", revision: 2 })).status).toBe(404);
    expect(snapshot()).toBe(deleted);
  });
});

describe("主催者のみの項目の経路ごとの認可（U6）", () => {
  const hidden = "SECRET-経路の非公開値";
  const attendance = FORM_TEMPLATES.find((t) => t.id === "attendance")!.form;
  const post = (path: string, data: unknown, key?: string, token?: string) =>
    request(path, token, {
      method: "POST",
      headers: {
        Origin: "https://scheduler.example",
        "Content-Type": "application/json",
        ...(key !== undefined ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(data),
    });
  async function setup() {
    const token = await signed(),
      data = { ...body(), slots: ["2026-11-01T12:00:00+09:00"], form: attendance };
    const created = await create(token, {}, data);
    expect(created.status).toBe(200);
    const poll = await json(created);
    expect(poll.slotIds).toEqual(["s0"]);
    const editKey = secret(),
      answer = {
        name: "回答者",
        comment: "",
        values: { availability: { s0: "yes" }, guests: 1, dietary: hidden },
        pollRevision: 0,
        editKey,
        idempotencyKey: crypto.randomUUID(),
      };
    const submitted = await post(`/api/polls/${poll.id}/responses`, answer);
    expect(submitted.status).toBe(200);
    const saved = await json(submitted);
    expect(saved.ownResponse.values.dietary).toBe(hidden);
    expect(JSON.stringify(saved.poll)).not.toContain(hidden);
    return { token, data, poll, answer, saved };
  }
  it("共有GET・SSR・作成応答に出さず、管理キー・所有者・本人の取得だけが返す（no-store）", async () => {
    const { token, data, poll, answer, saved } = await setup();
    for (const r of [
      await request(`/api/polls/${poll.id}`),
      await request(`/p/${poll.id}`),
      await create(token, {}, data),
    ]) {
      expect(r.status).toBe(200);
      expect(await r.text()).not.toContain(hidden);
    }
    const before = snapshot();
    const view = `/api/polls/${poll.id}/organizer-view`,
      owned = `/api/create/polls/${poll.id}/organizer-view`,
      read = `/api/polls/${poll.id}/responses/${saved.responseId}/read`;
    for (const r of [
      await post(view, {}),
      await post(view, {}, secret()),
      await post(view, {}, answer.editKey),
      await post(view, {}, undefined, token),
      await request(owned, await signed({ sub: "other" })),
      await post(read, {}),
      await post(read, {}, secret()),
      await post(read, {}, data.adminKey),
    ])
      expect(r.status).toBe(403);
    expect((await request(owned)).status).toBe(401);
    expect(
      (
        await request(owned, undefined, {
          headers: { "Cf-Access-Authenticated-User-Email": "owner@example.com" },
        })
      ).status,
    ).toBe(401);
    for (const r of [
      await post(view, {}, data.adminKey),
      await request(owned, token),
      await post(read, {}, answer.editKey),
    ]) {
      expect(r.status).toBe(200);
      expect(r.headers.get("Cache-Control")).toBe("no-store");
      const text = await r.text();
      expect(text).toContain(hidden);
      for (const k of [data.adminKey, answer.editKey, "admin_hash", "edit_hash", "payload_hash"])
        expect(text).not.toContain(k);
    }
    const own = await json(await post(read, {}, answer.editKey));
    expect(own.ownResponse.values.dietary).toBe(hidden);
    expect(JSON.stringify(own.poll)).not.toContain(hidden);
    expect(snapshot()).toBe(before);
    const replay = await json(await post(`/api/polls/${poll.id}/responses`, answer));
    expect(replay.ownResponse.values.dietary).toBe(hidden);
    const edit = await request(`/api/polls/${poll.id}/responses/${saved.responseId}`, undefined, {
      method: "PATCH",
      headers: {
        Origin: "https://scheduler.example",
        "Content-Type": "application/json",
        Authorization: `Bearer ${answer.editKey}`,
      },
      body: JSON.stringify({
        name: answer.name,
        comment: "",
        values: { ...answer.values, dietary: "編集後の非公開値" },
        pollRevision: 0,
        revision: 0,
      }),
    });
    expect(edit.status).toBe(200);
    const edited = await json(edit);
    expect(edited.ownResponse.values.dietary).toBe("編集後の非公開値");
    expect(JSON.stringify(edited.poll)).not.toContain("編集後の非公開値");
  });
  it("MCPのget_pollは所有者か正しい管理キーだけに非公開値を返し、他は秘匿する", async () => {
    const { data, poll } = await setup();
    const rpc = async (sub: string, args: Record<string, unknown>, name = "get_poll") => {
      const r = await request("/mcp", await signed({ aud: config.ACCESS_MCP_AUD, sub }), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return (await json(r)).result;
    };
    const mine = await rpc("owner", { id: poll.id });
    const minePoll = JSON.parse(mine.content[0].text);
    expect(minePoll.access).toBe("organizer");
    expect(minePoll.responses[0].values.dietary).toBe(hidden);
    expect(minePoll.valuesSchema.properties.guests).toBeDefined();
    const other = await rpc("other", { id: poll.id });
    expect(other.content[0].text).not.toContain(hidden);
    expect(JSON.parse(other.content[0].text).access).toBe("public");
    const keyed = JSON.parse(
      (await rpc("other", { id: poll.id, adminKey: data.adminKey })).content[0].text,
    );
    expect(keyed.access).toBe("organizer");
    expect(keyed.responses[0].values.dietary).toBe(hidden);
    const wrong = await rpc("other", { id: poll.id, adminKey: secret() });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).not.toContain(hidden);
    const viaMcp = await rpc("other", { ...body(), form: attendance }, "create_poll");
    const mcpPoll = JSON.parse(viaMcp.content[0].text);
    expect(mcpPoll.form).toEqual(attendance);
    const invalid = await rpc("other", { ...body(), form: { version: 1 } }, "create_poll");
    expect(invalid.isError).toBe(true);
    const answer = {
      id: mcpPoll.id,
      name: "MCP回答者",
      comment: "",
      values: { availability: { s0: "yes" }, guests: 1, dietary: "MCP-非公開" },
      pollRevision: 0,
      editKey: secret(),
      idempotencyKey: crypto.randomUUID(),
    };
    const sent = JSON.parse((await rpc("other", answer, "submit_response")).content[0].text);
    expect(sent.ownResponse.values.dietary).toBe("MCP-非公開");
    expect(JSON.stringify(sent.poll)).not.toContain("MCP-非公開");
    const both = await rpc(
      "other",
      { ...answer, idempotencyKey: crypto.randomUUID(), answers: ["yes"] },
      "submit_response",
    );
    expect(both.isError).toBe(true);
    expect(both.content[0].text).toMatch(/^422/);
    expect(
      JSON.stringify(JSON.parse((await rpc("owner", { id: mcpPoll.id })).content[0].text)),
    ).not.toContain("MCP-非公開");

    const edit = {
      id: mcpPoll.id,
      responseId: sent.responseId,
      editKey: answer.editKey,
      name: answer.name,
      comment: "",
      pollRevision: 0,
    };
    const updated = await rpc(
      "other",
      { ...edit, revision: 0, values: { ...answer.values, dietary: "MCP編集後の非公開値" } },
      "update_response",
    );
    expect(updated.isError).not.toBe(true);
    const updatedValue = JSON.parse(updated.content[0].text);
    expect(updatedValue).toMatchObject({
      responseId: sent.responseId,
      ownResponse: { revision: 1, values: { dietary: "MCP編集後の非公開値" } },
    });
    expect(JSON.stringify(updatedValue.poll)).not.toContain("MCP編集後の非公開値");

    const legacy = await rpc("other", { ...edit, revision: 1, answers: ["no"] }, "update_response");
    expect(legacy.isError).not.toBe(true);
    const legacyValue = JSON.parse(legacy.content[0].text);
    expect(legacyValue).toMatchObject({
      id: mcpPoll.id,
      responses: [{ id: sent.responseId, revision: 2, answers: ["no"] }],
    });
    expect(legacyValue).not.toHaveProperty("ownResponse");
    expect(legacyValue).not.toHaveProperty("poll");
  });
});

describe("候補の追加・削除の経路ごとの認可（U7）", () => {
  const attendance = FORM_TEMPLATES.find((t) => t.id === "attendance")!.form;
  const hidden = "SECRET-候補編集の非公開値";
  const D1 = "2026-11-01T12:00:00+09:00",
    D2 = "2026-11-02T12:00:00+09:00";
  const put = (path: string, data: unknown, key?: string, token?: string, origin = true) =>
    request(path, token, {
      method: "PUT",
      headers: {
        ...(origin ? { Origin: "https://scheduler.example" } : { Origin: "https://evil.example" }),
        "Content-Type": "application/json",
        ...(key !== undefined ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(data),
    });
  const mcp = async (sub: string, args: Record<string, unknown>, name = "update_slots") => {
    const r = await request("/mcp", await signed({ aud: config.ACCESS_MCP_AUD, sub }), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    return (await json(r)).result;
  };
  async function setup() {
    const token = await signed(),
      data = { ...body(), slots: [D1], form: attendance };
    const poll = await json(await create(token, {}, data));
    const editKey = secret();
    const submitted = await request(`/api/polls/${poll.id}/responses`, undefined, {
      method: "POST",
      headers: { Origin: "https://scheduler.example", "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "回答者",
        comment: "",
        values: { availability: { s0: "yes" }, guests: 1, dietary: hidden },
        pollRevision: 0,
        editKey,
        idempotencyKey: crypto.randomUUID(),
      }),
    });
    expect(submitted.status).toBe(200);
    return { token, data, poll, editKey, saved: await json(submitted) };
  }
  it("管理キー（Bearer）と所有者だけが候補を変更でき、偽装・別所有者・Origin違反・古いrevisionを拒否し保存値を保持", async () => {
    const { token, data, poll, editKey } = await setup();
    const keyed = `/api/polls/${poll.id}/slots`,
      owned = `/api/create/polls/${poll.id}/slots`;
    const edit = { slots: [{ id: "s0", start: D1 }, { start: D2 }], revision: 0 };
    const before = snapshot();
    for (const r of [
      await put(keyed, edit),
      await put(keyed, edit, secret()),
      await put(keyed, edit, editKey),
      await put(keyed, edit, undefined, token),
      await put(owned, edit, undefined, await signed({ sub: "other" })),
    ])
      expect(r.status).toBe(403);
    expect((await put(owned, edit)).status).toBe(401);
    expect((await put(owned, edit, data.adminKey)).status).toBe(401);
    expect(
      (
        await request(owned, undefined, {
          method: "PUT",
          headers: {
            Origin: "https://scheduler.example",
            "Content-Type": "application/json",
            "Cf-Access-Authenticated-User-Email": "owner@example.com",
          },
          body: JSON.stringify(edit),
        })
      ).status,
    ).toBe(401);
    expect((await put(keyed, edit, data.adminKey, undefined, false)).status).toBe(403);
    expect((await put(owned, edit, undefined, token, false)).status).toBe(403);
    expect((await put(keyed, { ...edit, revision: 1 }, data.adminKey)).status).toBe(409);
    expect((await put(owned, { ...edit, revision: 1 }, undefined, token)).status).toBe(409);
    expect(
      (await put(keyed, { ...edit, slots: [{ id: "s0", start: D2 }] }, data.adminKey)).status,
    ).toBe(422);
    expect(snapshot()).toBe(before);
    const byKey = await put(keyed, edit, data.adminKey);
    expect(byKey.status).toBe(200);
    expect(byKey.headers.get("Cache-Control")).toBe("no-store");
    const text = await byKey.text();
    for (const k of [data.adminKey, editKey, "admin_hash", "edit_hash", "payload_hash"])
      expect(text).not.toContain(k);
    const changed = JSON.parse(text);
    expect(changed).toMatchObject({ revision: 1, slots: [D1, D2] });
    expect(changed.slotIds[0]).toBe("s0");
    expect(changed.responses[0]).toMatchObject({ answers: ["yes", ""] });
    expect(changed.responses[0].values.dietary).toBe(hidden);
    const shared = await request(`/api/polls/${poll.id}`);
    expect(await shared.text()).not.toContain(hidden);
    const byOwner = await put(
      owned,
      { slots: [{ id: changed.slotIds[1], start: D2 }], revision: 1 },
      undefined,
      token,
    );
    expect(byOwner.status).toBe(200);
    expect(byOwner.headers.get("Cache-Control")).toBe("no-store");
    expect(await json(byOwner)).toMatchObject({
      revision: 2,
      slots: [D2],
      slotIds: [changed.slotIds[1]],
      responses: [{ answers: [""] }],
    });
    // Respondents with the old revision are asked to reload.
    const stale = await request(`/api/polls/${poll.id}/responses`, undefined, {
      method: "POST",
      headers: { Origin: "https://scheduler.example", "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "遅れた回答",
        comment: "",
        answers: ["yes"],
        pollRevision: 0,
        editKey: secret(),
        idempotencyKey: crypto.randomUUID(),
      }),
    });
    expect(stale.status).toBe(409);
  });
  it("MCPのupdate_slotsは所有者本人か正しいadminKeyだけが実行でき、それ以外は403で保存値を変えない", async () => {
    const { data, poll } = await setup();
    const edit = { id: poll.id, slots: [{ id: "s0", start: D1 }, { start: D2 }], revision: 0 };
    const before = snapshot();
    const other = await mcp("other", edit);
    expect(other.isError).toBe(true);
    expect(other.content[0].text).toMatch(/^403/);
    const wrong = await mcp("owner", { ...edit, adminKey: secret() });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).toMatch(/^403/);
    const stale = await mcp("owner", { ...edit, revision: 3 });
    expect(stale.content[0].text).toMatch(/^409/);
    const invalid = await mcp("owner", { ...edit, slots: [{ start: D1 }, { start: D1 }] });
    expect(invalid.isError).toBe(true);
    expect(snapshot()).toBe(before);
    const mine = await mcp("owner", edit);
    expect(mine.isError).not.toBe(true);
    const changed = JSON.parse(mine.content[0].text);
    expect(changed).toMatchObject({ revision: 1, slots: [D1, D2] });
    expect(changed.responses[0].values.dietary).toBe(hidden);
    const keyed = await mcp("other", {
      id: poll.id,
      slots: [{ id: changed.slotIds[1], start: D2 }],
      revision: 1,
      adminKey: data.adminKey,
    });
    expect(keyed.isError).not.toBe(true);
    expect(JSON.parse(keyed.content[0].text)).toMatchObject({ revision: 2, slots: [D2] });
    const read = JSON.parse((await mcp("other", { id: poll.id }, "get_poll")).content[0].text);
    expect(read.access).toBe("public");
    expect(JSON.stringify(read)).not.toContain(hidden);
    expect(read.valuesSchema.properties.availability.required).toEqual([changed.slotIds[1]]);
  });
});

describe("計算項目の経路（U10・R23）", () => {
  const mcp = async (sub: string, name: string, args: Record<string, unknown>) => {
    const r = await request("/mcp", await signed({ aud: config.ACCESS_MCP_AUD, sub }), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    return (await json(r)).result as { isError?: boolean; content: { text: string }[] };
  };
  const submit = (id: string, values: unknown) =>
    request(`/api/polls/${id}/responses`, undefined, {
      method: "POST",
      headers: { Origin: "https://scheduler.example", "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "カレー",
        comment: "",
        values,
        pollRevision: 0,
        editKey: secret(),
        idempotencyKey: crypto.randomUUID(),
      }),
    });
  const order = {
    attendance: { s0: "yes" },
    curry: "keema",
    spice: "5",
    toppings: ["egg"],
    party_size: 2,
  };
  it("作成APIで保存した計算定義を共有GET・MCP・送信応答で同じ結果として返し、偽装は422", async () => {
    const poll = await json(
      await create(await signed(), {}, { ...body(), form: CURRY_LUNCH_FORM }),
    );
    expect(poll.form.version).toBe(2);
    const forged = await submit(poll.id, { ...order, total: "1" });
    expect(forged.status).toBe(422);
    const saved = await submit(poll.id, order);
    expect(saved.status).toBe(200);
    const result = {
      total: { status: "ok", value: "1120" },
      per_person: { status: "ok", value: "560" },
    };
    expect((await json(saved)).ownResponse.computed).toEqual(result);
    const shared = await json(await request(`/api/polls/${poll.id}`));
    expect(shared.responses[0].computed).toEqual(result);
    const viaMcp = JSON.parse((await mcp("other", "get_poll", { id: poll.id })).content[0]!.text);
    expect(viaMcp.access).toBe("public");
    expect(viaMcp.responses[0].computed).toEqual(result);
    // The values schema for MCP has no computed keys.
    expect(Object.keys(viaMcp.valuesSchema.properties)).not.toContain("total");
    const mcpForged = await mcp("other", "submit_response", {
      id: poll.id,
      name: "AI",
      comment: "",
      values: { ...order, per_person: "1" },
      pollRevision: 0,
      editKey: secret(),
      idempotencyKey: crypto.randomUUID(),
    });
    expect(mcpForged.isError).toBe(true);
    expect(mcpForged.content[0]!.text).toMatch(/^422: .*per_person/);
  });
  it.each([
    [{ op: "pow", args: [{ literal: 1 }, { literal: 2 }] }, "op は"],
    [{ op: "divide", args: [{ literal: 1 }, { literal: 0 }] }, "入力にかかわらず0で割る"],
  ])("不正な計算定義 %j は作成APIとMCPで422", async (expr, message) => {
    const broken = JSON.parse(JSON.stringify(CURRY_LUNCH_FORM));
    broken.computed.total.expr = expr;
    const http = await create(await signed(), {}, { ...body(), form: broken });
    expect(http.status).toBe(422);
    expect((await json(http)).error).toContain(message);
    const viaMcp = await mcp("owner", "create_poll", { ...body(), form: broken });
    expect(viaMcp.isError).toBe(true);
    expect(viaMcp.content[0]!.text).toMatch(/^422: /);
    expect(viaMcp.content[0]!.text).toContain(message);
  });
});
