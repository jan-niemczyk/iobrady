// Wydajność (7): N uczestników oddaje głos jednocześnie w jednym głosowaniu jawnym i tajnym.
// Czas API: od wysłania POST /cast do odpowiedzi 200 (zapis potwierdzony w transakcji).
// Czas widoczny: próbka przeglądarek - od kliknięcia przycisku do pokazania potwierdzenia.
const { chromium, request } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
if (![process.env.BASE_URL ?? "http://localhost", process.env.DATABASE_URL ?? ""].every((u) => /\/\/([^@/]*@)?(localhost|127\.0\.0\.1)[:/]/.test(u))) { console.error("Tylko lokalna instancja i baza testowa (localhost)."); process.exit(2); }
const B = process.env.BASE_URL ?? "http://localhost:3001"; const p = new PrismaClient();
const sizes = (process.argv[2] ?? "50,100,300").split(",").map(Number);
const RUN = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (f) => s[Math.min(s.length - 1, Math.ceil(f * s.length) - 1)]; return { n: s.length, med: q(0.5), p95: q(0.95), max: s[s.length - 1] }; };
async function loginApi(email, pw) {
  const ctx = await request.newContext({ baseURL: B });
  const csrf = (await (await ctx.get("/api/auth/csrf")).json()).csrfToken;
  const r = await ctx.post("/api/auth/callback/credentials", { form: { csrfToken: csrf, email, password: pw, redirect: "false", callbackUrl: B + "/" }, maxRedirects: 0, failOnStatusCode: false });
  const s = await ctx.get("/api/auth/session"); const j = await s.json();
  if (!j?.user) throw new Error(`login ${email}: ${r.status()}`);
  return ctx;
}
(async () => {
  const hash = await bcrypt.hash("radny12345", 4);
  const max = Math.max(...sizes);
  await p.user.create({ data: { email: `ld-op-${RUN}@t.local`, passwordHash: await bcrypt.hash("operator12345", 4), firstName: "Op", lastName: "Load", role: "OPERATOR" } });
  await p.user.createMany({ data: Array.from({ length: max }, (_, i) => ({ email: `ld-${i}-${RUN}@t.local`, passwordHash: hash, firstName: `U${i}`, lastName: `Load${i}`, role: "PARTICIPANT" })) });
  const users = await p.user.findMany({ where: { email: { startsWith: "ld-", contains: RUN }, role: "PARTICIPANT" }, orderBy: { email: "asc" } });
  const op = await loginApi(`ld-op-${RUN}@t.local`, "operator12345");
  const t0 = Date.now(); const ctxs = [];
  for (let i = 0; i < max; i += 20) ctxs.push(...await Promise.all(users.slice(i, i + 20).map((u) => loginApi(u.email, "radny12345"))));
  console.log(`zalogowano ${ctxs.length} w ${Date.now() - t0} ms`);
  const report = [];
  for (const n of sizes) {
    const MID = `ld${n}${RUN}`.slice(0, 18);
    await p.meeting.create({ data: { id: MID, number: `L/${n}`, name: `Obciążenie ${n}`, scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS" } });
    for (const u of users.slice(0, n)) await p.meetingParticipant.create({ data: { meetingId: MID, userId: u.id, hasVotingRight: true, attendance: { create: { status: "PRESENT", source: "OPERATOR" } } } });
    // Panele uczestników: strumień zdarzeń i pobranie stanu po zdarzeniu (jedno naraz, jak w przeglądarce).
    const ac = new AbortController(); const sse = { events: 0, refetch: 0, refetchMs: [] };
    if (process.env.SSE) {
      await Promise.all(ctxs.slice(0, n).map(async (c) => {
        const cookie = (await c.storageState()).cookies.map((k) => `${k.name}=${k.value}`).join("; ");
        const r = await fetch(`${B}/api/meetings/${MID}/stream`, { headers: { cookie }, signal: ac.signal });
        let busy = false, again = false;
        const pull = async () => {
          if (busy) { again = true; return; } busy = true;
          try { const t = performance.now(); const x = await fetch(`${B}/api/me/session?m=${MID}`, { headers: { cookie }, signal: ac.signal }); await x.text(); sse.refetch++; sse.refetchMs.push(performance.now() - t); } catch {}
          busy = false; if (again) { again = false; pull(); }
        };
        (async () => { try { const dec = new TextDecoder(); for await (const ch of r.body) { const t = dec.decode(ch); const k = (t.match(/^data:/gm) || []).length; if (k) { sse.events += k; pull(); } } } catch {} })();
      }));
      await sleep(500); sse.events = 0; sse.refetch = 0; sse.refetchMs = [];
    }
    for (const vis of ["OPEN", "SECRET"]) {
      const v = (await (await op.post(`/api/meetings/${MID}/votes`, { data: { title: `Obciążenie ${n} ${vis}`, type: "STANDARD", visibility: vis, majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" } })).json()).voteId;
      await op.post(`/api/votes/${v}/open`);
      // Karta wyświetlona u wszystkich (pobranie stanu po otwarciu), dopiero potem głosy.
      if (process.env.SSE) { await sleep(300); for (let k = 0, last = -1; k < 100 && (sse.refetch < n || sse.refetch !== last); k++) { last = sse.refetch; await sleep(400); } console.log(`   karta u ${sse.refetch}/${n} paneli po otwarciu`); sse.events = 0; sse.refetch = 0; sse.refetchMs = []; }
      // SSE: N otwartych strumieni w tle podczas głosowania (jak panele uczestników).
      let retries = 0; const times = []; const errs = []; const ch = ["YES", "NO", "ABSTAIN"];
      if (process.env.SEQ) { const seq = []; for (const [i, c] of ctxs.slice(0, n).entries()) { const t = performance.now(); await c.post(`/api/votes/${v}/cast`, { data: { choice: ch[i % 3] } }); seq.push(performance.now() - t); } const q = stat(seq); console.log(`sekwencyjnie N=${n} ${vis}: mediana ${q.med.toFixed(1)} ms, p95 ${q.p95.toFixed(1)} ms`); await op.post(`/api/votes/${v}/close`); continue; }
      const start = Date.now();
      const spread = Number(process.env.SPREAD ?? 0);
      await Promise.all(ctxs.slice(0, n).map(async (c, i) => {
        if (spread) await sleep(Math.random() * spread);
        const t = performance.now();
        const r = await c.post(`/api/votes/${v}/cast`, { data: { choice: ch[i % 3], requestId: `${RUN}-${n}-${vis}-${i}` }, failOnStatusCode: false }).catch(async (e) => { retries++; return c.post(`/api/votes/${v}/cast`, { data: { choice: ch[i % 3], requestId: `${RUN}-${n}-${vis}-${i}` }, failOnStatusCode: false }).catch((e2) => ({ status: () => String(e2.message).split("\n")[0].slice(0, 40) })); });
        const d = performance.now() - t;
        if (r.status() === 200) times.push(d); else errs.push(r.status());
      }));
      const wall = Date.now() - start;
      await op.post(`/api/votes/${v}/close`);
      const vr = await p.vote.findUnique({ where: { id: v } });
      const counted = (vr.resultYes ?? 0) + (vr.resultNo ?? 0) + (vr.resultAbstain ?? 0);
      const s = stat(times);
      report.push({ n, vis, ...s, errors: errs.length, errCodes: [...new Set(errs)].join(" "), wall, counted });
      if (process.env.SSE) { await sleep(1500); const q = sse.refetchMs.length ? stat(sse.refetchMs) : { med: 0, p95: 0 }; console.log(`   strumienie N=${n} ${vis}: zdarzeń ${sse.events} (${(sse.events / n).toFixed(1)} na panel), pobrań stanu ${sse.refetch}, pobranie: mediana ${q.med.toFixed(0)} ms, p95 ${q.p95.toFixed(0)} ms`); sse.events = 0; sse.refetch = 0; sse.refetchMs = []; }
      console.log(`N=${n} ${vis}: mediana ${s.med.toFixed(0)} ms, p95 ${s.p95.toFixed(0)} ms, max ${s.max.toFixed(0)} ms, błędy ${errs.length}${errs.length ? " [" + [...new Set(errs)].join(", ") + "]" : ""}, ponowienia ${retries}, czas całości ${wall} ms, policzone ${counted}/${n}`);
    }
    ac.abort();
  }
  // Czas widoczny dla użytkownika: 10 przeglądarek klika jednocześnie, gdy w tle głosuje 290 osób przez API.
  const br = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const n = Math.min(300, max); const MID = `ldui${RUN}`.slice(0, 18);
  await p.meeting.create({ data: { id: MID, number: "L/UI", name: "Obciążenie UI", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS" } });
  for (const u of users.slice(0, n)) await p.meetingParticipant.create({ data: { meetingId: MID, userId: u.id, hasVotingRight: true, attendance: { create: { status: "PRESENT", source: "OPERATOR" } } } });
  const pages = [];
  for (const u of users.slice(0, 10)) {
    const ctx = await br.newContext({ baseURL: B }); const pg = await ctx.newPage();
    await pg.goto("/login"); await pg.fill("#email", u.email); await pg.fill("#password", "radny12345"); await pg.click("button[type=submit]");
    await pg.waitForURL((x) => !x.pathname.startsWith("/login")); pages.push(pg);
  }
  const v = (await (await op.post(`/api/meetings/${MID}/votes`, { data: { title: "Obciążenie UI", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" } })).json()).voteId;
  await op.post(`/api/votes/${v}/open`);
  await Promise.all(pages.map((pg) => pg.getByRole("button", { name: /^ZA$/i }).first().waitFor({ timeout: 20000 })));
  const ui = [];
  const bg = Promise.all(ctxs.slice(10, n).map((c) => c.post(`/api/votes/${v}/cast`, { data: { choice: "NO" }, failOnStatusCode: false })));
  await Promise.all(pages.map(async (pg) => {
    const t = performance.now();
    await pg.getByRole("button", { name: /^ZA$/i }).first().click();
    const confirm = pg.getByRole("button", { name: /potwierdź|zatwierdź/i });
    if (await confirm.first().isVisible().catch(() => false)) await confirm.first().click();
    await pg.getByText(/głos (został )?(oddany|zapisany)|twój głos/i).first().waitFor({ timeout: 20000 });
    ui.push(performance.now() - t);
  }));
  await bg;
  const s = stat(ui);
  console.log(`UI (10 przeglądarek + ${n - 10} przez API naraz): mediana ${s.med.toFixed(0)} ms, p95 ${s.p95.toFixed(0)} ms, max ${s.max.toFixed(0)} ms`);
  await op.post(`/api/votes/${v}/close`);
  console.log(`policzone UI: ${await p.ballot.count({ where: { voteId: v } })}/${n}`);
  await br.close();
  console.log(JSON.stringify(report));
  await p.meeting.deleteMany({ where: { id: { contains: RUN.slice(0, 6) } } }).catch(() => {});
  await p.user.deleteMany({ where: { email: { contains: RUN } } });
  await p.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
