/* -------------------------------------------------------------------------
   frontpageDemo.mjs — INTERACTIVE GUIDED WALKTHROUGH GENERATOR.

   Standalone. The only files it ever writes are
     - FRONTPAGE/demo/frontpageDemo.mjs   (this file)
     - FRONTPAGE/demo/screenshots/*.png   (headless screenshots)
     - FRONTPAGE/demo/index.html          (the interactive walkthrough)

   The walkthrough reproduces the REAL user flow of the application, using the
   REAL node titles created by the menus (menuTitle statics: « Delimited
   text », « Peak Picking », « XY Plot », « FKMD », « Attribution »):

     Chapter I   — Explore the raw spectrum
        1. Application home screen.
        2. A « Delimited text » node fed by the test file
           processed_07105a.txt (15,073 m/z → intensity pairs, tab
           separated); like in the app the node renames itself after the
           file name.
        3. A « Peak Picking » node wired to the source (birth/death
           persistence diagram in the left panel).
        4. An « XY Plot » node receiving the source AND the retained peaks.
     Chapter II  — Derive the Kendrick mass scale
        5. An « FKMD » node (reference notation "CH2") rescales the raw
           spectrum on the Kendrick m/z axis; its accordion shows the
           typed formula.
        6. The F-KMD products become visible through a SECOND XY Plot, wired
           to the FKMD output: the straight mass-defect view opens in its own
           dialog window.
     Chapter III — Attribute formulas to peaks
        7. An « Attribution » node wired to the picked peaks; its plan
           combines CH2/NH/O/C bricks with [H+], explaining every peak
           inside the 10 ppm tolerance window.
     Wrap-up     — The full pipeline, all six nodes wired, every graph
           window folded back so the whole flow is visible.

   Run:  node FRONTPAGE/demo/frontpageDemo.mjs
   ------------------------------------------------------------------------- */
import {createServer} from "http"
import {readFile} from "node:fs/promises"
import {mkdirSync,writeFileSync} from "fs"
import path from "path"
import {fileURLToPath} from "url"
import puppeteer from "puppeteer"

const HERE=path.dirname(fileURLToPath(import.meta.url))     // FRONTPAGE/demo
const ROOT=path.resolve(HERE,"..","..")                      // project root
const SHOTS=path.join(HERE,"screenshots")
const PORT=8099
const DATA_FILE="data/testData/processed_07105a.txt"
const DATA_NAME="processed_07105a"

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
    if(!items.length) return {error:"no node to frame"}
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
            /* Visible in the CAPTURE means inside the page viewport: the full
               screenshot is 1600×1000, so a node that fits inside it shows up
               even if the scrollable flow container is larger than the graph. */
            visible:r.left>=0&&r.right<=window.innerWidth
                &&r.top>=0&&r.bottom<=window.innerHeight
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

/* ====================================================================== */
/* CHAPTER 1 — EXPLORE THE RAW SPECTRUM                                    */
/* ====================================================================== */

/* ---- 1. HOME --------------------------------------------------------- */
await page.screenshot({path:path.join(SHOTS,"01-home.png")})
steps.push({id:"01",chapter:1,title:"Application home",file:"screenshots/01-home.png",
    text:"Attributor Online loads with the graph canvas in the middle and the side panels around it.<br/>This is where every session starts: the steps below add one node after another and wire them on this canvas, the way a real user would build a pipeline by hand.",
    note:"Headless Chromium capture · 1600 × 1000"})
log("capture 01-home.png")

/* ---- 2. DELIMITED TEXT (data source) ---------------------------------- */
/* The workflow begins by picking a dataset: the user imports the file
   processed_07105a.txt into a Delimited Text node. As in the app, the node
   renames itself after the file name (file.name includes the extension). */
await page.evaluate((title)=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title,type:"delimitedText"}}}))
},DATA_NAME)
await pause(900)

