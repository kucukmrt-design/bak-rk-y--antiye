import { NextRequest, NextResponse } from "next/server";
import { sql } from "@vercel/postgres";
import { put } from "@vercel/blob";

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "bakirkoy_santiye_2026";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN!;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = "gemini-3.5-flash-lite";

const EKIP_REHBERI: Record<string, string> = {
  "905350294217": "Murat Küçük",
  "905334645025": "Tarık Aydın",
  "905321745240": "Mustafa Atlı",
};

function resolveSenderName(rawPhone: string, profileName?: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  if (EKIP_REHBERI[digits]) return EKIP_REHBERI[digits];
  const last10 = digits.slice(-10);
  const matchedKey = Object.keys(EKIP_REHBERI).find((k) => k.endsWith(last10));
  if (matchedKey) return EKIP_REHBERI[matchedKey];
  return profileName?.trim() || rawPhone;
}

interface NoteEntry { saat: string; gonderen: string; metin: string; }
interface PhotoEntry { url: string; saat: string; gonderen?: string; aciklama: string; }
interface WaybillEntry { saat: string; gonderen?: string; tedarikci: string; malzeme: string; miktar: string; irsaliye_no: string; foto_url: string; }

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
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS gun_anahtari TEXT;`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_santiye_gun_anahtari ON santiye_defteri (gun_anahtari);`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS notlar_json JSONB DEFAULT '[]'::jsonb;`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS fotograflar_json JSONB DEFAULT '[]'::jsonb;`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS irsaliyeler_json JSONB DEFAULT '[]'::jsonb;`;
  await sql`ALTER TABLE santiye_defteri ADD COLUMN IF NOT EXISTS islenen_mesajlar JSONB DEFAULT '[]'::jsonb;`;
}

async function getBakirkoyWeather(): Promise<string> {
  try {
    const res = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=40.9833&longitude=28.8667&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=Europe%2FIstanbul",
      { cache: "no-store" }
    );
    const cur = (await res.json()).current;
    const codes: Record<number, string> = {
      0: "Açık / Güneşli", 1: "Az Bulutlu", 2: "Parçalı Bulutlu", 3: "Kapalı / Çok Bulutlu",
      45: "Sisli", 51: "Hafif Çiseleyen Yağmur", 61: "Hafif Yağmurlu", 63: "Orta Şiddette Yağmurlu",
      65: "Şiddetli Yağmurlu", 71: "Kar Yağışlı", 80: "Sağanak Yağışlı", 95: "Gök Gürültülü Sağanak",
    };
    return `${codes[cur.weather_code] ?? "Parçalı Bulutlu"}, ${cur.temperature_2m}°C (Nem: %${cur.relative_humidity_2m}, Rüzgar: ${cur.wind_speed_10m} km/s)`;
  } catch {
    return "Hava durumu verisi alınamadı";
  }
}

async function downloadAndStoreImage(mediaId: string) {
  try {
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    const meta = await metaRes.json();
    if (!meta.url) return null;

    const imgRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    const mimeType = meta.mime_type || "image/jpeg";
    const blob = await put(`santiye/${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${mediaId}.jpg`, buffer, {
      access: "public",
      contentType: mimeType,
    });
    return { url: blob.url, base64: buffer.toString("base64"), mimeType };
  } catch {
    return null;
  }
}

function extractGeminiText(data: Record<string, unknown>): string {
  const candidates = (data?.candidates as Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>) || [];
  const parts = candidates[0]?.content?.parts || [];
  return parts
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();
}

async function analyzeImageOCR(rawCaption: string, imageData: { base64: string; mimeType: string }) {
  const forcedWaybill = /irsaliye|fiş|fis|fatura|beton|demir|kantar|makbuz|slip|teslimat|malzeme/i.test(rawCaption);

  const prompt = `Sen Aydın&Mirkon&Pera inşaat şantiyesinin belge ve irsaliye OCR asistanısın.
Kullanıcı notu: "${rawCaption}"

GÖREV:
1. Görselde üzerinde yazı, tablo, QR kod, barkod, tutar, metraj, firma adı veya belge numarası bulunan herhangi bir kâğıt, e-irsaliye, sevk irsaliyesi, hazır beton fişi, kantar fişi, demir teslimat belgesi, makbuz veya fatura varsa "isWaybill": true döndür. Sadece açık alan, kalıp, demir donatı, kazı gibi fiziksel şantiye sahası fotoğrafıysa "isWaybill": false döndür.
2. Belge üzerindeki tüm yazıları dikkatle okuyarak alanları doldur.

Sadece tek bir JSON objesi döndür:
{
  "isWaybill": true,
  "tedarikci": "Belgedeki tedarikçi veya beton/demir firması adı",
  "malzeme": "Malzeme cinsi ve sınıfı (örn: C30/37 Hazır Beton, Ø14/Ø16 Nervürlü Demir)",
  "miktar": "Toplam miktar ve birimi (örn: 12 m³, 18.540 kg)",
  "irsaliye_no": "İrsaliye, fiş veya belge numarası"
}`;

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: imageData.mimeType, data: imageData.base64 } }] }],
      }),
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      return {
        isWaybill: forcedWaybill,
        tedarikci: "Belirtilmemiş",
        malzeme: rawCaption || "Malzeme Teslimatı",
        miktar: "-",
        irsaliye_no: "-",
        debugError: data?.error?.message || `HTTP ${res.status}`,
      };
    }
    const rawText = extractGeminiText(data);
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawText);
    return {
      isWaybill: forcedWaybill ? true : Boolean(parsed.isWaybill),
      tedarikci: parsed.tedarikci || "Belirtilmemiş",
      malzeme: parsed.malzeme || rawCaption || "Malzeme Teslimatı",
      miktar: parsed.miktar || "-",
      irsaliye_no: parsed.irsaliye_no || "-",
      debugError: null,
    };
  } catch (e: unknown) {
    return {
      isWaybill: forcedWaybill,
      tedarikci: "Belirtilmemiş",
      malzeme: rawCaption || "Malzeme Teslimatı",
      miktar: "-",
      irsaliye_no: "-",
      debugError: e instanceof Error ? e.message : "OCR parse hatası",
    };
  }
}

async function buildDailyReport(dayKey: string, weather: string, notes: NoteEntry[], waybills: WaybillEntry[], photos: PhotoEntry[], latestImage?: { base64: string; mimeType: string } | null) {
  const notesText = notes.length > 0
    ? notes.map((n) => `[${n.saat} - ${n.gonderen}] ${n.metin}`).join("\n")
    : photos.map((p) => `[${p.saat} - ${p.gonderen || "Ekip"}] ${p.aciklama}`).join("\n") || "Saha fotoğrafı kaydı eklendi.";

  const waybillsText = waybills.length > 0
    ? waybills.map((w) => `- [${w.saat} - Bildiren: ${w.gonderen || "Ekip"}] ${w.tedarikci} | ${w.malzeme} | ${w.miktar} (No: ${w.irsaliye_no})`).join("\n")
    : "Malzeme girişi kaydedilmedi.";

  const prompt = `Kıdemli şantiye şefisin. Aydın&Mirkon&Pera ortaklığının Bakırköy 936 Ada 536 Parsel Kentsel Dönüşüm şantiyesi için gün boyu gelen verileri tek resmî tutanakta birleştir. Her maddenin sonunda bilgiyi ileten kişinin adını parantez içinde belirt.
Tarih: ${dayKey} | Hava: ${weather}
Notlar:\n${notesText}\nİrsaliyeler:\n${waybillsText}
Tam olarak şu başlıklarla kısa ve teknik yaz:
📋 *AYDIN&MİRKON&PERA — GÜNLÜK ŞANTİYE DEFTERİ*
📍 *Proje:* Bakırköy 936 Ada / 536 Parsel
📅 *Tarih:* ${dayKey}
🌤️ *Hava Durumu:* ${weather}
🏗️ *Yapılan İmalatlar & Saha Tespiti:*
📦 *Gelen Malzeme & İrsaliye Özeti:*
👷 *Ekip / Ekipman & İSG Notu:*`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (latestImage) parts.push({ inline_data: { mime_type: latestImage.mimeType, data: latestImage.base64 } });

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY,
      },
      body: JSON.stringify({ contents: [{ parts }] }),
    });
    const data = await res.json();
    const text = extractGeminiText(data);
    if (text) return text;
  } catch {
    // Fallback below
  }
  return `📋 *AYDIN&MİRKON&PERA — GÜNLÜK ŞANTİYE DEFTERİ*\n📍 Bakırköy 936 Ada / 536 Parsel\n📅 ${dayKey}\n🌤️ ${weather}\n\n🏗️ *Saha Notları:*\n${notesText}\n\n📦 *İrsaliyeler:*\n${waybillsText}`;
}

async function sendWhatsAppText(phoneNumberId: string, to: string, body: string) {
  await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body } }),
  });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  if (searchParams.get("hub.mode") === "subscribe" && searchParams.get("hub.verify_token") === VERIFY_TOKEN) {
    return new NextResponse(searchParams.get("hub.challenge"), { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const value = body?.entry?.[0]?.changes?.[0]?.value;
    const message = value?.messages?.[0];
    const phoneNumberId = value?.metadata?.phone_number_id;
    if (!message || !phoneNumberId) return NextResponse.json({ status: "ignored" }, { status: 200 });

    const messageId: string = message.id || "";
    const rawFrom = message.from;
    const profileName = value?.contacts?.[0]?.profile?.name;
    const senderName = resolveSenderName(rawFrom, profileName);

    const now = new Date();
    const dayKey = now.toLocaleDateString("tr-TR", { timeZone: "Europe/Istanbul", day: "2-digit", month: "2-digit", year: "numeric" });
    const timeStr = now.toLocaleTimeString("tr-TR", { timeZone: "Europe/Istanbul", hour: "2-digit", minute: "2-digit" });

    await ensureSchema();

    // Aynı mesajın WhatsApp webhook tekrarıyla ikinci kez işlenmesini önle
    if (messageId) {
      const dupCheck = await sql`
        SELECT 1 FROM santiye_defteri
        WHERE gun_anahtari = ${dayKey}
          AND islenen_mesajlar @> ${JSON.stringify([messageId])}::jsonb
        LIMIT 1;
      `;
      if (dupCheck.rows.length > 0) {
        return NextResponse.json({ status: "duplicate_ignored" }, { status: 200 });
      }
    }

    // Kullanıcı sadece "rapor" veya "tutanak" yazdıysa o günün güncel özetini WhatsApp'tan gönder
    if (message.type === "text") {
      const cmd = message.text.body.trim().toLowerCase();
      if (cmd === "rapor" || cmd === "tutanak" || cmd === "özet" || cmd === "ozet") {
        const existing = (await sql`SELECT resmi_tutanak FROM santiye_defteri WHERE gun_anahtari = ${dayKey} LIMIT 1;`).rows[0];
        const msg = existing?.resmi_tutanak
          ? `${existing.resmi_tutanak}\n\n🌐 Panel: https://bakirkoysantiye.vercel.app`
          : `ℹ️ ${dayKey} tarihi için henüz kayıt bulunmuyor.\n🌐 Panel: https://bakirkoysantiye.vercel.app`;
        await sendWhatsAppText(phoneNumberId, rawFrom, msg);
        return NextResponse.json({ status: "report_sent" }, { status: 200 });
      }
    }

    const newNotes: NoteEntry[] = [];
    const newPhotos: PhotoEntry[] = [];
    const newWaybills: WaybillEntry[] = [];
    let storedImage: { url: string; base64: string; mimeType: string } | null = null;
    let shortConfirmation = "";

    if (message.type === "text") {
      newNotes.push({ saat: timeStr, gonderen: senderName, metin: message.text.body.trim() });
      shortConfirmation = `✅ Not eklendi (${senderName} • ${timeStr})\n_(Güncel tutanağı görmek için "rapor" yazabilirsiniz)_`;
    } else if (message.type === "image") {
      const caption = (message.image?.caption || "").trim();
      storedImage = await downloadAndStoreImage(message.image.id);
      if (storedImage) {
        const ocr = await analyzeImageOCR(caption, storedImage);
        if (ocr.isWaybill) {
          const wb: WaybillEntry = {
            saat: timeStr, gonderen: senderName,
            tedarikci: ocr.tedarikci || "Belirtilmemiş",
            malzeme: ocr.malzeme || caption || "Malzeme",
            miktar: ocr.miktar || "-",
            irsaliye_no: ocr.irsaliye_no || "-",
            foto_url: storedImage.url,
          };
          newWaybills.push(wb);
          shortConfirmation = `📦 İrsaliye işlendi (${senderName} • ${timeStr})\n• ${wb.tedarikci} | ${wb.malzeme} | ${wb.miktar} (No: ${wb.irsaliye_no})`;
        } else {
          newPhotos.push({ url: storedImage.url, saat: timeStr, gonderen: senderName, aciklama: caption || "Saha imalat fotoğrafı" });
          if (caption) newNotes.push({ saat: timeStr, gonderen: senderName, metin: caption });
          shortConfirmation = `📸 Saha fotoğrafı eklendi (${senderName} • ${timeStr})${ocr.debugError ? `\n_(OCR Bilgi: ${ocr.debugError})_` : ""}`;
        }
      }
    } else {
      return NextResponse.json({ status: "unsupported_type" }, { status: 200 });
    }

    const weather = await getBakirkoyWeather();
    const primaryPhoto = newPhotos[0]?.url || newWaybills[0]?.foto_url || null;
    const processedMsgArr = messageId ? [messageId] : [];

    const upserted = await sql`
      INSERT INTO santiye_defteri (
        gun_anahtari, gonderen, hava_durumu, ham_not, resmi_tutanak,
        fotograf_url, notlar_json, fotograflar_json, irsaliyeler_json, islenen_mesajlar
      )
      VALUES (
        ${dayKey}, ${senderName}, ${weather}, '', '',
        ${primaryPhoto}, ${JSON.stringify(newNotes)}::jsonb,
        ${JSON.stringify(newPhotos)}::jsonb, ${JSON.stringify(newWaybills)}::jsonb,
        ${JSON.stringify(processedMsgArr)}::jsonb
      )
      ON CONFLICT (gun_anahtari) DO UPDATE SET
        hava_durumu = EXCLUDED.hava_durumu,
        gonderen = CASE
          WHEN santiye_defteri.gonderen IS NULL OR santiye_defteri.gonderen = '' THEN EXCLUDED.gonderen
          WHEN POSITION(EXCLUDED.gonderen IN santiye_defteri.gonderen) > 0 THEN santiye_defteri.gonderen
          ELSE santiye_defteri.gonderen || ', ' || EXCLUDED.gonderen
        END,
        fotograf_url = COALESCE(santiye_defteri.fotograf_url, EXCLUDED.fotograf_url),
        notlar_json = COALESCE(santiye_defteri.notlar_json, '[]'::jsonb) || EXCLUDED.notlar_json,
        fotograflar_json = COALESCE(santiye_defteri.fotograflar_json, '[]'::jsonb) || EXCLUDED.fotograflar_json,
        irsaliyeler_json = COALESCE(santiye_defteri.irsaliyeler_json, '[]'::jsonb) || EXCLUDED.irsaliyeler_json,
        islenen_mesajlar = COALESCE(santiye_defteri.islenen_mesajlar, '[]'::jsonb) || EXCLUDED.islenen_mesajlar
      RETURNING id, notlar_json, fotograflar_json, irsaliyeler_json;
    `;

    const updatedRow = upserted.rows[0];
    const allNotes: NoteEntry[] = updatedRow.notlar_json || [];
    const allPhotos: PhotoEntry[] = updatedRow.fotograflar_json || [];
    const allWaybills: WaybillEntry[] = updatedRow.irsaliyeler_json || [];

    const report = await buildDailyReport(dayKey, weather, allNotes, allWaybills, allPhotos, storedImage);
    const allRaw = allNotes.map((n) => `[${n.saat} - ${n.gonderen}] ${n.metin}`).join("\n");

    await sql`UPDATE santiye_defteri SET ham_not=${allRaw}, resmi_tutanak=${report} WHERE id=${updatedRow.id};`;

    await sendWhatsAppText(phoneNumberId, rawFrom, shortConfirmation);

    return NextResponse.json({ status: "ok" }, { status: 200 });
  } catch (error) {
    console.error("Webhook error:", error);
    return NextResponse.json({ status: "error" }, { status: 200 });
  }
}
