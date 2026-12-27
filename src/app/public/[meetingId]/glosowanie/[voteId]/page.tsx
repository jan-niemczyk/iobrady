import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { loadPublicMeeting, loadPublicVote } from "@/lib/publicMeeting";
import { TYPE_LABEL, itemNumberLabel, voteWhen } from "@/components/public/publicFormat";
import { PublicAutoRefresh } from "@/components/public/PublicAutoRefresh";
import { PublicPdfButton } from "@/components/public/PublicPdfButton";
import { IconArrowLeft, IconArrowRight } from "@/components/ui/Icon";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ meetingId: string; voteId: string }> }): Promise<Metadata> {
  const { meetingId, voteId } = await params;
  const v = await loadPublicVote(meetingId, voteId);
  return { title: v ? `Głosowanie nr ${v.number ?? ""} - ${v.item?.title ?? v.title}` : "Głosowanie" };
}

export default async function PublicVotePage({ params, searchParams }: {
  params: Promise<{ meetingId: string; voteId: string }>;
  searchParams: Promise<{ z?: string; q?: string }>;
}) {
  const { meetingId, voteId } = await params;
  const { z, q } = await searchParams;
  const [meeting, vote] = await Promise.all([loadPublicMeeting(meetingId), loadPublicVote(meetingId, voteId)]);
  if (!meeting || !vote) notFound();

  // Powrót do widoku, z którego przyszedł użytkownik (zakładka i fraza wyszukiwania), i do tego głosowania.
  const fromList = z === "glosowania";
  const qs = (extra: Record<string, string>) => {
    const p = new URLSearchParams(extra);
    if (fromList && typeof q === "string" && q.trim()) p.set("q", q.trim().slice(0, 200));
    const t = p.toString();
    return t ? `?${t}` : "";
  };
  const back = `/public/${meeting.id}${qs(fromList ? { widok: "glosowania" } : {})}${fromList ? "" : `#g-${vote.id}`}`;
  const sibling = (id: string) => `/public/${meeting.id}/glosowanie/${id}${qs(fromList ? { z: "glosowania" } : {})}`;
  const closed = vote.status === "CLOSED";
  const itemLabel = itemNumberLabel(vote.item);

  return (
    <>
      <PublicAutoRefresh active={meeting.active && !closed} seconds={15} />
      <header className="pub-header">
        <div className="container-lg py-3" style={{ maxWidth: 1080 }}>
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <Link href={back} className="btn btn-sm btn-outline-secondary"><IconArrowLeft size={14} /> {fromList ? "Wróć do listy głosowań" : "Wróć do porządku obrad"}</Link>
            <nav aria-label="Sąsiednie głosowania" className="d-flex gap-2">
              {vote.prev && <Link href={sibling(vote.prev.id)} className="btn btn-sm btn-outline-secondary"><IconArrowLeft size={14} /> Głosowanie nr {vote.prev.number ?? "-"}</Link>}
              {vote.next && <Link href={sibling(vote.next.id)} className="btn btn-sm btn-outline-secondary">Głosowanie nr {vote.next.number ?? "-"} <IconArrowRight size={14} /></Link>}
            </nav>
          </div>
          <div className="small text-body-secondary mt-3" style={{ overflowWrap: "anywhere" }}>
            {meeting.organization ? `${meeting.organization} - ` : ""}{meeting.name}{meeting.number ? `, posiedzenie nr ${meeting.number}` : ""}
          </div>
          <div className="pub-vote-kicker mt-1">
            Głosowanie nr {vote.number ?? "-"}{vote.time ? ` - ${voteWhen(vote.time)}` : ""}
          </div>
          <h1 className="pub-vote-title" style={{ overflowWrap: "anywhere" }}>
            {vote.item
              ? <>{itemLabel && <span className="text-nowrap">{itemLabel} </span>}{vote.item.title}</>
              : (vote.contextLabel ?? "Głosowanie poza porządkiem obrad")}
          </h1>
          {vote.scopeLabel && <p className="fw-semibold mb-1">Głosuje: {vote.scopeLabel}</p>}
          <p className="pub-vote-subject mb-1" style={{ overflowWrap: "anywhere" }}>
            {vote.title}
          </p>
          {vote.description && <p className="mb-1" style={{ overflowWrap: "anywhere" }}>{vote.description}</p>}
          <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
            <span className="badge text-bg-light border fw-normal">{vote.secret ? "Głosowanie tajne" : "Głosowanie jawne"}{vote.booth ? " (kabina)" : ""}</span>
            <span className="badge text-bg-light border fw-normal">{TYPE_LABEL[vote.type]}</span>
            {vote.decision && <span className={`badge fs-6 ${vote.decision.positive ? "text-bg-success" : "text-bg-danger"}`}>{vote.decision.label}</span>}
            {!vote.item && !vote.contextLabel && <span className="small text-body-secondary">Bez przypisania do punktu porządku obrad</span>}
          </div>
        </div>
      </header>

      <main className="container-lg py-4 d-flex flex-column gap-3" style={{ maxWidth: 1080 }}>
        {!closed ? (
          <section className="card">
            <div className="card-body">
              <h2 className="h5">{vote.status === "OPEN" ? "Głosowanie trwa" : vote.status === "CANCELLED" ? "Głosowanie anulowane" : vote.status === "INTERRUPTED" ? "Głosowanie przerwane" : "Głosowanie bezprzedmiotowe"}</h2>
              <p className="mb-0 text-body-secondary">
                {vote.status === "OPEN" ? "Wyniki pojawią się po zakończeniu głosowania. Strona odświeża się sama." : "Dla tego głosowania nie opublikowano wyników."}
              </p>
            </div>
          </section>
        ) : (
          <div>
            <PublicPdfButton meetingId={meeting.id} voteId={vote.id} fileName={`glosowanie-${vote.number ?? vote.id}`} label="Pobierz raport PDF" />
          </div>
        )}
      </main>
    </>
  );
}

