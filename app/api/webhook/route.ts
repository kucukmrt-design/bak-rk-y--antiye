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
