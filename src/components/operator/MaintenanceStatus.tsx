import { prisma } from "@/lib/db";

// Rozdz. 21: stan kopii zapasowych i próby odtworzenia (wpisy ze skryptów serwera).
const fmt = (d: Date) => d.toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

async function lastOf(kind: string) {
  const [ok, fail] = await Promise.all([
    prisma.maintenanceRun.findFirst({ where: { kind, ok: true }, orderBy: { createdAt: "desc" } }),
    prisma.maintenanceRun.findFirst({ where: { kind, ok: false }, orderBy: { createdAt: "desc" } }),
  ]);
  return { ok, fail: fail && (!ok || fail.createdAt > ok.createdAt) ? fail : null };
}

export async function MaintenanceStatus() {
  const [backup, drill] = await Promise.all([lastOf("BACKUP"), lastOf("RESTORE_DRILL")]);
  const now = Date.now();
  const backupOld = !backup.ok || now - backup.ok.createdAt.getTime() > 26 * 3600_000;
  const drillOld = !drill.ok || now - drill.ok.createdAt.getTime() > 35 * 86400_000;
  const row = (label: string, r: Awaited<ReturnType<typeof lastOf>>, old: boolean, oldText: string) => (
    <tr>
      <th scope="row" className="fw-semibold">{label}</th>
      <td>{r.ok ? fmt(r.ok.createdAt) : "brak"}</td>
      <td>
        {r.fail && <div className="text-danger">Błąd {fmt(r.fail.createdAt)}: {r.fail.detail ?? "bez opisu"}</div>}
        {!r.fail && old && <div className="text-danger">{oldText}</div>}
        {!r.fail && !old && <span className="text-success">w porządku</span>}
      </td>
    </tr>
  );
  return (
    <section className="card" data-testid="maintenance-status">
      <div className="card-header"><h2 className="card-title-text">Kopie zapasowe</h2></div>
      <div className="card-body">
        <table className="table table-sm mb-0">
          <thead><tr><th scope="col">Czynność</th><th scope="col">Ostatnie powodzenie</th><th scope="col">Stan</th></tr></thead>
          <tbody>
            {row("Kopia zapasowa", backup, backupOld, "Brak udanej kopii w ciągu ostatniej doby.")}
            {row("Próba odtworzenia", drill, drillOld, "Brak udanej próby odtworzenia w ciągu ostatniego miesiąca.")}
          </tbody>
        </table>
      </div>
    </section>
  );
}
