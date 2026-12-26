#!/usr/bin/env python3
"""Dependency-free Markdown renderer for Phooey's documented subset. Strict validation."""
from pathlib import Path
from html import escape
from html.parser import HTMLParser
import argparse,json,re,shutil,sys
from urllib.parse import urlsplit,unquote

ROOT=Path(__file__).resolve().parents[1]; DOC=ROOT/'docs'; OUT=ROOT/'site'
NAV=[
('Start here',[('Home','index.md'),('SimpleFIN setup','simplefin.md'),('Connect an AI assistant','mcp.md'),('Troubleshooting','troubleshooting.md')]),
('Budget',[('Getting started','budget/index.md'),('Create a budget','budget/create-a-budget.md'),('Savings envelopes','budget/savings-envelopes.md'),('Connect a bank','budget/bank-sync.md'),('Link transactions','budget/link-transactions.md'),('Import a CSV','budget/import-csv.md'),('Use MCP','budget/mcp.md')]),
('Finance',[('Getting started','finance/index.md'),('Connect a bank','finance/bank-sync.md'),('Link transactions','finance/link-transactions.md'),('Import a CSV','finance/import-csv.md'),('Use MCP','finance/mcp.md')]),
('Invoicer',[('Getting started','invoicer/index.md'),('Create an invoice','invoicer/create-invoice.md'),('Preview and download','invoicer/preview-download.md'),('Use MCP','invoicer/mcp.md')])]
URLS={p:('/'+p[:-8] if p.endswith('index.md') else '/'+p[:-3]+'/') for g,items in NAV for _,p in items}
assert URLS['index.md']=='/' and URLS['budget/index.md']=='/budget/'
PAGES={str(p.relative_to(DOC)):p.read_text() for p in DOC.rglob('*.md')}
assert set(URLS)==set(PAGES),('Missing navigation',set(PAGES)^set(URLS))
def e(x):return escape(str(x),quote=True)
def slug(x):return re.sub(r'[^a-z0-9 -]','',x.lower()).strip().replace(' ','-')
def dest(path,href):
    u=urlsplit(href)
    if u.scheme:
        if u.scheme not in ('http','https','mailto'):raise ValueError('Unsupported scheme '+href)
        return href
    if not u.path:return href
    resource=(DOC/path).parent/u.path
    resolved=resource.resolve().relative_to(DOC.resolve()).as_posix()
    if resolved.endswith('.md'):
        assert resolved in PAGES,(path,href)
        return URLS[resolved]+(('#'+u.fragment) if u.fragment else '')
    assert resource.is_file(),(path,href)
    return '/'+resolved
def inline(path,s):
    # Structured tokens processed before escaping. No raw HTML, trusted template only.
    pattern=r'(!?\[[^\]\n]+\]\([^\)\n]+\)|\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|(?<!\*)\*[^*\n]+\*)'
    chunks=re.split(pattern,s)
    result=[]
    for chunk in chunks:
        m=re.fullmatch(r'(!?)\[([^\]]+)\]\(([^)]+)\)',chunk)
        if m:
            image,label,href=m.groups(); url=dest(path,href)
            if image:
                result.append(f'<a class="screenshot-link" href="{e(url)}" aria-label="Open full-size screenshot: {e(label)}"><img src="{e(url)}" alt="{e(label)}" loading="eager" decoding="async"></a>')
            else:result.append(f'<a href="{e(url)}">{e(label)}</a>')
        elif chunk.startswith('``') or chunk.startswith('`') and chunk.endswith('`'): result.append(f'<code>{e(chunk.strip("`"))}</code>')
        elif chunk.startswith('**') and chunk.endswith('**'):result.append(f'<strong>{e(chunk[2:-2])}</strong>')
        elif chunk.startswith('*') and chunk.endswith('*'):result.append(f'<em>{e(chunk[1:-1])}</em>')
        else:result.append(e(chunk))
    return ''.join(result)
