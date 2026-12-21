import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import { AppDatabase } from "../server/db.js";
import { resetLoginLimits } from "../server/auth.js";
import { trimHistory } from "../server/hub.js";
import { seedMemories } from "../server/seed.js";

// ---- خادم مزود وهمي حقيقي عبر HTTP (يحاكي واجهات OpenAI وAnthropic)
let fake: http.Server;
let base = "";
const calls: Array<{ path: string; auth: string | undefined; xkey: string | undefined; body: any }> = [];

beforeAll(async () => {
  fake = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const auth = req.headers.authorization as string | undefined;
      const xkey = req.headers["x-api-key"] as string | undefined;
      calls.push({ path: req.url ?? "", auth, xkey, body });
      const token = (auth ?? "").replace("Bearer ", "") || xkey || "";
      const send = (status: number, payload: unknown) => { res.writeHead(status, { "Content-Type": "application/json", ...(token.startsWith("rate") ? { "x-ratelimit-remaining-tokens": "0", "x-ratelimit-limit-tokens": "6000" } : {}) }); res.end(JSON.stringify(payload)); };
      if (token.startsWith("limited")) return send(429, { error: { message: "rate" } });
      if (token.startsWith("bad")) return send(401, { error: { message: `invalid key ${token}` } });
      if ((req.url ?? "").endsWith("/models")) return send(200, { data: [{ id: "embed-x" }, { id: "llama-3.3-70b-versatile" }, { id: "gemini-2.0-flash" }] });
      if ((req.url ?? "").endsWith("/messages")) return send(200, { content: [{ type: "text", text: `anthropic-ok:${body.system?.slice(0, 20)}` }], usage: { input_tokens: 3, output_tokens: 2 } });
      if ((req.url ?? "").endsWith("/images/generations")) return send(200, req.url!.includes("/siliconflow/") ? { images: [{ url: "https://img.example/sf.png" }] } : { data: [{ url: "https://img.example/ok.png" }] });
      if ((req.url ?? "").endsWith("/chat/completions")) {
        const system = body.messages.find((m: any) => m.role === "system")?.content ?? "";
        if (String(system).includes("استخراج بيانات جدولية")) return send(200, { choices: [{ message: { content: body.messages.some((m: any) => JSON.stringify(m.content).includes("BROKEN")) ? "عذرًا لا أستطيع" : "```json\n{\"headers\":[\"الباركود\",\"السعر\"],\"rows\":[[\"0622103123456\",12.5],[\"6221031999999\",\"3\"],[\"x\"]]}\n```" } }], usage: { prompt_tokens: 9, completion_tokens: 9 } });
        return send(200, { choices: [{ message: { content: `ok:${req.url!.split("/")[1]}:${body.model}|${system}` } }], usage: { prompt_tokens: 5, completion_tokens: 4 } });
      }
      send(404, {});
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
afterAll(() => { fake.close(); });

const H = { "X-Requested-With": "jilani" };
const PROVIDER_ENV = ["GROQ", "GEMINI", "OPENAI", "ANTHROPIC", "MISTRAL", "SILICONFLOW", "XAI", "DEEPINFRA"];

async function setup() {
  process.env.OWNER_PASSWORD = "correct horse";
  process.env.APP_SECRET = "x".repeat(40);
  for (const id of PROVIDER_ENV) { delete process.env[`${id}_API_KEY`]; delete process.env[`${id}_BASE_URL`]; }
  const { app, database } = createApp({ database: new AppDatabase(":memory:") });
  const agent = request.agent(app);
  const login = await agent.post("/api/auth/login").set(H).send({ password: "correct horse" });
  expect(login.status).toBe(200);
  return { app, database, agent };
}

function useProvider(id: string, key: string, path: string) {
  process.env[`${id}_API_KEY`] = key;
  process.env[`${id}_BASE_URL`] = `${base}/${path}`;
}

beforeEach(() => { calls.length = 0; resetLoginLimits(); });

describe("المصادقة والحماية", () => {
  it("يرفض أي مسار محمي بلا دخول ويرفض كلمة مرور خاطئة", async () => {
    process.env.OWNER_PASSWORD = "correct horse";
    const { app } = createApp({ database: new AppDatabase(":memory:") });
    expect((await request(app).get("/api/conversations")).status).toBe(401);
    expect((await request(app).get("/api/providers")).status).toBe(401);
    expect((await request(app).post("/api/auth/login").set(H).send({ password: "nope" })).status).toBe(401);
  });

  it("يحجب الطلبات المغيِّرة بلا هيدر CSRF ويقفل بعد محاولات كثيرة", async () => {
    process.env.OWNER_PASSWORD = "correct horse";
    const { app } = createApp({ database: new AppDatabase(":memory:") });
    expect((await request(app).post("/api/auth/login").send({ password: "correct horse" })).status).toBe(403);
    let last = 0;
    for (let i = 0; i < 8; i += 1) last = (await request(app).post("/api/auth/login").set(H).send({ password: "wrong" })).status;
    expect(last).toBe(429);
    expect((await request(app).post("/api/auth/login").set(H).send({ password: "correct horse" })).status).toBe(429);
  });

  it("لا يسمح بالدخول إن لم تُضبط كلمة مرور المالك", async () => {
    const saved = process.env.OWNER_PASSWORD; delete process.env.OWNER_PASSWORD; delete process.env.OWNER_PASSWORD_HASH;
    const { app } = createApp({ database: new AppDatabase(":memory:") });
    expect((await request(app).post("/api/auth/login").set(H).send({ password: "" })).status).toBe(503);
    process.env.OWNER_PASSWORD = saved;
  });
});

describe("التوجيه والمزودون", () => {
  it("يرسل عبر مزود مجاني ويحقن الذاكرة الموحدة في رسالة النظام", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    await agent.post("/api/memories").set(H).send({ kind: "preference", content: "يفضل الردود بجداول Excel" });
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const reply = await agent.post(`/api/conversations/${conv.id}/messages`).set(H).send({ content: "مرحبا" });
    expect(reply.status).toBe(200);
    expect(reply.body.provider).toBe("groq");
    expect(reply.body.assistantMessage.content).toContain("يفضل الردود بجداول Excel");
    expect(reply.body.assistantMessage.content).toContain("llama-3.3-70b-versatile"); // اختير من القائمة الحية، واستُبعد embed
    expect(calls.some((c) => c.auth === "Bearer good-groq")).toBe(true);
  });

  it("ينتقل تلقائيًا إلى مزود آخر عند 429 ويوثّق المحاولات", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "limited-groq", "groq");
    useProvider("GEMINI", "good-gemini", "gemini");
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const reply = await agent.post(`/api/conversations/${conv.id}/messages`).set(H).send({ content: "سؤال" });
    expect(reply.status).toBe(200);
    expect(reply.body.provider).toBe("gemini");
    expect(reply.body.attempts[0]).toMatchObject({ provider: "groq", ok: false });
    expect(reply.body.attempts[1]).toMatchObject({ provider: "gemini", ok: true });
  });

  it("يفشل بوضوح عند فشل كل المزودين ولا يحفظ رسالة معلّقة", async () => {
    const { agent, database } = await setup();
    useProvider("GROQ", "bad-key-groq-123456", "groq");
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const reply = await agent.post(`/api/conversations/${conv.id}/messages`).set(H).send({ content: "سؤال" });
    expect(reply.status).toBe(502);
    expect(reply.body.error.code).toBe("ALL_PROVIDERS_FAILED");
    expect(JSON.stringify(reply.body)).not.toContain("bad-key-groq-123456"); // لا يتسرب المفتاح
    expect(database.getMessages(conv.id)).toHaveLength(0);
  });

  it("يمنع المزود المدفوع افتراضيًا ويسمح به بعد التفعيل وبحد يومي", async () => {
    const { agent } = await setup();
    useProvider("OPENAI", "good-openai", "openai");
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const send = (body: object) => agent.post(`/api/conversations/${conv.id}/messages`).set(H).send(body);
    expect((await send({ content: "أ" })).status).toBe(412);                       // تلقائي: لا مزود جاهز
    const manual = await send({ content: "أ", providerId: "openai" });
    expect(manual.status).toBe(412);
    expect(manual.body.error.code).toBe("PAID_BLOCKED");
    expect(calls.length).toBe(0);                                                  // لم يخرج أي طلب
    await agent.put("/api/settings").set(H).send({ allowPaid: true, paidDailyLimit: 1 });
    expect((await send({ content: "أ", providerId: "openai" })).status).toBe(200);
    const second = await send({ content: "ب", providerId: "openai" });
    expect(second.status).toBe(412);
    expect(second.body.error.code).toBe("PAID_LIMIT");
  });

  it("يفضّل المجاني على المدفوع حتى بعد تفعيل المدفوع", async () => {
    const { agent } = await setup();
    useProvider("OPENAI", "good-openai", "openai");
    useProvider("MISTRAL", "good-mistral", "mistral");
    await agent.put("/api/settings").set(H).send({ allowPaid: true });
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const reply = await agent.post(`/api/conversations/${conv.id}/messages`).set(H).send({ content: "سؤال" });
    expect(reply.body.provider).toBe("mistral");
  });

  it("يتحدث مع Anthropic عبر واجهته الأصلية (x-api-key و system منفصل)", async () => {
    const { agent } = await setup();
    useProvider("ANTHROPIC", "good-claude", "anthropic");
    await agent.put("/api/settings").set(H).send({ allowPaid: true });
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const reply = await agent.post(`/api/conversations/${conv.id}/messages`).set(H).send({ content: "سؤال", providerId: "anthropic" });
    expect(reply.status).toBe(200);
    expect(reply.body.assistantMessage.content).toContain("anthropic-ok:");
    const call = calls.find((c) => c.path.endsWith("/messages"))!;
    expect(call.xkey).toBe("good-claude");
    expect(call.body.messages.every((m: any) => m.role !== "system")).toBe(true);
  });

  it("يحفظ المفتاح مشفّرًا ولا يعيده أبدًا", async () => {
    const { agent, database } = await setup();
    const put = await agent.put("/api/providers/groq").set(H).send({ apiKey: "gsk_secret_value_1234", baseUrl: `${base}/groq` });
    expect(put.status).toBe(200);
    expect(put.body.provider.configured).toBe(true);
    expect(put.body.provider.keyHint).toBe("…1234");
    expect(JSON.stringify((await agent.get("/api/providers")).body)).not.toContain("gsk_secret_value");
    expect(database.getProviderRow("groq")!.apiKeyEnc).not.toContain("gsk_secret_value");
    const test = await agent.post("/api/providers/groq/test").set(H).send({});
    expect(test.body.ok).toBe(true);
    expect(calls.some((c) => c.auth === "Bearer gsk_secret_value_1234")).toBe(true);
  });
});

