import { prisma } from "@/lib/db";
import { ParticipantsManagerClient } from "@/components/operator/ParticipantsManagerClient";

export const dynamic = "force-dynamic";

export default async function ParticipantsPage() {
  const [users, groups] = await Promise.all([
    prisma.user.findMany({ where: { role: { not: "RESPONDER" } }, include: { group: true }, orderBy: [{ role: "asc" }, { lastName: "asc" }] }),
    prisma.group.findMany({
      include: { _count: { select: { users: true } } },
      orderBy: { name: "asc" },
    }),
  ]);

  return (
    <ParticipantsManagerClient
      initialUsers={users.map((u) => ({
        id: u.id, email: u.email, contactEmail: u.contactEmail,
        firstName: u.firstName, lastName: u.lastName,
        functionTitle: u.functionTitle,
        femaleForms: u.femaleForms,
        role: u.role, active: u.active,
        groupId: u.groupId,
        groupShort: u.group?.shortName ?? null,
        groupColor: u.group?.color ?? null,
        totpEnabled: !!u.totpEnabledAt,
        totpRequired: u.totpRequired,
      }))}
      initialGroups={groups.map((g) => ({
        id: g.id, name: g.name, shortName: g.shortName,
        color: g.color, userCount: g._count.users,
      }))}
    />
  );
}
