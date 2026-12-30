/** @type {import('next').NextConfig} */
const isDev = process.env.NODE_ENV === "development";

// Fail fast if the production API base isn't provided — never ship a localhost
// fallback to Cloudflare Pages.
if (!isDev && !process.env.NEXT_PUBLIC_API_BASE) {
  throw new Error(
    "NEXT_PUBLIC_API_BASE must be set for production builds (e.g. https://campusgear-api.onrender.com)",
  );
}

const nextConfig = {
  // Static export for Cloudflare Pages. Share links (/s/<slug>) are runtime
  // slugs, so Cloudflare rewrites them to the static /s/ shell (see
  // public/_redirects); that page reads the slug from the browser URL and
  // fetches it from the API.
  output: "export",
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
  // Convenience for `next dev`: keep /s/<slug> working locally even though the
  // production build is a static export with only the /s/ shell page.
  ...(isDev
    ? {
        async rewrites() {
          return [
            { source: "/s/:slug", destination: "/s?slug=:slug" },
            { source: "/s/:slug/", destination: "/s?slug=:slug" },
          ];
        },
      }
    : {}),
};

module.exports = nextConfig;
