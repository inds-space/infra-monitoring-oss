// Presentation layer for the three status-monitoring surfaces.
//
// The visual language is a recreation of Better Stack's status page and
// operations console: 13px Inter base, 860px status container, 12px cards with
// a 3% shadow, pill status badges, and the 90/60/30-day uptime tick bar.
// Design tokens below were measured from status.betterstack.com; icons and
// markup are our own. Branding stays IND's Space.
//
// Everything is inlined because the page CSP is
// `default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`
// — no external stylesheet, font, or script may be loaded.

const FONT = 'Inter,"SF Pro Text",ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans",sans-serif';

const TOKENS = `
:root{
  --font:${FONT};
  --n40:#f5f5f7;--n60:#eeeff2;--n80:#e2e4e9;--n100:#a7acbb;--n200:#8a91a5;
  --n300:#70778c;--n500:#424757;--n600:#2d313c;--n700:#21242d;--n800:#191c24;--n900:#0f121a;
  --green:#059669;--yellow:#d97706;--red:#b91c1c;--blue:#0369a1;
  --green-soft:rgba(5,150,105,.2);--yellow-soft:rgba(217,119,6,.2);
  --red-soft:rgba(185,28,28,.2);--blue-soft:rgba(3,105,161,.2);
  --bg:#fff;--panel:#fff;--raised:var(--n40);
  --line:var(--n80);--line-soft:rgba(226,228,233,.5);
  --text:var(--n300);--heading:var(--n800);--dim:var(--n200);
  --hover:var(--n40);--chip:var(--n60);--idle:var(--n80);
  --shadow:0 4px 7px 0 rgba(0,0,0,.03);
  --pop:0 6px 22px rgba(15,18,26,.12);
  --accent-bg:var(--n800);--accent-fg:#fff;
  --chart:#0ea5e9;
}
@media(prefers-color-scheme:dark){:root{
  --bg:var(--n900);--panel:var(--n800);--raised:var(--n800);
  --line:var(--n700);--line-soft:var(--n700);
  --text:var(--n200);--heading:#fff;--dim:var(--n200);
  --hover:var(--n700);--chip:var(--n600);--idle:var(--n500);
  --shadow:0 4px 7px 0 rgba(0,0,0,.25);
  --pop:0 6px 22px rgba(0,0,0,.5);
  --accent-bg:#fff;--accent-fg:var(--n900);
  --chart:#38bdf8;
}}
`;

const BASE = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:400 13px/1.5 var(--font);-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,p,figure{margin:0}
a{color:inherit;text-decoration:none}
button{font:inherit;color:inherit;cursor:pointer}
:focus-visible{outline:2px solid var(--blue);outline-offset:2px;border-radius:4px}
.hl{color:var(--heading)}
.dim{color:var(--dim)}
.fw5{font-weight:500}.fw6{font-weight:600}.fw7{font-weight:700}
.t-sm{font-size:12px}
.t-lg{font-size:15px}
.h-lg{font-size:32px;line-height:1.1;font-weight:700;color:var(--heading);letter-spacing:-.01em}
.h-sm{font-size:22px;line-height:1.1;font-weight:700;color:var(--heading)}
.mono{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;font-size:12px}
.ico{width:18px;height:18px;flex-shrink:0}
.ok{color:var(--green)}.warn{color:var(--yellow)}.bad{color:var(--red)}.info{color:var(--blue)}.idle{color:var(--idle)}
.truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
[hidden]{display:none!important}
`;

// Status glyph sprite. Filled disc plus a knocked-out mark in the surface
// colour, so the icon reads on both light and dark panels.
const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
<symbol id="i-operational" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M5.7 9.2 7.9 11.4 12.3 6.2" fill="none" stroke="var(--panel)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-degraded" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M9 5.4v4.3" fill="none" stroke="var(--panel)" stroke-width="1.5" stroke-linecap="round"/><circle cx="9" cy="12" r=".95" fill="var(--panel)"/></symbol>
<symbol id="i-downtime" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M9 5.4v4.3" fill="none" stroke="var(--panel)" stroke-width="1.5" stroke-linecap="round"/><circle cx="9" cy="12" r=".95" fill="var(--panel)"/></symbol>
<symbol id="i-maintenance" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M10.3 5.6a2.6 2.6 0 0 0-3 3.4L5.6 10.7a1 1 0 1 0 1.4 1.4l1.7-1.7a2.6 2.6 0 0 0 3.4-3l-1.4 1.4-1.4-1.4z" fill="var(--panel)"/></symbol>
<symbol id="i-unknown" viewBox="0 0 18 18"><circle cx="9" cy="9" r="5.45" fill="none" stroke="currentColor" stroke-width="3.5"/></symbol>
<symbol id="i-chevron" viewBox="0 0 20 20"><path d="M6 8l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-menu" viewBox="0 0 20 20"><path d="M3 6h14M3 10h14M3 14h14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
<symbol id="i-announce" viewBox="0 0 24 24"><path d="M10.3 15.8a17 17 0 0 0-2.1-.1H7.5a4.5 4.5 0 0 1 0-9h.7c.7 0 1.4 0 2.1-.1m0 9.2c.3 1 .6 1.9 1 2.8.2.5 0 1.2-.5 1.5l-.7.4c-.5.3-1.2.1-1.5-.5a21 21 0 0 1-1.4-4.3m3.1.1a18 18 0 0 1-.6-4.6c0-1.6.2-3.1.6-4.6m0 9.2a24 24 0 0 1 8.8 2.5M10.3 6.7a24 24 0 0 0 8.8-2.5m0 0c.1.4.3.7.4 1.1a24 24 0 0 1 0 10.6c-.1.4-.3.7-.4 1.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-info" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2v3.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="5.1" r=".85" fill="currentColor"/></symbol>
</svg>`;

const STATUS_JS = `
var ST={UP:['operational','Operational','ok'],RECOVERING:['degraded','Recovering','warn'],SUSPECT:['degraded','Degraded','warn'],DOWN:['downtime','Downtime','bad'],UNKNOWN:['unknown','Status unavailable','idle'],MAINTENANCE:['maintenance','Under maintenance','info']};
function st(s){return ST[s]||ST.UNKNOWN}
function icon(state,size){var m=st(state);return '<svg class="ico '+m[2]+'"'+(size?' style="width:'+size+'px;height:'+size+'px"':'')+' role="img" aria-label="'+m[1]+'"><use href="#i-'+m[0]+'"></use></svg>'}
function label(state){return st(state)[1]}
function e(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function day(v){return new Date(Number(v)).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})}
function clock(v){return new Date(Number(v)).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}).replace(/\\s?([AP])M/i,function(_,p){return p.toLowerCase()+'m'})}
function dt(v){return v?day(v)+' at '+clock(v):'—'}
function ago(v){if(!v)return null;var s=Math.max(0,Math.floor((Date.now()-Number(v))/1000));var d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);
return d?d+'d '+h+'h':h?h+'h '+m+'m':m?m+'m':s+'s'}
function pct(v){return v==null?'No data':(Math.round(v*100)/100)+'%'}
`;

// ---------------------------------------------------------------- status page

