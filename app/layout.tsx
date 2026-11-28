import type { Metadata } from "next";
import { Geist_Mono, Poppins, Scheherazade_New } from "next/font/google";
import "./globals.css";
import "./desk.css";
import { AuthProvider } from "@/app/_components/auth/AuthContext";
import { HtmlLangSync } from "@/app/_components/HtmlLangSync";
import { getOrgSettings } from "@/app/_lib/org/getOrgSettings";

const poppins = Poppins({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-poppins",
  display: "swap",
});

// Poppins has no Arabic glyphs, so Arabic text falls through to Scheherazade New
// (one stack for both languages: --font-stack in globals.css).
const scheherazade = Scheherazade_New({
  subsets: ["arabic", "latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-scheherazade",
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: getOrgSettings().productName,
  description: "Secure Desk — encrypted editorial case desk",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html className={`${poppins.variable} ${scheherazade.variable} ${geistMono.variable}`}>
      <body className="app-flex-col">
        <HtmlLangSync />
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
