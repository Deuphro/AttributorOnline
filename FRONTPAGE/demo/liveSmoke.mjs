/* -------------------------------------------------------------------------
   liveSmoke.mjs — headless sanity check for the LIVE demo.

   Boots the real app inside FRONTPAGE/demo/live.html (puppeteer), lets the
   in-iframe pilot build the whole pipeline via auto-play, and asserts:
     1. the pilot announces the scenario and drives the graph until "done";
     2. the last step reports the LIVE numbers (6 nodes · 6 links, pairs);
     3. the TOC exposes every step of the scenario;
     4. nothing was written to the browser's storage — the demo is a read-only
        guest, never a replacement of the visitor's session.

   Run:  node FRONTPAGE/demo/liveSmoke.mjs
   ------------------------------------------------------------------------- */
import {createServer} from "http"
import {readFile} from "node:fs/promises"
import path from "path"
import {fileURLToPath} from "url"
import puppeteer from "puppeteer"

const HERE=path.dirname(fileURLToPath(import.meta.url))   // FRONTPAGE/demo
const ROOT=path.resolve(HERE,"..","..")
const PORT=8123
const TOTAL_STEPS=10

const MIME={
    ".html":"text/html",".js":"text/javascript",".mjs":"text/javascript",
    ".css":"text/css",".json":"application/json",".wasm":"application/wasm",
    ".svg":"image/svg+xml",".png":"image/png",".txt":"text/plain",
    ".woff2":"font/woff2",".node":"application/octet-stream",
}
function serve(root,port){
    const server=createServer(async(req,res)=>{
        const url=decodeURIComponent((req.url??"/").split("?")[0])
        const file=path.join(root,url==="/"?"index.html":url)
        if(!path.resolve(file).startsWith(path.resolve(root))){
            res.writeHead(403);res.end();return
        }
        try{
            const data=await readFile(file)
            res.writeHead(200,{
                "Content-Type":MIME[path.extname(file).toLowerCase()]??"application/octet-stream",
                "Access-Control-Allow-Origin":"*",
            })
            res.end(data)
        }catch{
            res.writeHead(404,{"Content-Type":"text/plain"})
            res.end(`404 ${url}`)
        }
    })
    return new Promise(resolve=>server.listen(port,()=>resolve(server)))
}

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const log=(...a)=>console.log(" [liveSmoke]",...a)
let failures=0
const ok=(cond,label)=>{
    if(cond) log("PASS",label)
    else{log("FAIL",label);failures++}
}
const waitFor=(check,label,{timeout=180000,interval=250}={})=>new Promise(async(resolve,reject)=>{
    const started=Date.now()
    while(true){
        try{
            const v=await check()
            if(v){resolve(v);return}
        }catch{}
        if(Date.now()-started>timeout){reject(new Error(`${label}: timeout after ${timeout}ms`));return}
        await sleep(interval)
    }
})

const server=await serve(ROOT,PORT)
log(`static server on http://localhost:${PORT}`)

