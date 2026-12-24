import { sql } from "@vercel/postgres";

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

export const dynamic = "force-dynamic";

export default async function Home() {
  let rows: Array<{
    id: number;
    tarih: string;
    hava_durumu: string;
    resmi_tutanak: string;
    fotograf_url: string | null;
  }> = [];

  try {
    const result = await sql`
      SELECT id, tarih, hava_durumu, resmi_tutanak, fotograf_url
      FROM santiye_defteri
      ORDER BY id DESC
      LIMIT 50;
    `;
    rows = result.rows as typeof rows;
  } catch {
    // İlk kayıt henüz girilmediyse boş liste göster
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: "820px", margin: "0 auto", padding: "32px 16px", background: "#f8fafc", minHeight: "100vh" }}>
      <h1 style={{ fontSize: "24px", borderBottom: "2px solid #0f172a", paddingBottom: "12px", color: "#0f172a" }}>
        Bakırköy Kentsel Dönüşüm — Günlük Şantiye Defteri
      </h1>

      {rows.length === 0 ? (
        <p style={{ color: "#475569", marginTop: "24px" }}>
          Henüz kayıt bulunmuyor. WhatsApp hattından metin veya şantiye fotoğrafı gönderdiğinizde tutanaklar burada otomatik listelenir.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "20px", marginTop: "24px" }}>
          {rows.map((row) => (
            <article key={row.id} style={{ background: "#fff", border: "1px solid #cbd5e1", borderRadius: "8px", padding: "20px", boxShadow: "0 1px 3px rgba(0,0,0,0.06)" }}>
              <div style={{ fontSize: "13px", color: "#64748b", marginBottom: "8px" }}>
                <strong>Kayıt #{row.id}</strong> • {new Date(row.tarih).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" })} • {row.hava_durumu}
              </div>
              <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "15px", lineHeight: 1.55, color: "#1e293b", margin: 0 }}>
                {row.resmi_tutanak}
              </pre>
              {row.fotograf_url && (
                <div style={{ marginTop: "14px" }}>
                  <a href={row.fotograf_url} target="_blank" rel="noreferrer">
                    <img
                      src={row.fotograf_url}
                      alt={`Şantiye Kayıt #${row.id}`}
                      style={{ maxWidth: "100%", maxHeight: "360px", borderRadius: "6px", border: "1px solid #e2e8f0" }}
                    />
                  </a>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
