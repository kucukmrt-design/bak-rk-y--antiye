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

// --- YASAKLI KELİME / SOHBET FİLTRESİ ---
const YASAKLI_SOHBET_KELIMELERI = new Set([
  "merhaba", "selam", "selamlar", "slm", "mrb",
  "günaydın", "gunaydin", "tünaydın", "tunaydin",
  "iyi akşamlar", "iyi aksamlar", "iyi geceler",
  "iyi çalışmalar", "iyi calismalar", "kolay gelsin",
  "tamam", "tamamdır", "tamamdir", "ok", "okey", "olur",
  "eyvallah", "eyw", "sağol", "sagol", "sağolasın", "sagolasin",
  "teşekkürler", "tesekkurler", "teşekkür ederim", "tesekkur ederim",
  "anlaşıldı", "anlasildi", "aynen", "evet", "hayır", "hayir",
  "test", "deneme", "naber", "nasılsın", "nasilsin"
]);

function isBlockedChatter(rawText: string): boolean {
  const cleaned = rawText
    .toLowerCase()
    .replace(/[.,!?;:'"()\-_👍👌🙏✅❌👋🤝💪]/g, "")
    .trim();

  if (cleaned.length < 4) return true;
  return YASAKLI_SOHBET_KELIMELERI.has(cleaned);
}

const STANDART_FORMAT_UYARISI = `⚠️ *Kayıt Eklenmedi — Standart Format Uyarısı*

Günlük şantiye tutanağının temiz tutulması için selamlaşma ve sohbet ifadeleri ("merhaba", "tamam", "eyvallah" vb.) deftere işlenmemektedir.

Lütfen sahadan yalnızca aşağıdaki standart formatta bildirim yapın:
• *İmalat:* [Kat/Bölge] - [Yapılan İş] _(Örn: 2. Kat - Kolon donatı imalatı tamamlandı)_
• *Ekip:* Ekip: [Branş ve sayı] _(Örn: Ekip: 5 kalıpçı, 4 demirci)_
• *İrsaliye / Fiş:* Doğrudan net fotoğrafını gönderin.
• *Komutlar:* Güncel tutanak için *rapor*, hatalı son kaydınızı silmek için *iptal* yazabilirsiniz.`;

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

async function standardizeNoteText(rawText: string): Promise<string> {
  const prompt = `Sen Aydın&Mirkon&Pera ortaklığının Bakırköy 936 Ada 536 Parsel Kentsel Dönüşüm şantiyesinin kıdemli şantiye şefisin.
Sahadan gelen aşağıdaki ham mesajı resmi günlük şantiye defteri diline çevir ve başına tek bir kategori etiketi ekle.

Kategoriler: [İMALAT], [EKİP], [MALZEME], [UYARI/İSG]

Kurallar:
- Yalnızca tek satırlık standart cümleyi döndür; ek açıklama, tırnak veya yorum yazma.
- Kat bilgilerini, ölçüleri, adetleri ve teknik terimleri eksiksiz koru.
- Günlük konuşma dilini kısa, net ve resmi mühendislik tutanak diline çevir.

Örnek 1: "ustalar 2. katın kolon kalıbını bitirdi yarın demire geçicez" -> [İMALAT] 2. Kat kolon kalıp imalatı tamamlandı; bir sonraki iş günü donatı montajına başlanacaktır.
Örnek 2: "bugün 6 kalıpçı 4 demirci var sahada" -> [EKİP] Sahada 6 kalıpçı ve 4 demirci personeli ile çalışılmaktadır.

Ham Mesaj: "${rawText}"`;

  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 150 },
      }),
    });
    const data = await res.json();
    const formatted = extractGeminiText(data);
    return formatted || rawText;
  } catch {
    return rawText;
  }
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

    if (message.type === "text") {
      const rawText = message.text.body.trim();
      const cmd = rawText.toLowerCase();

      // 1. RAPOR KOMUTU
      if (cmd === "rapor" || cmd === "tutanak" || cmd === "özet" || cmd === "ozet") {
        const existing = (await sql`SELECT resmi_tutanak FROM santiye_defteri WHERE gun_anahtari = ${dayKey} LIMIT 1;`).rows[0];
        const msg = existing?.resmi_tutanak
          ? `${existing.resmi_tutanak}\n\n🌐 Panel: https://bakirkoysantiye.vercel.app`
          : `ℹ️ ${dayKey} tarihi için henüz kayıt bulunmuyor.\n🌐 Panel: https://bakirkoysantiye.vercel.app`;
        await sendWhatsAppText(phoneNumberId, rawFrom, msg);
        return NextResponse.json({ status: "report_sent" }, { status: 200 });
      }

      // 2. İPTAL KOMUTU (Kullanıcının bugünkü son kaydını geri alır)
      if (cmd === "iptal" || cmd === "sil" || cmd === "geri al") {
        const rowRes = await sql`
          SELECT id, hava_durumu, notlar_json, fotograflar_json, irsaliyeler_json
          FROM santiye_defteri WHERE gun_anahtari = ${dayKey} LIMIT 1;
        `;
        const row = rowRes.rows[0];
        if (!row) {
          await sendWhatsAppText(phoneNumberId, rawFrom, `ℹ️ ${dayKey} tarihi için silinecek bir kayıt bulunamadı.`);
          return NextResponse.json({ status: "nothing_to_undo" }, { status: 200 });
        }

        const notesList: NoteEntry[] = row.notlar_json || [];
        const photosList: PhotoEntry[] = row.fotograflar_json || [];
        const waybillsList: WaybillEntry[] = row.irsaliyeler_json || [];

        let deletedDesc = "";
        const lastNoteIdx = [...notesList].map((n) => n.gonderen).lastIndexOf(senderName);
        if (lastNoteIdx !== -1) {
          const [removed] = notesList.splice(lastNoteIdx, 1);
          deletedDesc = `Not: "${removed.metin}"`;
        } else {
          const lastWbIdx = [...waybillsList].map((w) => w.gonderen).lastIndexOf(senderName);
          if (lastWbIdx !== -1) {
            const [removed] = waybillsList.splice(lastWbIdx, 1);
            deletedDesc = `İrsaliye: ${removed.tedarikci} (${removed.malzeme})`;
          } else {
            const lastPhotoIdx = [...photosList].map((p) => p.gonderen).lastIndexOf(senderName);
            if (lastPhotoIdx !== -1) {
              photosList.splice(lastPhotoIdx, 1);
              deletedDesc = "Son yüklenen saha fotoğrafı";
            }
          }
        }

        if (!deletedDesc) {
          await sendWhatsAppText(phoneNumberId, rawFrom, `ℹ️ Bugün sizin tarafınızdan eklenmiş silinecek bir kayıt bulunamadı.`);
          return NextResponse.json({ status: "nothing_to_undo_for_user" }, { status: 200 });
        }

        const updatedReport = (notesList.length > 0 || waybillsList.length > 0 || photosList.length > 0)
          ? await buildDailyReport(dayKey, row.hava_durumu || "", notesList, waybillsList, photosList)
          : "";
        const updatedRaw = notesList.map((n) => `[${n.saat} - ${n.gonderen}] ${n.metin}`).join("\n");

        await sql`
          UPDATE santiye_defteri
          SET notlar_json = ${JSON.stringify(notesList)}::jsonb,
              fotograflar_json = ${JSON.stringify(photosList)}::jsonb,
              irsaliyeler_json = ${JSON.stringify(waybillsList)}::jsonb,
              ham_not = ${updatedRaw},
              resmi_tutanak = ${updatedReport}
          WHERE id = ${row.id};
        `;

        await sendWhatsAppText(phoneNumberId, rawFrom, `🗑️ Son kaydınız silindi (${senderName}):\n• ${deletedDesc}`);
        return NextResponse.json({ status: "undone" }, { status: 200 });
      }

      // 3. YASAKLI KELİME / SOHBET FİLTRESİ
      if (isBlockedChatter(rawText)) {
        await sendWhatsAppText(phoneNumberId, rawFrom, STANDART_FORMAT_UYARISI);
        return NextResponse.json({ status: "blocked_chatter_warned" }, { status: 200 });
      }
    }

    const newNotes: NoteEntry[] = [];
    const newPhotos: PhotoEntry[] = [];
    const newWaybills: WaybillEntry[] = [];
    let storedImage: { url: string; base64: string; mimeType: string } | null = null;
    let shortConfirmation = "";

    if (message.type === "text") {
      const standardizedNote = await standardizeNoteText(message.text.body.trim());
      newNotes.push({ saat: timeStr, gonderen: senderName, metin: standardizedNote });
      shortConfirmation = `✅ Standart kayıt eklendi (${senderName} • ${timeStr})\n• ${standardizedNote}\n_(Hatalıysa "iptal", tutanak için "rapor" yazabilirsiniz)_`;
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
          if (caption) {
            const standardizedCaption = await standardizeNoteText(caption);
            newNotes.push({ saat: timeStr, gonderen: senderName, metin: standardizedCaption });
          }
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
