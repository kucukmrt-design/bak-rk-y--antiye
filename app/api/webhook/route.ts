import { NextRequest, NextResponse } from "next/server";
import { sql } from "@vercel/postgres";
import { put } from "@vercel/blob";

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "bakirkoy_santiye_2026";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN!;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY!;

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

async function ensureSchema() {
  await sql`
    CREATE TABLE IF NOT EXISTS santiye_defteri (
      id SERIAL PRIMARY KEY,
      tarih TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      gonderen TEXT,
      hava_durumu TEXT,
      ham_not TEXT,
      resmi_tutanak TEXT,
      fotograf_url TEXT
    );
  `;

  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS gun_anahtari TEXT UNIQUE;`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS notlar_json JSONB DEFAULT '[]'::jsonb;`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS fotograflar_json JSONB DEFAULT '[]'::jsonb;`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS irsaliyeler_json JSONB DEFAULT '[]'::jsonb;`;
}

async function getBakirkoyWeather(): Promise<string> {
  try {
    const res = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=40.9833&longitude=28.8667&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=Europe%2FIstanbul",
      { cache: "no-store" }
    );
    const data = await res.json();
    const cur = data.current;
    const weatherMap: Record<number, string> = {
      0: "Açık / Güneşli",
      1: "Az Bulutlu",
      2: "Parçalı Bulutlu",
      3: "Kapalı / Çok Bulutlu",
      45: "Sisli",
      51: "Hafif Çiseleyen Yağmur",
      61: "Hafif Yağmurlu",
      63: "Orta Şiddette Yağmurlu",
      65: "Şiddetli Yağmurlu",
      71: "Kar Yağışlı",
      80: "Sağanak Yağışlı",
      95: "Gök Gürültülü Sağanak",
    };
    const desc = weatherMap[cur.weather_code] ?? "Parçalı Bulutlu";
    return `${desc}, ${cur.temperature_2m}°C (Nem: %${cur.relative_humidity_2m}, Rüzgar: ${cur.wind_speed_10m} km/s)`;
  } catch {
    return "Hava durumu verisi alınamadı";
  }
}

async function downloadAndStoreWhatsAppImage(
  mediaId: string
): Promise<{ url: string; base64: string; mimeType: string } | null> {
  try {
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    const meta = await metaRes.json();
    if (!meta.url) return null;

    const imgRes = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    const arrayBuffer = await imgRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const mimeType = meta.mime_type || "image/jpeg";

    const blob = await put(`santiye/${Date.now()}-${mediaId}.jpg`, buffer, {
      access: "public",
      contentType: mimeType,
    });

    return {
      url: blob.url,
      base64: buffer.toString("base64"),
      mimeType,
    };
  } catch (err) {
    console.error("Fotoğraf indirme/yükleme hatası:", err);
    return null;
  }
}

async function analyzeImageClassificationAndOCR(
  rawCaption: string,
  imageData: { base64: string; mimeType: string }
): Promise<{
  isWaybill: boolean;
  tedarikci?: string;
  malzeme?: string;
  miktar?: string;
  irsaliye_no?: string;
}> {
  const prompt = `Sen Aydın&Mirkon&Pera şantiyesinin belge ve saha kontrol asistanısın. Gönderilen görseli ve açıklamayı ("${rawCaption}") incele.
Bu görsel bir sevk irsaliyesi, hazır beton fişi, kantar fişi, demir teslimat belgesi veya fatura mı? Yoksa normal bir şantiye saha/imalat fotoğrafı mı?

Sadece geçerli bir JSON objesi döndür (başka hiçbir metin veya markdown kod bloğu yazma):
{
  "isWaybill": true veya false,
  "tedarikci": "Belgedeki firma adı (okunamıyorsa 'Belirtilmemiş')",
  "malzeme": "Malzeme cinsi ve sınıfı, örn: C30/37 Hazır Beton, Ø14 Nervürlü Demir (okunamıyorsa 'Belirtilmemiş')",
  "miktar": "Miktar ve birimi, örn: 12 m³, 8.450 kg (okunamıyorsa '-')",
  "irsaliye_no": "İrsaliye veya fiş numarası (okunamıyorsa '-')"
}`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: imageData.mimeType, data: imageData.base64 } },
              ],
            },
          ],
        }),
      }
    );
    const json = await res.json();
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const cleaned = rawText.replace(/```json|```/g, "").trim();
    return JSON.parse(cleaned);
  } catch {
    const keywordMatch = /irsaliye|fiş|fatura|beton|kantar/i.test(rawCaption);
    return {
      isWaybill: keywordMatch,
      tedarikci: "Belirtilmemiş",
      malzeme: rawCaption || "Malzeme Teslimatı",
      miktar: "-",
      irsaliye_no: "-",
    };
  }
}

