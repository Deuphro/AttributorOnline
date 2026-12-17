/* -------------------------------------------------------------------------
   frontpageDemo.mjs — PROOF OF CONCEPT DE DOCUMENTATION INTERACTIVE.

   Ce script est AUTONOME et n'écrit QUE dans FRONTPAGE/demo/:
     - FRONTPAGE/demo/frontpageDemo.mjs        (ce fichier)
     - FRONTPAGE/demo/screenshots/*.png        (captures)
     - FRONTPAGE/demo/index.html               (documentation interactive)

   Le parcours reproduit le vrai flux utilisateur de l'application, avec les
   TITRES RÉELS créés par les menus (voir resources/config.js et le
   menuTitle des classes: DelimitedTextNode.menuTitle = « Delimited text »,
   PeakPickingNode = « Peak picking », SimpleXYPlotNode = « Simple XY plot »):
     1. Accueil de l'application,
     2. un nœud « Delimited text », alimenté par le fichier de test
        testspliCal_ROIed_RO_0stripped++.txt (4200 paires m/z -> intensité);
        comme dans l'application, le nœud se renomme au nom du fichier,
     3. un nœud « Peak picking » connecté à la source (diagramme naissance/mort
        de la persistance du premier spectre, ici dans le panneau gauche),
     4. un nœud « Simple XY plot » qui reçoit la source ET les pics retenus,
        pour voir le spectre et sa détection superposés.

   Lancement:  node FRONTPAGE/demo/frontpageDemo.mjs
   ------------------------------------------------------------------------- */
import {createServer} from "http"
import {readFile} from "node:fs/promises"
import {mkdirSync,writeFileSync} from "fs"
import path from "path"
import {fileURLToPath} from "url"
import puppeteer from "puppeteer"

const HERE=path.dirname(fileURLToPath(import.meta.url))      // FRONTPAGE/demo
const ROOT=path.resolve(HERE,"..","..")                       // racine du projet
const SHOTS=path.join(HERE,"screenshots")
const PORT=8099
const DATA_FILE="data/testData/testspliCal_ROIed_RO_0stripped++.txt"
const DATA_NAME="testspliCal_ROIed_RO_0stripped++"

mkdirSync(SHOTS,{recursive:true})

const MIME={
    ".html":"text/html",".js":"text/javascript",".mjs":"text/javascript",
    ".css":"text/css",".json":"application/json",".wasm":"application/wasm",
    ".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain"
}

function serve(root,port){
    const server=createServer(async(req,res)=>{
        const url=decodeURIComponent((req.url??"/").split("?")[0])
        const file=path.join(root,url==="/"?"index.html":url)
        if(!path.resolve(file).startsWith(path.resolve(root))){
            res.writeHead(403); res.end(); return
        }
        try{
            const data=await readFile(file)
            res.writeHead(200,{
                "Content-Type":MIME[path.extname(file).toLowerCase()]??"application/octet-stream",
                "Access-Control-Allow-Origin":"*"
            })
            res.end(data)
        }catch{
            res.writeHead(404,{"Content-Type":"text/plain"})
            res.end(`404 ${url}`)
        }
    })
    return new Promise(resolve=>server.listen(port,()=>resolve(server)))
}

const log=(...parts)=>console.log(" [demo]",...parts)
const pause=(ms)=>new Promise(r=>setTimeout(r,ms))

/* Dans la PAGE : repositionne la vue (scroll) du panneau central pour que les
   nœuds ciblés soient TOUS visibles. Le flux est scrollable: après création,
   autoLayout()/revealNode() laissent le scroll sur la position auto-layout et
   des nœuds repositionnés par le script tombaient sous le pli. */