const PAGE_JS = `${STATUS_JS}
var open={},data=null;

function tickTip(d){
  var s=d.status==='operational'?'Operational':d.status==='degraded'?'Degraded':d.status==='downtime'?'Downtime':'No data';
  return day(Date.parse(d.date+'T00:00:00Z'))+'\\n'+s+(d.uptime==null?'':' · '+pct(d.uptime)+' uptime');
}

function ticks(history){
  var out='',n=history.length;
  for(var i=0;i<n;i+=1){
    var d=history[i],back=n-1-i;
    var band=back<30?'':back<60?'d60':'d90';
    out+='<span class="tick '+d.status+' '+band+'" data-tip="'+e(tickTip(d))+'"></span>';
  }
  return out;
}

function niceMax(value){
  if(!(value>0))return 1;
  var power=Math.pow(10,Math.floor(Math.log10(value))),unit=value/power;
  return (unit<=1?1:unit<=2?2:unit<=2.5?2.5:unit<=5?5:10)*power;
}

function axisLabel(ms,scale){
  if(scale<1000)return Math.round(ms)+' ms';
  var seconds=ms/1000;
  return (seconds===0?'0.0':seconds>=1?seconds.toFixed(1):seconds.toFixed(2))+' s';
}

function latencyLabel(ms){
  return ms>=1000?(ms/1000).toFixed(2)+' s':Math.round(ms)+' ms';
}

// Series arrive as {from, step, values} so the payload stays flat no matter how
// often a monitor is checked. Charts are registered by key so one delegated
// pointer handler can drive every plot on the page.
var SERIES={};

function chart(key,series){
  if(!series||!series.values)return '';
  var values=series.values,points=values.filter(function(v){return v!=null});
  if(points.length<2)return '<p class="chart-label">Response times</p><div class="chart-empty dim">Not enough samples yet.</div>';
  SERIES[key]=series;
  var scale=niceMax(Math.max.apply(null,points)),W=1000,H=150,n=values.length;
  var path='',open=false;
  for(var i=0;i<n;i+=1){
    if(values[i]==null){open=false;continue}
    var x=(i/(n-1))*W,y=H-Math.min(1,values[i]/scale)*H;
    path+=(open?'L':'M')+Math.round(x*10)/10+' '+Math.round(y*10)/10+' ';
    open=true;
  }
  var grid='',yLabels='';
  for(var step=4;step>=0;step-=1){
    var gy=H-(step/4)*H;
    grid+='<line class="chart-grid" x1="0" y1="'+gy+'" x2="'+W+'" y2="'+gy+'" vector-effect="non-scaling-stroke"></line>';
    yLabels+='<span>'+e(axisLabel((step/4)*scale,scale))+'</span>';
  }
  var xLabels='';
  for(var slot=0;slot<6;slot+=1){
    xLabels+='<span>'+e(clock(series.from+(slot/5)*(n-1)*series.step))+'</span>';
  }
  return '<p class="chart-label">Response times</p><div class="chart">'
    +'<div class="chart-y">'+yLabels+'</div>'
    +'<div class="chart-plot" data-series="'+e(key)+'" data-scale="'+scale+'">'
    +'<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" role="img" aria-label="Response time over the last 24 hours">'
    +grid+'<path class="chart-line" d="'+path.trim()+'" vector-effect="non-scaling-stroke"></path></svg>'
    +'<div class="chart-cursor"></div><div class="chart-dot"></div><div class="chart-tip"></div>'
    +'</div></div><div class="chart-x">'+xLabels+'</div>';
}

// One handler for every plot: snap to the nearest bucket that actually has a
// sample so the readout never points at a gap in the line.
document.addEventListener('pointermove',function(ev){
  var plot=ev.target.closest?ev.target.closest('.chart-plot'):null;
  if(!plot)return;
  var series=SERIES[plot.dataset.series];
  if(!series)return;
  var box=plot.getBoundingClientRect(),values=series.values,n=values.length;
  var ratio=Math.min(1,Math.max(0,(ev.clientX-box.left)/box.width));
  var target=Math.round(ratio*(n-1)),index=-1;
  for(var offset=0;offset<n;offset+=1){
    if(values[target-offset]!=null){index=target-offset;break}
    if(values[target+offset]!=null){index=target+offset;break}
  }
  if(index<0)return;
  var scale=Number(plot.dataset.scale);
  var x=(index/(n-1))*box.width,y=box.height-Math.min(1,values[index]/scale)*box.height;
  plot.querySelector('.chart-cursor').style.left=x+'px';
  var dot=plot.querySelector('.chart-dot');
  dot.style.left=x+'px';dot.style.top=y+'px';
  var tip=plot.querySelector('.chart-tip');
  tip.style.left=Math.min(box.width-8,Math.max(8,x))+'px';
  tip.style.top=y+'px';
  tip.textContent=latencyLabel(values[index])+' · '+clock(series.from+index*series.step);
});

function worst(list){
  var rank={UP:0,RECOVERING:1,SUSPECT:2,UNKNOWN:3,DOWN:4},top='UP';
  for(var i=0;i<list.length;i+=1)if((rank[list[i].state]||0)>rank[top])top=list[i].state;
  return top;
}

// One row: status glyph, name, optional explanation, uptime, 90/60/30-day tick
// bar, then the 24-hour response-time chart. Both surfaces render the same row;
// only the item they feed it differs.
function resource(item){
  var state=item.maintenance?'MAINTENANCE':item.state;
  var up=item.uptime;
  var span=item.history.length<=30
    ?'<span>30 days ago</span>'
    :'<span><span class="lg30">30</span><span class="lg60">60</span><span class="lg90">90</span> days ago</span>';
  return '<div class="res"><div class="res-head">'
    +'<div class="res-name">'+icon(state)+'<span class="truncate">'+e(item.name)+'</span>'
    +(item.description?'<span class="note" tabindex="0" role="note" data-tip="'+e(item.description)+'"><svg aria-hidden="true"><use href="#i-info"></use></svg></span>':'')
    +'</div>'
    +'<div class="res-uptime '+(up==null?'dim':up>=99.99?'ok':up>=99?'warn':'bad')+'">'+(up==null?'No data':pct(up)+' uptime')+'</div>'
    +'</div>'
    +(item.detail?'<div class="res-detail truncate">'+e(item.detail)+'</div>':'')
    +'<div class="ticks">'+ticks(item.history)+'</div>'
    +'<div class="legend">'+span+'<span>Today</span></div>'
    +chart(item.key,item.response_times)+'</div>';
}

// groups: [{name, state, items:[resource item]}]
function renderSections(target,groups,emptyText){
  document.getElementById(target).innerHTML=groups.map(function(g,i){
    // First section open by default, plus anything that is not fully healthy —
    // a down component must never be hidden behind a collapsed header.
    var isOpen=open[g.name]==null?(i===0||g.state!=='UP'):open[g.name];
    return '<div class="section" data-group="'+e(g.name)+'" data-open="'+(isOpen?1:0)+'">'
      +'<button class="section-toggle" aria-expanded="'+(isOpen?'true':'false')+'">'
      +'<span class="section-name truncate">'+e(g.name)+'</span>'
      +'<span class="section-right"><span class="badge">'+icon(g.state)+label(g.state)+'</span>'
      +'<svg class="chev" aria-hidden="true"><use href="#i-chevron"></use></svg></span></button>'
      +'<div class="section-body">'+g.items.map(resource).join('')+'</div></div>';
  }).join('')||'<p class="dim" style="padding:12px">'+e(emptyText)+'</p>';
}

function groupBy(items,key){
  var groups=[],index={};
  items.forEach(function(item){
    var name=item[key]||'Other';
    if(!index[name]){index[name]={name:name,items:[]};groups.push(index[name])}
    index[name].items.push(item);
  });
  groups.forEach(function(g){
    g.state=g.items.some(function(i){return i.maintenance})?'MAINTENANCE':worst(g.items);
  });
  return groups;
}

function incidentCard(i){
  var status=i.status==='resolved'?'resolved':i.status==='acknowledged'?'acknowledged':'open';
  var when=i.resolved_at||i.opened_at;
  var verb=i.status==='resolved'?'Resolved':i.status==='acknowledged'?'Acknowledged':'Investigating';
  return '<div class="inc"><div class="inc-head">'
    +'<p class="inc-title">'+e(i.summary||(i.component_name+' incident'))+'</p>'
    +'<span class="pill '+status+'" style="margin-left:16px">'+e(verb)+'</span></div>'
    +'<div class="inc-body"><div class="inc-rail">'+icon(i.status==='resolved'?'UP':'DOWN')+'</div>'
    +'<div class="inc-note"><div class="inc-note-card"><p><span class="fw5 hl">'+e(verb)+'</span> <span>'+dt(when)+'</span></p>'
    +'<p>'+e(i.component_name)+' — '+e(i.summary||'no further detail was recorded')+'.</p></div>'
    +'<div class="inc-note-stack"></div></div></div>'
    +'<div class="inc-more"><span>Opened '+dt(i.opened_at)+'</span></div></div>';
}

function renderIncidents(target,list,emptyText){
  var node=document.getElementById(target);
  if(!list.length){node.innerHTML='<div class="empty dim">'+e(emptyText)+'</div>';return}
  var out='',lastDay='';
  list.forEach(function(i){
    var d=day(i.opened_at);
    if(d!==lastDay){out+='<div class="day">'+e(d)+'</div>';lastDay=d}
    out+=incidentCard(i);
  });
  node.innerHTML=out;
}


document.addEventListener('click',function(ev){
  var toggle=ev.target.closest('.section-toggle');
  if(!toggle)return;
  var section=toggle.closest('.section'),next=section.dataset.open==='1'?0:1;
  section.dataset.open=next;
  toggle.setAttribute('aria-expanded',next?'true':'false');
  open[section.dataset.group]=!!next;
});
`;

