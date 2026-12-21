"""Build index.html from src/.

The FAQ lives once in src/faq.json and is rendered both as visible <details>
blocks and as FAQPage structured data, so the two can never drift apart.

Usage: python3 tools/build.py
"""
import html
import json
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
SITE = "https://www.aakashremesh.com"
PERSON_ID = f"{SITE}/#person"
TODAY = date.today().isoformat()

UPWORK = "https://www.upwork.com/freelancers/~01dfe8e2fc663ed9ec"
LINKEDIN = "https://www.linkedin.com/in/aakashremesh/"
PORTRAIT_ID = f"{SITE}/#portrait"
PORTRAIT_URL = f"{SITE}/assets/img/aakash-remesh.jpg"

# Official profiles (src/profiles.json). Entries with an empty url are skipped, so adding
# YouTube / Instagram later is one line in that file. They feed the Person sameAs list,
# the visible footer links (rel="me"), the "Where can I find Aakash Remesh online?" FAQ
# and the profile section of llms.txt, so all of them always agree.
profiles = [p for p in json.loads((SRC / "profiles.json").read_text()) if p.get("url")]
PROFILE_URLS = [p["url"] for p in profiles]

faq = json.loads((SRC / "faq.json").read_text())
faq.append({
    "q": "Where can I find Aakash Remesh online?",
    "a": "Aakash Remesh's own website is " + SITE + "/. His official profiles are "
         + "; ".join(f"{p['name']} ({p['url']})" for p in profiles)
         + ". These are the only profiles run by him. This is the Aakash Remesh (spelled R-e-m-e-s-h) who is a bookkeeping and accounting systems consultant based in Kerala, India, not other people with similar names such as Akash Ramesh.",
})
# Client reviews, copied word for word from Upwork (see README → "Adding a testimonial").
testimonials = json.loads((SRC / "testimonials.json").read_text())

SERVICES = [
    ("Sage Intacct Implementation and Support", "Sage Intacct setup, dimensions, multi-entity and intercompany consolidation, bank reconciliation, module configuration and migrations, by a Sage Intacct Certified Accounting Specialist."),
    ("Accounting System Setup", "Chart of Accounts, opening balances, bank feeds and integrations configured from scratch in Sage Intacct, QuickBooks Online, Zoho Books, Xero or NetSuite."),
    ("Accounting Platform Migration", "End-to-end migrations from QuickBooks Desktop, Xero or spreadsheets to cloud accounting, with opening balances validated and history reconciled."),
    ("eCommerce Payout Reconciliation", "Shopify Payments, Amazon, PayPal and Stripe payouts reconciled through A2X and MyWorks, including fees, refunds, reserves and COGS."),
    ("Multi-Entity and Intercompany Accounting", "Due-to/due-from accounts, intercompany eliminations and consolidated reporting for groups with several entities."),
    ("Inventory Accounting", "BOMs, assemblies, COGS tracking and landed costs for manufacturers, wholesalers and dropshippers."),
    ("Month-End Close, Cleanup and Reporting", "Month-end close, catch-up and cleanup projects, SaaS deferred revenue, and Excel MIS models and dashboards."),
]

CREDENTIALS = [
    ("Sage Intacct Certified Accounting Specialist", "Sage University", "2026-12-04", "202917220", "2028-02-01"),
    ("QuickBooks Online Certification, Level 2", "Intuit", "2026-04-28"),
    ("QuickBooks ProAdvisor Academy, Level 1", "Intuit", "2025-05-21"),
    ("QuickBooks Online Certification", "Intuit", "2024-03-10"),
    ("Intuit Enterprise Suite Certification", "Intuit", "2026-04-30"),
    ("Intuit Bookkeeping Certification", "Intuit", None),
    ("Xero Certified Professional, Level 2", "Xero", "2025-09-30"),
    ("Xero Certified Associate, Level 1", "Xero", "2025-09-30"),
    ("Certified Zoho Books Associate", "Zoho Corporation", "2026-05-07"),
    ("Career Essentials in Data Analysis", "Microsoft and LinkedIn", "2023-12-14"),
]

