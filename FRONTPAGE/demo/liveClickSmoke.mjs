/* -------------------------------------------------------------------------
   liveClickSmoke.mjs — headless check of the INTERACTIVE (click) mode.

   Same host as liveSmoke.mjs, but NOT auto-only: it switches to "I try
   myself", lets auto-play run, and whenever the pilot raises a "waiting"
   message it asserts the PULSING HALO is really on the app's control, then
   performs the visitor's gesture on the real DOM (click the highlighted menu
   leaf / type in the F-KMD field). One step (Peak picking) is completed via
   the "Do it for me" skip button instead — proving that path too.

   Run:  node FRONTPAGE/demo/liveClickSmoke.mjs
   ------------------------------------------------------------------------- */
import {createServer} from "http"
import {readFile} from "node:fs/promises"
import path from "path"
import {fileURLToPath} from "url"
import puppeteer from "puppeteer"

const HERE=path.dirname(fileURLToPath(import.meta.url))
const ROOT=path.resolve(HERE,"..","..")
const PORT=8124
const TOTAL=10
const INTERACTIVE_INDICES=new Set([1,2,4,6]) // delimited, peakPicking, fkmd, attribution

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
        if(!path.resolve(file).startsWith(path.resolve(root))){res.writeHead(403);res.end();return}
        try{
            const data=await readFile(file)
            res.writeHead(200,{
                "Content-Type":MIME[path.extname(file).toLowerCase()]??"application/octet-stream",
                "Access-Control-Allow-Origin":"*",
            })
            res.end(data)
        }catch{res.writeHead(404,{"Content-Type":"text/plain"});res.end(`404 ${url}`)}
    })
    return new Promise(resolve=>server.listen(port,()=>resolve(server)))
}

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const log=(...a)=>console.log(" [clickSmoke]",...a)
let failures=0
const ok=(cond,label)=>{if(cond)log("PASS",label);else{log("FAIL",label);failures++}}
const waitFor=async(check,label,{timeout=180000,interval=250}={})=>{
    const started=Date.now()
    while(true){
        try{const v=await check();if(v)return v}catch{}
        if(Date.now()-started>timeout)throw new Error(`${label}: timeout after ${timeout}ms`)
        await sleep(interval)
    }
}

