/* -------------------------------------------------------------------------
   generate.mjs — BUILD THE INTERACTIVE WALKTHROUGH (no Puppeteer, no server).

   Reads the content from demoData.mjs (chapters, steps, annotations, capture
   file names) and writes FRONTPAGE/demo/index.html.

   Usage:  node FRONTPAGE/demo/generate.mjs
   ------------------------------------------------------------------------- */
import {writeFileSync} from "fs"
import {fileURLToPath} from "url"
import {dirname, join} from "path"
import {hero, chapters, steps} from "./demoData.mjs"

const HERE=dirname(fileURLToPath(import.meta.url))
const roman=["I","II","III","IV","V"]
const chapterOf=(c)=>roman[(c??1)-1]??roman[0]

const css=`
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{font-family:"Segoe UI",system-ui,-apple-system,sans-serif;background:#0c0f16;color:#e8edf6;line-height:1.6}
a{color:#6fc3ff;text-decoration:none}
.wrap{max-width:1320px;margin:0 auto;padding:0 24px}
.hero{background:linear-gradient(135deg,#0f1626 0%,#16233d 55%,#1b1f38 100%);border-bottom:1px solid #2a3550;padding:48px 0 40px}
.hero .crumb{font-size:.78rem;color:#7b8aa6;margin-bottom:10px}
.hero h1{font-size:2.1rem;font-weight:700;letter-spacing:.3px}
.hero p{margin-top:10px;color:#b9c4d9;max-width:780px}
.hero .badges{margin-top:18px;display:flex;gap:10px;flex-wrap:wrap}
.badge{background:#1d2a45;border:1px solid #33436b;color:#a9c3ea;padding:5px 12px;border-radius:999px;font-size:.82rem}
.layout{display:grid;grid-template-columns:290px minmax(0,1fr);gap:36px;align-items:start;padding:34px 0}
.sidebar{position:sticky;top:20px}
.progress-wrap{background:#131a2c;border:1px solid #232d45;border-radius:14px;padding:14px 16px 12px;margin-bottom:14px}
.progress-label{font-size:.72rem;letter-spacing:1.1px;text-transform:uppercase;color:#7b8aa6;margin-bottom:8px}
.progress{height:8px;background:#1d2740;border-radius:999px;overflow:hidden}
.progress-fill{height:100%;width:0;background:linear-gradient(90deg,#4f9dff,#7de0a3);transition:width .15s ease}
.progress-pct{text-align:right;font-size:.78rem;color:#8fd0ff;margin-top:6px;font-weight:700}
.toc{background:#101626;border:1px solid #232d45;border-radius:14px;padding:16px;max-height:calc(100vh - 190px);overflow-y:auto}
.toc .toc-head{font-size:.72rem;letter-spacing:1.1px;text-transform:uppercase;color:#7b8aa6;margin-bottom:12px}
.toc ol,.toc ul{list-style:none}
.toc-chapter{margin-bottom:14px}
.toc-chapter-title{display:flex;align-items:baseline;gap:8px;font-weight:700;font-size:.86rem;color:#dbe6f7;margin-bottom:6px}
.toc-chapter-num{color:#6fc3ff;font-size:.72rem}
.toc-chapter-title small{color:#7b8aa6;font-weight:400;font-size:.74rem;margin-left:auto;text-transform:none;letter-spacing:0}
.toc-chapter ul a{display:block;padding:4px 8px 4px 18px;border-radius:8px;font-size:.82rem;color:#93a3c0;border-left:2px solid #22304d;margin-bottom:2px}
.toc-chapter ul a:hover{color:#fff;background:#1d2a45}
.toc-chapter ul a.active{color:#fff;background:#1d3a63;border-left-color:#6fc3ff}
.toc-chapter ul a.done{color:#7de0a3}
.step{margin-bottom:44px;border-top:1px solid #1d2740;padding-top:26px;scroll-margin-top:24px}
.step-chapter{display:inline-block;font-size:.72rem;letter-spacing:1px;text-transform:uppercase;color:#7b8aa6;margin-bottom:6px}
.step h2{font-size:1.35rem;color:#fff;margin-bottom:10px}
.step h2 .step-num{color:#7fb7ff;margin-right:6px;font-variant-numeric:tabular-nums}
.step .lead{color:#b9c4d9}
.step .note{display:inline-block;margin-top:12px;background:#14233c;border:1px solid #24406b;color:#9fc4f0;padding:5px 12px;border-radius:8px;font-size:.8rem}
.annotations{margin-top:14px;display:grid;gap:8px}
.annotation{background:#152138;border:1px solid #24406b;border-left:4px solid #6fc3ff;padding:10px 14px;border-radius:10px;font-size:.88rem;color:#cdd9ee}
.figure{margin-top:16px;border:1px solid #2a3550;border-radius:14px;background:#080b10}
.shot{position:relative;display:block;border-radius:13px;overflow:hidden}
.shot img{display:block;width:100%;height:auto;cursor:zoom-in}
.shot .pin{position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:rgba(8,16,30,.92);border:2px solid #7de0a3;color:#dfffe9;display:flex;align-items:center;justify-content:center;font-size:.72rem;font-weight:700;z-index:6;box-shadow:0 2px 10px rgba(0,0,0,.65);cursor:default;pointer-events:none}
.shot .pin b{line-height:1}
.shot .bubble{position:absolute;width:max-content;max-width:250px;padding:7px 11px;border-radius:8px;background:rgba(8,14,24,.94);border:1px solid #3b5680;color:#dce7fb;font-size:.78rem;line-height:1.42;box-shadow:0 4px 16px rgba(0,0,0,.55);pointer-events:none;z-index:7}
.shot .bubble::before{content:"";position:absolute}
.shot .pin.dir-E .bubble{left:calc(100% + 13px);top:50%;transform:translateY(-50%)}
.shot .pin.dir-E .bubble::before{left:-7px;top:50%;transform:translateY(-50%);border:7px solid transparent;border-right-color:#3b5680;border-left:0}
.shot .pin.dir-W .bubble{right:calc(100% + 13px);top:50%;transform:translateY(-50%)}
.shot .pin.dir-W .bubble::before{right:-7px;top:50%;transform:translateY(-50%);border:7px solid transparent;border-left-color:#3b5680;border-right:0}
.shot .pin.dir-N .bubble{bottom:calc(100% + 8px);left:50%;transform:translateX(-50%)}
.shot .pin.dir-N .bubble::before{bottom:-7px;left:50%;transform:translateX(-50%);border:7px solid transparent;border-top-color:#3b5680;border-bottom:0}
.shot .pin.dir-S .bubble{top:calc(100% + 8px);left:50%;transform:translateX(-50%)}
.shot .pin.dir-S .bubble::before{top:-7px;left:50%;transform:translateX(-50%);border:7px solid transparent;border-bottom-color:#3b5680;border-top:0}
body.no-notes .shot .pin{display:none}
.figure figcaption{padding:10px 14px;font-size:.82rem;color:#93a3c0;border-top:1px solid #1d2740}
.notesbar{display:flex;align-items:center;gap:12px;margin:0 0 18px;padding:10px 14px;background:#131a2c;border:1px solid #232d45;border-radius:12px;font-size:.84rem;color:#a9c3ea}
.notesbar button{background:#1d3a63;border:1px solid #4f9dff;color:#fff;padding:5px 14px;border-radius:999px;font-size:.78rem;cursor:pointer}
.notesbar button:hover{background:#27508a}
#lightbox{position:fixed;inset:0;background:rgba(4,6,10,.94);display:none;place-items:center;z-index:100;cursor:zoom-out;padding:24px}
#lightbox.open{display:grid}
#lightbox img{max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 24px 80px rgba(0,0,0,.7)}
footer{border-top:1px solid #1d2740;padding:26px 0 40px;text-align:center;color:#7b8aa6;font-size:.82rem}
footer code{background:#171f33;border:1px solid #2a3550;padding:2px 6px;border-radius:6px}
@media(max-width:960px){.layout{grid-template-columns:1fr}.sidebar{position:static}.toc{max-height:none}.hero h1{font-size:1.6rem}}
`

