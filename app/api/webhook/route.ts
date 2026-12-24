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
