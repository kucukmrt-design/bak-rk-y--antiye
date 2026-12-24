import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tarık Aydın & Pera Partners Adi Ortaklığı | Şantiye Defteri",
  description: "Günlük Dijital Şantiye Defteri ve İmalat Takip Sistemi",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr">
      <body className="antialiased text-slate-900 bg-slate-50">{children}</body>
    </html>
  );
}