const loaded=await page.evaluate(async ({DATA_FILE,DATA_NAME})=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const node=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    if(!node) throw new Error("no DelimitedTextNode created")
    const res=await fetch(DATA_FILE)
    if(!res.ok) throw new Error(`fetch ${DATA_FILE} -> ${res.status}`)
    const raw=await res.text()
    node.parameters.source.raw=raw
    node.parameters.source.fileName=`${DATA_NAME}.txt`
    /* Real app behaviour: the auto-rename uses file.name (extension included),
       not a chosen title — the demo must show the genuine display. */
    node.updateLabel(node.parameters.source.fileName)
    node.parameters.source.pairs=node.parseRaw()
    await node.startResolve()
    node.renderAccordion()
    node.setPosition({x:40,y:40})
    return {pairs:node.parameters.source.pairs.length,title:node.title,status:node.status}
},{DATA_FILE,DATA_NAME})
log(`source loaded: ${loaded.pairs} pairs (${loaded.status})`)
const framing2=await page.evaluate(frameFlow,[DATA_NAME])
log(`source framed: ${JSON.stringify(framing2)}`)
/* Reveal the node's side panel: the accordion carries the DATA ITSELF (the
   15,073-row table), which is the "dialog" a Delimited Text node speaks. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const node=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    flow.select(node)
    node.revealPanels?.()
    if(node.accordion?.parameters?.folded) node.accordion.unfold()
})
await pause(1500)

await page.screenshot({path:path.join(SHOTS,"02-delimited-text.png")})
steps.push({id:"02",chapter:1,title:"Select the dataset — Delimited Text",file:"screenshots/02-delimited-text.png",
    text:`A « Delimited text » node (Data menu) receives the file ${DATA_NAME}.txt — 15,073 m/z → intensity pairs, tab-separated, the separator being auto-detected. As in the application, the node renames itself after the file name. The left accordion lists the loaded data in a table.`,
    note:`${loaded.pairs} pairs read · status ${loaded.status}`,
    annotations:[
        "The file is picked through the native file dialog: <code>processed_07105a.txt</code> is one of the samples shipped under <code>data/testData/</code>.",
        "Delimited text stands in for the raw import step — the resulting <em>XY wave</em> (m/z → intensity) is the entry point of the whole pipeline."
    ]})
log("capture 02-delimited-text.png")

/* ---- 3. PEAK PICKING ------------------------------------------------ */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"Peak picking",type:"peakPicking"}}}))
})
await pause(900)

const ppResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    if(!pp) throw new Error("no PeakPickingNode created")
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
log(`peak picking resolved: status ${ppResult.status}, ${ppResult.peaks} peaks from ${ppResult.pairs} pairs`)
const framing3=await page.evaluate(frameFlow,[DATA_NAME,"Peak picking"])
log(`PP framed: ${JSON.stringify(framing3)}`)
await pause(2500)

/* Selecting the node keeps it visible in the left panel view. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    flow.select(pp)
    pp.revealPanels?.()
})
await pause(800)
await page.screenshot({path:path.join(SHOTS,"03-peak-picking.png")})
steps.push({id:"03",chapter:1,title:"Peak Picking — detect the peaks",file:"screenshots/03-peak-picking.png",
    text:"A « Peak Picking » node (Operation menu) receives the source wave and computes the persistence (birth/death) of every component of the staircase. The left panel diagram shows these birth/death pairs, and the classification frontier draws the threshold.",
    note:`${ppResult.peaks} peaks retained over ${ppResult.pairs} pairs · status ${ppResult.status}`,
    annotations:[
        "Peaks are not chosen by a fixed intensity cut: the persistence diagram keeps the components that survive long enough, which is robust to baseline and noise.",
        "The output is a new stripped-down <em>XY wave</em> — exactly the peak list that the Attribution node will work on in Chapter 3."
    ]})
log("capture 03-peak-picking.png")

/* ---- 4. SIMPLE XY PLOT (spectrum + detected peaks) ------------------- */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"XY plot",type:"simpleXYPlot"}}}))
})
await pause(900)

const plotResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    const plot=[...flow.nodeSet].find(n=>n.constructor.name==="SimpleXYPlotNode")
    if(!plot) throw new Error("no SimpleXYPlotNode created")
    plot.setPosition({x:720,y:40})
    /* Two cables into the same (multiplexed) plot input: the full spectrum
       AND the retained peaks, superimposed. */
    flow.linkNodes({source:src,sourceIndex:0,target:plot,targetIndex:0,record:false,relayout:false})
    flow.linkNodes({source:pp,sourceIndex:0,target:plot,targetIndex:0,record:false,relayout:false})
    flow.updateLinks()
    await plot.destination.syncInputs(plot)
    await plot.startResolve()
    /* The graph lives inside a window of the central panel */
    plot.graphDialog?.focus()
    plot.revealPanels?.()
    if(plot.accordion?.parameters?.folded) plot.accordion.unfold()
    const traces=plot.graph?.traces?.map(t=>({title:t.title,points:t.pointCount}))??[]
    return {status:plot.status,traces}
})
log(`plot resolved: status ${plotResult.status}, traces=${JSON.stringify(plotResult.traces)}`)
const framing4=await page.evaluate(frameFlow,["XY plot"])
log(`plot framed: ${JSON.stringify(framing4)}`)
await pause(3000)

/* The plot focused for its fullscreen capture. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const plot=[...flow.nodeSet].find(n=>n.constructor.name==="SimpleXYPlotNode")
    plot.graphDialog?.focus()
    plot.revealPanels?.()
})
await pause(800)
await page.screenshot({path:path.join(SHOTS,"04-xy-plot.png")})
steps.push({id:"04",chapter:1,title:"Visualise — XY Plot of the spectrum",file:"screenshots/04-xy-plot.png",
    text:"The central window of the « XY plot » node (Display menu) shows the full spectrum (blue trace) with the peaks retained by Peak Picking on top (red trace). The right inspector lists the traces, their colour and their display options (WebGL for dense point clouds, SVG for interactive traces).",
    note:"Traces: "+plotResult.traces.map(t=>`${t.title} (${t.points} pts)`).join(" · "),
    annotations:[
        "Chapter 1 is complete: data selected, peaks detected, spectrum visualised. The session now starts a second branch with a Kendrick mass-defect derivation."
    ]})
log("capture 04-xy-plot.png")

/* ====================================================================== */
/* CHAPTER 2 — DERIVATION F-KMD                                            */
/* ====================================================================== */

/* ---- 5. F-KMD (Kendrick derivation) ---------------------------------- */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"F-KMD",type:"fkmd"}}}))
})
await pause(900)

const fkmdResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const fkmd=[...flow.nodeSet].find(n=>n.constructor.name==="FKMDNode")
    if(!fkmd) throw new Error("no FKMDNode created")
    /* High in the flow: the FKMD node branches from the raw source and the
       second plot reads its output — everything stays above the fold. */
    fkmd.setPosition({x:40,y:140})
    /* The reference notation is typed inside the node (here CH2); it is read
       live but only committed to the kernel on Enter / resolve. */
    fkmd.parameters.notation="CH2"
    await fkmd.readFormula()
    flow.linkNodes({source:src,sourceIndex:0,target:fkmd,targetIndex:0,record:false,relayout:false})
    flow.updateLinks()
    await fkmd.destination.syncInputs(fkmd)
    await fkmd.startResolve()
    if(fkmd.accordion?.parameters?.folded) fkmd.accordion.unfold()
    return {
        status:fkmd.status,
        mz:fkmd.formula?.mz??null,
        points:fkmd.outputs[0]?.[0]?.dims?.[0]??0
    }
})
log(`F-KMD resolved: status ${fkmdResult.status}, reference m/z=${fkmdResult.mz}, ${fkmdResult.points} points`)

/* ---- 6. F-KMD XY PLOT — make the derivation visible ------------------- */
/* A derivation has to be DISPLAYED to be seen: a second « XY Plot » node is
   wired to the FKMD output so the Kendrick transform (mass defect on the Y
   axis) shows up in its own dialog window. */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"F-KMD plot",type:"simpleXYPlot"}}}))
})
await pause(900)

const fkmdPlotResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const fkmd=[...flow.nodeSet].find(n=>n.constructor.name==="FKMDNode")
    const allPlots=[...flow.nodeSet].filter(n=>n.constructor.name==="SimpleXYPlotNode")
    const plot2=allPlots[allPlots.length-1]   // the plot just created
    if(!plot2) throw new Error("no second SimpleXYPlotNode created")
    /* Same row as the FKMD node, so the branch stays above the fold. */
    plot2.setPosition({x:360,y:140})
    flow.linkNodes({source:fkmd,sourceIndex:0,target:plot2,targetIndex:0,record:false,relayout:false})
    flow.updateLinks()
    await plot2.destination.syncInputs(plot2)
    await plot2.startResolve()
    /* fold the FIRST spectrum plot back so the F-KMD branch reads clearly */
    const first=[...flow.nodeSet].find(n=>n.constructor.name==="SimpleXYPlotNode"&&n!==plot2)
    first?.graphDialog?.fold()
    first?.graphDialog?.blur?.()
    return {
        status:plot2.status,
        points:plot2.graph?.traces?.[0]?.pointCount??0,
        traces:plot2.graph?.traces?.map(t=>({title:t.title,points:t.pointCount}))??[]
    }
})
log(`F-KMD plot resolved: status ${fkmdPlotResult.status}, traces=${JSON.stringify(fkmdPlotResult.traces)}`)

/* --- capture the F-KMD dialog (the derivation, VISIBLE) ----------------- */
/* The result of a derivation is a graph: opening the « F-KMD plot » dialog
   is what makes the Kendrick transform visible. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const plots=[...flow.nodeSet].filter(n=>n.constructor.name==="SimpleXYPlotNode")
    const plot2=plots[plots.length-1]
    plot2.graphDialog?.unfold?.()
    plot2.graphDialog?.focus?.()
    plot2.revealPanels?.()
})
await pause(1500)
await page.screenshot({path:path.join(SHOTS,"05-fkmd-dialog.png")})
const fkmdDialogStep={id:"05b",chapter:2,title:"F-KMD dialogue — the mass-defect view",file:"screenshots/05-fkmd-dialog.png",
    text:"The « F-KMD plot » dialog shows what the derivation changed. The axis of the Kendrick mass scale is now the reference CH2 (nominal 14.01565), and the <em>defect</em> Δ = X′ − round(X′) is plotted vertically — homologous series collapse onto the same horizontal level.",
    note:`${fkmdPlotResult.points} transformed points · trace "F-KMD plot"`,
    annotations:[
        "The Y axis is not the intensity: it is the mass defect of the Kendrick-scaled m/z. A homologous series (CH2 steps, 14.01565) shares the same defect, which is exactly what F-KMD makes visible.",
        "Nothing is recomputed for display: the dialog simply opens the product wave the FKMD node already published — the same XY wave any downstream node would receive."
    ]}
log("capture 05-fkmd-dialog.png")

/* --- capture the F-KMD flow ------------------------------------------- */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const plots=[...flow.nodeSet].filter(n=>n.constructor.name==="SimpleXYPlotNode")
    const plot2=plots[plots.length-1]
    plot2.graphDialog?.fold()
    plot2.graphDialog?.blur?.()
    const fkmd=[...flow.nodeSet].find(n=>n.constructor.name==="FKMDNode")
    flow.select(fkmd)
    fkmd.revealPanels?.()
})
await pause(900)
const framing5=await page.evaluate(frameFlow,[DATA_NAME,"F-KMD","F-KMD plot"])
log(`F-KMD framed: ${JSON.stringify(framing5)}`)
await pause(2500)
await page.screenshot({path:path.join(SHOTS,"05-fkmd.png")})
steps.push({id:"05",chapter:2,title:"Derive — F-KMD (Kendrick mass defect)",file:"screenshots/05-fkmd.png",
    text:"An « FKMD » node (Operation menu) rescales the spectrum around a reference m/z obtained from the typed formula. Here the reference is CH2 (typing triggers live parsing; the kernel is fed on resolve). The output is the Kendrick transform of the input wave — wired here to a dedicated « F-KMD plot » so the result is immediately visible.",
    note:`status ${fkmdResult.status} · reference m/z ${fkmdResult.mz} · ${fkmdResult.points} points → F-KMD plot`,
    annotations:[
        "The transform divides each m/z by the reference then multiplies by its rounded value: X′ = X·round(m<sub>ref</sub>)/m<sub>ref</sub>, and the <em>defect</em> Y′ = X′ − round(X′). Homologous series (Δ CH2 = 14.01565) line up on the same defect.",
        "The formula is typed in <em>chemistry notation</em> (e.g. CH2 or C6H12O6 [H+]) — the same grammar the whole application shares, so the node and the kernel never disagree on what a formula is."
    ]})