const PUBLIC_CSS = `
.wrap{max-width:860px;margin:0 auto;padding:0 20px}
.nav{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 0}
.nav-brand{width:200px;font-size:15px;font-weight:700;color:var(--heading);white-space:nowrap}
.nav-tabs{display:flex;justify-content:center;gap:12px;font-weight:500}
.tab{padding:8px 12px;border:0;border-radius:6px;background:none;line-height:1;transition:background .15s,color .15s}
.tab:hover{background:var(--chip);color:var(--heading)}
.tab[aria-current="page"]{background:var(--chip);color:var(--heading)}
.tab:active{transform:scale(.95)}
.nav-actions{display:flex;justify-content:flex-end;width:200px}
.btn{display:inline-block;padding:8px 12px;border:1px solid var(--line);border-radius:6px;background:var(--raised);box-shadow:var(--shadow);color:var(--heading);font-weight:500;line-height:1;white-space:nowrap}
.btn:active{transform:scale(.95)}
.nav-toggle{display:none;padding:8px;border:0;background:none;color:var(--heading)}

.hero{margin:64px 0 48px;display:flex;flex-direction:column;align-items:center;text-align:center}
.hero-icon{width:40px;height:40px}
.hero h1{margin-top:8px}
.hero-sub{margin-top:12px;font-weight:500}

.announce{display:flex;margin-bottom:32px;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.announce-icon{display:flex;align-items:center;justify-content:center;flex-shrink:0;padding:20px;background:var(--raised);color:var(--heading)}
.announce-icon svg{width:20px;height:20px}
.announce-body{padding:16px 20px;min-width:0}
.announce-body strong{display:block;color:var(--heading)}
.announce-body p{margin-top:4px}
.card{padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--panel);box-shadow:var(--shadow)}
.section{margin:8px -12px 0;padding:0 12px;border-top:1px solid var(--line-soft)}
.section:first-child{margin-top:-4px;border-top:0}
.section-toggle{display:flex;justify-content:space-between;align-items:center;width:100%;margin-top:4px;padding:12px 12px 12px 0;border:0;border-radius:6px;background:none;text-align:left;transition:background .15s}
.section-toggle:hover{background:var(--hover)}
.section-name{margin:0 16px;font-weight:500;color:var(--heading);min-width:0}
.section-right{display:flex;align-items:center}
.badge{display:inline-flex;align-items:center;gap:4px;padding:4px 8px 4px 4px;border-radius:999px;background:var(--chip);color:var(--heading);font-weight:500;white-space:nowrap}
.chev{width:16px;height:16px;margin:1px 8px 0;color:var(--n200);transition:transform .2s}
.section[data-open="0"] .chev{transform:rotate(-90deg)}
.section[data-open="0"] .section-body{display:none}
.section-body{margin:0 12px}

.res{margin-top:24px;padding-bottom:24px;border-bottom:1px solid var(--line-soft)}
.res:last-child{border-bottom:0}
.res-head{display:flex;justify-content:space-between;align-items:center;margin:-4px 0;font-weight:500;color:var(--heading)}
.res-name{display:flex;align-items:center;gap:4px;min-width:0;flex-grow:1;margin-right:8px;font-size:15px}
.res-uptime{flex-shrink:0}
.ticks{display:flex;margin-top:12px}
.tick{position:relative;width:100%;height:32px;margin-right:1px;border-radius:1px;background:var(--green);transition:opacity .15s}
.tick:first-child{border-top-left-radius:4px;border-bottom-left-radius:4px}
.tick:last-child{margin-right:0;border-top-right-radius:4px;border-bottom-right-radius:4px}
.tick.degraded{background:var(--yellow)}
.tick.downtime{background:var(--red)}
.tick.unknown{background:var(--idle)}
.tick:hover{opacity:.6}
.tick::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel);box-shadow:var(--pop);color:var(--heading);font-size:12px;font-weight:500;line-height:1.4;white-space:pre;text-align:left;opacity:0;pointer-events:none;transition:opacity .12s;z-index:30}
.tick:hover::after{opacity:1}
.legend{display:flex;justify-content:space-between;margin:12px 4px 0;line-height:1}

.note{display:inline-flex;position:relative;flex-shrink:0;margin-left:8px;color:var(--n100)}
.note svg{width:16px;height:16px}
.note::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:max-content;max-width:260px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel);box-shadow:var(--pop);color:var(--heading);font-size:12px;font-weight:400;line-height:1.45;white-space:normal;text-align:left;opacity:0;pointer-events:none;transition:opacity .12s;z-index:30}
.note:hover::after,.note:focus-visible::after{opacity:1}

.chart-label{margin:24px 0 0 4px;font-weight:500}
.chart{display:flex;gap:10px;margin-top:24px}
.chart-y{display:flex;flex-direction:column;justify-content:space-between;flex-shrink:0;width:52px;height:150px;font-size:11px;line-height:1;text-align:right;color:var(--dim)}
.chart-plot{position:relative;flex-grow:1;min-width:0;height:150px}
.chart-plot svg{display:block;width:100%;height:150px}
.chart-grid{stroke:var(--line-soft);stroke-width:1}
.chart-line{fill:none;stroke:var(--chart);stroke-width:1.25;stroke-linejoin:round;stroke-linecap:round}
.chart-cursor{position:absolute;top:0;bottom:0;width:1px;background:var(--line);opacity:0;pointer-events:none}
.chart-dot{position:absolute;width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border-radius:50%;background:var(--chart);box-shadow:0 0 0 3px var(--panel);opacity:0;pointer-events:none}
.chart-tip{position:absolute;transform:translate(-50%,-100%);margin-top:-14px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel);box-shadow:var(--pop);color:var(--heading);font-size:12px;line-height:1.45;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .1s;z-index:20}
.chart-plot:hover .chart-cursor,.chart-plot:hover .chart-dot,.chart-plot:hover .chart-tip{opacity:1}
.chart-x{display:flex;justify-content:space-between;margin:10px 0 0 62px;font-size:11px;line-height:1;color:var(--dim)}
.chart-empty{margin-top:12px;padding:24px;border:1px dashed var(--line);border-radius:8px;text-align:center;font-size:12px}
/* Tick bands are additive — wider viewports reveal more history. Legend labels
   are exclusive, so each breakpoint names the window actually on screen. */
.d60,.d90,.lg60,.lg90{display:none}

.updates{margin:80px 24px 0}
.day{margin-top:40px;padding-bottom:16px;border-bottom:1px solid var(--line);color:var(--dim);font-weight:600}
.inc{display:block;margin:16px -12px 0;padding:12px;border-radius:6px;transition:background .15s}
.inc:hover{background:var(--hover)}
.inc-head{display:flex;align-items:flex-start;padding-top:20px}
.inc-title{flex-grow:1;font-size:15px;font-weight:500;color:var(--heading)}
.pill{display:inline-block;padding:4px 8px;border-radius:999px;line-height:1;font-weight:500;white-space:nowrap}
.pill.resolved{color:var(--green);background:var(--green-soft)}
.pill.open{color:var(--red);background:var(--red-soft)}
.pill.acknowledged{color:var(--yellow);background:var(--yellow-soft)}
.pill.scheduled{color:var(--blue);background:var(--blue-soft)}
.inc-body{display:flex;margin-top:24px}
.inc-rail{position:relative;flex-shrink:0;width:18px;margin:16px 8px 0 0}
.inc-rail .ico{position:relative;z-index:2}
.inc-rail::after{content:"";position:absolute;top:26px;left:8px;bottom:-8px;border-left:1px solid var(--line-soft)}
.inc-note{position:relative;flex-grow:1;min-width:0;margin-bottom:4px}
.inc-note-card{position:relative;z-index:2;padding:16px 16px 4px;border:1px solid var(--line);border-radius:12px;background:var(--raised);box-shadow:var(--shadow)}
.inc-note-stack{position:absolute;z-index:1;left:1px;right:1px;bottom:-4px;height:40px;border:1px solid var(--line);border-radius:12px;background:var(--raised);box-shadow:var(--shadow)}
.inc-note p{margin-top:12px;margin-bottom:12px}
.inc-more{display:flex;align-items:center;gap:8px;margin-top:16px;color:var(--dim)}
.more-link{display:flex;justify-content:center;margin-top:48px;padding-bottom:48px}
.rule{margin:32px -20px 0;border-bottom:1px solid var(--line)}
.empty{margin-top:32px;padding:32px;border:1px dashed var(--line);border-radius:12px;text-align:center}
.footer{display:flex;justify-content:center;align-items:center;gap:6px;padding:40px 0;font-size:12px;font-weight:500}

@media(min-width:640px){.d60{display:block}.lg30{display:none}.lg60{display:inline}}
@media(min-width:768px){.d90{display:block}.lg60{display:none}.lg90{display:inline}}
@media(max-width:767px){
  .nav{flex-wrap:wrap}
  .nav-brand,.nav-actions{width:auto}
  .nav-toggle{display:block}
  .nav-tabs{order:3;flex-basis:100%;flex-direction:column;gap:4px;padding-bottom:8px;border-bottom:1px solid var(--line)}
  .nav-tabs[data-collapsed="1"]{display:none}
  .tab{text-align:left}
  .hero{margin:40px 0 32px}
  .h-lg{font-size:26px}
  .updates{margin:56px 0 0}
  .inc-head{display:block}
  .inc-head .pill{margin-top:8px}
}
`;

const PUBLIC_BODY = `<div class="wrap">
<header class="nav">
  <a class="nav-brand" href="https://www.example.com">IND&#39;s Space</a>
  <button class="nav-toggle" id="nav-toggle" aria-expanded="false" aria-controls="tabs" aria-label="Menu"><svg class="ico"><use href="#i-menu"></use></svg></button>
  <nav class="nav-tabs" id="tabs" data-collapsed="1" aria-label="Status page sections">
    <button class="tab" data-view="status" aria-current="page">Status</button>
    <button class="tab" data-view="maintenance">Maintenance</button>
    <button class="tab" data-view="incidents">Previous incidents</button>
  </nav>
  <div class="nav-actions"><a class="btn" href="mailto:hello@example.com">Get in touch</a></div>
</header>

<section class="hero">
  <span class="hero-icon" id="hero-icon"><svg class="ico idle" style="width:40px;height:40px" role="img" aria-label="Loading"><use href="#i-unknown"></use></svg></span>
  <h1 class="h-lg" id="headline">Checking services…</h1>
  <p class="hero-sub" id="updated">Loading current status</p>
</section>

<div id="view-status">
  <div id="announcements"></div>
  <div class="card" id="sections"></div>
  <section class="updates">
    <h2 class="h-sm">Previous incidents</h2>
    <div id="recent-incidents"></div>
    <div class="rule"></div>
    <div class="more-link"><button class="tab" data-view="incidents">Previous updates</button></div>
  </section>
</div>

<div id="view-maintenance" hidden>
  <section class="updates" style="margin-top:0">
    <h2 class="h-sm">Scheduled maintenance</h2>
    <div id="maintenance-list"></div>
  </section>
</div>

<div id="view-incidents" hidden>
  <section class="updates" style="margin-top:0">
    <h2 class="h-sm">Incident history</h2>
    <div id="all-incidents"></div>
  </section>
</div>

<footer class="footer"><span>Powered by</span><a class="hl" href="https://www.example.com">IND&#39;s Space Monitoring</a></footer>
</div>`;

