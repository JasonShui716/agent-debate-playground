import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Debate",
  description: "Multi-agent debate playground",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-dvh bg-neutral-950 text-neutral-100 antialiased">
        {children}
      </body>
    </html>
  );
}