async function generateConsolidatedDailyReport(
  dayKey: string,
  weather: string,
  notes: NoteEntry[],
  waybills: WaybillEntry[],
  latestImage?: { base64: string; mimeType: string } | null
): Promise<string> {
  const combinedNotesText =
    notes.length > 0
      ? notes.map((n) => `[${n.saat}] ${n.metin}`).join("\n")
      : "Saha fotoğrafı kaydı eklendi.";

  const waybillsText =
    waybills.length > 0
      ? waybills
          .map((w) => `- [${w.saat}] ${w.tedarikci} | ${w.malzeme} | Miktar: ${w.miktar} (No: ${w.irsaliye_no})`)
          .join("\n")
      : "Bugün henüz malzeme/irsaliye girişi işlenmedi.";

  const prompt = `Sen kıdemli bir şantiye şefi ve inşaat mühendisisin. Aydın&Mirkon&Pera ortaklığının Bakırköy 936 Ada 536 Parsel Kentsel Dönüşüm şantiyesi için gün boyu gelen tüm notları ve belgeleri tek bir resmî "Günlük Şantiye Defteri" tutanağında birleştiriyorsun.
Kısa, net, teknik ve hukuki tutanak ciddiyetinde yaz. Son eklenen fotoğraf varsa teknik imalat detayını da rapora dahil et.

Tarih: ${dayKey}
Güncel Hava Durumu (Bakırköy): ${weather}

Gün Boyu Gelen Saha Notları:
${combinedNotesText}

Gün Boyu Gelen İrsaliye / Malzeme Kayıtları:
${waybillsText}

Çıktıyı tam olarak şu başlıklarla üret (gereksiz süsleme yapma):
📋 *AYDIN&MİRKON&PERA — GÜNLÜK ŞANTİYE DEFTERİ*
📍 *Proje:* Bakırköy 936 Ada / 536 Parsel
📅 *Tarih:* ${dayKey}
🌤️ *Hava Durumu:* ${weather}
🏗️ *Yapılan İmalatlar & Saha Tespiti:*
(Tüm notları ve görselleri birleştirerek maddeler halinde teknik özet yaz)
📦 *Gelen Malzeme & İrsaliye Özeti:*
(Varsa irsaliyeleri listele, yoksa "Malzeme girişi kaydedilmedi." yaz)
👷 *Ekip / Ekipman & İSG Notu:*
(Metinde veya fotoğrafta görülüyorsa belirt, yoksa "Rutin saha kontrolü ve İSG tedbirleri dahilinde çalışıldı." yaz)`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (latestImage) {
    parts.push({
      inline_data: {
        mime_type: latestImage.mimeType,
        data: latestImage.base64,
      },
    });
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts }] }),
    }
  );

  const json = await res.json();
  return (
    json?.candidates?.[0]?.content?.parts?.[0]?.text ||
    `📋 *AYDIN&MİRKON&PERA — GÜNLÜK ŞANTİYE DEFTERİ*\n📍 Bakırköy 936 Ada / 536 Parsel\n📅 ${dayKey}\n🌤️ ${weather}\n${combinedNotesText}`
  );
}