const PUBLIC_JS = `${PAGE_JS}
function renderAnnouncements(){
  document.getElementById('announcements').innerHTML=(data.announcements||[]).map(function(a){
    return '<div class="announce"><div class="announce-icon"><svg aria-hidden="true"><use href="#i-announce"></use></svg></div>'
      +'<div class="announce-body">'+(a.title?'<strong>'+e(a.title)+'</strong>':'')
      +'<p>'+e(a.body)+'</p></div></div>';
  }).join('');
}

function renderMaintenance(){
  var list=data.maintenance||[];
  var node=document.getElementById('maintenance-list');
  if(!list.length){node.innerHTML='<div class="empty dim">No maintenance is scheduled.</div>';return}
  node.innerHTML=list.map(function(m){
    var live=m.starts_at<=data.generated_at&&m.ends_at>data.generated_at;
    return '<div class="day">'+e(day(m.starts_at))+'</div><div class="inc"><div class="inc-head">'
      +'<p class="inc-title">'+e(m.reason||'Scheduled maintenance')+'</p>'
      +'<span class="pill '+(live?'acknowledged':'scheduled')+'" style="margin-left:16px">'+(live?'In progress':'Scheduled')+'</span></div>'
      +'<div class="inc-body"><div class="inc-rail">'+icon('MAINTENANCE')+'</div>'
      +'<div class="inc-note"><div class="inc-note-card">'
      +'<p><span class="fw5 hl">Window</span> <span>'+dt(m.starts_at)+' → '+dt(m.ends_at)+'</span></p>'
      +'<p>Affected: '+e(m.components.length?m.components.join(', '):'all services')+'.</p></div>'
      +'<div class="inc-note-stack"></div></div></div></div>';
  }).join('');
}

function render(){
  var live=(data.maintenance||[]).some(function(m){return m.starts_at<=data.generated_at&&m.ends_at>data.generated_at});
  var state=data.overall==='UP'&&live?'MAINTENANCE':data.overall;
  var text=state==='UP'?'All services are online'
    :state==='DOWN'?'Some services are down'
    :state==='MAINTENANCE'?'Maintenance in progress'
    :state==='UNKNOWN'?'Service status is unavailable'
    :'Some services are experiencing issues';
  document.getElementById('hero-icon').innerHTML=icon(state,40);
  document.getElementById('headline').textContent=text;
  document.getElementById('updated').textContent='Last updated on '+dt(data.generated_at);
  document.title=text+" · IND's Space Status";

  renderAnnouncements();
  renderSections('sections',groupBy(data.components.map(function(c){
    return {key:'c:'+c.slug,name:c.name,group:c.group,state:c.state,maintenance:c.maintenance,
      uptime:c.uptime_90d,description:c.description,history:c.history,response_times:c.response_times};
  }),'group'),'No public components are configured.');

  var incidents=data.incidents.map(function(i){
    return {summary:i.summary,subject:i.component_name,status:i.status,opened_at:i.opened_at,resolved_at:i.resolved_at};
  });
  renderIncidents('recent-incidents',incidents.slice(0,5),'No incidents reported in the last 90 days.');
  renderIncidents('all-incidents',incidents,'No incidents reported in the last 90 days.');
  renderMaintenance();
}

function show(view){
  ['status','maintenance','incidents'].forEach(function(v){
    document.getElementById('view-'+v).hidden=v!==view;
  });
  document.querySelectorAll('.nav-tabs .tab[data-view]').forEach(function(t){
    if(t.dataset.view===view)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');
  });
  document.getElementById('tabs').dataset.collapsed='1';
  document.getElementById('nav-toggle').setAttribute('aria-expanded','false');
  scrollTo({top:0,behavior:'smooth'});
}

document.addEventListener('click',function(ev){
  var tab=ev.target.closest('.tab[data-view]');
  if(tab)show(tab.dataset.view);
});
document.getElementById('nav-toggle').addEventListener('click',function(){
  var tabs=document.getElementById('tabs'),next=tabs.dataset.collapsed==='1'?'0':'1';
  tabs.dataset.collapsed=next;
  this.setAttribute('aria-expanded',next==='0'?'true':'false');
});

async function load(){
  var response=await fetch('/api/public',{cache:'no-store'});
  if(!response.ok)throw new Error('status '+response.status);
  data=await response.json();
  render();
}
load().catch(function(){
  document.getElementById('headline').textContent='Status unavailable';
  document.getElementById('updated').textContent='The status API could not be reached.';
});
setInterval(function(){load().catch(function(){})},30000);
`;

// Admin console. Deliberately four tabs: Monitors, Incidents, Status page,
// Settings. Everything this stack can actually be configured to do fits in
// those; anything more would be inventing an SRE platform nobody asked for.
const ADMIN_CSS = `
.shell{max-width:1080px;margin:0 auto;padding:0 20px}
.nav{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 0}
.nav-brand{font-size:15px;font-weight:700;color:var(--heading);white-space:nowrap}
.nav-tabs{display:flex;gap:4px;font-weight:500}
.tab{padding:8px 12px;border:0;border-radius:6px;background:none;line-height:1;color:var(--text);transition:background .15s,color .15s}
.tab:hover{background:var(--chip);color:var(--heading)}
.tab[aria-current="page"]{background:var(--chip);color:var(--heading)}
.btn{display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border:1px solid var(--line);border-radius:6px;background:var(--raised);box-shadow:var(--shadow);color:var(--heading);font-weight:500;line-height:1;white-space:nowrap}
.btn:active{transform:scale(.97)}
.btn.primary{background:var(--accent-bg);border-color:var(--accent-bg);color:var(--accent-fg)}
.btn.sm{padding:6px 9px;font-size:12px}
.btn.link{padding:0;border:0;background:none;box-shadow:none;color:var(--text);text-decoration:underline;text-underline-offset:2px}
.btn.link:hover{color:var(--heading)}
.btn.link.danger{color:var(--red)}

.view{display:none}
.view.is-active{display:block}
.bar{display:flex;justify-content:space-between;align-items:baseline;gap:16px;margin:32px 0 16px}
.bar h1{font-size:22px;line-height:1.1;font-weight:700;color:var(--heading)}
.bar .sub{margin-top:4px}

.card{border:1px solid var(--line);border-radius:12px;background:var(--panel);box-shadow:var(--shadow);overflow:hidden}
.card + .card{margin-top:16px}
.card-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 16px;border-bottom:1px solid var(--line)}
.card-title{font-weight:600;color:var(--heading)}
.card-body{padding:16px}
.empty{padding:36px 16px;text-align:center;color:var(--dim)}

.row{display:flex;align-items:center;gap:14px;padding:13px 16px;border-bottom:1px solid var(--line-soft);transition:background .15s}
.row:last-child{border-bottom:0}
.row:hover{background:var(--hover)}
.row-main{flex-grow:1;min-width:0}
.row-name{display:flex;align-items:center;gap:8px;font-weight:500;color:var(--heading)}
.row-sub{margin-top:2px;color:var(--dim);font-size:12px}
.row-side{display:flex;align-items:center;gap:14px;flex-shrink:0}
.row-metric{width:72px;text-align:right}
.row-metric b{display:block;font-weight:600;color:var(--heading)}
.row-metric span{font-size:11px;color:var(--dim)}
.actions{display:flex;align-items:center;justify-content:flex-end;gap:10px}
/* Fixed widths so latency, uptime, state and actions line up as columns down
   the list instead of drifting with each pill's text length. */
.row-side>.pill{min-width:116px;justify-content:center}
.row-side>.actions{width:92px}

.pill{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;line-height:1.4;font-size:12px;font-weight:500;white-space:nowrap;background:var(--chip);color:var(--heading)}
.pill.up,.pill.resolved{color:var(--green);background:var(--green-soft)}
.pill.down,.pill.open{color:var(--red);background:var(--red-soft)}
.pill.warn,.pill.acknowledged{color:var(--yellow);background:var(--yellow-soft)}

.filters{display:flex;align-items:center;gap:6px}
.chip{padding:6px 10px;border:1px solid transparent;border-radius:999px;background:none;font-weight:500;line-height:1;color:var(--text)}
.chip:hover{background:var(--hover);color:var(--heading)}
.chip[aria-pressed="true"]{background:var(--chip);color:var(--heading)}
.search{width:200px}

.form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.form .wide{grid-column:1/-1}
.form .half{grid-column:span 2}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.field label{font-size:12px;font-weight:500;color:var(--heading)}
.field .hint{font-size:11px;color:var(--dim)}
input,select,textarea{width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--heading);font:inherit}
textarea{min-height:74px;resize:vertical}
textarea.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
input:focus,select:focus,textarea:focus{outline:0;border-color:var(--blue);box-shadow:0 0 0 3px var(--blue-soft)}
.check{display:flex;align-items:center;gap:8px;font-weight:500;color:var(--heading)}
.check input{width:auto}
.foot{display:flex;justify-content:flex-end;gap:10px;align-items:center;margin-top:4px}

.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:60;max-width:min(460px,calc(100vw - 32px));padding:11px 16px;border:1px solid var(--line);border-radius:999px;background:var(--panel);box-shadow:var(--pop);color:var(--heading);font-weight:500}
.toast.err{border-color:var(--red);color:var(--red)}

@media(max-width:767px){
  .nav{flex-wrap:wrap}
  .nav-tabs{order:3;flex-basis:100%;overflow-x:auto}
  .form{grid-template-columns:1fr}
  .form .half{grid-column:auto}
  .row{flex-wrap:wrap}
  .search{width:140px}
}
`;

