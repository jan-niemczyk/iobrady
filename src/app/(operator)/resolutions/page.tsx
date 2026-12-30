import { isEnabled } from "@/lib/features";
import { prisma } from "@/lib/db";
import { RegistersClient } from "@/components/operator/registers/RegistersClient";

export const dynamic = "force-dynamic";

export default async function ResolutionsPage() {
  const [s, units] = await Promise.all([
    prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true, currentTermLabel: true } }),
    prisma.orgUnit.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } }),
  ]);
  return (
    <RegistersClient
      enabled={await isEnabled("resolutions")}
      mainOrgan={s?.organizationName ?? ""}
      term={s?.currentTermLabel ?? null}
      bodies={units.filter((u) => u.kind === "BODY").map(({ id, name }) => ({ id, name }))}
      committees={units.filter((u) => u.kind !== "BODY").map(({ id, name }) => ({ id, name }))}
    />
  );
}
