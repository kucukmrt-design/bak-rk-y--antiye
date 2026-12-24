import { NextRequest, NextResponse } from "next/server";
import { sql } from "@vercel/postgres";
import { put } from "@vercel/blob";

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "bakirkoy_santiye_2026";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN!;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY!;

async function ensureTableExists() {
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

async function downloadAndStoreWhatsAppImage(mediaId: string): Promise<{ url: string; base64: string; mimeType: string } | null> {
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

async function formatDailySiteLog(
  rawNote: string,
  weather: string,
  dateStr: string,
  imageData?: { base64: string; mimeType: string } | null
): Promise<string> {
  const prompt = `Sen kıdemli bir şantiye şefi ve inşaat mühendisisin. Aşağıdaki saha notunu (ve varsa ekteki şantiye fotoğrafını) inceleyerek resmî "Günlük Şantiye Defteri" formatına dönüştür.
Kısa, net, teknik ve hukuki/teknik tutanak ciddiyetinde yaz. Fotoğraf varsa fotoğrafta görülen imalatı (donatı, kalıp, beton, kazı, İSG tedbirleri vb.) teknik olarak rapora işle.

Tarih/Saat: ${dateStr}
Hava Durumu (Bakırköy/İstanbul): ${weather}
Saha Notu: "${rawNote || "Fotoğraflı saha tespiti"}"

Çıktıyı tam olarak şu başlıklarla üret:
📋 *GÜNLÜK ŞANTİYE DEFTERİ*
📅 *Tarih:* ${dateStr}
🌤️ *Hava Durumu:* ${weather}
🏗️ *Yapılan İmalatlar & Saha Tespiti:* (Teknik dille maddeler halinde)
👷 *Ekip / Ekipman & İSG Notu:* (Metinde veya fotoğrafta görülüyorsa belirt, yoksa "Rutin saha kontrolü ve İSG tedbirleri dahilinde çalışıldı." yaz)
⚠️ *Kritik Not / Gecikme / Eksiklik:* (Varsa yaz, yoksa "Yok")`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (imageData) {
    parts.push({
      inline_data: {
        mime_type: imageData.mimeType,
        data: imageData.base64,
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
    `📋 *GÜNLÜK ŞANTİYE DEFTERİ*\n📅 ${dateStr}\n🌤️ ${weather}\n📝 ${rawNote}`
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
    let rawNote = "";
    let storedImage: { url: string; base64: string; mimeType: string } | null = null;

    if (message.type === "text") {
      rawNote = message.text.body;
    } else if (message.type === "image") {
      rawNote = message.image?.caption || "Fotoğraflı saha kaydı";
      storedImage = await downloadAndStoreWhatsAppImage(message.image.id);
    } else {
      return NextResponse.json({ status: "unsupported_type" }, { status: 200 });
    }

    const now = new Date().toLocaleString("tr-TR", {
      timeZone: "Europe/Istanbul",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

    const weather = await getBakirkoyWeather();
    const formattedLog = await formatDailySiteLog(rawNote, weather, now, storedImage);

    await ensureTableExists();
    await sql`
      INSERT INTO santiye_defteri (gonderen, hava_durumu, ham_not, resmi_tutanak, fotograf_url)
      VALUES (${from}, ${weather}, ${rawNote}, ${formattedLog}, ${storedImage?.url || null});
    `;

    const finalReply = storedImage?.url
      ? `${formattedLog}\n\n📸 *Arşiv Fotoğrafı:* ${storedImage.url}`
      : formattedLog;

    await sendWhatsAppMessage(phoneNumberId, from, finalReply);

    return NextResponse.json({ status: "ok" }, { status: 200 });
  } catch (error) {
    console.error("Webhook error:", error);
    return NextResponse.json({ status: "error" }, { status: 200 });
  }
}