const ADMIN_BODY = `<div class="shell">
<header class="nav">
  <span class="nav-brand">Monitoring</span>
  <nav class="nav-tabs" aria-label="Sections">
    <button class="tab" data-view="monitors" aria-current="page">Monitors</button>
    <button class="tab" data-view="incidents">Incidents</button>
    <button class="tab" data-view="statuspage">Status page</button>
    <button class="tab" data-view="settings">Settings</button>
  </nav>
  <a class="btn" href="https://monitoring.example.com">Operational detail</a>
</header>

<section class="view is-active" id="view-monitors">
  <div class="bar">
    <div><h1>Monitors</h1><p class="sub dim" id="monitor-summary">Loading&hellip;</p></div>
    <button class="btn primary" id="monitor-new">New monitor</button>
  </div>
  <div class="card">
    <div class="card-head">
      <div class="filters" id="monitor-filters">
        <button class="chip" data-filter="all" aria-pressed="true">All</button>
        <button class="chip" data-filter="DOWN" aria-pressed="false">Down</button>
        <button class="chip" data-filter="degraded" aria-pressed="false">Degraded</button>
        <button class="chip" data-filter="UP" aria-pressed="false">Up</button>
      </div>
      <input class="search" id="monitor-search" type="search" placeholder="Search" aria-label="Search monitors">
    </div>
    <div id="monitor-rows"></div>
  </div>
  <div class="card" id="monitor-editor" hidden>
    <div class="card-head"><span class="card-title" id="monitor-form-title">New monitor</span><button class="btn link" id="monitor-cancel" type="button">Cancel</button></div>
    <div class="card-body">
      <form id="monitor-form" class="form">
        <div class="field"><label for="m-id">Monitor ID</label><input id="m-id" name="id" required pattern="[a-z0-9][a-z0-9:_-]{0,63}" placeholder="web-root"><span class="hint">Lowercase, digits, <span class="mono">: _ -</span></span></div>
        <div class="field half"><label for="m-name">Name</label><input id="m-name" name="name" required placeholder="Website"></div>
        <div class="field"><label for="m-kind">Kind</label><select id="m-kind" name="kind"><option>http</option><option>tcp</option><option>udp</option><option>presence</option></select></div>
        <div class="field"><label for="m-target">Target</label><input id="m-target" name="target" placeholder="https://www.example.com"></div>
        <div class="field"><label for="m-port">Port</label><input id="m-port" name="port" type="number" min="1" max="65535" placeholder="443"></div>
        <div class="field"><label for="m-component">Component</label><select id="m-component" name="component_id"></select></div>
        <div class="field"><label for="m-severity">Severity</label><select id="m-severity" name="severity"><option>warning</option><option>critical</option><option>info</option></select></div>
        <div class="field"><label for="m-interval">Interval (s)</label><input id="m-interval" name="interval_seconds" type="number" min="30" max="300" step="30" value="30"><span class="hint">Not used by presence monitors</span></div>
        <div class="field"><label for="m-failure">Failure threshold</label><input id="m-failure" name="failure_threshold" type="number" min="3" max="20" value="3"><span class="hint">Minimum 3</span></div>
        <div class="field"><label for="m-recovery">Recovery threshold</label><input id="m-recovery" name="recovery_threshold" type="number" min="1" max="20" value="1"></div>
        <div class="field"><span class="check"><input id="m-enabled" name="enabled" type="checkbox" checked><label for="m-enabled">Enabled</label></span></div>
        <div class="field"><span class="check"><input id="m-public" name="public" type="checkbox"><label for="m-public">Public</label></span></div>
        <div class="field wide"><label for="m-config">Probe configuration</label><textarea id="m-config" class="mono" name="config">{}</textarea><span class="hint">HTTP <span class="mono">timeout_ms, method, expected_status, body_contains</span> &middot; TCP <span class="mono">send_text, expect_text, secure_transport</span> &middot; UDP <span class="mono">payload_base64, expected_response_base64</span> &middot; presence <span class="mono">presence_timeout_seconds</span></span></div>
        <div class="wide foot"><button class="btn primary" type="submit">Save monitor</button></div>
      </form>
    </div>
  </div>
</section>

<section class="view" id="view-incidents">
  <div class="bar"><div><h1>Incidents</h1><p class="sub dim" id="incident-summary">Loading&hellip;</p></div></div>
  <div class="card"><div id="incident-rows"></div></div>
</section>

<section class="view" id="view-statuspage">
  <div class="bar"><div><h1>Status page</h1><p class="sub dim">What <span class="mono">new.status.example.com</span> shows.</p></div></div>

  <div class="card">
    <div class="card-head"><span class="card-title">Components</span><button class="btn sm" id="component-new" type="button">Add</button></div>
    <div id="component-rows"></div>
  </div>
  <div class="card" id="component-editor" hidden>
    <div class="card-head"><span class="card-title" id="component-form-title">New component</span><button class="btn link" id="component-cancel" type="button">Cancel</button></div>
    <div class="card-body">
      <form id="component-form" class="form">
        <div class="field"><label for="c-id">Component ID</label><input id="c-id" name="id" required pattern="[a-z0-9][a-z0-9:_-]{0,63}" placeholder="website"></div>
        <div class="field"><label for="c-name">Internal name</label><input id="c-name" name="name" required placeholder="Website"></div>
        <div class="field"><label for="c-public-name">Public name</label><input id="c-public-name" name="public_name" placeholder="Website"></div>
        <div class="field"><label for="c-group">Group</label><input id="c-group" name="public_group" value="Services"></div>
        <div class="field"><label for="c-order">Sort order</label><input id="c-order" name="sort_order" type="number" value="0"></div>
        <div class="field"><span class="check"><input id="c-public" name="public" type="checkbox"><label for="c-public">Public</label></span></div>
        <div class="field wide"><label for="c-description">Description</label><input id="c-description" name="public_description" maxlength="280" placeholder="Shown behind the info icon"></div>
        <div class="wide foot"><button class="btn primary" type="submit">Save component</button></div>
      </form>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><span class="card-title">Announcements</span><button class="btn sm" id="announcement-new" type="button">Add</button></div>
    <div id="announcement-rows"></div>
  </div>
  <div class="card" id="announcement-editor" hidden>
    <div class="card-head"><span class="card-title">New announcement</span><button class="btn link" id="announcement-cancel" type="button">Cancel</button></div>
    <div class="card-body">
      <form id="announcement-form" class="form">
        <div class="field half"><label for="a-title">Title</label><input id="a-title" name="title" maxlength="160" placeholder="Scheduled network upgrade"></div>
        <div class="field"><span class="check"><input id="a-published" name="published" type="checkbox" checked><label for="a-published">Published</label></span></div>
        <div class="field"><label for="a-start">Shows from</label><input id="a-start" name="starts_at" type="datetime-local"></div>
        <div class="field"><label for="a-end">Until</label><input id="a-end" name="ends_at" type="datetime-local"><span class="hint">Leave blank to keep showing</span></div>
        <div class="field wide"><label for="a-body">Message</label><textarea id="a-body" name="body" maxlength="2000" required placeholder="Shown in a banner above the component list."></textarea></div>
        <div class="wide foot"><button class="btn primary" type="submit">Publish</button></div>
      </form>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><span class="card-title">Maintenance</span><button class="btn sm" id="window-new" type="button">Schedule</button></div>
    <div id="maintenance-rows"></div>
  </div>
  <div class="card" id="window-editor" hidden>
    <div class="card-head"><span class="card-title">Schedule maintenance</span><button class="btn link" id="window-cancel" type="button">Cancel</button></div>
    <div class="card-body">
      <form id="maintenance-form" class="form">
        <div class="field"><label for="w-monitor">Monitor</label><select id="w-monitor" name="monitor_id"></select></div>
        <div class="field"><label for="w-component">Component</label><select id="w-component" name="component_id"></select><span class="hint">Set at least one</span></div>
        <div class="field"><label for="w-reason">Reason</label><input id="w-reason" name="reason" placeholder="Router firmware upgrade"></div>
        <div class="field"><label for="w-start">Starts</label><input id="w-start" name="starts_at" type="datetime-local" required></div>
        <div class="field"><label for="w-end">Ends</label><input id="w-end" name="ends_at" type="datetime-local" required></div>
        <div class="wide foot"><button class="btn primary" type="submit">Create window</button></div>
      </form>
    </div>
  </div>
</section>

<section class="view" id="view-settings">
  <div class="bar"><div><h1>Settings</h1><p class="sub dim">Alert routing and presence agent credentials.</p></div></div>

  <div class="card">
    <div class="card-head"><span class="card-title">Alert routing</span></div>
    <div class="card-body">
      <form class="form notification" data-channel="discord" style="margin-bottom:20px">
        <div class="field half"><span class="fw6 hl">Discord</span><span class="hint">Mentions the on-call user on every qualifying transition.</span></div>
        <div class="field"><label for="n-discord">Minimum severity</label><select id="n-discord" name="minimum_severity"><option>info</option><option>warning</option><option>critical</option></select></div>
        <div class="field"><span class="check"><input id="n-discord-on" name="enabled" type="checkbox"><label for="n-discord-on">Enabled</label></span></div>
        <div class="field foot" style="align-self:end"><button class="btn primary" type="submit">Save</button></div>
      </form>
      <form class="form notification" data-channel="messenger">
        <div class="field half"><span class="fw6 hl">Messenger call</span><span class="hint">Places a call and waits for the acknowledgement callback.</span></div>
        <div class="field"><label for="n-messenger">Minimum severity</label><select id="n-messenger" name="minimum_severity"><option>info</option><option>warning</option><option>critical</option></select></div>
        <div class="field"><span class="check"><input id="n-messenger-on" name="enabled" type="checkbox"><label for="n-messenger-on">Enabled</label></span></div>
        <div class="field foot" style="align-self:end"><button class="btn primary" type="submit">Save</button></div>
      </form>
    </div>
  </div>

  <div class="card">
    <div class="card-head"><span class="card-title">Presence agent tokens</span><span class="dim" style="font-size:12px">Only the SHA-256 hash is stored</span></div>
    <div id="agent-rows"></div>
    <div class="card-body" style="border-top:1px solid var(--line)">
      <form id="agent-form" class="form">
        <div class="field"><label for="ag-monitor">Monitor</label><select id="ag-monitor" name="monitor_id" required></select></div>
        <div class="field half"><label for="ag-token">Token</label><input id="ag-token" name="token" required minlength="24" placeholder="At least 24 characters"><span class="hint">Copy it now, it is never shown again</span></div>
        <div class="wide foot"><button class="btn" type="button" id="ag-generate">Generate</button><button class="btn primary" type="submit">Save token</button></div>
      </form>
    </div>
  </div>
</section>
</div>`;