describe("الذاكرة", () => {
  it("أمر /تذكر يحفظ محليًا دون استدعاء أي نموذج", async () => {
    const { agent, database } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    const conv = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const reply = await agent.post(`/api/conversations/${conv.id}/messages`).set(H).send({ content: "/تذكر عملتي الأساسية الدينار الكويتي" });
    expect(reply.body.provider).toBe("memory");
    expect(calls.filter((c) => c.path.endsWith("/chat/completions"))).toHaveLength(0);
    expect(database.listMemories()[0].content).toBe("عملتي الأساسية الدينار الكويتي");
  });

  it("ذاكرة المشروع لا تظهر خارج مشروعها، وتصدير/استيراد يعملان", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    await agent.post("/api/memories").set(H).send({ kind: "project", content: "مشروع المهرجان: خصم 20%", project: "festival" });
    const plain = (await agent.post("/api/conversations").set(H).send({})).body.conversation;
    const r1 = await agent.post(`/api/conversations/${plain.id}/messages`).set(H).send({ content: "مرحبا" });
    expect(r1.body.assistantMessage.content).not.toContain("مشروع المهرجان");
    const proj = (await agent.post("/api/conversations").set(H).send({ project: "festival" })).body.conversation;
    const r2 = await agent.post(`/api/conversations/${proj.id}/messages`).set(H).send({ content: "مرحبا" });
    expect(r2.body.assistantMessage.content).toContain("مشروع المهرجان");
    const exported = (await agent.get("/api/memories/export")).body;
    const fresh = await setup();
    expect((await fresh.agent.post("/api/memories/import").set(H).send(exported)).body.imported).toBe(1);
  });

  it("يقصّ التاريخ الطويل ويحتفظ بملخص مقتطف", () => {
    const history = Array.from({ length: 40 }, (_, i) => ({ id: i, conversationId: 1, role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `رسالة رقم ${i} ` + "س".repeat(900), provider: null, model: null, status: "success" as const, errorCode: null, createdAt: "" }));
    const { kept, summary } = trimHistory(history, 10_000);
    expect(kept.length).toBeLessThan(history.length);
    expect(kept.at(-1)!.id).toBe(39);
    expect(summary).toContain("رسالة رقم");
  });
});