log("capture 05-fkmd.png")
steps.push(fkmdDialogStep)

/* ====================================================================== */
/* CHAPTER 3 — ATTRIBUTION                                                 */
/* ====================================================================== */

/* ---- 6. ATTRIBUTION (branch the peak list) --------------------------- */
await page.evaluate(()=>{
    dispatchEvent(new CustomEvent("createNode",{detail:{msg:{title:"Attribution",type:"attribution"}}}))
})
await pause(900)

/* The Attribution node has TWO inputs: a multiplexed XY-wave input and a
   FormulaCollection input. Here we branch the picked peaks (XY wave) so the
   node proposes a plan (CH2/NH/O/C groups, [H+] adduct) and attributes every
   peak inside the tolerance. */
const attrResult=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
    if(!attr) throw new Error("no AttributionNode created")
    attr.setPosition({x:920,y:30})
    flow.linkNodes({source:pp,sourceIndex:0,target:attr,targetIndex:0,record:false,relayout:false})
    flow.updateLinks()
    await attr.destination.syncInputs(attr)
    await attr.startResolve()
    if(attr.accordion?.parameters?.folded) attr.accordion.unfold()
    const a0=attr.attributions?.[0]??null
    const entries=a0?.entries??[]
    const coveredPeaks=new Set(entries.map(e=>e.target?.index).filter(x=>x!==undefined&&x!==null)).size
    return {
        status:attr.status,
        points:a0?.pointCount??0,
        attributed:coveredPeaks,
        formulas:entries.length,
        groups:attr.parameters?.combining?.map(g=>g.group)??[]
    }
})
log(`attribution resolved: status ${attrResult.status}, ${attrResult.formulas} formula(s) for ${attrResult.attributed}/${attrResult.points} peaks, groups=${JSON.stringify(attrResult.groups)}`)
const framing6=await page.evaluate(frameFlow,["Peak picking","Attribution"])
log(`attribution framed: ${JSON.stringify(framing6)}`)
await pause(3500)

await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
    flow.select(attr)
    attr.revealPanels?.()
    if(attr.accordion?.parameters?.folded) attr.accordion.unfold()
})
await pause(800)
await page.screenshot({path:path.join(SHOTS,"06-attribution.png")})
steps.push({id:"06",chapter:3,title:"Branch — Attribution of the peak list",file:"screenshots/06-attribution.png",
    text:"An « Attribution » node (Operation menu) is wired to the picked peaks. Its two inputs accept XY waves and formula collections (patterns). Left empty here, the pattern input lets the node propose its own formula plan — the default combining groups CH2/NH/O/C with [H+] ionisation — and attributes each peak inside the tolerance.",
    note:`status ${attrResult.status} · ${attrResult.formulas} formula(s) covering ${attrResult.attributed}/${attrResult.points} peaks · groups: ${attrResult.groups.join(", ")}`,
    annotations:[
        "Multi-branch flows are the norm: Chapter 2 kept an F-KMD branch while the peak list branches into the Attribution node — nothing is duplicated, each node publishes its own products.",
        "The result is a <em>FormulaCollection</em> on the output anchors: one carries the attributed formulas, the other a forest view for homologous series."
    ]})
