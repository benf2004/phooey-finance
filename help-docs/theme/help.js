'use strict';
const toggle=document.getElementById('menu-toggle'),sidebar=document.getElementById('sidebar');
if(toggle&&sidebar){toggle.addEventListener('click',()=>{const open=toggle.getAttribute('aria-expanded')!=='true';toggle.setAttribute('aria-expanded',String(open));sidebar.dataset.open=String(open);});}
const params=new URLSearchParams(location.search),raw=(params.get('q')||'').trim().slice(0,120),query=document.getElementById('query'),results=document.getElementById('results'),status=document.getElementById('search-status');
if(query&&raw)query.value=raw;
if(results&&status&&raw){const tokens=raw.toLowerCase().split(/\s+/).filter(Boolean);status.textContent='Searching…';
fetch('/assets/search-index.json').then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
const matches=data.map(page=>{const title=page.title.toLowerCase(),section=page.section.toLowerCase(),text=page.text.toLowerCase();let score=0;for(const token of tokens){if(title.includes(token))score+=10;if(section.includes(token))score+=4;if(text.includes(token))score+=1;else if(!title.includes(token)&&!section.includes(token))return {score:0};}return {...page,score};}).filter(p=>p.score>0).sort((a,b)=>b.score-a.score);
status.textContent=matches.length?matches.length+' guide'+(matches.length===1?'':'s')+' found for “'+raw+'”.':'No matching guides. Try a shorter search or browse the navigation.';
for(const page of matches){const a=document.createElement('a');a.className='result';a.href=page.url;const group=document.createElement('small');group.textContent=page.section;const title=document.createElement('strong');title.textContent=page.title;const desc=document.createElement('p');const cleaned=page.text.replace(/\s+/g,' ').trim();const pos=Math.max(0,cleaned.toLowerCase().indexOf(tokens[0]));desc.textContent=(pos>30?'…':'')+cleaned.slice(Math.max(0,pos-30),Math.max(0,pos-30)+160)+'…';a.append(group,title,desc);results.append(a);}
}).catch(()=>{status.textContent='Search is temporarily unavailable. Use the guide navigation instead.';});}