AREAS = [
    {"@type": "Country", "name": "United States"},
    {"@type": "Country", "name": "India"},
    {"@type": "Country", "name": "New Zealand"},
    {"@type": "Place", "name": "Europe"},
]


def credential(name, issuer, date, cred_id=None, expires=None):
    c = {
        "@type": "EducationalOccupationalCredential",
        "name": name,
        "credentialCategory": "certification",
        "recognizedBy": {"@type": "Organization", "name": issuer},
    }
    if date:
        c["dateCreated"] = date
    if cred_id:
        c["identifier"] = cred_id
    if expires:
        c["validUntil"] = expires
    return c


graph = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": "WebSite",
            "@id": f"{SITE}/#website",
            "url": f"{SITE}/",
            "name": "Aakash Remesh",
            "inLanguage": "en",
            "publisher": {"@id": PERSON_ID},
        },
        {
            "@type": "ProfilePage",
            "@id": f"{SITE}/#webpage",
            "url": f"{SITE}/",
            "name": "Aakash Remesh — Accounting Engineer · Sage Intacct Certified",
            "isPartOf": {"@id": f"{SITE}/#website"},
            "about": {"@id": PERSON_ID},
            "mainEntity": {"@id": PERSON_ID},
            "description": "Aakash Remesh sets up, cleans up and migrates QuickBooks Online, Intuit Enterprise Suite, Sage Intacct, NetSuite, Zoho Books and Xero for eCommerce, SaaS, manufacturing and multi-entity businesses.",
            "primaryImageOfPage": {"@id": PORTRAIT_ID},
            "dateModified": TODAY,
            "inLanguage": "en",
        },
        {
            "@type": "ImageObject",
            "@id": PORTRAIT_ID,
            "url": PORTRAIT_URL,
            "contentUrl": PORTRAIT_URL,
            "width": 1200,
            "height": 1200,
            "name": "Aakash Remesh",
            "caption": "Aakash Remesh, bookkeeping and accounting systems consultant",
            "description": "Illustrated portrait of Aakash Remesh, a bookkeeping and accounting systems consultant from Kerala, India.",
            "representativeOfPage": True,
            "about": {"@id": PERSON_ID},
        },
        {
            "@type": "Person",
            "@id": PERSON_ID,
            "name": "Aakash Remesh",
            "givenName": "Aakash",
            "familyName": "Remesh",
            "jobTitle": "Accounting Engineer",
            "alternateName": "Aakash Remesh, Sage Intacct Certified Accounting Specialist",
            "description": "Accounting Engineer and Sage Intacct Certified Accounting Specialist with 8+ years of experience implementing, cleaning up and migrating Sage Intacct, QuickBooks Online, NetSuite, Zoho Books and Xero for eCommerce, SaaS, manufacturing and multi-entity businesses.",
            "url": f"{SITE}/",
            "image": [PORTRAIT_URL, f"{SITE}/assets/img/og-card.jpg"],
            "disambiguatingDescription": "Aakash Remesh (R-e-m-e-s-h), an Accounting Engineer and Sage Intacct Certified Accounting Specialist from Kerala, India: Sage Intacct, QuickBooks Online, NetSuite, Zoho Books and Xero.",
            "mainEntityOfPage": {"@id": f"{SITE}/#webpage"},
            "address": {"@type": "PostalAddress", "addressRegion": "Kerala", "addressCountry": "IN"},
            "worksFor": {"@type": "Organization", "name": "Renocrew Solutions", "url": "https://www.renocrewsolutions.com"},
            "hasOccupation": {
                "@type": "Occupation",
                "name": "Accounting Engineer",
                "occupationalCategory": "13-2011.00 Accountants and Auditors",
                "skills": "Bookkeeping, month-end close, ERP migration, multi-entity accounting, eCommerce reconciliation, inventory accounting",
            },
            "alumniOf": [
                {"@type": "EducationalOrganization", "name": "International Institute of Business Studies"},
                {"@type": "CollegeOrUniversity", "name": "University of Kerala"},
            ],
            "hasCredential": [credential(*c) for c in CREDENTIALS],
            "knowsAbout": [
                "Bookkeeping", "Month-end close", "Chart of Accounts design", "Accounting software migration",
                "Multi-entity accounting", "Intercompany reconciliation", "eCommerce accounting",
                "Shopify payout reconciliation", "Inventory accounting", "SaaS revenue recognition",
                "Sage Intacct", "Sage Intacct implementation", "Sage Intacct dimensions", "Sage Intacct multi-entity consolidation", "Sage Intacct migration", "QuickBooks Online", "Intuit Enterprise Suite", "Oracle NetSuite",
                "Zoho Books", "Xero", "A2X", "MyWorks",
            ],
            "knowsLanguage": ["English", "Hindi", "Malayalam", "Tamil"],
            "makesOffer": [
                {
                    "@type": "Offer",
                    "itemOffered": {
                        "@type": "Service",
                        "name": n,
                        "description": d,
                        "serviceType": n,
                        "provider": {"@id": PERSON_ID},
                        "areaServed": AREAS,
                    },
                }
                for n, d in SERVICES
            ],
            "email": "mailto:info@aakashremesh.com",
            "sameAs": PROFILE_URLS,
        },
        {
            "@type": "ProfessionalService",
            "@id": f"{SITE}/#business",
            "name": "Aakash Remesh — Bookkeeping & Accounting Systems Consulting",
            "url": f"{SITE}/",
            "description": "Remote bookkeeping and accounting systems consulting: setups, migrations, cleanups, eCommerce reconciliation, multi-entity accounting and month-end close in Sage Intacct, QuickBooks Online, Intuit Enterprise Suite, NetSuite, Zoho Books and Xero.",
            "image": f"{SITE}/assets/img/og-card.jpg",
            "logo": f"{SITE}/assets/favicon.svg",
            "email": "info@aakashremesh.com",
            "address": {"@type": "PostalAddress", "addressRegion": "Kerala", "addressCountry": "IN"},
            "areaServed": AREAS,
            "founder": {"@id": PERSON_ID},
            "employee": {"@id": PERSON_ID},
            "knowsLanguage": ["English", "Hindi", "Malayalam", "Tamil"],
            "serviceType": [n for n, _ in SERVICES],
            "sameAs": PROFILE_URLS,
        },
        {
            "@type": "FAQPage",
            "@id": f"{SITE}/#faq",
            "isPartOf": {"@id": f"{SITE}/#webpage"},
            "mainEntity": [
                {"@type": "Question", "name": f["q"], "acceptedAnswer": {"@type": "Answer", "text": f["a"]}}
                for f in faq
            ],
        },
    ],
}