log("capture 06-attribution.png")

/* --- the Attribution readout, close up --------------------------------- */
/* Selecting the node brings its accordion to the fore — this is the panel
   that gives the attribution its numbers. */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
    flow.select(attr)
    attr.revealPanels?.()
    const container=attr.accordion?.DOMelt?.container
    if(container?.isConnected){
        const panel=container.parentElement
        if(panel) panel.scrollTop=0
    }
})
await pause(600)
await page.screenshot({path:path.join(SHOTS,"06-attribution-accordion.png")})
steps.push({id:"06b",chapter:3,title:"The attribution readout, close-up",file:"screenshots/06-attribution-accordion.png",
    text:"Selecting the node reveals its accordion in the side panel: the plan (groups, ionisation, charge), the tolerance window, and the readout of the last resolve — how many peaks were matched inside the 10 ppm window and how many formulas were kept per peak.",
    note:`readout: ${attrResult.formulas} formula(s), ${attrResult.attributed}/${attrResult.points} peaks covered`,
    annotations:[
        "The Attribution node does not consume the spectrum, only the <em>peak list</em>: 8,377 retained peaks in, formulas out. The raw 15,073-point intensity trace would only slow the sieve down.",
        "Every number in this panel is a <em>reading</em> of the resolved state — nothing is stored twice, so the panel can never disagree with the published FormulaCollection."
    ]})
log("capture 06-attribution-accordion.png")

/* --- the attribution FOREST dialog ------------------------------------- */
/* The Attribution node publishes TWO results: the formulas themselves and
   their homologous-series network (the forest). Opening that central dialog
   shows the structural information the node adds. Growing the network is a
   distinct user action in the app (the "Grow network" button) — we trigger it
   the same way the button does. */
const forestInfo=await page.evaluate(async ()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
    if(!attr?.startForest) return {graphs:0,vertices:0,hasDialog:false}
    await attr.startForest()
    /* `startForest` publishes the components; the graph batches are built lazily
       by the (memoised) `buildForestGraphs`. Calling it here mirrors what the
       render path does the moment the dialog/panels need a drawing. */
    const batches=attr.buildForestGraphs?.()??attr.forestGraphs??[]
    const vertices=batches.reduce((acc,b)=>
        acc+(b?.graphs??[]).reduce((s,g)=>s+((g?.vertices?.length)??0),0),0)
    const graphCount=batches.reduce((acc,b)=>acc+(b?.graphs?.length??0),0)
    let components=0
    for(const batch of attr.forestComponents??[]){
        components+=(batch?.components?.length??0)
    }
    return {
        batches:batches.length,
        graphCount,
        vertices,
        components,
        hasDialog:Boolean(attr.forestDialog),
        busy:attr.forestBusy??false
    }
})
if(forestInfo.hasDialog&&forestInfo.vertices>0){
    await page.evaluate(()=>{
        const flow=globalThis.Attributor.channel.get("mainFlow")
        const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
        attr.forestDialog.focus()
        attr.revealPanels?.()
    })
    log(`forest stats: ${JSON.stringify(forestInfo)}`)
    await pause(1200)
    await page.screenshot({path:path.join(SHOTS,"06-attribution-forest.png")})
    steps.push({id:"06c",chapter:3,title:"The attribution forest dialog",file:"screenshots/06-attribution-forest.png",
        text:"The Attribution node also exposes a <em>forest</em>: the peak list is walked with the forest's brick set (default CH2) and every pair of peaks whose mass gap matches a brick is joined — homologous series show up as linked chains in the network shown in the central dialog.",
        note:`${forestInfo.vertices.toLocaleString("en-US")} peak-vertices · ${forestInfo.graphCount.toLocaleString("en-US")} homologous component(s)`,
        annotations:[
            "Each vertex is a detected peak; each edge is a mass gap matching a brick (default CH2 = 14.01565). The network is the shortcut between \"a list of formulas\" and \"see the series that the chemistry is made of\".",
            "Both results coexist: the FormulaCollection on the outputs feeds downstream nodes, while this dialog is a pure <em>reading</em> — nothing is recomputed for display."
        ]})
    log("capture 06-attribution-forest.png")
}else{
    log(`forest dialog skipped (${JSON.stringify(forestInfo)})`)
}

