const { chromium } = require("playwright");
if (![process.env.BASE_URL ?? "http://localhost", process.env.DATABASE_URL ?? ""].every((u) => /\/\/([^@/]*@)?(localhost|127\.0\.0\.1)[:/]/.test(u))) { console.error("Tylko lokalna instancja i baza testowa (localhost)."); process.exit(2); }
const B = process.env.BASE_URL ?? "http://localhost:3002";
const out = []; const ok = (n, c, i = "") => { out.push(c); console.log(`${c ? "OK  " : "FAIL"} ${n} ${i}`); };
(async () => {
  const br = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const ctx = await br.newContext({ baseURL: B }); const pg = await ctx.newPage();
  await pg.goto("/login"); await pg.fill("#email", "op-old@test.local"); await pg.fill("#password", "operator12345"); await pg.click("button[type=submit]");
  await pg.waitForURL((u) => !u.pathname.startsWith("/login"));
  const req = async (m, u, d) => { const r = await ctx.request.fetch(u, { method: m, data: d, failOnStatusCode: false }); const b = await r.body(); let j = null; try { j = JSON.parse(b.toString()); } catch {} return { s: r.status(), j, t: b.toString(), b, ct: r.headers()["content-type"] || "" }; };
  const st = await req("GET", "/api/meetings/oldmeeting1/state");
  ok("stan posiedzenia po migracji", st.s === 200, st.s);
  const nums = st.j.votes.map((v) => v.number).filter(Boolean).sort((a, b) => a - b).join(",");
  ok("numeracja głosowań zachowana", nums === "1,2,3,4,5,6", nums);
  const ser = (st.j.voteSeries ?? st.j.series ?? []);
  ok("seria zakończona jako blok", ser.some((s) => s.title === "Seria poprawek" && s.state === "FINISHED"), JSON.stringify(ser.map((s) => [s.title, s.kind, s.state])));
  ok("wybory w turach zachowane", ser.some((s) => s.kind === "ELECTION"));
  for (const [u, t] of [["/api/meetings/oldmeeting1/votes-report?format=pdf", "pdf"], ["/api/meetings/oldmeeting1/votes-report?format=docx", "word"], ["/api/meetings/oldmeeting1/protocol/export?format=pdf", "pdf"], ["/api/meetings/oldmeeting1/protocol/export?format=docx", "word"], ["/api/meetings/oldmeeting1/attendance-report/export?format=pdf", "pdf"]]) {
    const r = await req("GET", u); ok(`dokument ${u.split("/").slice(-1)[0]}`, r.s === 200 && r.ct.includes(t) && r.b.length > 500, `${r.s} ${r.b.length}`);
  }
  const pub = await br.newContext({ baseURL: B });
  const ph = await pub.request.get("/public/oldmeeting1"); const html = await ph.text();
  ok("publiczny link dawnego posiedzenia", ph.status() === 200 && html.includes("Przyjęcie porządku obrad"), ph.status());
  ok("publicznie bez oceny wyniku", !/przyj[eę]to|odrzucono/i.test(html.replace("Przyjęcie porządku obrad", "")));
  ok("posiedzenie niepubliczne niedostępne", (await pub.request.get("/public/oldmeeting2")).status() === 404);
  { const { PrismaClient } = require("@prisma/client"); const p0 = new PrismaClient();
    const tk = (await p0.meeting.findUnique({ where: { id: "oldmeeting1" } })).displayToken; await p0.$disconnect();
    const anon = await br.newContext({ baseURL: B });
    ok("ekran sali z tokenem nadanym przy migracji", !!tk && (await anon.request.get(`/api/display/oldmeeting1?t=${tk}`)).status() === 200);
    ok("ekran sali bez tokenu zamknięty", (await anon.request.get("/api/display/oldmeeting1")).status() !== 200); }
  const hist = await req("GET", "/api/meetings/oldmeeting1/attendance-log");
  ok("historia dostępna", hist.s === 200, hist.s);
  // Posiedzenie przygotowane: blok z trzech pozycji, prowadzenie i numeracja nowych głosowań.
  const st2 = await req("GET", "/api/meetings/oldmeeting2/state");
  const blk = (st2.j.voteSeries ?? st2.j.series).find((s) => s.title === "Poprawki do budżetu");
  ok("dawna seria przygotowana = blok przygotowany", blk && blk.state === "PREPARED" && blk.kind === "SERIES");
  ok("otwarcie posiedzenia 2", (await req("POST", "/api/meetings/oldmeeting2/open")).s === 200);
  const s2 = await req("POST", `/api/vote-series/${blk.id}/state`, { action: "start" });
  ok("rozpoczęcie bloku", s2.s === 200, s2.s);
  const v = st2.j.votes.find((x) => x.title === "Poprawka budżetowa 1");
  const o = await req("POST", `/api/votes/${v.id}/open`); ok("otwarcie pozycji (większość bezwzględna z pełnego składu)", o.s === 200, o.t.slice(0, 120));
  const c = await req("POST", `/api/votes/${v.id}/close`); ok("zamknięcie", c.s === 200);
  const st3 = await req("GET", "/api/meetings/oldmeeting2/state");
  const nv = st3.j.votes.find((x) => x.id === v.id);
  ok("numer nadany przy otwarciu", nv.number === 1, nv.number);
  ok("brak samoczynnego otwarcia następnej", st3.j.votes.filter((x) => x.status === "OPEN").length === 0);
  // Dostęp: radny bez dostępu do panelu operatora i danych innych.
  const rc = await br.newContext({ baseURL: B }); const rp = await rc.newPage();
  await rp.goto("/login"); await rp.fill("#email", "r2-old@test.local"); await rp.fill("#password", "radny12345"); await rp.click("button[type=submit]"); await rp.waitForURL((u) => !u.pathname.startsWith("/login"));
  ok("radny bez stanu operatora", [401, 403].includes((await rc.request.get("/api/meetings/oldmeeting1/state")).status()));
  ok("radny bez raportu operatora", [401, 403].includes((await rc.request.get("/api/meetings/oldmeeting1/votes-report?format=pdf")).status()));
  // Brak samoczynnych wysyłek i publikacji.
  const { PrismaClient } = require("@prisma/client"); const p = new PrismaClient();
  ok("brak wysyłek e-mail", (await p.emailLog.count()) === 0);
  ok("brak publikacji posiedzenia 2", (await p.meeting.findUnique({ where: { id: "oldmeeting2" } })).publicEnabled === false);
  ok("brak powiadomień", (await p.notification.count()) === 0);
  await p.$disconnect();
  console.log(`WYNIK: ${out.filter(Boolean).length}/${out.length}`);
  await br.close();
})().catch((e) => { console.error(e); process.exit(1); });