const stepFigures=(step)=>{
    const shots=(step.files?.length?step.files:[step.file]).map((file,fi)=>`
    <div class="shot">
        <img src="${file}" alt="${step.title}${step.files?.length?` — view ${fi+1}`:""}" loading="lazy"/>
        ${(step.callouts??[]).map((c,i)=>`
        <span class="pin dir-${c.dir??"N"}" style="left:${c.x}%;top:${c.y}%"><b>${String(i+1).padStart(2,"0")}</b><span class="bubble">${c.text}</span></span>`).join("")}
    </div>
    <figcaption>Screenshot — ${file}</figcaption>`).join("")
    return shots
}

const stepCard=(step,index)=>`
<section class="step" id="step-${step.id}" data-step="${step.id}">
    <span class="step-chapter">Chapter ${chapterOf(step.chapter)} · ${chapters[(step.chapter??1)-1].title}</span>
    <h2><span class="step-num">${String(index+1).padStart(2,"0")}</span>${step.title}</h2>
    <p class="lead">${step.text}</p>
    ${step.note?`<p class="note">${step.note}</p>`:""}
    ${step.annotations?.length?`<div class="annotations">${step.annotations.map(a=>`<div class="annotation">${a}</div>`).join("")}</div>`:""}
    <figure class="figure">${stepFigures(step)}</figure>
</section>`

