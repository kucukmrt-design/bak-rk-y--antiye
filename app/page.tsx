import { sql } from "@vercel/postgres";
import { revalidatePath, unstable_noStore as noStore } from "next/cache";

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

export const dynamic = "force-dynamic";
export const revalidate = 0;

const GEMINI_MODEL = "gemini-3.5-flash-lite";

const EKIP_REHBERI: Record<string, string> = {
  "905350294217": "Murat Küçük",
  "905334645025": "Tarık Aydın",
  "905321745240": "Mustafa Atlı",
};

function formatSenderDisplay(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .split(",")
    .map((part) => {
      const trimmed = part.trim();
      const digits = trimmed.replace(/\D/g, "");
      if (digits.length >= 10) {
        const last10 = digits.slice(-10);
        const found = Object.keys(EKIP_REHBERI).find((k) => k.endsWith(last10));
        if (found) return EKIP_REHBERI[found];
      }
      return trimmed;
    })
    .filter((v, i, arr) => v && arr.indexOf(v) === i)
    .join(", ");
}

interface PhotoEntry { url: string; saat: string; gonderen?: string; aciklama: string; }
interface WaybillEntry { saat: string; gonderen?: string; tedarikci: string; malzeme: string; miktar: string; irsaliye_no: string; foto_url: string; }

interface SantiyeRow {
  id: number;
  gun_anahtari: string | null;
  gonderen: string | null;
  tarih: string;
  hava_durumu: string;
  resmi_tutanak: string;
  fotograf_url: string | null;
  fotograflar_json: PhotoEntry[] | null;
  irsaliyeler_json: WaybillEntry[] | null;
}

async function runGeminiWaybillOCR(photoUrl: string) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("Vercel'de GEMINI_API_KEY tanımlı değil!");
  }

  const imgRes = await fetch(photoUrl, { cache: "no-store" });
  if (!imgRes.ok) {
    throw new Error(`Görsel indirilemedi (HTTP ${imgRes.status})`);
  }
  const buffer = Buffer.from(await imgRes.arrayBuffer());
  const base64 = buffer.toString("base64");
  const mimeType = imgRes.headers.get("content-type") || "image/jpeg";

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: `Bu Türk e-İrsaliye / sevk irsaliyesi / hazır beton fişi görselindeki tüm yazıları dikkatle oku.
Özellikle şunları bul:
1. tedarikci: Üstteki/sağdaki satıcı firma adı (örn: Çolakoğlu Metalurji A.Ş., Akçansa vb.)
2. malzeme: Mal/Hizmet Cinsi sütunundaki ürünler ve çapları (örn: Ø14-Ø16 Nervürlü İnşaat Demiri)
3. miktar: Toplam miktar ve birimi (örn: 24.860 KG veya 12 m³)
4. irsaliye_no: İrsaliye No (örn: COL2026000... veya belge numarası)

Sadece geçerli JSON döndür:
{"tedarikci": "...", "malzeme": "...", "miktar": "...", "irsaliye_no": "..."}`,
            },
            { inline_data: { mime_type: mimeType, data: base64 } },
          ],
        },
      ],
    }),
  });

  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
  }

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const rawText = parts
    .filter((p: { thought?: boolean; text?: string }) => !p.thought && typeof p.text === "string")
    .map((p: { text: string }) => p.text)
    .join("\n");

  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error(`JSON bulunamadı: ${rawText.slice(0, 80)}`);
  }
  return JSON.parse(jsonMatch[0]);
}

async function deleteRecordAction(formData: FormData) {
  "use server";
  const id = Number(formData.get("id"));
  if (!id || Number.isNaN(id)) return;
  await sql`DELETE FROM santiye_defteri WHERE id = ${id};`;
  revalidatePath("/");
}