faq_html = "\n".join(
    f"""          <details>
            <summary>{html.escape(f["q"])}</summary>
            <div><p>{html.escape(f["a"])}</p></div>
          </details>"""
    for f in faq
)



def testimonial_card(t):
    stars = max(0, min(5, round(float(t.get("rating", 5)))))
    meta = " · ".join(html.escape(x) for x in (t.get("project"), t.get("date")) if x)
    return f"""          <figure class="quote" data-reveal>
            <p class="quote__stars" aria-label="{stars} out of 5 stars">{"★" * stars}</p>
            <blockquote><p>{html.escape(t["quote"])}</p></blockquote>
            <figcaption><strong>{html.escape(t["name"])}</strong>{f'<span>{meta}</span>' if meta else ''}<span class="quote__src mono">Verified Upwork review</span></figcaption>
          </figure>"""


testimonials_html = (
    '        <div class="quotes">\n' + "\n".join(testimonial_card(t) for t in testimonials) + "\n        </div>"
    if testimonials else ""
)

profile_links = "\n".join(
    f'          <a href="{html.escape(p["url"])}" target="_blank" rel="noopener noreferrer me">{html.escape(p["name"])}<span class="sr-only"> (opens in a new tab)</span></a>'
    for p in profiles
)
page = (SRC / "index.html").read_text()
for key, value in {
    "{{JSONLD}}": json.dumps(graph, indent=2, ensure_ascii=False).replace("</", "<\\/"),
    "{{FAQ}}": faq_html,
    "{{PROFILE_LINKS}}": profile_links,
    "{{TESTIMONIALS}}": testimonials_html,
    "{{SEAL}}": (SRC / "seal.svg").read_text().strip(),
    "{{CONTACT}}": (SRC / "contact.html").read_text().rstrip(),
}.items():
    assert key in page, f"template is missing {key}"
    page = page.replace(key, value)