const frameFlow=(targets)=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const c=flow.container
    const wanted=(targets??[]).map(name=>
        [...flow.nodeSet].find(n=>n.title===name||n.title.includes(name))??null
    ).filter(n=>n&&flow.nodeSet.has(n))
    const items=wanted.length?wanted:[...flow.nodeSet]
    if(!items.length) return {error:"aucun nœud à encadrer"}
    flow.updateLinks()
    flow.fitField()
    for(const n of items) flow.revealNode(n)
    const rs=items.map(n=>({
        x:n.parameters.position.x,
        y:n.parameters.position.y,
        w:n.parameters.width,
        h:n.nodeHeight
    }))
    /* Défiler pour que la boîte englobante, marge 60 px comprise, entre dans
       la fenêtre du conteneur (en haut à gauche: scrollLeft/scrollTop min). */
    c.scrollLeft=Math.max(0,Math.min(...rs.map(r=>r.x))-60)
    c.scrollTop=Math.max(0,Math.min(...rs.map(r=>r.y))-60)
    return [...items].map(n=>{
        const r=n.SVGg.node().getBoundingClientRect()
        const cr=c.getBoundingClientRect()
        return {
            title:n.title,
            at:[Math.round(r.x-cr.x),Math.round(r.y-cr.y)],
            size:[Math.round(r.width),Math.round(r.height)],
            visible:r.left>=cr.left-2&&r.right<=cr.right+2
                &&r.top>=cr.top-2&&r.bottom<=cr.bottom+2
        }
    })
}


const steps=[]

const server=await serve(ROOT,PORT)
log(`serveur statique sur http://localhost:${PORT}`)

/* WebGL logiciel: les graphes (Diagramme naissance/mort, Simple XY Plot)
   dessinent via une API WebGL; en headless on force le rendu logiciel. */
const browser=await puppeteer.launch({
    headless:true,
    args:[
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader"
    ]
})
log("Chromium démarré (WebGL logiciel activé)")
const page=await browser.newPage()
await page.setViewport({width:1600,height:1000})

const seen=[]
page.on("console",msg=>{
    const text=msg.text()
    if(text.includes("error")||msg.type()==="error") seen.push(`${msg.type()}: ${text}`)
})
page.on("pageerror",err=>seen.push(`pageerror: ${err.message}`))

await page.goto(`http://localhost:${PORT}/index.html`,{waitUntil:"networkidle2",timeout:90000})
await page.waitForFunction("globalThis.Attributor!==undefined",{timeout:60000})
await page.evaluate(()=>globalThis.Attributor.tableReady)
await pause(1200)
log("page chargée, Attributor prêt")

/* ---- 1. ACCUEIL ------------------------------------------------------ */
await page.screenshot({path:path.join(SHOTS,"01-accueil.png")})
steps.push({id:"01",title:"Accueil de l'application",file:"screenshots/01-accueil.png",
    text:"La page se charge avec le champ de graphe au centre et les panneaux latéraux. C'est ici que tout commence : chaque étape aux deux suivantes ajoute un nœud et le câble à ce champ."})
log("capture 01-accueil.png")

/* ---- 2. DELIMITED TEXT (source de données) --------------------------- */
await page.evaluate((title)=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title,type:"delimitedText"}}}))
},DATA_NAME)
await pause(900)

const loaded=await page.evaluate(async ({DATA_FILE,DATA_NAME})=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const node=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    if(!node) throw new Error("aucun DelimitedTextNode créé")
    const res=await fetch(DATA_FILE)
    if(!res.ok) throw new Error(`fetch ${DATA_FILE} -> ${res.status}`)
    const raw=await res.text()
    node.parameters.source.raw=raw
    node.parameters.source.fileName=`${DATA_NAME}.txt`
    /* Comme dans l'application: l'auto-renommage utilise file.name (extension
       comprise), pas un titre choisi — la démo doit montrer le vrai affichage. */
    node.updateLabel(node.parameters.source.fileName)
    node.parameters.source.pairs=node.parseRaw()
    await node.startResolve()
    node.renderAccordion()
    node.setPosition({x:40,y:40})
    return {pairs:node.parameters.source.pairs.length,title:node.title,status:node.status}
},{DATA_FILE,DATA_NAME})
log(`source chargée: ${loaded.pairs} paires (${loaded.status})`)
const framing2=await page.evaluate(frameFlow,[DATA_NAME])
log(`cadrage source: ${JSON.stringify(framing2)}`)
await pause(1500)

