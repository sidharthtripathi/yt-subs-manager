import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SubSplit — Ephemeral YouTube Subscription Split Workbench",
  description:
    "Split YouTube subscriptions cleanly across two Google accounts using content-grounded AI categorization. Least-privilege OAuth & 72-hour auto-revocation.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-slate-950 text-slate-100">{children}</body>
    </html>
  );
}
