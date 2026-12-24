'use client';
import { useEffect, useState } from 'react';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

interface SantiyeKaydi {
  id: string;
  created_at: string;
  tarih: string;
  hava_durumu: string;
  yapilan_imalat: string;
  ekip_ekipman: string;
  notlar: string;
  foto_url: string;
  gonderen: string;
}

export default function SantiyeDefteri() {
  const [yetkili, setYetkili] = useState(false);
  const [sifre, setSifre] = useState('');
  const [kayitlar, setKayitlar] = useState<SantiyeKaydi[]>([]);
  const [yukleniyor, setYukleniyor] = useState(false);
  const [gorunum, setGorunum] = useState<'kart' | 'tablo'>('kart');

  useEffect(() => {
    const kayitliOturum = sessionStorage.getItem('ortaklik_yetki');
    if (kayitliOturum === 'ok') {
      setYetkili(true);
    }
  }, []);

  useEffect(() => {
    if (yetkili) {
      verileriGetir();
    }
  }, [yetkili]);

  async function verileriGetir() {
    setYukleniyor(true);
    const { data } = await supabase
      .from('santiye_kayitlari')
      .select('*')
      .order('created_at', { ascending: false });
    setKayitlar(data || []);
    setYukleniyor(false);
  }

  function girisYap(e: React.FormEvent) {
    e.preventDefault();
    if (sifre === process.env.NEXT_PUBLIC_ORTAK_SIFRE) {
      sessionStorage.setItem('ortaklik_yetki', 'ok');
      setYetkili(true);
    } else {
      alert('Hatalı ortaklık erişim parolası.');
    }
  }

  if (!yetkili) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-900 p-4">
        <form onSubmit={girisYap} className="bg-white p-8 rounded-2xl shadow-2xl max-w-md w-full border border-slate-200">
          <div className="border-b border-slate-100 pb-4 mb-6">
            <span className="text-xs font-bold tracking-wider uppercase text-amber-600">Ortaklık Yönetim Sistemi</span>
            <h1 className="text-xl font-extrabold text-slate-900 mt-1">
              Tarık Aydın & Pera Partners Adi Ortaklığı
            </h1>
            <p className="text-sm text-slate-500 mt-1">Dijital Şantiye Defteri Girişi</p>
          </div>
          <label className="block text-xs font-semibold text-slate-600 uppercase mb-2">
            Ortaklık Erişim Parolası
          </label>
          <input
            type="password"
            placeholder="Parolanızı giriniz"
            value={sifre}
            onChange={(e) => setSifre(e.target.value)}
            className="w-full border border-slate-300 p-3 rounded-lg mb-4 focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
          <button
            type="submit"
            className="w-full bg-slate-900 hover:bg-slate-800 text-white py-3 rounded-lg font-semibold transition"
          >
            Şantiye Defterini Aç
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        {/* Kurumsal Antet / Başlık */}
        <header className="bg-slate-900 text-white p-6 md:p-8 rounded-2xl mb-6 shadow-md">
          <div className="flex flex-col md:flex-row md:justify-between md:items-center gap-4">
            <div>
              <span className="text-xs font-bold uppercase tracking-widest text-amber-400">
                Resmi Günlük Şantiye Defteri
              </span>
              <h1 className="text-2xl md:text-3xl font-extrabold mt-1">
                TARIK AYDIN & PERA PARTNERS ADİ ORTAKLIĞI
              </h1>
              <p className="text-slate-300 text-sm mt-2">
                Proje: Bakırköy Kentsel Dönüşüm İnşaatı (936 Ada / 135 Parsel)
              </p>
            </div>

            <div className="flex flex-wrap gap-2 no-print">
              <button
                onClick={verileriGetir}
                className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 rounded-lg text-sm font-medium border border-slate-700"
              >
                Yenile
              </button>
              <button
                onClick={() => setGorunum(gorunum === 'kart' ? 'tablo' : 'kart')}
                className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 rounded-lg text-sm font-medium border border-slate-700"
              >
                {gorunum === 'kart' ? 'Çizelge Görünümü' : 'Fotoğraflı Kart Görünümü'}
              </button>
              <button
                onClick={() => window.print()}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 px-4 py-2 rounded-lg font-bold text-sm"
              >
                PDF / Yazdır
              </button>
            </div>
          </div>
        </header>

        {yukleniyor ? (
          <div className="text-center py-12 text-slate-500">Kayıtlar yükleniyor...</div>
        ) : kayitlar.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-slate-500">
            Henüz şantiye kaydı bulunmuyor. WhatsApp bot hattına ilk saha fotoğrafını ve notunu gönderdiğinizde kayıtlar burada otomatik listelenecektir.
          </div>
        ) : gorunum === 'kart' ? (
          <div className="space-y-6">
            {kayitlar.map((item, index) => (
              <article
                key={item.id}
                className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm grid md:grid-cols-3 gap-6 break-inside-avoid"
              >
                {item.foto_url ? (
                  <div className="md:col-span-1">
                    <img
                      src={item.foto_url}
                      alt={`Saha Fotoğrafı - ${item.tarih}`}
                      className="w-full h-64 object-cover rounded-xl border border-slate-200"
                    />
                  </div>
                ) : null}

                <div className={item.foto_url ? 'md:col-span-2' : 'md:col-span-3'}>
                  <div className="flex flex-wrap justify-between items-center border-b border-slate-100 pb-3 mb-4 gap-2">
                    <div className="flex items-center gap-3">
                      <span className="bg-slate-900 text-white text-xs font-bold px-2.5 py-1 rounded">
                        Kayıt #{kayitlar.length - index}
                      </span>
                      <span className="font-bold text-lg text-slate-900">Tarih: {item.tarih}</span>
                    </div>
                    <span className="text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 px-3 py-1 rounded-full">
                      Hava Durumu: {item.hava_durumu}
                    </span>
                  </div>

                  <div className="space-y-3 text-sm md:text-base text-slate-700 leading-relaxed">
                    <div>
                      <span className="font-bold text-slate-900 block text-xs uppercase tracking-wider mb-0.5">
                        1. Yapılan İmalatlar
                      </span>
                      <p>{item.yapilan_imalat}</p>
                    </div>

                    <div className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                      <div>
                        <span className="font-bold text-slate-900 block text-xs uppercase tracking-wider mb-0.5">
                          2. Ekip ve Ekipman
                        </span>
                        <p>{item.ekip_ekipman}</p>
                      </div>
                      <div>
                        <span className="font-bold text-slate-900 block text-xs uppercase tracking-wider mb-0.5">
                          3. Kontrol ve Saha Notları
                        </span>
                        <p>{item.notlar}</p>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-900 text-white">
                  <th className="p-3 border-b">Tarih</th>
                  <th className="p-3 border-b">Hava</th>
                  <th className="p-3 border-b">Yapılan İmalatlar</th>
                  <th className="p-3 border-b">Ekip / Ekipman</th>
                  <th className="p-3 border-b">Notlar</th>
                </tr>
              </thead>
              <tbody>
                {kayitlar.map((item) => (
                  <tr key={item.id} className="border-b hover:bg-slate-50">
                    <td className="p-3 font-semibold whitespace-nowrap">{item.tarih}</td>
                    <td className="p-3">{item.hava_durumu}</td>
                    <td className="p-3">{item.yapilan_imalat}</td>
                    <td className="p-3">{item.ekip_ekipman}</td>
                    <td className="p-3">{item.notlar}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