def render(path,md):
    lines=md.splitlines();html=[];toc=[];title=None;i=0;paragraph=[];seen=set()
    def flush():
        if paragraph:
            html.append('<p>'+inline(path,' '.join(paragraph))+'</p>');paragraph.clear()
    while i<len(lines):
        line=lines[i].strip()
        if not line:flush();i+=1;continue
        if line.startswith('```'):
            flush();lang=line[3:];i+=1;body=[]
            while i<len(lines) and lines[i].strip()!='```':body.append(lines[i]);i+=1
            assert i<len(lines),(path,'unclosed fence')
            html.append(f'<pre><code class="language-{e(lang)}">{e(chr(10).join(body))}</code></pre>')
        elif re.match(r'^#{1,4} ',line):
            flush(); h,t=line.split(' ',1);lvl=len(h);id=slug(t)
            assert id and id not in seen,(path,'duplicate heading',id);seen.add(id)
            if lvl==1:assert title is None;title=t
            else:toc.append((lvl,t,id))
            html.append(f'<h{lvl} id="{id}">{inline(path,t)}</h{lvl}>')
        elif line.startswith('|'):
            flush();rows=[]
            while i<len(lines) and lines[i].strip().startswith('|'):
                rows.append([v.strip() for v in lines[i].strip().strip('|').split('|')]);i+=1
            assert len(rows)>2 and all(re.fullmatch(r':?-+:?',v) for v in rows[1]),(path,'invalid table')
            assert all(len(r)==len(rows[0]) for r in rows)
            header=''.join('<th scope="col">'+inline(path,v)+'</th>' for v in rows[0])
            body=''.join('<tr>'+''.join('<td>'+inline(path,v)+'</td>' for v in row)+'</tr>' for row in rows[2:])
            if path=='index.md':
                cards=[]
                for row in rows[2:]:
                    label,href=re.fullmatch(r'\[([^\]]+)\]\(([^)]+)\)',row[0]).groups()
                    cards.append(f'<a class="product-card card-{e(label.lower())}" href="{e(dest(path,href))}"><span class="product-icon" aria-hidden="true">{e(label[0])}</span><strong>{e(label)}</strong><span>{inline(path,row[1])}</span><small>Explore guides →</small></a>')
                html.append('<div class="product-grid">'+''.join(cards)+'</div>')
            else:
                html.append('<div class="table-scroll" tabindex="0" aria-label="Table"><table><thead><tr>'+header+'</tr></thead><tbody>'+body+'</tbody></table></div>')
            continue
        elif re.match(r'^(\d+\. |[-*] )',line):
            flush();ordered=line[0].isdigit();tag='ol' if ordered else 'ul';pattern=r'^\d+\. ' if ordered else r'^[-*] ';items=[]
            while i<len(lines) and re.match(pattern,lines[i].strip()):
                items.append('<li>'+inline(path,re.sub(pattern,'',lines[i].strip()))+'</li>');i+=1
            start=re.match(r'^(\d+)\.',line)
            html.append('<'+tag+(f' start="{start[1]}"' if ordered and start and start[1]!='1' else '')+'>'+''.join(items)+'</'+tag+'>');continue
        elif line.startswith('!['):
            flush();html.append('<figure>'+inline(path,line)+'</figure>')
        elif line.startswith('**Where to click:**'):
            flush();html.append('<p class="click-guide">'+inline(path,line)+'</p>')
        else:paragraph.append(line)
        i+=1
    flush();assert title,path
    return title,''.join(html),toc

def sidebar(path):
    sections=[]
    for group,items in NAV:
        links=[]
        for label,p in items:
            current=' aria-current="page"' if path==p else ''
            links.append(f'<a href="{URLS[p]}"{current}>{e(label)}</a>')
        sections.append(f'<section class="nav-group"><h2>{e(group)}</h2>{"".join(links)}</section>')
    return ''.join(sections)

def template(path,title,body,toc):
    g=next((group for group,items in NAV for _,p in items if p==path),'Start here')
    breadcrumb='<a href="/">Help center</a>'+ (f'<span aria-hidden="true">/</span><a href="/{g.lower()}/">{g}</a>' if g in ('Budget','Finance','Invoicer') else '')
    toclinks=''.join(f'<a class="indent-{level}" href="#{id}">{e(t)}</a>' for level,t,id in toc)
    guide_links=''
    if path!='index.md':
        items=next(items for group,items in NAV if group==g)
        index=[p for label,p in items].index(path)
        if index<len(items)-1:
            label,p=items[index+1];guide_links=f'<a class="next-guide" href="{URLS[p]}"><span>Next guide</span><strong>{e(label)} →</strong></a>'
    return f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Learn how to use Phooey Budget, Finance, and Invoicer."><meta name="theme-color" content="#fbfaf8"><title>{e(title)} · Phooey! Help</title><link rel="stylesheet" href="/assets/help.css"><script defer src="/assets/help.js"></script></head>