describe("بذرة الذاكرة للاستضافة المجانية", () => {
  it("تحمّل JSON وأسطرًا نصية دون تكرار عند كل إقلاع", () => {
    const db = new AppDatabase(":memory:");
    expect(seedMemories(db, JSON.stringify(["أعمل في المبيعات", { kind: "preference", content: "ردود مختصرة", project: "" }]))).toBe(2);
    expect(seedMemories(db, JSON.stringify(["أعمل في المبيعات"]))).toBe(1);
    expect(db.listMemories()).toHaveLength(2);
    const lines = new AppDatabase(":memory:");
    expect(seedMemories(lines, "- أول\n- ثاني\n\n")).toBe(2);
    expect(seedMemories(lines, "")).toBe(0);
  });
});

describe("عدّاد التوكن والأولوية", () => {
  const ask = async (agent: request.Agent, cid: number, text = "سؤال") => (await agent.post(`/api/conversations/${cid}/messages`).set(H).send({ content: text })).body;

  it("يحترم أولويتك: المزود الأقل رقمًا أولًا", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    useProvider("GEMINI", "good-gemini", "gemini");
    await agent.put("/api/providers/groq").set(H).send({ priority: 80 });
    await agent.put("/api/providers/gemini").set(H).send({ priority: 5 });
    const cid = (await agent.post("/api/conversations").set(H).send({})).body.conversation.id;
    for (let i = 0; i < 3; i += 1) expect((await ask(agent, cid)).provider).toBe("gemini");
  });

  it("يعدّ التوكن ويعرضه، وعند بلوغ الحد اليومي ينتقل للمزود التالي تلقائيًا", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    useProvider("GEMINI", "good-gemini", "gemini");
    await agent.put("/api/providers/groq").set(H).send({ priority: 80 });
    await agent.put("/api/providers/gemini").set(H).send({ priority: 5, dailyTokenLimit: 20 });
    const cid = (await agent.post("/api/conversations").set(H).send({})).body.conversation.id;
    const first = await ask(agent, cid);
    expect(first.provider).toBe("gemini");
    expect(first.tokens).toMatchObject({ input: 5, output: 4, estimated: false });
    expect(first.quota).toMatchObject({ usedToday: 9, limit: 20, remaining: 11, status: "ok" });
    expect((await ask(agent, cid)).quota.usedToday).toBe(18);
    const third = await ask(agent, cid);                      // 18 من 20 = "قارب" لكنه لم ينتهِ
    expect(third.provider).toBe("gemini");
    expect(third.quota.status).toBe("exhausted");            // 27 >= 20
    const fourth = await ask(agent, cid);
    expect(fourth.provider).toBe("groq");                    // تحوّل تلقائي والمحادثة نفسها
    expect(fourth.assistantMessage.content).toContain("llama-3.3-70b-versatile");
    const list = (await agent.get("/api/providers")).body.providers.find((p: any) => p.id === "gemini");
    expect(list.quota).toMatchObject({ limit: 20, status: "exhausted" });
  });

  it("يحترم حد الطلبات اليومي ويعرض مصدر الحدود وموعد التجدد", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    useProvider("GEMINI", "good-gemini", "gemini");
    await agent.put("/api/providers/gemini").set(H).send({ priority: 1, dailyRequestLimit: 2 });
    await agent.put("/api/providers/groq").set(H).send({ priority: 9 });
    const cid = (await agent.post("/api/conversations").set(H).send({})).body.conversation.id;
    expect((await ask(agent, cid)).provider).toBe("gemini");
    const second = await ask(agent, cid);
    expect(second.provider).toBe("gemini");
    expect(second.quota).toMatchObject({ requestsToday: 2, requestLimit: 2, status: "exhausted" });
    expect((await ask(agent, cid)).provider).toBe("groq");
    const gem = (await agent.get("/api/providers")).body.providers.find((p: any) => p.id === "gemini");
    expect(gem.limitsUrl).toContain("aistudio.google.com");
    expect(gem.resetNote).toContain("المحيط الهادئ");
    const or = (await agent.get("/api/providers")).body.providers.find((p: any) => p.id === "openrouter");
    expect(or.dailyRequestLimit).toBe(50);
  });

  it("يقرأ الحصة التي يبلّغها المزود ويوقف مزودًا بلغ صفرها مؤقتًا", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "rate-groq", "groq");
    useProvider("GEMINI", "good-gemini", "gemini");
    await agent.put("/api/providers/groq").set(H).send({ priority: 1 });
    const cid = (await agent.post("/api/conversations").set(H).send({})).body.conversation.id;
    const first = await ask(agent, cid);
    expect(first.provider).toBe("groq");
    expect(first.quota.reported).toMatchObject({ remainingTokens: 0, limitTokens: 6000 });
    expect((await ask(agent, cid)).provider).toBe("gemini");
  });

  it("يستخرج جدولًا من نص عبر النموذج المناسب ويحافظ على الأصفار ويكمّل الصفوف الناقصة", async () => {
    const { agent } = await setup();
    useProvider("GROQ", "good-groq", "groq");
    const ok = await agent.post("/api/extract-table").set(H).send({ text: "0622103123456 12.5\n6221031999999 3", hint: "الباركود والسعر", images: [] });
    expect(ok.status).toBe(200);
    expect(ok.body.table.headers).toEqual(["الباركود", "السعر"]);
    expect(ok.body.table.rows[0]).toEqual(["0622103123456", 12.5]);   // الصفر الأول محفوظ
    expect(ok.body.table.rows[1]).toEqual(["6221031999999", "3"]);
    expect(ok.body.table.rows[2]).toEqual(["x", null]);               // صف ناقص يُكمَّل بفراغ لا بتخمين
    const bad = await agent.post("/api/extract-table").set(H).send({ text: "BROKEN", images: [] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("PARSE_FAILED");
    expect((await agent.post("/api/extract-table").set(H).send({})).status).toBe(400);
  });

  it("يولّد صورة من أكثر من مزود (OpenAI-compatible وSiliconFlow بصيغته)", async () => {
    const { agent } = await setup();
    useProvider("XAI", "good-xai", "xai");
    await agent.put("/api/providers/xai").set(H).send({ billing: "free" });
    useProvider("SILICONFLOW", "good-sf", "siliconflow");
    const cid = (await agent.post("/api/conversations").set(H).send({})).body.conversation.id;
    const one = await agent.post(`/api/conversations/${cid}/images`).set(H).send({ prompt: "قطة", providerId: "siliconflow" });
    expect(one.status).toBe(200);
    expect(one.body.assistantMessage.content).toContain("https://img.example/sf.png");
    const two = await agent.post(`/api/conversations/${cid}/images`).set(H).send({ prompt: "قطة", providerId: "xai" });
    expect(two.body.assistantMessage.content).toContain("https://img.example/ok.png");
    const imgCalls = calls.filter((c) => c.path.endsWith("/images/generations"));
    expect(imgCalls.at(-1)!.body.model).toBe("grok-2-image");           // نموذج الصور لا نموذج المحادثة
    expect(imgCalls.at(-1)!.body.size).toBeUndefined();
    expect(imgCalls.at(-2)!.body.image_size).toBe("1024x1024");
  });

  it("سجل المزودين: معرفات فريدة وكلها تظهر في الواجهة", async () => {
    const { agent } = await setup();
    const list = (await agent.get("/api/providers")).body.providers;
    expect(list.length).toBeGreaterThanOrEqual(50);
    expect(new Set(list.map((p: any) => p.id)).size).toBe(list.length);
    expect(list.filter((p: any) => p.images).length).toBeGreaterThanOrEqual(8);
  });
});
