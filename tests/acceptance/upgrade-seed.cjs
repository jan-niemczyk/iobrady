// Dane w strukturze sprzed etapów 1-8 (schemat z commitu 2b0d599), klient starej wersji.
const { PrismaClient } = require(process.env.OLD_CLIENT);
const bcrypt = require("bcryptjs");
if (![process.env.BASE_URL ?? "http://localhost", process.env.DATABASE_URL ?? ""].every((u) => /\/\/([^@/]*@)?(localhost|127\.0\.0\.1)[:/]/.test(u))) { console.error("Tylko lokalna instancja i baza testowa (localhost)."); process.exit(2); }
const p = new PrismaClient();
(async () => {
  await p.settings.create({ data: { id: "singleton", setupComplete: true, organizationName: "Rada Gminy Dawnej", inquiriesEnabled: true, roomPlanEnabled: true, groupsEnabled: true, resolutionsEnabled: false } });
  const club = await p.group.create({ data: { name: "Klub Dawny", shortName: "KD" } });
  await p.user.create({ data: { email: "op-old@test.local", passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Olga", lastName: "Dawna", role: "OPERATOR" } });
  const us = [];
  for (let i = 1; i <= 6; i++) us.push(await p.user.create({ data: { email: `r${i}-old@test.local`, passwordHash: await bcrypt.hash("radny12345", 4), firstName: `Radny${i}`, lastName: `Dawny${i}`, role: "PARTICIPANT", groupId: i <= 3 ? club.id : null } }));
  const t0 = new Date(Date.now() - 86400_000 * 30);
  const m1 = await p.meeting.create({ data: { id: "oldmeeting1", number: "I/2026", name: "I sesja Rady Gminy", scheduledAt: t0, openedAt: t0, closedAt: new Date(t0.getTime() + 7200_000), status: "CLOSED", publicEnabled: true } });
  const parts = [];
  for (const [i, u] of us.entries()) parts.push(await p.meetingParticipant.create({ data: { meetingId: m1.id, userId: u.id, hasVotingRight: true, isChairperson: i === 0, attendance: { create: { status: i < 5 ? "PRESENT" : "ABSENT", source: "OPERATOR" } } } }));
  const items = [];
  for (let i = 1; i <= 3; i++) items.push(await p.agendaItem.create({ data: { meetingId: m1.id, order: i, number: String(i), title: `Punkt dawny ${i}`, status: "COMPLETED", startedAt: new Date(t0.getTime() + i * 600_000), completedAt: new Date(t0.getTime() + i * 600_000 + 500_000) } }));
  const series = await p.voteSeries.create({ data: { meetingId: m1.id, title: "Seria poprawek", kind: "SERIES" } });
  const elec = await p.voteSeries.create({ data: { meetingId: m1.id, title: "Wybór sekretarza", kind: "ELECTION", seats: 1, advanceRule: "DROP_LAST" } });
  let n = 0;
  const closed = async (title, extra, choices) => {
    n++;
    const at = new Date(t0.getTime() + n * 900_000);
    const v = await p.vote.create({ data: { meetingId: m1.id, number: n, title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", status: "CLOSED", openedAt: at, closedAt: new Date(at.getTime() + 60_000), resultEligibleCount: 6, resultPresentCount: 5, resultCastCount: choices.length, resultYes: choices.filter((c) => c === "YES").length, resultNo: choices.filter((c) => c === "NO").length, resultAbstain: choices.filter((c) => c === "ABSTAIN").length, resultPassed: true, ...extra } });
    if ((extra.visibility ?? "OPEN") === "OPEN") for (const [i, c] of choices.entries()) await p.ballot.create({ data: { voteId: v.id, userId: us[i].id, choice: c } });
    return v;
  };
  await closed("Przyjęcie porządku obrad", { agendaItemId: items[0].id }, ["YES", "YES", "YES", "NO", "ABSTAIN"]);
  await closed("Poprawka 1", { agendaItemId: items[1].id, seriesId: series.id, seriesPos: 1 }, ["YES", "YES", "NO", "NO", "NO"]);
  await closed("Poprawka 2", { agendaItemId: items[1].id, seriesId: series.id, seriesPos: 2 }, ["YES", "YES", "YES", "YES", "YES"]);
  await closed("Uchwała tajna", { agendaItemId: items[2].id, visibility: "SECRET" }, ["YES", "YES", "YES", "NO", "NO"]);
  // Wybory w dwóch turach.
  for (const r of [1, 2]) {
    n++;
    const at = new Date(t0.getTime() + n * 900_000);
    await p.vote.create({ data: { meetingId: m1.id, number: n, title: `Wybór sekretarza - tura ${r}`, type: "LIST", visibility: "SECRET", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", status: "CLOSED", agendaItemId: items[2].id, seriesId: elec.id, seriesPos: r, openedAt: at, closedAt: new Date(at.getTime() + 60_000), resultCastCount: 5, resultEligibleCount: 6, resultPresentCount: 5, minSelections: 1, maxSelections: 1,
      options: { create: (r === 1 ? ["Kandydat A", "Kandydat B", "Kandydat C"] : ["Kandydat A", "Kandydat B"]).map((l, i) => ({ order: i + 1, label: l, positionNumber: String(i + 1), resultCount: r === 1 ? [2, 2, 1][i] : [3, 2][i] })) } } });
  }
  for (const a of ["MEETING_OPENED", "VOTE_OPENED", "VOTE_CLOSED", "MEETING_CLOSED"]) await p.auditLog.create({ data: { action: a, meetingId: m1.id, description: `Dawny wpis ${a}` } });
  // Posiedzenie przygotowane z serią przygotowanych głosowań.
  const m2 = await p.meeting.create({ data: { id: "oldmeeting2", number: "II/2026", name: "II sesja Rady Gminy", scheduledAt: new Date(Date.now() + 86400_000), status: "PREPARED" } });
  for (const u of us) await p.meetingParticipant.create({ data: { meetingId: m2.id, userId: u.id, hasVotingRight: true } });
  const it2 = await p.agendaItem.create({ data: { meetingId: m2.id, order: 1, number: "1", title: "Budżet" } });
  const s2 = await p.voteSeries.create({ data: { meetingId: m2.id, title: "Poprawki do budżetu", kind: "SERIES" } });
  for (let i = 1; i <= 3; i++) await p.vote.create({ data: { meetingId: m2.id, title: `Poprawka budżetowa ${i}`, type: "STANDARD", visibility: "OPEN", majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY", status: "READY", agendaItemId: it2.id, seriesId: s2.id, seriesPos: i } });
  console.log("seeded");
  await p.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
