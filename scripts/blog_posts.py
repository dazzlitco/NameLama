# NameLama blog — article data (R-072 scaffold; zero articles until keyword
# research lands). Adding an article = append one dict to POSTS, then run:
#   python3 scripts/build_blog.py
# That renders blog/<slug>.html, rebuilds blog.html, sitemap.xml, llms.txt.
#
# Fields:
#   slug               URL slug -> /blog/<slug>
#   title              H1 + <title> base (target keyword led)
#   keyword            target keyword (record only, not rendered)
#   meta               meta description (~150 chars, unique)
#   category           one of BLOG_CATEGORIES
#   date               "YYYY-MM-DD" published
#   updated            "YYYY-MM-DD" last updated (optional, defaults to date)
#   read_time          minutes (optional, auto-estimated from body if omitted)
#   intro              hero lede paragraph (also used as index card excerpt)
#   sections           [(heading, html), ...] — html is trusted author markup:
#                      <p>, <ul>/<ol>, <h3>, <blockquote>,
#                      <div class="callout"><p>…</p></div>, <table> supported.
#                      Internal links: use ../<page>.html from articles,
#                      e.g. <a href="../coffee-shop-name-generator.html">.
#   faqs               [(question, answer), ...] (optional; renders FAQ +
#                      FAQPage schema)
#   related_categories [category slugs from categories.py] (optional)
#   related_posts      [blog slugs] (optional)
#   cta_keywords       generator form prefill (optional)
#   cta_desc           brief carried into /app (optional)
#   cta_style          app style default (optional, default "brandable")
#
# Example (commented out — not published):
# dict(slug="how-to-name-a-business", title="How to Name a Business",
#      keyword="how to name a business", meta="…", category="Naming Guides",
#      date="2026-12-15", intro="…",
#      sections=[("Start with the promise", "<p>…</p>")],
#      faqs=[("…?", "…")], related_categories=["coffee-shop"],
#      related_posts=[], cta_keywords="business, brand",
#      cta_desc="…", cta_style="brandable"),

BLOG_CATEGORIES = ["Naming Guides", "Name Ideas", "Branding", "Domains & Trademark"]

POSTS = []