async function sendWhatsAppMessage(phoneNumberId: string, to: string, text: string) {
  await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    }),
  });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return new NextResponse(challenge, { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const message = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    const phoneNumberId = body?.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id;

    if (!message || !phoneNumberId) {
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }

    const from = message.from;
    const nowDate = new Date();
    const dayKey = nowDate.toLocaleDateString("tr-TR", {
      timeZone: "Europe/Istanbul",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
    const timeStr = nowDate.toLocaleTimeString("tr-TR", {
      timeZone: "Europe/Istanbul",
      hour: "2-digit",
      minute: "2-digit",
    });

    await ensureSchema();

    const existingRows = await sql`
      SELECT * FROM santiye_defteri WHERE gun_anahtari = ${dayKey} LIMIT 1;
    `;
    const existing = existingRows.rows[0];

    const notes: NoteEntry[] = existing?.notlar_json ? [...existing.notlar_json] : [];
    const photos: PhotoEntry[] = existing?.fotograflar_json ? [...existing.fotograflar_json] : [];
    const waybills: WaybillEntry[] = existing?.irsaliyeler_json ? [...existing.irsaliyeler_json] : [];

    let storedImage: { url: string; base64: string; mimeType: string } | null = null;
    let replyHeader = "";

    if (message.type === "text") {
      const textBody = message.text.body.trim();
      notes.push({ saat: timeStr, gonderen: from, metin: textBody });
      replyHeader = `✅ *Saha Notu Günlük Tutanağa Eklendi (${timeStr})*`;
    } else if (message.type === "image") {
      const caption = (message.image?.caption || "").trim();
      storedImage = await downloadAndStoreWhatsAppImage(message.image.id);

      if (storedImage) {
        const ocrResult = await analyzeImageClassificationAndOCR(caption, storedImage);

        if (ocrResult.isWaybill) {
          const newWaybill: WaybillEntry = {
            saat: timeStr,
            tedarikci: ocrResult.tedarikci || "Belirtilmemiş",
            malzeme: ocrResult.malzeme || caption || "Malzeme Teslimatı",
            miktar: ocrResult.miktar || "-",
            irsaliye_no: ocrResult.irsaliye_no || "-",
            foto_url: storedImage.url,
          };
          waybills.push(newWaybill);
          replyHeader = `📦 *İRSALİYE KAYDI İŞLENDİ (${timeStr})*\n• *Firma:* ${newWaybill.tedarikci}\n• *Malzeme:* ${newWaybill.malzeme}\n• *Miktar:* ${newWaybill.miktar}\n• *Belge No:* ${newWaybill.irsaliye_no}`;
        } else {
          photos.push({
            url: storedImage.url,
            saat: timeStr,
            aciklama: caption || "Saha imalat fotoğrafı",
          });
          if (caption) {
            notes.push({ saat: timeStr, gonderen: from, metin: caption });
          }
          replyHeader = `📸 *Saha Fotoğrafı Günlük Tutanağa Eklendi (${timeStr})*`;
        }
      }
    } else {
      return NextResponse.json({ status: "unsupported_type" }, { status: 200 });
    }

    const weather = await getBakirkoyWeather();
    const consolidatedReport = await generateConsolidatedDailyReport(
      dayKey,
      weather,
      notes,
      waybills,
      storedImage
    );

    const allRawNotes = notes.map((n) => `[${n.saat}] ${n.metin}`).join("\n");
    const primaryPhotoUrl = photos[0]?.url || waybills[0]?.foto_url || null;

    if (existing) {
      await sql`
        UPDATE santiye_defteri
        SET
          hava_durumu = ${weather},
          ham_not = ${allRawNotes},
          resmi_tutanak = ${consolidatedReport},
          fotograf_url = COALESCE(${primaryPhotoUrl}, fotograf_url),
          notlar_json = ${JSON.stringify(notes)}::jsonb,
          fotograflar_json = ${JSON.stringify(photos)}::jsonb,
          irsaliyeler_json = ${JSON.stringify(waybills)}::jsonb
        WHERE id = ${existing.id};
      `;
    } else {
      await sql`
        INSERT INTO santiye_defteri (
          gun_anahtari, gonderen, hava_durumu, ham_not, resmi_tutanak,
          fotograf_url, notlar_json, fotograflar_json, irsaliyeler_json
        )
        VALUES (
          ${dayKey}, ${from}, ${weather}, ${allRawNotes}, ${consolidatedReport},
          ${primaryPhotoUrl}, ${JSON.stringify(notes)}::jsonb,
          ${JSON.stringify(photos)}::jsonb, ${JSON.stringify(waybills)}::jsonb
        );
      `;
    }

    const finalReply = `${replyHeader}\n\n${consolidatedReport}`;
    await sendWhatsAppMessage(phoneNumberId, from, finalReply);

    return NextResponse.json({ status: "ok" }, { status: 200 });
  } catch (error) {
    console.error("Webhook error:", error);
    return NextResponse.json({ status: "error" }, { status: 200 });
  }
}
