/* -------------------------------------------------------------------------
   liveClickSmoke.mjs — headless check of the INTERACTIVE (click) mode.

   Same host as liveSmoke.mjs, but NOT auto-only: it switches to "I try
   myself", lets auto-play run, and whenever the pilot raises a "waiting"
   message it asserts the PULSING HALO is really on the app's control, then
   performs    the visitor's gesture on the real DOM (including the two-part drag-to-create
   flow step / type in the F-KMD field). One step is completed via the
   "Do it for me" skip button instead — proving that path too.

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
const INTERACTIVE_INDICES=new Set([1,2,3,4,5,6,8])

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

    ok(await page.$eval("#btnModeClick",el=>el.getAttribute("aria-pressed")==="true"),
        "default mode is learner-paced in the toggle")
    ok(await page.$eval("#btnAuto",el=>el.textContent.includes("Pause")),
        "the guided tour starts automatically and waits for real app actions")

    const appFrame=()=>page.frames().find(f=>f.url().includes("index.html?live=1"))
    log("guided tour started; waiting for app gestures...")


    const simulated=new Set()
    const started=Date.now()
    let terminal=null

    while(Date.now()-started<360000){
        const state=await page.evaluate(()=>({
            waiting:window.__liveMsgs.filter(m=>m.type==="waiting")
                .map(m=>({index:m.index,phase:m.phase??1})),
            terminal:window.__liveMsgs.filter(m=>
                ["done","driverError","stepError","needReload"].includes(m.type)),
            steps:window.__liveMsgs.filter(m=>m.type==="step").length,
        }))
        for(const {index:idx,phase} of state.waiting){
            const key=`${idx}:${phase}`
            if(simulated.has(key)) continue
            await waitFor(()=>appFrame().evaluate(()=>
                Boolean(document.getElementById("liveDemoFlare")&&window.__liveGestureTarget)
            ),`step ${idx} phase ${phase} halo`,{timeout:10000,interval:100})
            const flare=await appFrame().evaluate(()=>({
                exists:Boolean(document.getElementById("liveDemoFlare")),
                hasTarget:Boolean(window.__liveGestureTarget),
                tag:document.getElementById("liveDemoFlare")
                    ?.querySelector(".liveTag")?.textContent?.trim()??null,
            }))
            ok(flare.exists&&flare.hasTarget,
                `step ${idx}: halo on a real target${flare.tag?` (“${flare.tag}”)`:""}`)
            if(idx===1){
                /* prove the skip path: the next-step button turns into “Do it for me” */
                ok(await page.$eval("#btnStep",el=>el.textContent.includes("Do it for me")),
                    `step ${idx}: button proposes “Do it for me” while waiting`)
                ok(await page.$eval("#btnPrev",el=>el.disabled)
                    &&await page.$eval("#btnModeClick",el=>el.disabled)
                    &&await page.$eval("#toc",el=>el.classList.contains("busy")),
                "navigation and mode controls are locked during a running gesture")
                await page.click("#btnStep")
            }else if(idx===2&&phase===1){
                /* Drag the real source output into the canvas to open the compatible-node menu. */
                const dropHint=await appFrame().evaluate(()=>{
                    const target=document.getElementById("liveDemoDropTarget")
                    return {
                        text:target?.textContent?.trim(),
                        visible:Boolean(target&&getComputedStyle(target).display!=="none"),
                        instruction:document.querySelector("#liveDemoFlare .liveTag")?.textContent?.trim(),
                    }
                })
                ok(dropHint.text==="DROP HERE"&&dropHint.visible
                    &&dropHint.instruction?.includes("release on DROP HERE"),
                "drag step shows a nearby source instruction and a visible drop target")
                await appFrame().evaluate(()=>{
                    const anchor=window.__liveGestureTarget
                    if(!anchor) throw new Error("no highlighted source output")
                    const flow=globalThis.Attributor.channel.get("mainFlow")
                    const field=flow.field.node().getBoundingClientRect()
                    const rect=anchor.getBoundingClientRect()
                    const clientX=Math.min(field.right-24,field.left+field.width*.58)
                    const clientY=Math.min(field.bottom-24,field.top+field.height*.35)
                    anchor.dispatchEvent(new MouseEvent("mousedown",{
                        bubbles:true,cancelable:true,button:0,buttons:1,
                        clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,
                    }))
                    document.dispatchEvent(new MouseEvent("mousemove",{
                        bubbles:true,cancelable:true,button:0,buttons:1,clientX,clientY,
                    }))
                    document.dispatchEvent(new MouseEvent("mouseup",{
                        bubbles:true,cancelable:true,button:0,buttons:0,clientX,clientY,
                    }))
                })
            }else if(idx===2&&phase===2){
                const highlighted=await appFrame().evaluate(()=>({
                    isMenuItem:window.__liveGestureTarget?.classList.contains("node-menu-item")??false,
                    classApplied:window.__liveGestureTarget?.classList.contains("liveDemoHighlighted")??false,
                    outline:getComputedStyle(window.__liveGestureTarget).outlineWidth,
                }))
                ok(highlighted.isMenuItem&&highlighted.classApplied&&highlighted.outline==="3px",
                    "Peak Picking menu item is highlighted above its popup")
                await appFrame().evaluate(()=>{
                    const item=window.__liveGestureTarget
                    if(!item) throw new Error("no highlighted compatible-node menu item")
                    item.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}))
                })
            }else if(idx===4){
                /* the F-KMD reference formula: real input + Enter, like a visitor */
                const fieldVisible=await appFrame().evaluate(()=>{
                    const rect=window.__liveGestureTarget?.getBoundingClientRect()
                    return Boolean(rect&&rect.height>0&&rect.top>=0&&rect.bottom<=window.innerHeight)
                })
                ok(fieldVisible,"F-KMD formula field stays within the visible app frame")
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
            simulated.add(key)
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
    const waiting=msgs.filter(m=>m.type==="waiting")
        .map(m=>({index:m.index,phase:m.phase??1}))
    const doneSm=msgs.filter(m=>m.type==="gestureDone").map(m=>m.index)
    const stepCount=msgs.filter(m=>m.type==="step").length
    const errors=msgs.filter(m=>m.type==="driverError"||m.type==="stepError")
    ok(new Set(waiting.map(m=>m.index)).size===INTERACTIVE_INDICES.size,
        `all interactive steps waited for the expected gestures (got ${JSON.stringify([...new Set(waiting.map(m=>m.index))])})`)
    const peakPhases=waiting.filter(m=>m.index===2).map(m=>m.phase)
    ok(peakPhases.length===2&&peakPhases[0]===1&&peakPhases[1]===2,
        `Peak Picking used drag and menu-selection phases (${JSON.stringify(peakPhases)})`)
    ok(doneSm.length===INTERACTIVE_INDICES.size-1
        &&doneSm.every(i=>INTERACTIVE_INDICES.has(i)&&i!==1),
        `completed gestures are acknowledged only when performed (got ${JSON.stringify(doneSm)})`)
    const fallbacks=msgs.filter(m=>m.type==="gestureFallback")
    ok(fallbacks.length===1&&fallbacks[0].index===1,
        `skipping a gesture is reported as a pilot fallback (got ${JSON.stringify(fallbacks.map(m=>m.index))})`)
    ok(errors.length===0,`no driver/step errors (${errors.map(e=>e.message).join(" | ")||"none"})`)
    ok(stepCount===TOTAL,`pilot completed ${stepCount} steps`)
    ok(await appFrame().evaluate(()=>!document.getElementById("liveDemoFlare")),
        "halo removed after the last gesture")
    ok(await appFrame().evaluate(()=>
        document.querySelectorAll("#liveDemoFlareStyles").length===1
    ),"gesture styling is installed only once")
    ok(await page.$eval("#stageStatus",el=>["done","finished"].includes(el.textContent.trim())),
        `stage finished (got ${await page.$eval("#stageStatus",el=>el.textContent.trim())})`)

    const after=await page.evaluate(()=>({local:{...localStorage},sess:{...sessionStorage}}))
    const keysIn=b=>Object.keys(b).filter(k=>k.startsWith("attributor:"))
    ok(keysIn(after.local).length===0&&keysIn(after.sess).length===0,
        "no attributor:* key written by the demo")
    const runtimeErrors=pageErrors.filter(e=>e.startsWith("pageerror:"))
    ok(runtimeErrors.length===0,
        `no browser runtime errors (${runtimeErrors.join(" | ")||"none"})`)
    log("Page/console errors observed:",pageErrors.filter(e=>!/favicon|WebGL|THREE/.test(e)).slice(0,8))
}finally{
    await browser.close()
    server.close()
}
process.exit(failures?1:0)
