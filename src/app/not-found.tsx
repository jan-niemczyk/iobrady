import Link from "next/link";

export default function NotFound() {
  return (
    <main className="container py-5" style={{ maxWidth: 640 }}>
      <h1 className="h3 mb-4">Nie znaleziono strony</h1>
      <Link href="/" className="btn btn-primary">Strona główna</Link>
    </main>
  );
}
