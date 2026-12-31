// Niezawodność (6): restart serwera w trakcie głosowania i odliczania automatycznego zamknięcia,
// zamknięcie ręczne przed upływem opóźnienia, dwuklik zamknięcia, ponowienie zapisu po restarcie.
const { chromium } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { execSync } = require("child_process");
if (![process.env.BASE_URL ?? "http://localhost", process.env.DATABASE_URL ?? ""].every((u) => /\/\/([^@/]*@)?(localhost|127\.0\.0\.1)[:/]/.test(u))) { console.error("Tylko lokalna instancja i baza testowa (localhost)."); process.exit(2); }
const B = process.env.BASE_URL ?? "http://localhost:3001"; const RUN = Date.now().toString(36); const MID = `rs${RUN}`.slice(0, 16);
const p = new PrismaClient(); const res = [];
const ok = (n, c, i = "") => { res.push(c); console.log(`${c ? "OK  " : "FAIL"} ${n} ${i}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const restart = () => { const t = Date.now(); execSync(process.env.RESTART_CMD); return Date.now() - t; };
(async () => {
  const br = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const prevDelay = (await p.settings.findUnique({ where: { id: "singleton" } })).autoCloseDelaySec;
  await p.settings.update({ where: { id: "singleton" }, data: { autoCloseDelaySec: 6 } });
  await p.user.create({ data: { email: `rs-op-${RUN}@t.local`, passwordHash: await bcrypt.hash("operator12345", 4), firstName: "Op", lastName: "Restart", role: "OPERATOR" } });
  await p.meeting.create({ data: { id: MID, number: `R/${RUN}`, name: "Restart", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", autoCloseVotes: true } });
  const mps = [];
  for (let i = 1; i <= 5; i++) { const u = await p.user.create({ data: { email: `rs-${i}-${RUN}@t.local`, passwordHash: await bcrypt.hash("radny12345", 4), firstName: `R${i}`, lastName: `Restart${i}`, role: "PARTICIPANT" } }); mps.push((await p.meetingParticipant.create({ data: { meetingId: MID, userId: u.id, hasVotingRight: true, attendance: { create: { status: "PRESENT", source: "OPERATOR" } } } })).id); }
  const login = async (email, pw) => { const ctx = await br.newContext({ baseURL: B }); const pg = await ctx.newPage(); await pg.goto("/login"); await pg.fill("#email", email); await pg.fill("#password", pw); await pg.click("button[type=submit]"); await pg.waitForURL((u) => !u.pathname.startsWith("/login")); return async (m, u, d) => { const r = await ctx.request.fetch(u, { method: m, data: d, failOnStatusCode: false }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { s: r.status(), j, t }; }; };
  const op = await login(`rs-op-${RUN}@t.local`, "operator12345");
  const ppl = []; for (let i = 1; i <= 5; i++) ppl.push(await login(`rs-${i}-${RUN}@t.local`, "radny12345"));
  const mk = async (title) => (await op("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" })).j.voteId;
  const closes = async (id) => (await p.auditLog.findMany({ where: { action: "VOTE_CLOSED" } })).filter((a) => a.metadata?.voteId === id || a.description?.includes(id)).length;

  // A: restart przy otwartym głosowaniu; potwierdzone głosy zostają; ponowienie zapisu bez drugiego głosu.
  const a = await mk("Restart A"); ok("otwarcie A", (await op("POST", `/api/votes/${a}/open`)).s === 200);
  for (let i = 0; i < 3; i++) ok(`głos ${i + 1} potwierdzony`, (await ppl[i]("POST", `/api/votes/${a}/cast`, { choice: "YES", requestId: `req-${RUN}-a${i}` })).s === 200);
  const t1 = restart(); console.log(`     restart ${t1} ms`);
  ok("po restarcie: 3 głosy zachowane", (await p.ballot.count({ where: { voteId: a } })) === 3);
  ok("po restarcie: głosowanie nadal otwarte", (await p.vote.findUnique({ where: { id: a } })).status === "OPEN");
  const again = await ppl[0]("POST", `/api/votes/${a}/cast`, { choice: "YES", requestId: `req-${RUN}-a0` });
  ok("ponowienie zapisu po restarcie: bez drugiego głosu", (await p.ballot.count({ where: { voteId: a } })) === 3, again.s);
  // Ostatnie głosy -> odliczanie 6 s zapisane w bazie; restart w trakcie odliczania.
  for (let i = 3; i < 5; i++) await ppl[i]("POST", `/api/votes/${a}/cast`, { choice: "NO" });
  const ac = (await p.vote.findUnique({ where: { id: a } })).autoCloseAt;
  ok("odliczanie zapisane (autoCloseAt)", !!ac);
  restart();
  for (let i = 0; i < 40 && (await p.vote.findUnique({ where: { id: a } })).status === "OPEN"; i++) await sleep(500);
  const av = await p.vote.findUnique({ where: { id: a } });
  ok("po restarcie odliczanie dokończone: zamknięte", av.status === "CLOSED", av.closedAt && ac ? `${Math.round((av.closedAt - ac) / 1000)} s po terminie` : "");
  ok("wynik A: 3 za, 2 przeciw", av.resultYes === 3 && av.resultNo === 2);
  ok("jedno zamknięcie A", (await closes(a)) === 1, await closes(a));

  // B: zamknięcie ręczne przed upływem opóźnienia - bez drugiego zamknięcia po terminie.
  const b = await mk("Restart B"); await op("POST", `/api/votes/${b}/open`);
  for (let i = 0; i < 5; i++) await ppl[i]("POST", `/api/votes/${b}/cast`, { choice: "YES" });
  ok("odliczanie B", !!(await p.vote.findUnique({ where: { id: b } })).autoCloseAt);
  ok("zamknięcie ręczne przed terminem", (await op("POST", `/api/votes/${b}/close`)).s === 200);
  const bc = (await p.vote.findUnique({ where: { id: b } })).closedAt;
  await sleep(8000);
  const bv = await p.vote.findUnique({ where: { id: b } });
  ok("po terminie bez drugiego zamknięcia", (await closes(b)) === 1 && +bv.closedAt === +bc);

  // C: dwuklik i dwóch operatorów zamykających naraz.
  await p.user.create({ data: { email: `rs-op2-${RUN}@t.local`, passwordHash: await bcrypt.hash("operator12345", 4), firstName: "Op2", lastName: "Restart", role: "OPERATOR" } });
  const op2 = await login(`rs-op2-${RUN}@t.local`, "operator12345");
  await p.meeting.update({ where: { id: MID }, data: { autoCloseVotes: false } });
  const c = await mk("Restart C");
  const [o1, o2] = await Promise.all([op("POST", `/api/votes/${c}/open`), op2("POST", `/api/votes/${c}/open`)]);
  ok("równoczesne otwarcie: jedno skuteczne", [o1.s, o2.s].filter((s) => s === 200).length >= 1 && (await p.vote.findUnique({ where: { id: c } })).number != null);
  await ppl[0]("POST", `/api/votes/${c}/cast`, { choice: "YES" });
  const [c1, c2, c3] = await Promise.all([op("POST", `/api/votes/${c}/close`), op("POST", `/api/votes/${c}/close`), op2("POST", `/api/votes/${c}/close`)]);
  ok("dwuklik i drugi operator: jedno zamknięcie", (await closes(c)) === 1, [c1.s, c2.s, c3.s].join(","));
  const late = await ppl[1]("POST", `/api/votes/${c}/cast`, { choice: "NO" });
  ok("spóźniony głos odrzucony", late.s !== 200 && (await p.ballot.count({ where: { voteId: c } })) === 1, late.s);

  await p.settings.update({ where: { id: "singleton" }, data: { autoCloseDelaySec: prevDelay } });
  await p.meeting.deleteMany({ where: { id: MID } }); await p.user.deleteMany({ where: { email: { contains: RUN } } });
  console.log(`WYNIK: ${res.filter(Boolean).length}/${res.length}`);
  await br.close(); await p.$disconnect();
})().catch(async (e) => { console.error(e); process.exit(1); });