const server=await serve(ROOT,PORT)
log(`static server on http://localhost:${PORT}`)
const browser=await puppeteer.launch({headless:true,args:["--no-sandbox","--disable-gpu","--window-size=1680,1050"]})
try{
    const page=await browser.newPage()
    const pageErrors=[]
    page.on("pageerror",e=>pageErrors.push(`pageerror: ${e.message}`))
    page.on("console",m=>{if(m.type()==="error")pageErrors.push(`console: ${m.text()}`)})

    await page.evaluateOnNewDocument(()=>{
        window.__liveMsgs=[]
        window.addEventListener("message",e=>{
            if(e.data&&typeof e.data.type==="string") window.__liveMsgs.push(e.data)
        })
    })

    await page.goto(`http://localhost:${PORT}/FRONTPAGE/demo/live.html`,{waitUntil:"load",timeout:60000})
    await waitFor(()=>page.evaluate(()=>
        window.__liveMsgs.some(m=>m.type==="ready"&&!m.dirty)
    ),"ready message",{timeout:120000})

    ok(await page.$eval("#btnModeAuto",el=>el.getAttribute("aria-pressed")==="true"),
        "default mode is AUTO in the toggle")
    await page.click("#btnModeClick")
    await sleep(300)
    ok(await page.$eval("#btnModeClick",el=>el.getAttribute("aria-pressed")==="true"),
        "clicking “I try myself” toggles the mode button")

    const appFrame=()=>page.frames().find(f=>f.url().includes("index.html?live=1"))
    log("enabling auto-play in click mode...")
    await page.click("#btnAuto")


    const simulated=new Set()
    const started=Date.now()
    let terminal=null

    while(Date.now()-started<360000){
        const state=await page.evaluate(()=>({
            waiting:window.__liveMsgs.filter(m=>m.type==="waiting").map(m=>m.index),
            terminal:window.__liveMsgs.filter(m=>
                ["done","driverError","stepError","needReload"].includes(m.type)),
            steps:window.__liveMsgs.filter(m=>m.type==="step").length,
        }))
        for(const idx of state.waiting){
            if(simulated.has(idx)) continue
            const flare=await appFrame().evaluate(()=>({
                exists:Boolean(document.getElementById("liveDemoFlare")),
                hasTarget:Boolean(window.__liveGestureTarget),
                tag:document.getElementById("liveDemoFlare")
                    ?.querySelector(".liveTag")?.textContent?.trim()??null,
            }))
            ok(flare.exists&&flare.hasTarget,
                `step ${idx}: halo on a real target${flare.tag?` (“${flare.tag}”)`:""}`)
            if(idx===2){
                /* prove the skip path: the next-step button turns into “Do it for me” */
                ok(await page.$eval("#btnStep",el=>el.textContent.includes("Do it for me")),
                    `step ${idx}: button proposes “Do it for me” while waiting`)
                await page.click("#btnStep")
            }else if(idx===4){
                /* the F-KMD reference formula: real input + Enter, like a visitor */
                await appFrame().evaluate(()=>{
                    const flow=globalThis.Attributor.channel.get("mainFlow")
                    const fkmd=[...flow.nodeSet].find(n=>n.constructor.name==="FKMDNode")
                    if(!fkmd?.notationInput) throw new Error("no F-KMD notation input")
                    const inp=fkmd.notationInput
                    inp.value="CH2"
                    inp.dispatchEvent(new Event("input",{bubbles:true}))
                    inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))
                })
            }else{
                /* menu gestures: click the exact element the halo sits on */
                await appFrame().evaluate(()=>{
                    const el=window.__liveGestureTarget
                    if(!el) throw new Error("no highlighted gesture target")
                    el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}))
                })
            }
            simulated.add(idx)
        }
        if(state.terminal.length){
            terminal=state.terminal[state.terminal.length-1]
            break
        }
        await sleep(200)
    }

    ok(terminal?.type==="done",`terminal message is done (got ${terminal?.type??"none"})`)
    log("terminal:",JSON.stringify(terminal)?.slice(0,200))
    const msgs=await page.evaluate(()=>window.__liveMsgs)
    const waiting=msgs.filter(m=>m.type==="waiting").map(m=>m.index)
    const doneSm=msgs.filter(m=>m.type==="gestureDone").map(m=>m.index)
    const stepCount=msgs.filter(m=>m.type==="step").length
    const errors=msgs.filter(m=>m.type==="driverError"||m.type==="stepError")
    ok(new Set(waiting).size===INTERACTIVE_INDICES.size,
        `4 gestures awaited exactly where expected (got ${JSON.stringify([...new Set(waiting)])})`)
    ok(doneSm.length===4&&doneSm.every(i=>INTERACTIVE_INDICES.has(i)),
        `every awaited gesture had its real consequence (got ${JSON.stringify(doneSm)})`)
    ok(errors.length===0,`no driver/step errors (${errors.map(e=>e.message).join(" | ")||"none"})`)
    ok(stepCount===TOTAL,`pilot completed ${stepCount} steps`)
    ok(await appFrame().evaluate(()=>!document.getElementById("liveDemoFlare")),
        "halo removed after the last gesture")
    ok(await page.$eval("#stageStatus",el=>["done","finished"].includes(el.textContent.trim())),
        `stage finished (got ${await page.$eval("#stageStatus",el=>el.textContent.trim())})`)

    const after=await page.evaluate(()=>({local:{...localStorage},sess:{...sessionStorage}}))
    const keysIn=b=>Object.keys(b).filter(k=>k.startsWith("attributor:"))
    ok(keysIn(after.local).length===0&&keysIn(after.sess).length===0,
        "no attributor:* key written by the demo")
    log("Page/console errors observed:",pageErrors.filter(e=>!/favicon|WebGL|THREE/.test(e)).slice(0,8))
}finally{
    await browser.close()
    server.close()
}
process.exit(failures?1:0)
