import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Campus Gear — College Companion",
  description:
    "Your CUIMS portal, past papers, streak, resume, and everything else for college in one backpack.",
};

// Remove the legacy password even on signed-out visits, before applying the theme.
const themeBootstrap = `(function(){
  try { localStorage.removeItem("campusgear_portal_password"); } catch(e) {}
  try {
    var s=localStorage.getItem("campusgear_theme");
    var d=s==="dark"?true:s==="light"?false:window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.add(d?"dark":"light");
  } catch(e) { document.documentElement.classList.add("dark"); }
})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