<body data-section="{e(g.lower())}"><a class="skip" href="#main">Skip to content</a>
<header class="topbar"><div class="header-inner"><div class="brand"><a href="https://phooey.foo/" aria-label="Phooey home">phooey<span>!</span></a><small><a href="/">help</a></small></div><button class="menu-toggle" id="menu-toggle" type="button" aria-expanded="false" aria-controls="sidebar">☰ <span>Menu</span></button><form class="search" action="/search/" role="search"><label class="sr-only" for="query">Search guides</label><input id="query" name="q" type="search" placeholder="Search guides…" autocomplete="off"><button type="submit">Search</button></form><a class="back" href="https://phooey.foo/">phooey.foo ↗</a></div></header>
<div class="layout"><aside id="sidebar" class="sidebar" aria-label="Documentation navigation"><nav>{sidebar(path)}</nav></aside>
<main id="main"><nav aria-label="Breadcrumb" class="breadcrumbs">{breadcrumb}</nav><article>{body}</article>{guide_links}<footer>© <a href="https://phooey.foo/">Phooey!</a> · <a href="/troubleshooting/">Troubleshooting</a> · <a href="https://legal.phooey.foo/contact/">Contact</a> · <a href="https://legal.phooey.foo/privacy/">Privacy policy</a> · <a href="https://legal.phooey.foo/terms/">Terms of service</a></footer></main>
<aside class="toc" aria-label="On this page">{'<p>On this page</p>'+toclinks if toclinks and path!='index.md' else ''}</aside></div>
</body></html>'''

class Validator(HTMLParser):
    def __init__(self):super().__init__();self.ids=set();self.refs=[]
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if 'id' in attrs:
            assert attrs['id'] not in self.ids,attrs['id'];self.ids.add(attrs['id'])
        for ref in ('href','src','action'):
            if ref in attrs:self.refs.append(attrs[ref])
        if tag=='img':assert attrs.get('alt'),'missing alt'

def build():
    stage=ROOT/'site-build-tmp'
    if stage.exists():shutil.rmtree(stage)
    stage.mkdir();(stage/'assets').mkdir()
    for f in (DOC/'assets').iterdir():shutil.copy2(f,stage/'assets'/f.name)
    for f in (ROOT/'theme').iterdir():shutil.copy2(f,stage/'assets'/f.name)
    index=[];parsed={}
    for p,md in PAGES.items():
        title,body,toc=render(p,md);page=stage/URLS[p].lstrip('/')/'index.html';page.parent.mkdir(parents=True,exist_ok=True)
        page.write_text(template(p,title,body,toc))
        index.append({'title':title,'url':URLS[p],'section':next(g for g,items in NAV if any(name==p for _,name in items)),'text':re.sub(r'[\[\]#*|]',' ',md)})
    search=stage/'search/index.html';search.parent.mkdir()
    search.write_text(template('index.md','Search guides','<h1 id="search-guides">Search guides</h1><p id="search-status" role="status">Enter a term in the search box.</p><div id="results"></div><noscript>Search needs JavaScript. Browse guides in the navigation.</noscript>',[]))
    (stage/'assets/search-index.json').write_text(json.dumps(index,ensure_ascii=False))
    (stage/'404.html').write_text(template('index.md','Page not found','<h1 id="not-found">Page not found</h1><p>Return to the <a href="/">help center</a> or search for a guide.</p>',[]))
    (stage/'sitemap.xml').write_text('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+''.join('<url><loc>https://docs.phooey.foo'+e(url)+'</loc></url>' for url in URLS.values())+'</urlset>')
    (stage/'robots.txt').write_text('User-agent: *\nDisallow: /search/\nSitemap: https://docs.phooey.foo/sitemap.xml\n')
    (stage/'_headers').write_text('/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: DENY\n  Content-Security-Policy: default-src \'self\'; img-src \'self\'; style-src \'self\'; script-src \'self\'; object-src \'none\'; base-uri \'none\'; frame-ancestors \'none\'\n')
    for f in stage.rglob('*.html'):
        v=Validator();v.feed(f.read_text());parsed[f]=v
    count=0
    for f,v in parsed.items():
        for ref in v.refs:
            u=urlsplit(ref)
            if u.scheme or u.netloc:continue
            dest=stage/unquote(u.path.lstrip('/')) if u.path else f
            if dest.is_dir():dest/= 'index.html'
            assert dest.exists(),(str(f.relative_to(stage)),ref)
            if u.fragment:assert dest in parsed and u.fragment in parsed[dest].ids,(str(f.relative_to(stage)),ref)
            count+=1
    if OUT.exists():shutil.rmtree(OUT)
    stage.rename(OUT)
    print(f'STRICT OK: {len(PAGES)} articles + search + 404; {count} internal links and assets; {len(index)} indexed articles.')
if __name__=='__main__':build()