const ADMIN_JS = `${STATUS_JS}
var data=null,filter='all',query='';

function toast(message,isError){
  var node=document.createElement('div');
  node.className='toast'+(isError?' err':'');
  node.textContent=message;
  document.body.append(node);
  setTimeout(function(){node.remove()},4000);
}

async function api(path,method,body){
  var response=await fetch(path,{
    method:method||'GET',
    headers:body?{'content-type':'application/json'}:{},
    body:body?JSON.stringify(body):undefined,
  });
  var payload=await response.json().catch(function(){return {}});
  if(!response.ok)throw new Error(payload.error||('request failed with status '+response.status));
  return payload;
}

function showView(name){
  document.querySelectorAll('.view').forEach(function(v){v.classList.toggle('is-active',v.id==='view-'+name)});
  document.querySelectorAll('.tab[data-view]').forEach(function(t){
    if(t.dataset.view===name)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');
  });
  if(location.hash.slice(1)!==name)location.hash=name;
}

function options(select,items,placeholder){
  var current=select.value;
  select.innerHTML=(placeholder?'<option value="">'+e(placeholder)+'</option>':'')
    +items.map(function(i){return '<option value="'+e(i[0])+'">'+e(i[1])+'</option>'}).join('');
  if(current)select.value=current;
}

function localInput(value){
  return new Date(Number(value)-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);
}

function bucket(state){return state==='UP'?'UP':state==='DOWN'?'DOWN':'degraded'}

function editor(id,open){
  var node=document.getElementById(id);
  node.hidden=!open;
  if(open)node.scrollIntoView({behavior:'smooth',block:'nearest'});
}

function monitorRow(m,schedules){
  var state=m.state||'UNKNOWN';
  var sub=[m.kind==='presence'?'presence agent':m.kind+' \\u00b7 '+(m.target||'\\u2014')+(m.port?':'+m.port:'')];
  sub.push(schedules[m.id]?'every '+schedules[m.id].interval_seconds+'s':'agent-driven');
  if(m.public)sub.push('public');
  return '<div class="row"><div class="row-main">'
    +'<div class="row-name">'+icon(state)+'<span class="truncate">'+e(m.name)+'</span>'
    +(m.enabled?'':'<span class="pill">Paused</span>')
    +(m.trustworthy===0?'<span class="pill warn">Source error</span>':'')+'</div>'
    +'<div class="row-sub truncate">'+e(sub.join(' \\u00b7 '))+'</div></div>'
    +'<div class="row-side">'
    +'<div class="row-metric"><b>'+(m.latency_ms==null?'\\u2014':Math.round(m.latency_ms)+' ms')+'</b><span>latency</span></div>'
    +'<div class="row-metric"><b>'+pct(m.uptime_30d)+'</b><span>30d</span></div>'
    +'<span class="pill '+(state==='UP'?'up':state==='DOWN'?'down':'warn')+'">'+label(state)+'</span>'
    +'<span class="actions"><button class="btn link" data-edit-monitor="'+e(m.id)+'">Edit</button>'
    +'<button class="btn link danger" data-delete-monitor="'+e(m.id)+'">Delete</button></span>'
    +'</div></div>';
}

function render(){
  var names={},schedules={};
  data.monitors.forEach(function(m){names[m.id]=m.name});
  data.schedules.forEach(function(s){schedules[s.monitor_id]=s});
  var active=data.incidents.filter(function(i){return i.status!=='resolved'});
  var counts={UP:0,DOWN:0,degraded:0};
  data.monitors.forEach(function(m){counts[bucket(m.state||'UNKNOWN')]+=1});

  document.getElementById('monitor-summary').textContent=
    data.monitors.length+' monitors \\u00b7 '+counts.UP+' up \\u00b7 '+counts.degraded+' degraded \\u00b7 '+counts.DOWN+' down';
  document.getElementById('incident-summary').textContent=
    active.length+' active \\u00b7 '+data.incidents.length+' in history';

  var list=data.monitors.filter(function(m){
    if(filter!=='all'&&bucket(m.state||'UNKNOWN')!==filter)return false;
    return !query||(m.name+' '+m.id+' '+(m.target||'')+' '+m.kind).toLowerCase().indexOf(query)>=0;
  });
  document.getElementById('monitor-rows').innerHTML=list.length
    ? list.map(function(m){return monitorRow(m,schedules)}).join('')
    : '<div class="empty">No monitors match.</div>';

  document.getElementById('incident-rows').innerHTML=data.incidents.length?data.incidents.map(function(i){
    return '<div class="row"><div class="row-main">'
      +'<div class="row-name">'+icon(i.status==='resolved'?'UP':'DOWN')+'<span class="truncate">'+e(i.summary||'Incident')+'</span></div>'
      +'<div class="row-sub">'+e(names[i.monitor_id]||i.monitor_id)+' \\u00b7 '+e(i.severity)+' \\u00b7 opened '+dt(i.opened_at)
      +(i.resolved_at?' \\u00b7 resolved '+dt(i.resolved_at):'')+'</div></div>'
      +'<div class="row-side"><span class="pill '+e(i.status)+'">'+e(i.status)+'</span>'
      +(i.status==='open'?'<button class="btn link" data-ack="'+e(i.id)+'">Acknowledge</button>':'')
      +'</div></div>';
  }).join(''):'<div class="empty">No incidents.</div>';

  document.getElementById('component-rows').innerHTML=data.components.length?data.components.map(function(c){
    return '<div class="row"><div class="row-main"><div class="row-name"><span class="truncate">'+e(c.name)+'</span>'
      +(c.public?'<span class="pill up">Public</span>':'<span class="pill">Private</span>')+'</div>'
      +'<div class="row-sub truncate">'+e(c.public_group||'\\u2014')+' \\u00b7 '+e(c.public_description||'no description')+'</div></div>'
      +'<div class="row-side actions"><button class="btn link" data-edit-component="'+e(c.id)+'">Edit</button>'
      +'<button class="btn link danger" data-delete-component="'+e(c.id)+'">Delete</button></div></div>';
  }).join(''):'<div class="empty">No components.</div>';

  var announcements=data.announcements||[];
  document.getElementById('announcement-rows').innerHTML=announcements.length?announcements.map(function(a){
    return '<div class="row"><div class="row-main"><div class="row-name"><span class="truncate">'+e(a.title||'Announcement')+'</span>'
      +(a.published?'<span class="pill up">Live</span>':'<span class="pill">Draft</span>')+'</div>'
      +'<div class="row-sub truncate">'+e(a.body)+'</div></div>'
      +'<div class="row-side actions"><button class="btn link danger" data-delete-announcement="'+e(a.id)+'">Delete</button></div></div>';
  }).join(''):'<div class="empty">No announcements.</div>';

  document.getElementById('maintenance-rows').innerHTML=data.maintenance.length?data.maintenance.map(function(m){
    return '<div class="row"><div class="row-main"><div class="row-name"><span class="truncate">'+e(m.reason||'Maintenance')+'</span></div>'
      +'<div class="row-sub">'+dt(m.starts_at)+' \\u2192 '+dt(m.ends_at)+' \\u00b7 '+e(m.monitor_id||m.component_id||'all')+'</div></div>'
      +'<div class="row-side actions"><button class="btn link danger" data-delete-window="'+e(m.id)+'">Delete</button></div></div>';
  }).join(''):'<div class="empty">No maintenance scheduled.</div>';

  var presence=data.monitors.filter(function(m){return m.kind==='presence'});
  document.getElementById('agent-rows').innerHTML=presence.length?presence.map(function(m){
    var state=m.state||'UNKNOWN';
    return '<div class="row"><div class="row-main"><div class="row-name">'+icon(state)+'<span class="truncate">'+e(m.name)+'</span></div>'
      +'<div class="row-sub">last check '+dt(m.last_check_at)+'</div></div>'
      +'<div class="row-side actions"><button class="btn link danger" data-revoke="'+e(m.id)+'">Revoke</button></div></div>';
  }).join(''):'<div class="empty">No presence monitors.</div>';

  var componentOptions=data.components.map(function(c){return [c.id,c.name]});
  options(document.getElementById('m-component'),componentOptions,'None');
  options(document.getElementById('w-component'),componentOptions,'None');
  options(document.getElementById('w-monitor'),data.monitors.map(function(m){return [m.id,m.name]}),'None');
  options(document.getElementById('ag-monitor'),presence.map(function(m){return [m.id,m.name]}),'Select a monitor');

  data.notification_rules.forEach(function(rule){
    var form=document.querySelector('.notification[data-channel="'+rule.channel+'"]');
    if(!form)return;
    form.minimum_severity.value=rule.minimum_severity;
    form.enabled.checked=Boolean(rule.enabled);
  });
}

function resetMonitorForm(){
  var form=document.getElementById('monitor-form');
  form.reset();form.config.value='{}';
  document.getElementById('monitor-form-title').textContent='New monitor';
}

function fillMonitorForm(id){
  var m=data.monitors.filter(function(x){return x.id===id})[0];
  if(!m)return;
  var form=document.getElementById('monitor-form');
  var schedule=data.schedules.filter(function(s){return s.monitor_id===id})[0];
  form.id.value=m.id;form.name.value=m.name;form.kind.value=m.kind;
  form.target.value=m.target||'';form.port.value=m.port==null?'':m.port;
  form.component_id.value=m.component_id||'';form.severity.value=m.severity;
  form.failure_threshold.value=m.failure_threshold;form.recovery_threshold.value=m.recovery_threshold;
  form.enabled.checked=Boolean(m.enabled);form.public.checked=Boolean(m.public);
  form.interval_seconds.value=schedule?schedule.interval_seconds:30;
  try{form.config.value=JSON.stringify(JSON.parse(m.config_json||'{}'),null,2)}catch(_){form.config.value='{}'}
  document.getElementById('monitor-form-title').textContent='Edit '+m.name;
  editor('monitor-editor',true);
}

function fillComponentForm(id){
  var c=data.components.filter(function(x){return x.id===id})[0];
  if(!c)return;
  var form=document.getElementById('component-form');
  form.id.value=c.id;form.name.value=c.name;form.public_name.value=c.public_name||'';
  form.public_group.value=c.public_group||'Services';form.sort_order.value=c.sort_order;
  form.public_description.value=c.public_description||'';
  form.public.checked=Boolean(c.public);
  document.getElementById('component-form-title').textContent='Edit '+c.name;
  editor('component-editor',true);
}

async function guarded(action){
  try{await action();await load()}catch(error){toast(String(error.message||error),true)}
}

document.addEventListener('click',function(ev){
  var tab=ev.target.closest('.tab[data-view]');
  if(tab)return showView(tab.dataset.view);
  var target=ev.target.closest('[data-ack],[data-edit-monitor],[data-delete-monitor],[data-edit-component],[data-delete-component],[data-delete-window],[data-delete-announcement],[data-revoke]');
  if(!target)return;
  var set=target.dataset;
  if(set.ack)return guarded(function(){return api('/api/admin/incidents/'+encodeURIComponent(set.ack)+'/ack','POST')});
  if(set.editMonitor)return fillMonitorForm(set.editMonitor);
  if(set.editComponent)return fillComponentForm(set.editComponent);
  if(set.deleteMonitor&&confirm('Delete monitor '+set.deleteMonitor+' and its schedule?'))
    return guarded(function(){return api('/api/admin/monitors/'+encodeURIComponent(set.deleteMonitor),'DELETE')});
  if(set.deleteComponent&&confirm('Delete component '+set.deleteComponent+'?'))
    return guarded(function(){return api('/api/admin/components/'+encodeURIComponent(set.deleteComponent),'DELETE')});
  if(set.deleteWindow&&confirm('Delete this maintenance window?'))
    return guarded(function(){return api('/api/admin/maintenance/'+encodeURIComponent(set.deleteWindow),'DELETE')});
  if(set.deleteAnnouncement&&confirm('Delete this announcement?'))
    return guarded(function(){return api('/api/admin/announcements/'+encodeURIComponent(set.deleteAnnouncement),'DELETE')});
  if(set.revoke&&confirm('Revoke the agent credential for '+set.revoke+'?'))
    return guarded(function(){return api('/api/admin/agents/'+encodeURIComponent(set.revoke)+'/credential','DELETE')});
});

document.getElementById('monitor-new').addEventListener('click',function(){resetMonitorForm();editor('monitor-editor',true)});
document.getElementById('monitor-cancel').addEventListener('click',function(){editor('monitor-editor',false);resetMonitorForm()});
document.getElementById('component-new').addEventListener('click',function(){
  var form=document.getElementById('component-form');
  form.reset();form.public_group.value='Services';
  document.getElementById('component-form-title').textContent='New component';
  editor('component-editor',true);
});
document.getElementById('component-cancel').addEventListener('click',function(){editor('component-editor',false)});
document.getElementById('announcement-new').addEventListener('click',function(){editor('announcement-editor',true)});
document.getElementById('announcement-cancel').addEventListener('click',function(){editor('announcement-editor',false)});
document.getElementById('window-new').addEventListener('click',function(){editor('window-editor',true)});
document.getElementById('window-cancel').addEventListener('click',function(){editor('window-editor',false)});

document.getElementById('monitor-form').addEventListener('submit',function(ev){
  ev.preventDefault();
  var form=ev.target,id=form.id.value.trim(),kind=form.kind.value,config;
  try{config=JSON.parse(form.config.value||'{}')}catch(_){return toast('Probe configuration is not valid JSON',true)}
  guarded(async function(){
    await api('/api/admin/monitors/'+encodeURIComponent(id),'PUT',{
      name:form.name.value.trim(),kind:kind,
      target:form.target.value.trim()||null,
      port:form.port.value?Number(form.port.value):null,
      component_id:form.component_id.value||null,
      severity:form.severity.value,
      failure_threshold:Number(form.failure_threshold.value),
      recovery_threshold:Number(form.recovery_threshold.value),
      enabled:form.enabled.checked,public:form.public.checked,config:config,
    });
    if(kind!=='presence'){
      await api('/api/admin/schedules/'+encodeURIComponent('schedule:'+id),'PUT',{
        monitor_id:id,protocol_route:kind,
        interval_seconds:Number(form.interval_seconds.value),
        anchor_at:Date.now(),enabled:form.enabled.checked,
      });
    }
    toast('Saved '+id);
    editor('monitor-editor',false);resetMonitorForm();
  });
});

document.getElementById('component-form').addEventListener('submit',function(ev){
  ev.preventDefault();
  var form=ev.target,id=form.id.value.trim();
  guarded(async function(){
    await api('/api/admin/components/'+encodeURIComponent(id),'PUT',{
      name:form.name.value.trim(),
      public_name:form.public_name.value.trim()||null,
      public_group:form.public_group.value.trim()||'Services',
      public_description:form.public_description.value.trim()||null,
      sort_order:Number(form.sort_order.value||0),
      public:form.public.checked,
    });
    toast('Saved '+id);
    editor('component-editor',false);
  });
});

document.getElementById('announcement-form').addEventListener('submit',function(ev){
  ev.preventDefault();
  var form=ev.target;
  guarded(async function(){
    await api('/api/admin/announcements','POST',{
      title:form.title.value.trim()||null,
      body:form.body.value.trim(),
      starts_at:form.starts_at.value?new Date(form.starts_at.value).toISOString():undefined,
      ends_at:form.ends_at.value?new Date(form.ends_at.value).toISOString():undefined,
      published:form.published.checked,
    });
    toast('Announcement saved');
    form.reset();form.published.checked=true;
    editor('announcement-editor',false);
  });
});

document.getElementById('maintenance-form').addEventListener('submit',function(ev){
  ev.preventDefault();
  var form=ev.target;
  if(!form.monitor_id.value&&!form.component_id.value)return toast('Choose a monitor or a component',true);
  guarded(async function(){
    await api('/api/admin/maintenance','POST',{
      monitor_id:form.monitor_id.value||null,
      component_id:form.component_id.value||null,
      starts_at:new Date(form.starts_at.value).toISOString(),
      ends_at:new Date(form.ends_at.value).toISOString(),
      reason:form.reason.value.trim()||null,
    });
    toast('Maintenance window created');
    form.reset();editor('window-editor',false);
  });
});

document.getElementById('agent-form').addEventListener('submit',function(ev){
  ev.preventDefault();
  var form=ev.target,id=form.monitor_id.value;
  if(!id)return toast('Select a presence monitor',true);
  guarded(async function(){
    await api('/api/admin/agents/'+encodeURIComponent(id)+'/credential','PUT',{token:form.token.value});
    toast('Token stored, copy it into MONITOR_AGENT_TOKEN now');
    form.token.value='';
  });
});

document.getElementById('ag-generate').addEventListener('click',function(){
  var bytes=crypto.getRandomValues(new Uint8Array(32)),out='';
  for(var i=0;i<bytes.length;i+=1)out+=bytes[i].toString(16).padStart(2,'0');
  document.getElementById('ag-token').value=out;
});

document.querySelectorAll('.notification').forEach(function(form){
  form.addEventListener('submit',function(ev){
    ev.preventDefault();
    guarded(function(){
      return api('/api/admin/notification-rules/'+form.dataset.channel,'PUT',{
        minimum_severity:form.minimum_severity.value,
        enabled:form.enabled.checked,
      }).then(function(){toast('Saved '+form.dataset.channel+' routing')});
    });
  });
});

document.getElementById('monitor-filters').addEventListener('click',function(ev){
  var chip=ev.target.closest('.chip');
  if(!chip)return;
  filter=chip.dataset.filter;
  this.querySelectorAll('.chip').forEach(function(c){c.setAttribute('aria-pressed',String(c===chip))});
  render();
});
document.getElementById('monitor-search').addEventListener('input',function(){
  query=this.value.trim().toLowerCase();
  render();
});
addEventListener('hashchange',function(){showView(location.hash.slice(1)||'monitors')});

async function load(){
  try{data=await api('/api/admin/snapshot');render()}
  catch(error){toast(String(error.message||error),true)}
}
var soon=Date.now()+3600000;
document.getElementById('w-start').value=localInput(soon);
document.getElementById('w-end').value=localInput(soon+3600000);
document.getElementById('a-start').value=localInput(Date.now());
showView(location.hash.slice(1)||'monitors');
load();
setInterval(load,30000);
`;