const browser=await puppeteer.launch({headless:true,args:["--no-sandbox","--disable-gpu","--window-size=1680,1050"]})
try{
    const page=await browser.newPage()
    const pageErrors=[]
    page.on("pageerror",e=>pageErrors.push(`pageerror: ${e.message}`))
    page.on("console",m=>{if(m.type()==="error")pageErrors.push(`console: ${m.text()}`)})

    /* Record every postMessage the pilot sends, BEFORE navigating, exactly the
       way livePage.mjs reads them. */
    await page.evaluateOnNewDocument(()=>{
        window.__liveMsgs=[]
        window.addEventListener("message",e=>{
            if(e.data&&typeof e.data.type==="string") window.__liveMsgs.push(e.data)
        })
    })

    await page.goto(`http://localhost:${PORT}/FRONTPAGE/demo/live.html`,{waitUntil:"load",timeout:60000})
    log("page loaded, waiting for the in-iframe pilot to boot...")
    const appFrame=()=>page.frames().find(f=>f.url().includes("index.html?live=1"))

    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.some(m=>m.type==="ready"&&!m.dirty)
    ),"ready message",{timeout:120000})
    const ready=await page.evaluate(()=>window.__liveMsgs.find(m=>m.type==="ready"))
    ok(ready.total===TOTAL_STEPS,`ready announces ${ready.total} steps`)
    ok(ready.speed===1400,`ready announces the configured speed (${ready.speed}ms)`)
    ok(await page.$eval("#btnModeClick",el=>el.getAttribute("aria-pressed")==="true")
        &&await page.$eval("#btnModeAuto",el=>el.getAttribute("aria-pressed")==="false"),
    "the demo opens in learner-paced mode")
    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.some(m=>m.type==="step"&&m.index===0)
    ),"guided tour starts with its introduction")
    ok(await page.$eval("#btnAuto",el=>el.textContent.includes("Pause")),
        "the guided tour starts automatically and will pause at app controls")
    ok(await page.$eval("#btnStep",el=>el.textContent.includes("Next step")),
        "the start label changes to next step after the introduction")
    await page.click("#btnAuto")
    await sleep(350)
    ok(await page.evaluate(()=>window.__liveMsgs.filter(m=>m.type==="step").length===1),
        "pausing the guided tour prevents its next action")
    ok(await page.$eval("#selSpeed",el=>el.value==="1400"),
        "the speed control follows the driver's configured default")
    await page.click("#btnModeAuto")

    /* A chapter jump must build every prerequisite, and moving backwards must
       restart the app before replaying the requested point in the pipeline. */
    await page.click(".toc-chapter:nth-of-type(3) .toc-chapter-title")
    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.some(m=>m.type==="step"&&m.index===2)
    ),"Peak Picking step after chapter jump",{timeout:180000})
    const peakPickingVisible=await appFrame().evaluate(()=>{
        const flow=globalThis.Attributor.channel.get("mainFlow")
        const node=[...flow.nodeSet].find(n=>n.constructor.name==="PeakPickingNode")
        const box=flow.container.getBoundingClientRect()
        const {x,y}=node.parameters.position
        const left=flow.container.scrollLeft
        const top=flow.container.scrollTop
        return x+node.parameters.width>left&&x<left+box.width
            &&y+node.nodeHeight>top&&y<top+box.height
    })
    ok(peakPickingVisible,"newly created Peak Picking node is inside the visible flow viewport")
    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.some(m=>m.type==="step"&&m.index===6)
    ),"chapter III jump",{timeout:180000})
    const jumped=await page.evaluate(()=>window.__liveMsgs.filter(m=>m.type==="step"))
    ok(jumped.slice(0,7).every((m,i)=>m.index===i),
        "chapter jump builds all prerequisite steps in order")
    ok(await page.evaluate(()=>window.__liveMsgs.filter(m=>m.type==="waiting").length===0),
        "chapter navigation replays interactive prerequisites without pausing for gestures")
    await page.click("#btnPrev")
    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.filter(m=>m.type==="ready").length>=2
    ),"fresh app after previous-step navigation",{timeout:120000})
    await waitFor(()=>page.evaluate(()=>{
        const messages=window.__liveMsgs
        const readyIndex=messages.map(m=>m.type).lastIndexOf("ready")
        return messages.slice(readyIndex).some(m=>m.type==="step"&&m.index===5)
    }),"previous step replay",{timeout:180000})
    const replay=await page.evaluate(()=>{
        const messages=window.__liveMsgs
        const readyIndex=messages.map(m=>m.type).lastIndexOf("ready")
        return messages.slice(readyIndex).filter(m=>m.type==="step")
    })
    ok(replay.length===6&&replay.every((m,i)=>m.index===i),
        "previous-step navigation replays the pipeline from a clean session")
    ok(await page.evaluate(()=>{
        const messages=window.__liveMsgs
        const readyIndex=messages.map(m=>m.type).lastIndexOf("ready")
        return messages.slice(readyIndex).every(m=>m.type!=="waiting")
    }),"backward navigation replays interactive steps without blocking")

    log("navigation verified, starting auto-play...")
    await page.click("#btnAuto")
    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.some(m=>["done","driverError","stepError","needReload"].includes(m.type))
    ),"done-or-error message",{timeout:300000})
    log("pilot reached a terminal message")

    const terminal=await page.evaluate(()=>{
        const matches=window.__liveMsgs.filter(m=>["done","driverError","stepError","needReload"].includes(m.type))
        return matches[matches.length-1]??null
    })
    log("terminal message:",JSON.stringify(terminal)?.slice(0,400))
    if(terminal?.type==="stepError"&&terminal?.index===8){
        const diag=await page.evaluate(()=>{
            if(!globalThis.Attributor) return {noApp:true}
            const flow=globalThis.Attributor.channel.get("mainFlow")
            const attr=[...flow.nodeSet].find(n=>n.constructor.name==="AttributionNode")
            if(!attr) return {noAttr:true}
            const fd=attr.forestDialog
            return {
                forestDialog:Boolean(fd),
                windowConnected:Boolean(fd?.DOMelt?.window?.isConnected),
                contentChildCount:fd?.DOMelt?.content?.childElementCount??null,
                forestComponents:Array.isArray(attr.forestComponents)?attr.forestComponents.length:null,
                forestGraphs:Array.isArray(attr.forestGraphs)?attr.forestGraphs.length:null,
                forestErrors:attr.forestErrors??null,
                attrStatus:attr.status,
            }
        })
        log("step-8 forest dialog diagnostic:",JSON.stringify(diag))
    }

    const steps=await page.evaluate(total=>
        window.__liveMsgs.filter(m=>m.type==="step").slice(-total),TOTAL_STEPS
    )
    const driverErrors=await page.evaluate(()=>
        window.__liveMsgs.filter(m=>m.type==="driverError"||m.type==="stepError"))
    ok(driverErrors.length===0,
        `no driver/step errors (${driverErrors.map(e=>e.message).join(" | ")||"none"})`)
    ok(steps.length===TOTAL_STEPS,`pilot completed ${steps.length} steps`)

    if(steps.length===TOTAL_STEPS){
        const last=steps[steps.length-1]
        const s=last.stats??{}
        ok(s.nodes===6,`final stats.nodes === 6 (got ${s.nodes})`)
        ok(s.links===6,`final stats.links === 6 (got ${s.links})`)
        ok(s.pairs>14000,`source pairs > 14000 (got ${s.pairs})`)
        ok((s.peaks??0)>0,`peaks > 0 (got ${s.peaks})`)
        ok(s.attribution?.status==="resolved",
            `attribution resolved (got ${s.attribution?.status})`)
        const format=n=>new Intl.NumberFormat("en-US").format(n)
        const peakStep=steps.find(m=>m.index===2)
        const readoutStep=steps.find(m=>m.index===7)
        ok(peakStep?.step?.note?.includes(`${format(peakStep.stats.peaks)} peaks retained`),
            "peak narrative reports the live peak count")
        ok(readoutStep?.step?.note?.includes(
            `${format(readoutStep.stats.attribution.covered)}/${format(readoutStep.stats.peaks)} peaks covered`
        ),"attribution narrative reports live coverage counts")
    }

    const tocCount=await page.$$eval(".toc a[data-index]",els=>els.length)
    ok(tocCount===TOTAL_STEPS,`TOC lists ${tocCount} step links`)

    const statusText=await page.$eval("#stageStatus",el=>el.textContent)
    ok(["done","finished","completed"].includes(statusText),`stage status = "${statusText}"`)

    /* the demo must not leave a trace: no attributor:* key may appear */
    const after=await page.evaluate(()=>({
        local:{...localStorage},
        sess:{...sessionStorage},
    }))
    const keysIn=bucket=>Object.keys(bucket).filter(k=>k.startsWith("attributor:"))
    const localAfter=keysIn(after.local), sessAfter=keysIn(after.sess)
    ok(localAfter.length===0&&sessAfter.length===0,
        `no attributor:* key written by the demo (local ${JSON.stringify(localAfter)}, sess ${JSON.stringify(sessAfter)})`)

    const runtimeErrors=pageErrors.filter(e=>e.startsWith("pageerror:"))
    ok(runtimeErrors.length===0,
        `no browser runtime errors (${runtimeErrors.join(" | ")||"none"})`)
    log("Page/console errors observed:",
        pageErrors.filter(e=>!/favicon/.test(e)).slice(0,8))
}finally{
    await browser.close()
    server.close()
}
process.exit(failures?1:0)