await page.screenshot({path:path.join(SHOTS,"02-table-donnees.png")})
steps.push({id:"02",title:"Source de données — Delimited Text",file:"screenshots/02-table-donnees.png",
    text:`Le nœud « Delimited text » (menu Data du champ de graphe) a reçu le fichier de test ${DATA_NAME}.txt (4 200 paires m/z → intensité, séparées par espaces, détectées automatiquement) ; comme dans l'application, il s'est renommé au nom du fichier. L'accordéon de gauche montre les données chargées dans un tableau.`,
    note:`${loaded.pairs} paires lues, statut ${loaded.status}`})
log("capture 02-table-donnees.png")

/* ---- 3. PEAK PICKING ------------------------------------------------ */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"Peak picking",type:"peakPicking"}}}))
})
await pause(900)

const ppResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    if(!pp) throw new Error("aucun PeakPickingNode créé")
    flow.linkNodes({source:src,sourceIndex:0,target:pp,targetIndex:0,record:false,relayout:false})
    flow.updateLinks()
    await pp.destination.syncInputs(pp)
    await pp.startResolve()
    pp.setPosition({x:360,y:40})
    if(pp.accordion?.parameters?.folded) pp.accordion.unfold()
    return {
        status:pp.status,
        peaks:pp.outputs[0]?.[0]?.dims?.[0]??0,
        pairs:pp.pairsData?.count??0
    }
})
log(`peak picking résolu: statut ${ppResult.status}, ${ppResult.peaks} pics sur ${ppResult.pairs} paires`)
const framing3=await page.evaluate(frameFlow,[DATA_NAME,"Peak picking"])
log(`cadrage PP: ${JSON.stringify(framing3)}`)
await pause(2500)

/* La vue « panneau » laisse le Peak picking visible: on le sélectionne. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    flow.select(pp)
})
await pause(800)
await page.screenshot({path:path.join(SHOTS,"03-peak-picking-panneau.png")})
steps.push({id:"03",title:"Peak Picking — détection des pics",file:"screenshots/03-peak-picking-panneau.png",
    text:"Le nœud « Peak picking » (menu Operation du champ de graphe) reçoit la source et calcule la persistance (naissance/mort) de chaque composante de l'escalier. Le diagramme du panneau de gauche montre ces paires naissance/mort, et la droite de classification trace la frontière.",
    note:`${ppResult.peaks} pics retenus sur ${ppResult.pairs} paires, statut ${ppResult.status}`})
log("capture 03-peak-picking-panneau.png")

/* ---- 4. SIMPLE XY PLOT (spectre superposé aux pics) ------------------ */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"Simple XY plot",type:"simpleXYPlot"}}}))
})
await pause(900)

const plotResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    const plot=[...flow.nodeSet].find(n=>n.constructor.name==="SimpleXYPlotNode")
    if(!plot) throw new Error("aucun SimpleXYPlotNode créé")
    plot.setPosition({x:720,y:40})
    /* Deux câbles sur la même entrée (multiplexée) du plot:
       le spectre complet ET les pics retenus, superposés. */
    flow.linkNodes({source:src,sourceIndex:0,target:plot,targetIndex:0,record:false,relayout:false})
    flow.linkNodes({source:pp,sourceIndex:0,target:plot,targetIndex:0,record:false,relayout:false})
    flow.updateLinks()
    await plot.destination.syncInputs(plot)
    await plot.startResolve()
    /* Le graphe vit dans une fenêtre du panneau central */
    plot.graphDialog?.focus()
    plot.revealPanels?.()
    if(plot.accordion?.parameters?.folded) plot.accordion.unfold()
    const traces=plot.graph?.traces?.map(t=>({title:t.title,points:t.pointCount}))??[]
    return {status:plot.status,traces}
})
log(`plot résolu: statut ${plotResult.status}, traces=${JSON.stringify(plotResult.traces)}`)
const framing4=await page.evaluate(frameFlow,["Simple XY plot"])
log(`cadrage plot: ${JSON.stringify(framing4)}`)
await pause(3000)