const PRIVATE_CSS = `
.summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:24px}
.summary-cell{padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--panel);box-shadow:var(--shadow)}
.summary-v{font-size:26px;line-height:1.1;font-weight:700;color:var(--heading)}
.summary-k{display:flex;align-items:center;gap:6px;margin-top:8px;font-weight:500}
.res-detail{margin-top:4px;color:var(--dim)}
.tbl{width:100%;border-collapse:collapse}
.tbl th{padding:10px 14px;border-bottom:1px solid var(--line);text-align:left;font-size:12px;font-weight:600;color:var(--dim);white-space:nowrap}
.tbl td{padding:11px 14px;border-bottom:1px solid var(--line-soft);vertical-align:middle;white-space:nowrap}
.tbl tr:last-child td{border-bottom:0}
@media(max-width:767px){.summary{grid-template-columns:repeat(2,minmax(0,1fr))}}
`;

const PRIVATE_BODY = `<div class="wrap">
<header class="nav">
  <a class="nav-brand" href="https://www.example.com">IND&#39;s Space</a>
  <button class="nav-toggle" id="nav-toggle" aria-expanded="false" aria-controls="tabs" aria-label="Menu"><svg class="ico"><use href="#i-menu"></use></svg></button>
  <nav class="nav-tabs" id="tabs" data-collapsed="1" aria-label="Sections">
    <button class="tab" data-view="status" aria-current="page">Status</button>
    <button class="tab" data-view="maintenance">Maintenance</button>
    <button class="tab" data-view="incidents">Previous incidents</button>
  </nav>
  <div class="nav-actions"><a class="btn" href="https://dash.monitoring.example.com">Administration</a></div>
</header>

<section class="hero">
  <span class="hero-icon" id="hero-icon"><svg class="ico idle" style="width:40px;height:40px" role="img" aria-label="Loading"><use href="#i-unknown"></use></svg></span>
  <h1 class="h-lg" id="headline">Checking monitors&hellip;</h1>
  <p class="hero-sub" id="updated">Loading operational detail</p>
</section>

<div id="view-status">
  <div class="summary" id="summary"></div>
  <div class="card" id="sections"></div>
  <section class="updates">
    <h2 class="h-sm">Check schedules</h2>
    <div class="card" style="margin-top:24px;padding:0;overflow-x:auto"><table class="tbl"><thead><tr><th>Schedule</th><th>Monitor</th><th>Route</th><th>Interval</th><th>Anchor</th><th>State</th></tr></thead><tbody id="schedule-rows"></tbody></table></div>
  </section>
</div>

<div id="view-maintenance" hidden>
  <section class="updates" style="margin-top:0">
    <h2 class="h-sm">Maintenance windows</h2>
    <div id="maintenance-list"></div>
  </section>
</div>

<div id="view-incidents" hidden>
  <section class="updates" style="margin-top:0">
    <h2 class="h-sm">Incident history</h2>
    <div id="all-incidents"></div>
  </section>
</div>

<footer class="footer"><span>Internal operational detail &middot;</span><a class="hl" href="https://new.status.example.com">Public status page</a></footer>
</div>`;

