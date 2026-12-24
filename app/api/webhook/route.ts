import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Meta WhatsApp Webhook Doğrulaması
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  if (
    searchParams.get('hub.mode') === 'subscribe' &&
    searchParams.get('hub.verify_token') === process.env.WHATSAPP_VERIFY_TOKEN
  ) {
    return new NextResponse(searchParams.get('hub.challenge'), { status: 200 });
  }
  return new NextResponse('Yetkisiz İstek', { status: 403 });
}

// WhatsApp Mesaj ve Fotoğraf Yakalayıcı
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const message = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!message) return NextResponse.json({ status: 'ok' });

    const sender = message.from;
    let rawText = '';
    let publicFotoUrl = '';

    // Fotoğraf varsa WhatsApp üzerinden indir ve Supabase Storage'a yükle
    if (message.type === 'image') {
      rawText = message.image.caption || 'Sahadan görsel kayıt paylaşıldı.';
      const mediaId = message.image.id;

      const mediaRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
        headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
      });
      const mediaData = await mediaRes.json();

      if (mediaData.url) {
        const imgRes = await fetch(mediaData.url, {
          headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
        });
        const imgBuffer = Buffer.from(await imgRes.arrayBuffer());

        const fileName = `${Date.now()}-${mediaId}.jpg`;
        await supabase.storage.from('santiye-fotolar').upload(fileName, imgBuffer, {
          contentType: 'image/jpeg',
        });

        const { data: urlData } = supabase.storage
          .from('santiye-fotolar')
          .getPublicUrl(fileName);
        publicFotoUrl = urlData.publicUrl;
      }
    } else if (message.type === 'text') {
      rawText = message.text.body;
    } else {
      return NextResponse.json({ status: 'unsupported_type' });
    }

    // Gemini API ile Resmi Şantiye Defteri Maddesine Dönüştür
    const prompt = `Sen "Tarık Aydın & Pera Partners Adi Ortaklığı"nın teknik şantiye şefisin. Sahadan WhatsApp ile gelen aşağıdaki ham notu resmi, teknik ve düzenli şantiye defteri formatında JSON olarak yaz. Sadece geçerli JSON döndür:
    {
      "hava_durumu": "Not geçiyorsa yaz, geçmiyorsa 'Açık / Mevsim Normalleri' yaz",
      "yapilan_imalat": "Yapılan imalatların teknik şantiye diliyle net açıklaması",
      "ekip_ekipman": "Çalışan usta, ekip ve iş makinesi bilgisi",
      "notlar": "Varsa malzeme girişi, aksaklık veya kontrol notu (yoksa 'Olağan saha seyri')"
    }
    Ham Saha Notu: "${rawText}"`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      }
    );

    const geminiData = await geminiRes.json();
    const parsed = JSON.parse(geminiData.candidates[0].content.parts[0].text);

    const bugun = new Date().toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    await supabase.from('santiye_kayitlari').insert({
      tarih: bugun,
      hava_durumu: parsed.hava_durumu || 'Belirtilmedi',
      yapilan_imalat: parsed.yapilan_imalat || rawText,
      ekip_ekipman: parsed.ekip_ekipman || 'Belirtilmedi',
      notlar: parsed.notlar || 'Olağan saha seyri',
      ham_not: rawText,
      foto_url: publicFotoUrl,
      gonderen: sender,
    });

    return NextResponse.json({ status: 'saved' });
  } catch (err) {
    console.error('Webhook Hatası:', err);
    return NextResponse.json({ status: 'error' }, { status: 500 });
  }
}