/* ---- 7. FULL PIPELINE ------------------------------------------------ */
await page.evaluate(()=>{
    const flow=globalThis.Attributor.channel.get("mainFlow")
    const src=[...flow.nodeSet].find(n=>n.constructor.name==="DelimitedTextNode")
    const pp=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
    const plots=[...flow.nodeSet].filter(n=>n.constructor.name==="SimpleXYPlotNode")
    const plot=plots[0]
    const plot2=plots[plots.length-1]
    const fkmd=[...flow.nodeSet].find(n=>n.constructor.name==="FKMDNode")
    const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
    /* Fold every graph dialog back to its title bar so the whole flow is
       visible in one capture, then lay the six nodes out on two rows, all in
       the upper part of the canvas. */
    for(const p of plots){ p.graphDialog?.fold(); p.graphDialog?.blur?.() }
    const row1={y:24}
    const row2={y:112}
    for(const n of [src,pp,plot,fkmd,plot2,attr]) n.setPosition(
        n===src?{x:20,...row1}:
        n===pp?{x:250,...row1}:
        n===plot?{x:480,...row1}:
        n===fkmd?{x:20,...row2}:
        n===plot2?{x:250,...row2}:
        {x:480,...row2})
    flow.updateLinks()
})
await pause(600)
const framing7=await page.evaluate(frameFlow,[DATA_NAME,"Peak picking","XY plot","F-KMD","F-KMD plot","Attribution"])
log(`pipeline framed: ${JSON.stringify(framing7)}`)
await pause(1000)
await page.screenshot({path:path.join(SHOTS,"07-full-pipeline.png")})
const linkCount=await page.evaluate(()=>globalThis.Attributor.channel.get("mainFlow").linkList.length)
steps.push({id:"07",chapter:4,title:"The full session pipeline",file:"screenshots/07-full-pipeline.png",
    text:"The session is complete: the Delimited Text source feeds the Peak Picking node and the F-KMD derivation; the first XY plot shows spectrum + peaks, the second XY plot shows the Kendrick mass defect; and the Attribution node consumes the peak list. Everything is wired on the same canvas, every accordion follows the selected node.",
    note:`${linkCount} cable(s) laid · 6 nodes on the canvas`})