const PRIVATE_JS = `${PAGE_JS}
function scope(m){
  if(m.kind==='presence')return 'presence agent';
  return m.kind+' \\u00b7 '+(m.target||'\\u2014')+(m.port?':'+m.port:'');
}

function detailLine(m){
  var bits=[scope(m)];
  if(m.latency_ms!=null)bits.push(Math.round(m.latency_ms)+' ms');
  if(m.last_change_at)bits.push(label(m.state||'UNKNOWN')+' for '+ago(m.last_change_at));
  bits.push(m.detail||'no diagnostic detail');
  if(!m.enabled)bits.push('paused');
  if(m.trustworthy===0)bits.push('source error');
  return bits.join(' \\u00b7 ');
}

function renderSummary(){
  var counts={UP:0,DOWN:0,other:0};
  data.monitors.forEach(function(m){
    var current=m.state||'UNKNOWN';
    counts[current==='UP'?'UP':current==='DOWN'?'DOWN':'other']+=1;
  });
  var active=data.incidents.filter(function(i){return i.status!=='resolved'}).length;
  document.getElementById('summary').innerHTML=[
    ['UP',counts.UP,'Operational'],['SUSPECT',counts.other,'Degraded or unknown'],
    ['DOWN',counts.DOWN,'Down'],['DOWN',active,'Active incidents'],
  ].map(function(cell){
    return '<div class="summary-cell"><div class="summary-v">'+cell[1]+'</div><div class="summary-k">'+icon(cell[0])+e(cell[2])+'</div></div>';
  }).join('');
}

function render(){
  var names={};
  data.monitors.forEach(function(m){names[m.id]=m.name});
  var overall=worst(data.monitors.map(function(m){return {state:m.state||'UNKNOWN'}}));
  var text=overall==='UP'?'All monitors are reporting up'
    :overall==='DOWN'?'Some monitors are down'
    :overall==='UNKNOWN'?'Some monitor sources are untrustworthy'
    :'Some monitors are degraded';
  document.getElementById('hero-icon').innerHTML=icon(overall,40);
  document.getElementById('headline').textContent=text;
  document.getElementById('updated').textContent='Last updated on '+dt(data.generated_at);
  document.title=text+' \\u00b7 Monitoring';

  renderSummary();
  renderSections('sections',groupBy(data.monitors.map(function(m){
    return {key:'m:'+m.id,name:m.name,
      group:m.kind==='presence'?'Device presence':m.kind.toUpperCase()+' checks',
      state:m.state||'UNKNOWN',maintenance:false,uptime:m.uptime_30d,detail:detailLine(m),
      history:m.history,response_times:m.response_times};
  }),'group'),'No monitors are configured.');

  document.getElementById('schedule-rows').innerHTML=data.schedules.map(function(s){
    return '<tr><td class="mono">'+e(s.id)+'</td><td class="hl fw5">'+e(names[s.monitor_id]||s.monitor_id)+'</td>'
      +'<td>'+e(s.protocol_route)+'</td><td>'+e(s.interval_seconds)+'s</td><td>'+dt(s.anchor_at)+'</td>'
      +'<td>'+(s.enabled?'<span class="pill resolved">Enabled</span>':'<span class="pill">Disabled</span>')+'</td></tr>';
  }).join('')||'<tr><td colspan="6" class="dim">No schedules.</td></tr>';

  renderIncidents('all-incidents',data.incidents.map(function(i){
    return {summary:i.summary,subject:(names[i.monitor_id]||i.monitor_id)+' \\u00b7 '+i.severity,
      status:i.status,opened_at:i.opened_at,resolved_at:i.resolved_at};
  }),'No incidents recorded.');

  document.getElementById('maintenance-list').innerHTML=data.maintenance.length?data.maintenance.map(function(m){
    var live=m.starts_at<=data.generated_at&&m.ends_at>data.generated_at;
    return '<div class="day">'+e(day(m.starts_at))+'</div><div class="inc"><div class="inc-head">'
      +'<p class="inc-title">'+e(m.reason||'Scheduled maintenance')+'</p>'
      +'<span class="pill '+(live?'acknowledged':'scheduled')+'" style="margin-left:16px">'+(live?'In progress':'Scheduled')+'</span></div>'
      +'<div class="inc-body"><div class="inc-rail">'+icon('MAINTENANCE')+'</div>'
      +'<div class="inc-note"><div class="inc-note-card">'
      +'<p><span class="fw5 hl">Window</span> <span>'+dt(m.starts_at)+' \\u2192 '+dt(m.ends_at)+'</span></p>'
      +'<p>Scope <span class="mono">'+e(m.monitor_id||m.component_id||'all')+'</span>, created by '+e(m.created_by||'unknown')+'.</p></div>'
      +'<div class="inc-note-stack"></div></div></div></div>';
  }).join(''):'<div class="empty dim">No maintenance is scheduled.</div>';
}

function show(view){
  ['status','maintenance','incidents'].forEach(function(v){
    document.getElementById('view-'+v).hidden=v!==view;
  });
  document.querySelectorAll('.nav-tabs .tab[data-view]').forEach(function(t){
    if(t.dataset.view===view)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');
  });
  document.getElementById('tabs').dataset.collapsed='1';
  scrollTo({top:0,behavior:'smooth'});
}

document.addEventListener('click',function(ev){
  var tab=ev.target.closest('.tab[data-view]');
  if(tab)show(tab.dataset.view);
});
document.getElementById('nav-toggle').addEventListener('click',function(){
  var tabs=document.getElementById('tabs'),next=tabs.dataset.collapsed==='1'?'0':'1';
  tabs.dataset.collapsed=next;
  this.setAttribute('aria-expanded',next==='0'?'true':'false');
});

async function load(){
  var response=await fetch('/api/private',{cache:'no-store'});
  if(!response.ok)throw new Error('status '+response.status);
  data=await response.json();
  render();
}
load().catch(function(){
  document.getElementById('headline').textContent='Monitoring detail unavailable';
  document.getElementById('updated').textContent='The private API could not be reached.';
});
setInterval(function(){load().catch(function(){})},30000);
`;

function document_(title, css, body, script) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="color-scheme" content="light dark">`
    + `<meta name="robots" content="noindex">`
    + `<title>${title}</title><style>${TOKENS}${BASE}${css}</style></head>`
    + `<body>${SPRITE}${body}<script>${script}</script></body></html>`;
}

export const PUBLIC_HTML = document_("IND's Space Status", PUBLIC_CSS, PUBLIC_BODY, PUBLIC_JS);
export const PRIVATE_HTML = document_("Monitoring · IND's Space", PUBLIC_CSS + PRIVATE_CSS, PRIVATE_BODY, PRIVATE_JS);
export const ADMIN_HTML = document_("Monitoring Admin · IND's Space", ADMIN_CSS, ADMIN_BODY, ADMIN_JS);