/* Le plot en focus pour sa capture plein écran. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const plot=[...flow.nodeSet].find(n=>n.constructor.name==="SimpleXYPlotNode")
    plot.graphDialog?.focus()
    plot.revealPanels?.()
})
await pause(800)
await page.screenshot({path:path.join(SHOTS,"04-simple-xy-plot.png")})
steps.push({id:"04",title:"Visualisation — Simple XY Plot",file:"screenshots/04-simple-xy-plot.png",
    text:"La fenêtre centrale du « Simple XY plot » (menu Display du champ de graphe) affiche le spectre complet (trace bleue) superposé aux pics retenus par le Peak picking (trace rouge). L'inspecteur de droite liste les traces, leur couleur et leurs options d'affichage (WebGL pour les gros nuages de points, SVG pour les traces interactives).",
    note:"Traces: "+plotResult.traces.map(t=>`${t.title} (${t.points} pts)`).join(" · ")})
log("capture 04-simple-xy-plot.png")

/* ---- 5. VUE D'ENSEMBLE DU PIPELINE ---------------------------------- */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    const plot=[...flow.nodeSet].find(n=>n.constructor.name==="SimpleXYPlotNode")
    /* Le fenêtre du graphe couvre tout le panneau central: on la replie en
       barre de titre pour laisser le flux visible dans la capture. */
    plot.graphDialog?.fold()
    plot.graphDialog?.blur?.()
    for(const n of [src,pp,plot]) n.setPosition(
        n===src?{x:20,y:60}:n===pp?{x:330,y:40}:{x:700,y:60})
    flow.updateLinks()
})
await pause(600)
const framing5=await page.evaluate(frameFlow,[DATA_NAME,"Peak picking","Simple XY plot"])
log(`cadrage pipeline: ${JSON.stringify(framing5)}`)
await pause(1000)
await page.screenshot({path:path.join(SHOTS,"05-vue-ensemble.png")})
const linkCount=await page.evaluate(()=>globalThis.Attributor.channel.get("mainFlow").linkList.length)
steps.push({id:"05",title:"Le pipeline complet",file:"screenshots/05-vue-ensemble.png",
    text:"Les trois nœuds sont câblés sur le champ : la source alimente le Peak picking et le Simple XY plot ; le Peak picking alimente lui aussi le plot. Chaque accordéon latéral suit le nœud sélectionné.",
    note:`${linkCount} câble(s) posé(s)`})
log(`capture 05-vue-ensemble.png (${linkCount} câbles)`)

/* ---- 6. GÉNÉRATION DE LA DOCUMENTATION INTERACTIVE ------------------- */
const css=`
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{font-family:"Segoe UI",system-ui,-apple-system,sans-serif;background:#0c0f16;color:#e8edf6;line-height:1.55}
a{color:#6fc3ff;text-decoration:none}
.container{max-width:1100px;margin:0 auto;padding:0 22px}
.hero{background:linear-gradient(135deg,#0f1626 0%,#16233d 55%,#1b1f38 100%);border-bottom:1px solid #2a3550;padding:56px 0 46px}
.hero h1{font-size:2.2rem;font-weight:700;letter-spacing:.3px}
.hero p{margin-top:10px;color:#b9c4d9;max-width:720px}
.hero .badges{margin-top:18px;display:flex;gap:10px;flex-wrap:wrap}
.badge{background:#1d2a45;border:1px solid #33436b;color:#a9c3ea;padding:5px 12px;border-radius:999px;font-size:.82rem}
.toc{position:sticky;top:0;z-index:20;background:rgba(12,15,22,.94);backdrop-filter:blur(6px);border-bottom:1px solid #232d45;padding:10px 0}
.toc ul{display:flex;justify-content:center;gap:22px;flex-wrap:wrap;list-style:none}
.toc a{color:#8fd0ff;font-size:.9rem}
.toc a:hover{color:#fff}
main{padding:38px 0 70px}
.step{display:grid;grid-template-columns:56px 1fr;gap:18px;margin-bottom:52px}
.step-num{width:56px;height:56px;border-radius:14px;background:linear-gradient(145deg,#223157,#141c30);border:1px solid #33436b;display:grid;place-items:center;font-size:1.3rem;font-weight:700;color:#7fb7ff}
.step h2{font-size:1.35rem;color:#fff;margin-bottom:8px}
.step .lead{color:#b9c4d9}
.step .note{display:inline-block;margin-top:10px;background:#14233c;border:1px solid #24406b;color:#9fc4f0;padding:4px 10px;border-radius:8px;font-size:.8rem}
.figure{margin-top:16px;border:1px solid #2a3550;border-radius:14px;overflow:hidden;background:#080b10}
.figure img{display:block;width:100%;height:auto;cursor:zoom-in;transition:transform .18s}
.figure img:hover{transform:scale(1.006)}
.figure figcaption{padding:10px 14px;font-size:.82rem;color:#93a3c0;border-top:1px solid #1d2740}
#lightbox{position:fixed;inset:0;background:rgba(4,6,10,.92);display:none;place-items:center;z-index:100;cursor:zoom-out;padding:24px}
#lightbox.open{display:grid}
#lightbox img{max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 24px 80px rgba(0,0,0,.7)}
.nextstep{display:block;text-align:center;margin-top:-16px;margin-bottom:38px;color:#b9c4d9;font-size:.85rem}
footer{border-top:1px solid #1d2740;padding:26px 0 40px;text-align:center;color:#7b8aa6;font-size:.82rem}
footer code{background:#171f33;border:1px solid #2a3550;padding:2px 6px;border-radius:6px}
@media(max-width:720px){.step{grid-template-columns:1fr}.hero h1{font-size:1.6rem}}
`
const card=(step,index)=>`
<section class="step" id="step-${index}">
    <div class="step-num">${String(index+1).padStart(2,"0")}</div>
    <div>
        <h2>${step.title}</h2>
        <p class="lead">${step.text}</p>
        ${step.note?`<span class="note">${step.note}</span>`:""}
        <div class="figure">
            <img src="${step.file}" alt="${step.title}" loading="lazy"/>
            <figcaption>Capture d'écran — ${step.file}</figcaption>
        </div>
    </div>
</section>`

