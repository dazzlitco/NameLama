#!/usr/bin/env python3
"""Render NameLama blog index + articles from blog_posts.py (R-072).
Outputs blog.html + blog/<slug>.html, updates sitemap.xml and llms.txt
(via site_meta, shared with build_categories.py).
Adding an article = append a dict to POSTS in blog_posts.py, re-run this."""
import html, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from blog_posts import POSTS, BLOG_CATEGORIES
from categories import CATEGORIES
from site_meta import write_site_meta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://namelama.com"
GA = """<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-F5JHV3Q32R"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-F5JHV3Q32R');</script>"""

def esc(s): return html.escape(str(s), quote=True)

def strip_tags(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", str(s)))).strip()

def excerpt(post, limit=220):
    """Plain-text card excerpt from intro (intro may be plain text or HTML):
    first paragraph only, truncated at a sentence/word boundary."""
    first = re.split(r"</p\s*>", str(post["intro"]), flags=re.I)[0]
    text = strip_tags(first)
    if len(text) <= limit:
        return text
    cut = text[:limit]
    dot = cut.rfind(". ")
    if dot > limit * 0.5:
        return cut[:dot + 1]
    return cut.rsplit(" ", 1)[0].rstrip(",;:") + "…"

def lede_html(post):
    """Hero lede: render intro as HTML when it contains markup (preserving
    internal links), escaped plain text otherwise. R-074."""
    intro = str(post["intro"]).strip()
    if re.search(r"<[a-z][^>]*>", intro, re.I):
        return f'<div class="lede">{intro}</div>'
    return f'<p class="lede">{esc(intro)}</p>'
def cat_by_slug(s): return next(c for c in CATEGORIES if c["slug"] == s)
def post_by_slug(s): return next(p for p in POSTS if p["slug"] == s)

def header(p):
    return f"""<header><div class="nav"><a class="logo" href="{p}index.html" aria-label="NameLama home"><img class="logo-img" src="/brand/logo" alt="NameLama" width="660" height="123"></a>
<nav class="navlinks"><a href="{p}name-generators.html">Name Generators</a><a href="{p}blog.html">Blog</a><a href="{p}create-logo.html">Logo Maker</a><a href="{p}domain-search.html">Domain Search</a></nav>
<a class="btn" href="{p}app.html">Start naming →</a></div></header>"""

def footer(p):
    return f"""<footer>
  <div class="foot-grid">
    <div class="foot-brand">
      <a class="logo" href="{p}index.html" aria-label="NameLama home"><img class="logo-img" src="/brand/logo-light" alt="NameLama" width="660" height="123"></a>
      <p>NameLama is a free AI business name generator to help brand owners, developed by <a href="https://dazzlit.com" target="_blank" rel="noopener" style="color:#B5EA29;font-weight:600">Dazzlit</a> team.</p>
    </div>
    <div class="foot-col"><h4>Product</h4>
      <a href="{p}app.html">Name Generator</a>
      <a href="{p}domain-search.html">Domain Search</a>
      <a href="{p}create-logo.html">Logo Maker</a>
    </div>
    <div class="foot-col"><h4>Explore</h4>
      <a href="{p}index.html#why">Why a branded name?</a>
      <a href="{p}index.html#concepts">Brand concepts</a>
      <a href="{p}index.html#styles">Naming styles</a>
      <a href="{p}index.html#demo">Live demo</a>
      <a href="{p}blog.html">Blog &amp; Guides</a>
    </div>
    <div class="foot-col"><h4>Popular Generators</h4>
      <a href="{p}coffee-shop-name-generator.html">Coffee Shop Name Generator</a>
      <a href="{p}restaurant-name-generator.html">Restaurant Name Generator</a>
      <a href="{p}clothing-brand-name-generator.html">Clothing Brand Name Generator</a>
      <a href="{p}bakery-name-generator.html">Bakery Name Generator</a>
      <a href="{p}salon-name-generator.html">Salon Name Generator</a>
      <a href="{p}tech-startup-name-generator.html">Tech Startup Name Generator</a>
      <a href="{p}etsy-shop-name-generator.html">Etsy Shop Name Generator</a>
      <a href="{p}youtube-channel-name-generator.html">YouTube Channel Name Generator</a>
      <a href="{p}name-generators.html">All 130 Name Generators&nbsp;→</a>
    </div>
    <div class="foot-col"><h4>Legal</h4>
      <a href="{p}privacy.html">Privacy Policy</a>
      <a href="{p}terms.html">Terms of Service</a>
    </div>
  </div>
  <div class="foot-bar"><div class="foot-bar-in">
    <span>© 2026 NameLama. All rights reserved.</span>
    <span>Domain checks via Verisign RDAP · Trademark screen is a quick first check, not legal clearance.</span>
  </div></div>
</footer>"""

def head(title, desc, url, schema, p, og_type="website"):
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#074539">
<title>{esc(title)}</title><meta name="description" content="{esc(desc)}">
<link rel="canonical" href="{url}"><meta property="og:type" content="{og_type}"><meta property="og:site_name" content="NameLama"><meta property="og:title" content="{esc(title)}"><meta property="og:description" content="{esc(desc)}"><meta property="og:url" content="{url}"><meta property="og:image" content="{BASE}/og-image?v=2"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="{esc(title)}"><meta name="twitter:description" content="{esc(desc)}"><meta name="twitter:image" content="{BASE}/og-image?v=2">
<script type="application/ld+json">{json.dumps(schema)}</script>
{GA}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=Space+Grotesk:wght@500;600;700&display=swap"><link rel="icon" type="image/png" sizes="512x512" href="/favicon.png"><link rel="apple-touch-icon" href="/favicon.png"><link rel="stylesheet" href="{p}styles.css?v=80"><link rel="stylesheet" href="{p}pages.css?v=80"><link rel="stylesheet" href="{p}blog.css?v=80"></head>
<body>
{header(p)}
"""

MONTHS = "January February March April May June July August September October November December".split()
def fmt_date(d):
    y, m, day = d.split("-")
    return f"{int(day)} {MONTHS[int(m)-1]} {y}"

def read_time(post):
    if post.get("read_time"):
        return post["read_time"]
    words = len(re.sub(r"<[^>]+>", " ", post["intro"] + " " +
                       " ".join(h + " " + b for h, b in post["sections"])).split())
    return max(2, round(words / 200))

def card(post, p):
    return (f'<a class="blog-card" data-cat="{esc(post["category"])}" href="{p}blog/{post["slug"]}.html">'
            f'<span class="blog-cat">{esc(post["category"])}</span>'
            f'<h2>{esc(post["title"])}</h2><p>{esc(excerpt(post))}</p>'
            f'<span class="blog-meta">{fmt_date(post["date"])} · {read_time(post)} min read</span></a>')

def cta_block(post, p):
    kw = post.get("cta_keywords", "")
    desc = post.get("cta_desc", "")
    style = post.get("cta_style", "brandable")
    hidden = ""
    if desc:
        hidden += f'<input type="hidden" name="desc" value="{esc(desc)}">'
    if style:
        hidden += f'<input type="hidden" name="style" value="{esc(style)}">'
    return f"""<div class="article-cta">
    <h2>Generate names that fit your business</h2>
    <p>Free AI name generator — best-fit names first, live .com availability and a logo preview on every card.</p>
    <form class="cat-form" action="{p}app.html" method="get">
      <input name="keywords" value="{esc(kw)}" placeholder="Enter keywords, e.g. coffee delivery" aria-label="Keywords for your business">
      {hidden}
      <button class="btn cat-go" type="submit">Start naming →</button>
    </form>
    <p class="cat-cta-links"><a href="{p}name-generators.html">Name generators by category</a> · <a href="{p}create-logo.html">Logo Maker</a> · <a href="{p}domain-search.html">Domain Search</a></p>
  </div>"""

def index_page():
    url = f"{BASE}/blog"
    title = "Blog — Naming Guides & Name Ideas | NameLama"
    desc = ("Naming guides, category name ideas, branding advice and domain & "
            "trademark explainers from the NameLama team — paired with a free "
            "AI business name generator.")
    schema = [
      {"@context":"https://schema.org","@type":"Blog","name":"NameLama Blog",
       "url":url,"description":desc,
       "publisher":{"@type":"Organization","name":"NameLama","url":BASE+"/"}},
      {"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
        {"@type":"ListItem","position":1,"name":"NameLama","item":BASE+"/"},
        {"@type":"ListItem","position":2,"name":"Blog","item":url}]},
    ]
    if POSTS:
        schema.append({"@context":"https://schema.org","@type":"ItemList","itemListElement":[
            {"@type":"ListItem","position":i+1,"name":p["title"],
             "url":f"{BASE}/blog/{p['slug']}"} for i, p in enumerate(POSTS)]})
    chips = ['<button class="blog-chip on" data-filter="all" type="button">All guides</button>']
    chips += [f'<button class="blog-chip" data-filter="{esc(c)}" type="button">{esc(c)}</button>'
              for c in BLOG_CATEGORIES]
    if POSTS:
        body = ('<div class="blog-grid">' +
                "".join(card(p, "") for p in POSTS) + "</div>"
                '<p class="blog-none" id="blog-none">No guides in this category yet — '
                'try another, or generate names below.</p>')
    else:
        popular = ["coffee-shop", "restaurant", "clothing-brand", "bakery",
                   "salon", "tech-startup", "etsy-shop", "youtube-channel"]
        rels = "".join(
            f'<a class="cat-rel" href="{s}-name-generator.html">'
            f'{esc(cat_by_slug(s)["title"])} Name Generator →</a>' for s in popular)
        body = f"""<div class="blog-empty">
    <h2>First guides in production</h2>
    <p>We're writing practical naming guides, category name-ideas lists and
    domain &amp; trademark explainers — the same fit-first thinking behind the
    generator. The first articles land here shortly.</p>
    <p>Meanwhile, start naming: pick a generator tuned to your business type,
    with keywords and style prefilled.</p>
    <div class="cat-rels">{rels}</div>
    <p style="margin-top:22px"><a class="btn cat-go" href="name-generators.html">Browse all 130 name generators →</a></p>
  </div>"""
    filter_js = """<script>
document.querySelectorAll('.blog-chip').forEach(function(chip){
  chip.addEventListener('click',function(){
    document.querySelectorAll('.blog-chip').forEach(function(c){c.classList.remove('on')});
    chip.classList.add('on');
    var f=chip.getAttribute('data-filter'),shown=0;
    document.querySelectorAll('.blog-card').forEach(function(card){
      var ok=(f==='all'||card.getAttribute('data-cat')===f);
      card.style.display=ok?'':'none'; if(ok)shown++;
    });
    var none=document.getElementById('blog-none');
    if(none)none.style.display=shown?'none':'block';
  });
});
</script>"""
    return head(title, desc, url, schema, "") + f"""
<section class="page-hero blog-hero">
  <p class="cat-crumb"><a href="index.html">Home</a> · Blog</p>
  <h1>The NameLama Blog</h1>
  <p>Naming guides, name ideas and branding know-how — written to help you choose a name that fits, checks out, and lasts.</p>
  <div class="blog-chips">{''.join(chips)}</div>
</section>
<main class="blog-main">{body}</main>
{footer("")}
{filter_js}
</body></html>
"""

def article_page(post):
    p = "../"
    url = f"{BASE}/blog/{post['slug']}"
    title = f"{post['title']} | NameLama"
    schema = [
      {"@context":"https://schema.org","@type":"Article","headline":post["title"],
       "description":post["meta"],"url":url,"inLanguage":"en",
       "datePublished":post["date"],
       "dateModified":post.get("updated") or post["date"],
       "author":{"@type":"Organization","name":"NameLama Team","url":BASE+"/blog"},
       "publisher":{"@type":"Organization","name":"NameLama","url":BASE+"/",
                    "logo":{"@type":"ImageObject","url":BASE+"/brand/icon"}},
       "image":BASE+"/og-image?v=2",
       "mainEntityOfPage":{"@type":"WebPage","@id":url}},
      {"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
        {"@type":"ListItem","position":1,"name":"NameLama","item":BASE+"/"},
        {"@type":"ListItem","position":2,"name":"Blog","item":BASE+"/blog"},
        {"@type":"ListItem","position":3,"name":post["title"],"item":url}]},
    ]
    faqs = post.get("faqs") or []
    if faqs:
        schema.append({"@context":"https://schema.org","@type":"FAQPage","mainEntity":[
            {"@type":"Question","name":q,
             "acceptedAnswer":{"@type":"Answer","text":a}} for q, a in faqs]})
    sections = "".join(f"<h2>{esc(h)}</h2>{body}" for h, body in post["sections"])
    faq_html = ""
    if faqs:
        items = "".join(f"<details><summary>{esc(q)}</summary><p>{esc(a)}</p></details>"
                        for q, a in faqs)
        faq_html = f'<h2>Frequently asked questions</h2><div class="article-faq">{items}</div>'
    rel_cats = post.get("related_categories") or []
    rel_html = ""
    if rel_cats:
        pills = "".join(
            f'<a class="cat-rel" href="{p}{s}-name-generator.html">'
            f'{esc(cat_by_slug(s)["title"])} Name Generator →</a>' for s in rel_cats)
        rel_html = f'<h2>Related name generators</h2><div class="cat-rels">{pills}</div>'
    rel_posts = [post_by_slug(s) for s in (post.get("related_posts") or [])
                 if any(q["slug"] == s for q in POSTS)]
    related_html = ""
    if rel_posts:
        related_html = ('<section class="article-related"><h2>Keep reading</h2>'
                        '<div class="blog-grid">' +
                        "".join(card(q, p) for q in rel_posts) + "</div></section>")
    updated = post.get("updated")
    meta_line = (f'By <b>NameLama Team</b> · {fmt_date(post["date"])} · '
                 f'{read_time(post)} min read')
    if updated and updated != post["date"]:
        meta_line += f' · Updated {fmt_date(updated)}'
    return head(title, post["meta"], url, schema, p, og_type="article") + f"""
<section class="page-hero article-hero"><div class="wrap">
  <p class="cat-crumb"><a href="{p}index.html">Home</a> · <a href="{p}blog.html">Blog</a> · {esc(post['category'])}</p>
  <span class="article-cat">{esc(post['category'])}</span>
  <h1>{esc(post['title'])}</h1>
  {lede_html(post)}
  <p class="article-meta">{meta_line}</p>
</div></section>
<main class="article-body">
{sections}
{cta_block(post, p)}
{faq_html}
{rel_html}
</main>
{related_html}
{footer(p)}
</body></html>
"""

def main():
    for post in POSTS:
        assert post["category"] in BLOG_CATEGORIES, post["slug"]
    open(os.path.join(ROOT, "blog.html"), "w").write(index_page())
    blog_dir = os.path.join(ROOT, "blog")
    if POSTS:
        os.makedirs(blog_dir, exist_ok=True)
    for post in POSTS:
        open(os.path.join(blog_dir, f"{post['slug']}.html"), "w").write(article_page(post))
    n = write_site_meta(CATEGORIES, POSTS)
    print(f"built blog index + {len(POSTS)} article(s), sitemap {n} urls")

if __name__ == "__main__":
    main()