const html=`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${hero.title}</title>
<style>${css}</style>
</head>
<body>
<header class="hero" id="top">
    <div class="wrap">
        <div class="crumb"><a href="../index.html">← Back to the front page</a></div>
        <h1>${hero.title}</h1>
        <p>${hero.intro}</p>
        <div class="badges">
            ${hero.badges.map(b=>`<span class="badge">${b}</span>`).join("")}
        </div>
    </div>
</header>
<div class="layout wrap">
    <aside class="sidebar">
        <div class="progress-wrap">
            <div class="progress-label">Progress</div>
            <div class="progress"><div class="progress-fill" id="progfill"></div></div>
            <div class="progress-pct" id="progpct">0%</div>
        </div>
        <nav class="toc" aria-label="Table of contents">
            <div class="toc-head">Table of contents</div>
            <ol>
                ${chapters.map((ch,i)=>`<li class="toc-chapter" data-chapter="${ch.num}">
                    <div class="toc-chapter-title"><span class="toc-chapter-num">${ch.num}</span>${ch.title}<small>${ch.sub}</small></div>
                    <ul>
                        ${steps.filter(s=>(s.chapter??1)===i+1).map(s=>`<li><a href="#step-${s.id}" data-target="step-${s.id}">${s.title}</a></li>`).join("")}
                    </ul>
                </li>`).join("")}
            </ol>
        </nav>
    </aside>
    <main class="content">
        <div class="notesbar">
            <button id="toggleNotes" type="button">Hide labels</button>
            <span>Numbered labels point to the exact element each capture is about.</span>
        </div>
        ${steps.map(stepCard).join("")}
        <a class="nextstep" href="#top" style="display:block;text-align:center;margin:10px 0 30px;color:#7b8aa6;font-size:.85rem">↑ Back to the top</a>
    </main>
</div>
<footer class="wrap">
    <p>Guided walkthrough generated by <code>node FRONTPAGE/demo/generate.mjs</code> —
    screenshots captured by hand in the running application (<strong>no project file is modified</strong> by the demo).</p>
</footer>
<div id="lightbox"><img src="" alt=""/></div>
<script>
const box=document.getElementById("lightbox"),img=box.querySelector("img");
box.addEventListener("click",()=>box.classList.remove("open"));
document.addEventListener("keydown",e=>{if(e.key==="Escape")box.classList.remove("open")});
/* Progress bar + scrollspy: highlight the active step in the TOC and mark the
   steps already visited as "done", with a global % progress bar. */
const fill=document.getElementById("progfill"),pct=document.getElementById("progpct");
const toggle=document.getElementById("toggleNotes");
if(toggle) toggle.addEventListener("click",()=>{
    const off=document.body.classList.toggle("no-notes");
    toggle.textContent=off?"Show labels":"Hide labels";
});
const steps=[...document.querySelectorAll(".step")];
const links=[...document.querySelectorAll(".toc a[data-target]")];
const map=Object.fromEntries(links.map(a=>[a.getAttribute("data-target"),a]));
const onScroll=()=>{
    const total=document.documentElement.scrollHeight-window.innerHeight;
    const p=total>0?Math.min(1,window.scrollY/total):1;
    fill.style.width=(p*100).toFixed(1)+"%";
    pct.textContent=Math.round(p*100)+"%";
    const marker=window.innerHeight*0.45;
    let current=null;
    for(const s of steps){ if(s.getBoundingClientRect().top<=marker) current=s; }
    links.forEach(a=>{
        a.classList.remove("active");
        const el=document.getElementById(a.getAttribute("data-target"));
        a.classList.toggle("done",Boolean(el&&el.getBoundingClientRect().top<0));
    });
    if(current&&map[current.id])map[current.id].classList.add("active");
    document.querySelectorAll(".toc-chapter").forEach(ch=>{
        const shown=ch.querySelectorAll("a.done, a.active");
        ch.classList.toggle("done",shown.length===ch.querySelectorAll("a").length);
    });
};
window.addEventListener("scroll",onScroll,{passive:true});
window.addEventListener("load",()=>{
    document.querySelectorAll(".figure img").forEach(el=>{
        el.addEventListener("click",()=>{img.src=el.src;box.classList.add("open")});
    });
    onScroll();
});
</script>
</body>
</html>`

writeFileSync(join(HERE,"index.html"),html,"utf8")
console.log(`index.html written (${html.length} bytes) — ${steps.length} steps, ${chapters.length} chapters`)