const html=`<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Attributor Online — Parcours de démonstration</title>
<style>${css}</style>
</head>
<body>
<header class="hero">
    <div class="container">
        <h1>Attributor Online — Parcours de démonstration</h1>
        <p>Preuve de concept de documentation interactive : chaque étape du parcours réel de l'application
        (chargement de données → détection de pics → visualisation) est capturée dans un vrai navigateur,
        avec une légende qui décrit ce que l'utilisateur voit et ce qui se passe sous le capot.</p>
        <div class="badges">
            <span class="badge">Données : testspliCal_ROIed_RO_0stripped++</span>
            <span class="badge">4 200 paires m/z → intensité</span>
            <span class="badge">3 nœuds · 3 câbles</span>
            <span class="badge">Captures headless 1600 × 1000</span>
        </div>
    </div>
</header>
<nav class="toc">
    <ul>
        ${steps.map((s,i)=>`<li><a href="#step-${i}">${String(i+1).padStart(2,"0")} — ${s.title}</a></li>`).join("")}
    </ul>
</nav>
<main class="container">
    ${steps.map(card).join("")}
    <span class="nextstep">← revenir en haut ↑</span>
</main>
<footer class="container">
    <p>Documentation générée automatiquement par <code>node FRONTPAGE/demo/frontpageDemo.mjs</code> —
    captures prises dans un Chromium headless, <strong>aucun fichier du projet n'a été modifié</strong> par la démo.</p>
</footer>
<div id="lightbox"><img src="" alt=""/></div>
<script>
const box=document.getElementById("lightbox");const img=box.querySelector("img");
document.querySelectorAll(".figure img").forEach(el=>{
  el.addEventListener("click",()=>{img.src=el.src;box.classList.add("open")});
});
box.addEventListener("click",()=>box.classList.remove("open"));
document.addEventListener("keydown",e=>{if(e.key==="Escape")box.classList.remove("open")});
</script>
</body>
</html>`
writeFileSync(path.join(HERE,"index.html"),html,"utf8")
log(`index.html écrit (${html.length} octets)`)

/* ---- 7. RÉSUMÉ ET ARRÊT --------------------------------------------- */
log("==================================================")
log(`${steps.length} étapes documentées:`)
for(const s of steps) log(`   - ${s.id}  ${s.title}  → ${s.file}`)
if(seen.length){
    log(`ATTENTION — ${seen.length} erreur(s) navigateur remontée(s) pendant le parcours:`)
    for(const e of seen.slice(0,10)) log(`   ! ${e}`)
}else{
    log("aucune erreur navigateur remontée pendant le parcours")
}
await browser.close()
server.close()
log("terminé")


