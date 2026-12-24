import { sql } from "@vercel/postgres";

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

export const dynamic = "force-dynamic";

interface NoteEntry {
  saat: string;
  gonderen: string;
  metin: string;
}

interface PhotoEntry {
  url: string;
  saat: string;
  aciklama: string;
}

interface WaybillEntry {
  saat: string;
  tedarikci: string;
  malzeme: string;
  miktar: string;
  irsaliye_no: string;
  foto_url: string;
}

interface SantiyeRow {
  id: number;
  gun_anahtari: string | null;
  tarih: string;
  hava_durumu: string;
  resmi_tutanak: string;
  fotograf_url: string | null;
  notlar_json: NoteEntry[] | null;
  fotograflar_json: PhotoEntry[] | null;
  irsaliyeler_json: WaybillEntry[] | null;
}

function cleanFormattedReport(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\*/g, "")
    .replace(/^📋.*$/gm, "")
    .replace(/^📍.*$/gm, "")
    .replace(/^📅.*$/gm, "")
    .replace(/^🌤️.*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export default async function Home() {
  let rows: SantiyeRow[] = [];

  try {
    const result = await sql`
      SELECT
        id,
        gun_anahtari,
        tarih,
        hava_durumu,
        resmi_tutanak,
        fotograf_url,
        notlar_json,
        fotograflar_json,
        irsaliyeler_json
      FROM santiye_defteri
      ORDER BY id DESC
      LIMIT 60;
    `;
    rows = result.rows as SantiyeRow[];
  } catch {
    // İlk kayıt henüz girilmediyse veya yeni sütunlar henüz oluşmadıysa boş/eski yapıyı koru
    try {
      const fallback = await sql`
        SELECT id, tarih, hava_durumu, resmi_tutanak, fotograf_url
        FROM santiye_defteri
        ORDER BY id DESC
        LIMIT 60;
      `;
      rows = fallback.rows.map((r) => ({
        id: r.id,
        gun_anahtari: null,
        tarih: r.tarih,
        hava_durumu: r.hava_durumu,
        resmi_tutanak: r.resmi_tutanak,
        fotograf_url: r.fotograf_url,
        notlar_json: null,
        fotograflar_json: null,
        irsaliyeler_json: null,
      }));
    } catch {
      rows = [];
    }
  }

  const totalPhotos = rows.reduce((acc, r) => {
    const list = r.fotograflar_json?.length ? r.fotograflar_json.length : r.fotograf_url ? 1 : 0;
    return acc + list;
  }, 0);

  const totalWaybills = rows.reduce((acc, r) => acc + (r.irsaliyeler_json?.length || 0), 0);

  return (
    <div style={{ backgroundColor: "#f1f5f9", minHeight: "100vh", fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif", color: "#0f172a" }}>
      {/* Yazdırma Stilleri */}
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: #fff !important; }
          .print-card { box-shadow: none !important; border: 1px solid #94a3b8 !important; break-inside: avoid; }
        }
      `}</style>

      {/* Kurumsal Üst Başlık (Header) */}
      <header style={{ backgroundColor: "#0f172a", color: "#ffffff", borderBottom: "4px solid #d97706" }}>
        <div style={{ maxWidth: "1040px", margin: "0 auto", padding: "24px 20px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "16px" }}>
          <div>
            <div style={{ display: "inline-block", backgroundColor: "#d97706", color: "#0f172a", fontWeight: 700, fontSize: "11px", letterSpacing: "0.08em", padding: "3px 10px", borderRadius: "4px", textTransform: "uppercase", marginBottom: "8px" }}>
              AYDIN&amp;MİRKON&amp;PERA • TEKNİK ŞANTİYE YÖNETİMİ
            </div>
            <h1 style={{ fontSize: "24px", fontWeight: 700, margin: "0 0 4px 0", letterSpacing: "-0.02em" }}>
              Bakırköy Kentsel Dönüşüm — Günlük Şantiye Defteri
            </h1>
            <p style={{ margin: 0, fontSize: "13.5px", color: "#94a3b8" }}>
              Proje Künyesi: <strong style={{ color: "#e2e8f0" }}>Bakırköy / Kartaltepe — 936 Ada, 536 Parsel</strong> • Resmî Saha &amp; Malzeme Kayıt Sistemi
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div style={{ backgroundColor: "#1e293b", border: "1px solid #334155", borderRadius: "8px", padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#f8fafc" }}>{rows.length}</div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>Günlük Tutanak</div>
            </div>
            <div style={{ backgroundColor: "#1e293b", border: "1px solid #334155", borderRadius: "8px", padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#38bdf8" }}>{totalPhotos}</div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>Saha Görseli</div>
            </div>
            <div style={{ backgroundColor: "#1e293b", border: "1px solid #334155", borderRadius: "8px", padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#fbbf24" }}>{totalWaybills}</div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>İrsaliye / Belge</div>
            </div>
          </div>
        </div>
      </header>

      {/* Ana İçerik Alanı */}
      <main style={{ maxWidth: "1040px", margin: "0 auto", padding: "28px 20px 60px 20px" }}>
        {/* Bilgi Şeridi */}
        <div className="no-print" style={{ backgroundColor: "#ffffff", border: "1px solid #cbd5e1", borderRadius: "8px", padding: "12px 16px", marginBottom: "24px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "12px", fontSize: "13px", color: "#475569" }}>
          <div>
            <strong style={{ color: "#0f172a" }}>Otomatik Birleştirme Aktif:</strong> Aynı gün içinde WhatsApp hattına gönderilen tüm saha notları, fotoğraflar ve irsaliye fişleri tek günlük tutanak altında toplanır.
          </div>
          <span style={{ backgroundColor: "#ecfdf5", color: "#047857", border: "1px solid #a7f3d0", padding: "4px 10px", borderRadius: "999px", fontWeight: 600, fontSize: "12px" }}>
            ● Canlı Senkronizasyon
          </span>
        </div>

        {rows.length === 0 ? (
          <div style={{ backgroundColor: "#ffffff", border: "1px dashed #94a3b8", borderRadius: "10px", padding: "48px 24px", textAlign: "center", color: "#475569" }}>
            <div style={{ fontSize: "16px", fontWeight: 600, color: "#0f172a", marginBottom: "8px" }}>
              Henüz Şantiye Kaydı Oluşturulmadı
            </div>
            <p style={{ margin: 0, fontSize: "14px" }}>
              WhatsApp şantiye hattından saha notu, imalat fotoğrafı veya irsaliye fişi gönderdiğinizde günlük tutanak otomatik olarak burada oluşturulur.
            </p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "28px" }}>
            {rows.map((row) => {
              const displayDate =
                row.gun_anahtari ||
                new Date(row.tarih).toLocaleDateString("tr-TR", {
                  timeZone: "Europe/Istanbul",
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                });

              const photos: PhotoEntry[] =
                row.fotograflar_json && row.fotograflar_json.length > 0
                  ? row.fotograflar_json
                  : row.fotograf_url
                  ? [
                      {
                        url: row.fotograf_url,
                        saat: new Date(row.tarih).toLocaleTimeString("tr-TR", {
                          timeZone: "Europe/Istanbul",
                          hour: "2-digit",
                          minute: "2-digit",
                        }),
                        aciklama: "Saha
