// NameLama — keep only namelama.com indexable (R-075, user directive 2026-12-12).
// On the Cloudflare Pages default host (*.pages.dev, incl. preview deployments)
// every response carries X-Robots-Tag: noindex, nofollow and /robots.txt
// disallows all crawling. On namelama.com (and any other custom domain)
// requests pass through completely untouched.
export async function onRequest(context) {
  const url = new URL(context.request.url);
  const host = url.hostname.toLowerCase();
  const isPagesDev = host === "pages.dev" || host.endsWith(".pages.dev");

  if (!isPagesDev) {
    return context.next();
  }

  if (url.pathname === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n", {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  const response = await context.next();
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  // Preserve body stream, status and all other headers (binary/streaming safe).
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
