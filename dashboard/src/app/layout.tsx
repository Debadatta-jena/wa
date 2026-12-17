import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "WhatsApp Booking Dashboard",
    template: "%s · WhatsApp Booking Dashboard",
  },
  description: "Staff dashboard for the WhatsApp booking bot.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-background font-sans text-foreground">
        {/* Classic blocking script: applies the saved theme before first paint. */}
        <script src="/theme.js" />
        {children}
      </body>
    </html>
  );
}
