import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { notFound } from "next/navigation";
import "../globals.css";
import { isLocale, locales, type Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n";
import { I18nProvider } from "@/app/components/I18nProvider";

export function generateStaticParams() {
  return locales.map((lang) => ({ lang }));
}

export async function generateMetadata({ params }: { readonly params: Promise<{ readonly lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  const dict = getDictionary(lang);
  return { title: dict.metadata.title, description: dict.metadata.description };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8fafc" },
    { media: "(prefers-color-scheme: dark)", color: "#020617" },
  ],
  colorScheme: "light dark",
};

export default async function RootLayout({ children, params }: LayoutProps<"/[lang]">) {
  const { lang: routeLocale } = await params;
  if (!isLocale(routeLocale)) notFound();
  const lang: Locale = routeLocale;
  const dict = getDictionary(lang);

  return (
    <html lang={lang} className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col">
        <I18nProvider locale={lang} dict={dict}>{children}</I18nProvider>
        <Script id="tabletide-theme-init" strategy="beforeInteractive">
          {`try {
            const saved = localStorage.getItem("tabletide-theme");
            document.documentElement.dataset.theme = saved === "light" || saved === "dark"
              ? saved
              : window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
          } catch {
            document.documentElement.dataset.theme = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
          }`}
        </Script>
      </body>
    </html>
  );
}
