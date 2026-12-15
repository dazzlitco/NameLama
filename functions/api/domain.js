// GET /api/domain?name=brightnest&tlds=com,io,ai — one name, several TLDs.
// GET /api/domain?names=a,b,c&tlds=com — several names (max 20), for the
// app's background resolution of unknown statuses (R-054).
// .com/.net via Verisign RDAP (authoritative registry). Other TLDs via rdap.org
// bootstrap; anything unconfirmed is returned as "unknown", never guessed.
export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const clean = s => s.toLowerCase().replace(/[^a-z0-9-]/g, "");
  const namesParam = url.searchParams.get("names");
  const names = namesParam
    ? [...new Set(namesParam.split(",").map(clean).filter(Boolean))].slice(0, 20)
    : [clean(url.searchParams.get("name") || "")].filter(Boolean);
  const tlds = (url.searchParams.get("tlds") || "com").split(",").map(s => s.trim()).filter(Boolean).slice(0, 10);
  if (!names.length) return Response.json({ error: "name required" }, { status: 400 });
  async function check(name, tld) {
    const domain = `${name}.${tld}`;
    // R-093 RDAP cache (1h, avail/taken only): whole-pool resolution
    // repeats candidates across sessions; cached answers cost no
    // registry subrequest. Unknown is never cached.
    let cacheReq = null;
    try {
      if (typeof caches !== "undefined") {
        cacheReq = new Request("https://cache.namelama.invalid/rdap/" + domain);
        const hit = await caches.default.match(cacheReq);
        if (hit) {
          const st = (await hit.text()).trim();
          if (st === "avail") return { name, domain, status: "avail", label: "Likely available" };
          if (st === "taken") return { name, domain, status: "taken", label: "Registered" };
        }
      }
    } catch { cacheReq = null; }
    const endpoint = (tld === "com" || tld === "net")
      ? `https://rdap.verisign.com/${tld}/v1/domain/${domain}`
      : `https://rdap.org/domain/${domain}`;
    try {
      const r = await fetch(endpoint, { redirect: "follow", signal: AbortSignal.timeout(6000), headers: { Accept: "application/rdap+json" } });
      const st = r.status === 404 ? "avail" : r.ok ? "taken" : null;
      if (st) {
        if (cacheReq) { try { await caches.default.put(cacheReq, new Response(st, { headers: { "Cache-Control": "public, max-age=3600" } })); } catch {} }
        return { name, domain, status: st, label: st === "avail" ? "Likely available" : "Registered" };
      }
    } catch { /* fall through */ }
    return { name, domain, status: "unknown", label: "Check at registrar" };
  }
  const jobs = [];
  for (const name of names) for (const tld of tlds) jobs.push(check(name, tld));
  const results = await Promise.all(jobs);
  return Response.json({ name: names[0], names, results }, { headers: { "Cache-Control": "public, max-age=300" } });
}
