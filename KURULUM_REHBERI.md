# Tarık Aydın & Pera Partners Adi Ortaklığı — Dijital Şantiye Defteri

## Hızlı Kurulum Özeti (0 TL Maliyet)

### 1. Supabase (Veritabanı ve Fotoğraf Alanı)
1. `supabase.com` üzerinde yeni bir proje açın.
2. Sol menüden **SQL Editor** ekranını açıp `supabase_kurulum.sql` dosyasının içindeki kodu yapıştırıp **Run** tuşuna basın.
3. **Project Settings > API** bölümünden `Project URL`, `anon public` ve `service_role secret` anahtarlarını kopyalayın.

### 2. Gemini API Anahtarı
1. `aistudio.google.com` adresinden **Get API Key** ile ücretsiz anahtarınızı alın.

### 3. Vercel ile Yayına Alma
1. Bu klasörü GitHub'a yükleyin veya Vercel CLI ile `vercel.com` üzerinde projeyi içeri aktarın.
2. Vercel proje ayarlarındaki **Environment Variables** alanına `.env.example` dosyasındaki 7 değişkeni girip **Deploy** butonuna basın.

### 4. WhatsApp Hattını Bağlama
1. `developers.facebook.com` adresinde oluşturduğunuz WhatsApp uygulamasında **WhatsApp > Configuration** menüsüne girin.
2. **Callback URL** kısmına: `https://SIZIN-VERCEL-ADRESINIZ.vercel.app/api/webhook` yazın.
3. **Verify Token** kısmına: `pera2026` (veya belirlediğiniz kelimeyi) yazıp doğrulayın.
4. Alt kısımdaki Webhook alanlarından **messages** kutucuğunu aktif (Subscribe) hale getirin.
