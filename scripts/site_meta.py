"""Shared sitemap.xml + llms.txt writer (R-072).

Both build_categories.py and build_blog.py call write_site_meta() so neither
rebuild can wipe the other's URLs/sections."""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://namelama.com"
BLOG_INDEX_LASTMOD = "2026-12-12"


def write_site_meta(categories, posts):
    urls = [("/", "1.0", "weekly", "2026-12-10"), ("/app", "0.9", "weekly", "2026-12-10"),
            ("/name-generators", "0.9", "weekly", "2026-12-10"),
            ("/blog", "0.8", "weekly", BLOG_INDEX_LASTMOD),
            ("/create-logo", "0.8", "monthly", "2026-12-10"),
            ("/domain-search", "0.8", "monthly", "2026-12-10")]
    urls += [(f"/{c['slug']}-name-generator", "0.8", "monthly", "2026-12-10")
             for c in categories]
    urls += [(f"/blog/{p['slug']}", "0.7", "monthly", p.get("updated") or p["date"])
             for p in posts]
    urls += [("/privacy", "0.3", "yearly", "2026-12-10"),
             ("/terms", "0.3", "yearly", "2026-12-10")]
    sm = ['<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for u, pr, cf, lm in urls:
        sm += ["  <url>", f"    <loc>{BASE}{u}</loc>",
               f"    <lastmod>{lm}</lastmod>",
               f"    <changefreq>{cf}</changefreq>",
               f"    <priority>{pr}</priority>", "  </url>"]
    sm.append("</urlset>")
    open(os.path.join(ROOT, "sitemap.xml"), "w").write("\n".join(sm) + "\n")

    llms = open(os.path.join(ROOT, "llms.txt")).read()
    for marker in ("\n## Blog\n", "\n## Name generators by category\n"):
        if marker in llms:
            llms = llms.split(marker)[0].rstrip() + "\n"
    lines = ["## Blog", "",
             f"- [NameLama Blog]({BASE}/blog): Naming guides, name ideas, branding, "
             "and domain & trademark explainers from the NameLama team."]
    for p in posts:
        lines.append(f"- [{p['title']}]({BASE}/blog/{p['slug']}): {p['meta']}")
    lines += ["", "## Name generators by category", "",
              f"- [Name Generators by Category]({BASE}/name-generators): Index of "
              "category name generators, each with prefilled keywords, example "
              "names, naming tips and FAQs."]
    for c in categories:
        lines.append(f"- [{c['title']} Name Generator]({BASE}/{c['slug']}-name-generator): "
                     f"Brandable {c['title'].lower()} names ranked by fit with live .com availability.")
    open(os.path.join(ROOT, "llms.txt"), "w").write(
        llms.rstrip() + "\n\n" + "\n".join(lines) + "\n")
    return len(urls)