async function convertPhotoToWaybillAction(formData: FormData) {
  "use server";
  const rowId = Number(formData.get("rowId"));
  const photoUrl = String(formData.get("photoUrl") || "");
  const saat = String(formData.get("saat") || "");
  const gonderen = String(formData.get("gonderen") || "");
  if (!rowId || !photoUrl) return;

  let tedarikci = "Belirtilmemiş";
  let malzeme = "Malzeme Teslimatı";
  let miktar = "-";
  let irsaliye_no = "-";

  try {
    const parsed = await runGeminiWaybillOCR(photoUrl);
    tedarikci = parsed.tedarikci || tedarikci;
    malzeme = parsed.malzeme || malzeme;
    miktar = parsed.miktar || miktar;
    irsaliye_no = parsed.irsaliye_no || irsaliye_no;
  } catch (err: unknown) {
    malzeme = `⚠️ ${err instanceof Error ? err.message : "OCR Hatası"}`;
  }

  const current = (await sql`SELECT fotograflar_json, irsaliyeler_json FROM santiye_defteri WHERE id = ${rowId} LIMIT 1;`).rows[0];
  if (!current) return;

  const existingPhotos: PhotoEntry[] = Array.isArray(current.fotograflar_json) ? current.fotograflar_json : [];
  const existingWaybills: WaybillEntry[] = Array.isArray(current.irsaliyeler_json) ? current.irsaliyeler_json : [];

  const updatedPhotos = existingPhotos.filter((p) => p.url !== photoUrl);
  const updatedWaybills: WaybillEntry[] = [
    ...existingWaybills,
    { saat, gonderen, tedarikci, malzeme, miktar, irsaliye_no, foto_url: photoUrl },
  ];

  await sql`
    UPDATE santiye_defteri
    SET
      fotograflar_json = ${JSON.stringify(updatedPhotos)}::jsonb,
      irsaliyeler_json = ${JSON.stringify(updatedWaybills)}::jsonb
    WHERE id = ${rowId};
  `;
  revalidatePath("/");
}

async function reScanWaybillAction(formData: FormData) {
  "use server";
  const rowId = Number(formData.get("rowId"));
  const index = Number(formData.get("index"));
  if (!rowId || Number.isNaN(index)) return;

  const current = (await sql`SELECT irsaliyeler_json FROM santiye_defteri WHERE id = ${rowId} LIMIT 1;`).rows[0];
  if (!current) return;

  const list: WaybillEntry[] = Array.isArray(current.irsaliyeler_json) ? [...current.irsaliyeler_json] : [];
  const item = list[index];
  if (!item?.foto_url) return;

  try {
    const parsed = await runGeminiWaybillOCR(item.foto_url);
    list[index] = {
      ...item,
      tedarikci: parsed.tedarikci || item.tedarikci,
      malzeme: parsed.malzeme || item.malzeme,
      miktar: parsed.miktar || item.miktar,
      irsaliye_no: parsed.irsaliye_no || item.irsaliye_no,
    };
  } catch (err: unknown) {
    list[index] = {
      ...item,
      malzeme: `⚠️ ${err instanceof Error ? err.message : "OCR Hatası"}`,
    };
  }

  await sql`UPDATE santiye_defteri SET irsaliyeler_json = ${JSON.stringify(list)}::jsonb WHERE id = ${rowId};`;
  revalidatePath("/");
}

