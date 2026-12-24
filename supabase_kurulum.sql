-- 1. Şantiye Defteri Tablosu
create table santiye_kayitlari (
  id uuid default gen_random_uuid() primary key,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  tarih text,
  hava_durumu text,
  yapilan_imalat text,
  ekip_ekipman text,
  notlar text,
  ham_not text,
  foto_url text,
  gonderen text
);

-- 2. Saha Fotoğrafları Depolama Alanı (Bucket)
insert into storage.buckets (id, name, public)
values ('santiye-fotolar', 'santiye-fotolar', true)
on conflict (id) do nothing;

create policy "Herkese Okuma Izni" on storage.objects
for select using (bucket_id = 'santiye-fotolar');

create policy "Yukleme Izni" on storage.objects
for insert with check (bucket_id = 'santiye-fotolar');