(ROOT / "index.html").write_text(page)
print(f"index.html built: {len(page) // 1024} KB, {len(faq)} FAQs")

# ---- Blog and sitemap ---------------------------------------------------------
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import blog

blog_urls, blog_llms = blog.build(ROOT, SITE, PERSON_ID, TODAY)
HOME_IMAGES = [
    (PORTRAIT_URL, "Aakash Remesh", "Aakash Remesh, bookkeeping and accounting systems consultant"),
    (f"{SITE}/assets/img/og-card.jpg", "Aakash Remesh, Accounting Systems Consultant", "Aakash Remesh beside the audit seal logo"),
]
SITEMAP = [
    (f"{SITE}/", TODAY),
    (f"{SITE}/assets/Aakash-Remesh-Resume.pdf", "2026-10-07"),
    (f"{SITE}/privacy", "2026-11-11"),
] + blog_urls
(ROOT / "sitemap.xml").write_text(
    '<?xml version="1.0" encoding="UTF-8"?>' + chr(10)
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">' + chr(10)
    + "".join(
        f"  <url>{chr(10)}    <loc>{u}</loc>{chr(10)}    <lastmod>{d}</lastmod>{chr(10)}"
        + ("".join(f"    <image:image>{chr(10)}      <image:loc>{i}</image:loc>{chr(10)}      <image:title>{html.escape(t)}</image:title>{chr(10)}      <image:caption>{html.escape(c)}</image:caption>{chr(10)}    </image:image>{chr(10)}" for i, t, c in HOME_IMAGES) if u == f"{SITE}/" else "")
        + f"  </url>{chr(10)}"
        for u, d in SITEMAP)
    + "</urlset>" + chr(10),
    encoding="utf-8",
)

# ---- Deployable output -------------------------------------------------------
# Vercel serves only public/. Copy the site files there, so src/, tools/,
# tests/ and brand/ are never deployed. Functions live in api/ and deploy separately.
import shutil

OUT = ROOT / "public"
PUBLISH = ["507185732f25fc5fcca8051716304648.txt", "index.html", "404.html", "cancel.html", "privacy.html", "llms.txt", "robots.txt", "sitemap.xml", "blog", "upwork", "favicon.ico", "assets", ".well-known", "apk"]
if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir()
for name in PUBLISH:
    src = ROOT / name
    if src.is_dir():
        shutil.copytree(src, OUT / name)
    elif src.exists():
        shutil.copy2(src, OUT / name)
    else:
        raise SystemExit(f"missing site file: {name}")

# llms.txt (summary for AI assistants) gets the FAQ appended from faq.json,
# so the answers AI tools quote always match the page.
llms = (ROOT / "llms.txt").read_text(encoding="utf-8").rstrip()
llms += "\n\n## Official Profiles (Aakash Remesh)\n\nThese are the only profiles run by Aakash Remesh, the bookkeeping and accounting systems consultant from Kerala, India. Not to be confused with other people named Akash Ramesh or similar.\n\n- Website: " + SITE + "/\n"
for p in profiles:
    llms += f"- {p['name']}: {p['url']}\n"
llms += f"- Portrait image: {PORTRAIT_URL}\n"
llms += "\n## Frequently Asked Questions\n"
for f in faq:
    llms += f"\n### {f['q']}\n\n{f['a']}\n"
llms += blog_llms
llms += f"\n---\nLast updated: {TODAY}\n"
(OUT / "llms.txt").write_text(llms, encoding="utf-8")

print(f"public/ ready: {sum(1 for _ in OUT.rglob('*') if _.is_file())} files")