function cleanText(raw: string): string {
  return (raw || "")
    .replace(/\*/g, "")
    .replace(/^(📋|📍|📅|🌤️).*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export default async function Home() {
  noStore();
  let rows: SantiyeRow[] = [];
  let dbError: string | null = null;

  try {
    await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS gun_anahtari TEXT;`;
    await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS notlar_json JSONB DEFAULT '[]'::jsonb;`;
    await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS fotograflar_json JSONB DEFAULT '[]'::jsonb;`;
    await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS irsaliyeler_json JSONB DEFAULT '[]'::jsonb;`;

    const res = await sql`
      SELECT id, gun_anahtari, gonderen, tarih, hava_durumu, resmi_tutanak, fotograf_url, fotograflar_json, irsaliyeler_json
      FROM santiye_defteri
      ORDER BY id DESC
      LIMIT 60;
    `;
    rows = res.rows as SantiyeRow[];
  } catch (err: unknown) {
    dbError = err instanceof Error ? err.message : "Veritabanı bağlantı hatası";
  }

  const totalPhotos = rows.reduce((acc, r) => acc + (r.fotograflar_json?.length ?? (r.fotograf_url ? 1 : 0)), 0);
  const totalWaybills = rows.reduce((acc, r) => acc + (r.irsaliyeler_json?.length || 0), 0);

  return (
    <div style={{ background: "#f1f5f9", minHeight: "100vh", fontFamily: "system-ui, -apple-system, sans-serif", color: "#0f172a" }}>
      <header style={{ background: "#0f172a", color: "#fff", borderBottom: "4px solid #d97706" }}>
        <div style={{ maxWidth: "1040px", margin: "0 auto", padding: "24px 20px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "16px" }}>
          <div>
            <span style={{ display: "inline-block", background: "#d97706", color: "#0f172a", fontWeight: 700, fontSize: "11px", letterSpacing: "0.08em", padding: "3px 10px", borderRadius: "4px", marginBottom: "8px" }}>
              AYDIN&amp;MİRKON&amp;PERA • TEKNİK ŞANTİYE YÖNETİMİ
            </span>
            <h1 style={{ fontSize: "24px", fontWeight: 700, margin: "0 0 4px 0" }}>
              Bakırköy Kentsel Dönüşüm — Günlük Şantiye Defteri
            </h1>
            <p style={{ margin: 0, fontSize: "13.5px", color: "#94a3b8" }}>
              Proje Künyesi: <strong style={{ color: "#e2e8f0" }}>Bakırköy / Kartaltepe — 936 Ada, 536 Parsel</strong>
            </p>
          </div>

          <div style={{ display: "flex", gap: "10px" }}>
            <div style={{ background: "#1e293b", border: "1px solid #334155", borderRadius: "8px", padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: "18px", fontWeight: 700 }}>{rows.length}</div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>Tutanak</div>
            </div>
            <div style={{ background: "#1e293b", border: "1px solid #334155", borderRadius: "8px", padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#38bdf8" }}>{totalPhotos}</div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>Saha Foto</div>
            </div>
            <div style={{ background: "#1e293b", border: "1px solid #334155", borderRadius: "8px", padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#fbbf24" }}>{totalWaybills}</div>
              <div style={{ fontSize: "11px", color: "#94a3b8" }}>İrsaliye</div>
            </div>
          </div>
        </div>
      </header>

      <main style={{ maxWidth: "1040px", margin: "0 auto", padding: "28px 20px 60px" }}>
        {dbError && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", borderRadius: "8px", padding: "14px 18px", marginBottom: "20px", fontSize: "13px" }}>
            <strong>Veritabanı Hatası:</strong> {dbError}
          </div>
        )}

        {rows.length === 0 ? (
          <div style={{ background: "#fff", border: "1px dashed #94a3b8", borderRadius: "10px", padding: "48px 24px", textAlign: "center", color: "#475569" }}>
            Henüz kayıt bulunmuyor. WhatsApp şantiye hattından not, fotoğraf veya irsaliye gönderdiğinizde günlük tutanak burada oluşur.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "26px" }}>
            {rows.map((row, index) => {
              const tutanakNo = rows.length - index;
              const displayDate = row.gun_anahtari || new Date(row.tarih).toLocaleDateString("tr-TR", { timeZone: "Europe/Istanbul" });
              const displaySenders = formatSenderDisplay(row.gonderen);
              const photos: PhotoEntry[] = Array.isArray(row.fotograflar_json)
                ? row.fotograflar_json
                : row.fotograf_url
                ? [{ url: row.fotograf_url, saat: new Date(row.tarih).toLocaleTimeString("tr-TR", { timeZone: "Europe/Istanbul", hour: "2-digit", minute: "2-digit" }), gonderen: displaySenders || undefined, aciklama: "Saha kaydı" }]
                : [];
              const waybills: WaybillEntry[] = row.irsaliyeler_json || [];

              return (
                <article key={row.id} style={{ background: "#fff", border: "1px solid #cbd5e1", borderRadius: "10px", overflow: "hidden", boxShadow: "0 2px 6px rgba(15,23,42,0.05)" }}>
                  <div style={{ background: "#f8fafc", borderBottom: "1px solid #e2e8f0", padding: "14px 20px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
                      <span style={{ background: "#0f172a", color: "#fff", fontSize: "12px", fontWeight: 700, padding: "4px 10px", borderRadius: "6px" }}>
                        TUTANAK #{String(tutanakNo).padStart(2, "0")}
                      </span>
                      <strong style={{ fontSize: "16px" }}>{displayDate}</strong>
                      <span style={{ fontSize: "12.5px", color: "#64748b" }}>• 936 Ada / 536 Parsel</span>
                      {displaySenders && (
                        <span style={{ background: "#f1f5f9", border: "1px solid #cbd5e1", color: "#334155", fontSize: "12px", fontWeight: 600, padding: "3px 9px", borderRadius: "5px" }}>
                          👤 {displaySenders}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ background: "#eff6ff", border: "1px solid #bfdbfe", color: "#1e40af", fontSize: "12.5px", fontWeight: 500, padding: "4px 12px", borderRadius: "6px" }}>
                        🌤️ {row.hava_durumu}
                      </span>
                      <form action={deleteRecordAction} style={{ margin: 0 }}>
                        <input type="hidden" name="id" value={row.id} />
                        <button
                          type="submit"
                          style={{
                            background: "#fef2f2",
                            border: "1px solid #fecaca",
                            color: "#b91c1c",
                            fontSize: "12px",
                            fontWeight: 600,
                            padding: "5px 11px",
                            borderRadius: "6px",
                            cursor: "pointer",
                          }}
                        >
                          Sil
                        </button>
                      </form>
                    </div>
                  </div>

                  <div style={{ padding: "20px 24px" }}>
                    <div style={{ whiteSpace: "pre-wrap", fontSize: "14.5px", lineHeight: 1.65, color: "#1e293b", background: "#f8fafc", borderLeft: "3px solid #0f172a", padding: "14px 16px", borderRadius: "0 6px 6px 0" }}>
                      {cleanText(row.resmi_tutanak)}
                    </div>

                    {photos.length > 0 && (
                      <div style={{ marginTop: "20px" }}>
                        <div style={{ fontSize: "11.5px", fontWeight: 700, textTransform: "uppercase", color: "#64748b", marginBottom: "10px" }}>
                          Saha İmalat Fotoğrafları ({photos.length} Adet)
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "12px" }}>
                          {photos.map((p, i) => {
                            const photoSender = formatSenderDisplay(p.gonderen);
                            return (
                              <div key={i} style={{ border: "1px solid #e2e8f0", borderRadius: "8px", overflow: "hidden", background: "#f8fafc", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                                <a href={p.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none", color: "inherit" }}>
                                  <img src={p.url} alt={p.aciklama} style={{ width: "100%", height: "180px", objectFit: "cover", display: "block" }} />
                                  <div style={{ padding: "8px 10px", fontSize: "12px", color: "#334155" }}>
                                    <div style={{ fontWeight: 600, color: "#0f172a" }}>
                                      Saat {p.saat}{photoSender ? ` • ${photoSender}` : ""}
                                    </div>
                                    <div style={{ color: "#475569", marginTop: "2px" }}>{p.aciklama}</div>
                                  </div>
                                </a>
                                <form action={convertPhotoToWaybillAction} style={{ padding: "0 10px 8px 10px", margin: 0 }}>
                                  <input type="hidden" name="rowId" value={row.id} />
                                  <input type="hidden" name="photoUrl" value={p.url} />
                                  <input type="hidden" name="saat" value={p.saat} />
                                  <input type="hidden" name="gonderen" value={photoSender} />
                                  <button
                                    type="submit"
                                    style={{
                                      width: "100%",
                                      background: "#fffbeb",
                                      border: "1px solid #fcd34d",
                                      color: "#92400e",
                                      fontSize: "11px",
                                      fontWeight: 600,
                                      padding: "4px 8px",
                                      borderRadius: "5px",
                                      cursor: "pointer",
                                    }}
                                  >
                                    📦 İrsaliye Olarak Tabloya İşle
                                  </button>
                                </form>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {waybills.length > 0 && (
                      <div style={{ marginTop: "20px" }}>
                        <div style={{ fontSize: "11.5px", fontWeight: 700, textTransform: "uppercase", color: "#b45309", marginBottom: "8px" }}>
                          Gelen Malzeme &amp; Sevk İrsaliyeleri ({waybills.length} Belge)
                        </div>
                        <div style={{ overflowX: "auto", border: "1px solid #e2e8f0", borderRadius: "8px" }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px", textAlign: "left" }}>
                            <thead>
                              <tr style={{ background: "#fffbeb", borderBottom: "1px solid #fde68a", color: "#92400e" }}>
                                <th style={{ padding: "9px 12px" }}>Saat</th>
                                <th style={{ padding: "9px 12px" }}>Bildiren</th>
                                <th style={{ padding: "9px 12px" }}>Firma</th>
                                <th style={{ padding: "9px 12px" }}>Malzeme</th>
                                <th style={{ padding: "9px 12px" }}>Miktar</th>
                                <th style={{ padding: "9px 12px" }}>Belge No</th>
                                <th style={{ padding: "9px 12px", textAlign: "right" }}>İşlem</th>
                              </tr>
                            </thead>
                            <tbody>
                              {waybills.map((w, idx) => (
                                <tr key={idx} style={{ borderBottom: "1px solid #f1f5f9" }}>
                                  <td style={{ padding: "9px 12px", fontWeight: 600 }}>{w.saat}</td>
                                  <td style={{ padding: "9px 12px", fontWeight: 500, color: "#0f172a" }}>{formatSenderDisplay(w.gonderen) || "-"}</td>
                                  <td style={{ padding: "9px 12px" }}>{w.tedarikci}</td>
                                  <td style={{ padding: "9px 12px" }}>{w.malzeme}</td>
                                  <td style={{ padding: "9px 12px", fontWeight: 700, color: "#047857" }}>{w.miktar}</td>
                                  <td style={{ padding: "9px 12px", fontFamily: "monospace" }}>{w.irsaliye_no}</td>
                                  <td style={{ padding: "9px 12px", textAlign: "right", whiteSpace: "nowrap" }}>
                                    <form action={reScanWaybillAction} style={{ display: "inline", marginRight: "6px" }}>
                                      <input type="hidden" name="rowId" value={row.id} />
                                      <input type="hidden" name="index" value={idx} />
                                      <button
                                        type="submit"
                                        style={{
                                          background: "#fffbeb",
                                          border: "1px solid #fcd34d",
                                          color: "#92400e",
                                          padding: "3px 8px",
                                          borderRadius: "5px",
                                          fontSize: "12px",
                                          fontWeight: 600,
                                          cursor: "pointer",
                                        }}
                                      >
                                        🔄 Oku
                                      </button>
                                    </form>
                                    <a href={w.foto_url} target="_blank" rel="noreferrer" style={{ background: "#f1f5f9", border: "1px solid #cbd5e1", color: "#0f172a", padding: "3px 8px", borderRadius: "5px", fontSize: "12px", fontWeight: 600, textDecoration: "none" }}>
                                      Aç ↗
                                    </a>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>

                  <div style={{ background: "#f8fafc", borderTop: "1px solid #e2e8f0", padding: "10px 24px", display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "8px", fontSize: "12px", color: "#64748b" }}>
                    <span>Aydın&amp;Mirkon&amp;Pera • Şantiye Kontrol Defteri</span>
                    <span>{displaySenders ? `Kayıt Girenler: ${displaySenders} • ` : ""}Bakırköy 936 Ada / 536 Parsel</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