log(`capture 07-full-pipeline.png (${linkCount} cables)`)
/* ---- 6. GÉNÉRATION DE LA DOCUMENTATION INTERACTIVE ------------------- */
const roman=["I","II","III","IV","V"]
const chapters=[
    {num:"I",title:"Explore the raw spectrum",sub:"Select a dataset · detect peaks · visualise"},
    {num:"II",title:"Derive the Kendrick mass scale",sub:"F-KMD mass-defect derivation"},
    {num:"III",title:"Attribute formulas to peaks",sub:"Branch the peak list · plan · attribute"},
    {num:"IV",title:"Wrap-up",sub:"The complete session pipeline"}
]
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
.figure{margin-top:16px;border:1px solid #2a3550;border-radius:14px;overflow:hidden;background:#080b10}
.figure img{display:block;width:100%;height:auto;cursor:zoom-in}
.figure figcaption{padding:10px 14px;font-size:.82rem;color:#93a3c0;border-top:1px solid #1d2740}
#lightbox{position:fixed;inset:0;background:rgba(4,6,10,.94);display:none;place-items:center;z-index:100;cursor:zoom-out;padding:24px}
#lightbox.open{display:grid}
#lightbox img{max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 24px 80px rgba(0,0,0,.7)}
footer{border-top:1px solid #1d2740;padding:26px 0 40px;text-align:center;color:#7b8aa6;font-size:.82rem}
footer code{background:#171f33;border:1px solid #2a3550;padding:2px 6px;border-radius:6px}
@media(max-width:960px){.layout{grid-template-columns:1fr}.sidebar{position:static}.toc{max-height:none}.hero h1{font-size:1.6rem}}
`
const stepFigures=(step)=>step.files?.length
    ? step.files.map((file,fi)=>`<figure class="figure">
        <img src="${file}" alt="${step.title} — view ${fi+1}" loading="lazy"/>
        <figcaption>Screenshot — ${file}</figcaption>
    </figure>`).join("")
    : `<figure class="figure">
        <img src="${step.file}" alt="${step.title}" loading="lazy"/>
        <figcaption>Screenshot — ${step.file}</figcaption>
    </figure>`
const stepCard=(step,index)=>`
<section class="step" id="step-${step.id}" data-step="${step.id}">
    <span class="step-chapter">Chapter ${chapterOf(step.chapter)} · ${chapters[(step.chapter??1)-1].title}</span>
    <h2><span class="step-num">${String(index+1).padStart(2,"0")}</span>${step.title}</h2>
    <p class="lead">${step.text}</p>
    ${step.note?`<p class="note">${step.note}</p>`:""}
    ${step.annotations?.length?`<div class="annotations">${step.annotations.map(a=>`<div class="annotation">${a}</div>`).join("")}</div>`:""}
    ${stepFigures(step)}
</section>`

const html=`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Attributor Online — Guided demo</title>
<style>${css}</style>
</head>
<body>
<header class="hero" id="top">
    <div class="wrap">
        <div class="crumb"><a href="../index.html">← Back to the front page</a></div>
        <h1>Attributor Online — guided demo</h1>
        <p>A step-by-step tour of a typical session: pick a dataset (Delimited Text), detect its peaks, visualise the
        spectrum, derive the F-KMD mass-defect view, then branch into formula Attribution — all captured in a real
        browser with annotations that explain what is happening under the hood.</p>
        <div class="badges">
            <span class="badge">Dataset: processed_07105a.txt</span>
            <span class="badge">15,073 m/z → intensity pairs</span>
            <span class="badge">6 nodes · 6 links</span>
            <span class="badge">Headless captures 1600 × 1000</span>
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
        ${steps.map(stepCard).join("")}
        <a class="nextstep" href="#top" style="display:block;text-align:center;margin:10px 0 30px;color:#7b8aa6;font-size:.85rem">↑ Back to the top</a>
    </main>
</div>
<footer class="wrap">
    <p>Auto-generated documentation by <code>node FRONTPAGE/demo/frontpageDemo.mjs</code> —
    screenshots taken in a headless Chromium, <strong>no project file is modified</strong> by the demo.</p>
</footer>
<div id="lightbox"><img src="" alt=""/></div>
<script>
const box=document.getElementById("lightbox"),img=box.querySelector("img");
box.addEventListener("click",()=>box.classList.remove("open"));
document.addEventListener("keydown",e=>{if(e.key==="Escape")box.classList.remove("open")});
/* Progress bar + scrollspy: highlight the active step in the TOC and mark the
   steps already visited as "done", with a global % progress bar. */
const fill=document.getElementById("progfill"),pct=document.getElementById("progpct");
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
writeFileSync(path.join(HERE,"index.html"),html,"utf8")
log(`index.html written (${html.length} bytes)`)

/* ---- 7. SUMMARY AND SHUTDOWN ----------------------------------------- */
log("==================================================")
log(`${steps.length} steps documented:`)
for(const s of steps) log(`   - ${s.id}  ${s.title}  → ${s.file}`)
if(seen.length){
    log(`WARNING — ${seen.length} browser error(s) surfaced during the tour:`)
    for(const e of seen.slice(0,10)) log(`   ! ${e}`)
}else{
    log("no browser error surfaced during the tour")
}
await browser.close()
server.close()
log("done")


