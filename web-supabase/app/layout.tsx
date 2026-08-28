import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "지식 축적 · 멀티에이전트 시스템",
  description: "질의 → 지식 검색 → 수집 → 축적 → 응답. Supabase + OpenAI.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
