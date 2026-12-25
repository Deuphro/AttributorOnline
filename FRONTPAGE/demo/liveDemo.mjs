/* LIVE DEMO — in-iframe pilot
   ---------------------------------------------------------------------------
   Builds the attribution pipeline LIVE, in the real app (loaded with ?live=1),
   one step at a time. Each step is a small, bounded action on the real DOM and
   the real flow API — the same gestures the codebase itself performs on
   reload — so a visitor watches the graph actually build itself instead of
   browsing photographs of it.

   The page (live.html) drives us through postMessage; we answer with one
   postMessage per state transition:
     {type:"ready", total, steps, flow}       app is up, step list known
     {type:"stepStart", index, title}         a step begins
     {type:"waiting", index, phase, phaseCount, hint} click mode: halo on, your turn
     {type:"gestureDone", index}              the real click consequence appeared
     {type:"step", index, title, stats}       a step just completed
     {type:"done", flow:{...}}                the whole pipeline is built
     {type:"modeChanged", mode}
     {type:"stepError"|"driverError"|"needReload"}

   Commands received:
     play / pause / step / stepTo:<index> / speed:<delay>
     setMode: "auto"|"click"   — toggle interactive mode
     skipGesture               — while a gesture waits, do it for the visitor
   ---------------------------------------------------------------------------
   Mishandling guard: if a step throws (the DOM is missing, a node failed), we
   do NOT pretend — we surface the failure to the page and leave the app alone
   in its current state. A broken step is a bug to read, not a frame to smile
   through. */

import {DEMO,statsForFlow,CHAPTERS} from "./liveDemoData.mjs"

const VERBOSE=false
const log=(...a)=>VERBOSE&&console.log("[liveDemo]",...a)

const POST="attributor-live-demo"
const send=(message)=>{
    if(location.protocol==="file:") return
    parent.postMessage({...message,channel:POST},location.origin)
}
const say=(type,patch={})=>send({type,...patch})

/* -------------------------------------------------------------- app */
const requireApp=()=>{
    const app=globalThis.Attributor
    if(!app?.channel?.get){throw new Error("globalThis.Attributor is not app-like")}
    return app
}
const flowOf=()=>requireApp().channel.get("mainFlow")
const nodeOf=(cls)=>{
    const found=[...flowOf().nodeSet].find(n=>n.constructor.name===cls)
    if(!found){throw new Error(`no ${cls} node in the flow`)}
    return found
}
const statusOf=(cls)=>nodeOf(cls).status
const CHAPTER_NAMES=CHAPTERS.map(c=>c.title)
const liveLine=(step,stats)=>{
    const head=step.narrative?.note??""
    const tail=stats?` · ${stats.nodes} nodes · ${stats.links} links`:""
    return head+tail
}
const waitFor=(check,label,{wait=60000,interval=120}={})=>new Promise((resolve,reject)=>{
    const started=Date.now()
    const probe=()=>{
        let ok=false
        try{ok=check()}catch{ok=false}
        if(ok){resolve();return}
        if(Date.now()-started>wait){reject(new Error(`${label}: still not true after ${wait}ms`));return}
        setTimeout(probe,interval)
    }
    probe()
})
const waitForStatus=(cls,wanted)=>waitFor(
    ()=>statusOf(cls)===wanted,
    `${cls}.status==="${wanted}"`
)
const pause=(ms)=>new Promise(resolve=>setTimeout(resolve,ms))

/* -------------------------------------------------------- interactive mode
   Two pedagogic modes:
     - "auto"  — the pilot performs every step itself (prep → act → finish);
     - "click" — an interactive step stops just before the decisive gesture:
                 prep() brings the graph to the doorstep in silence (node built,
                 wired, panel opened), then a PULSING HALO sits on the REAL
                 control the visitor must use and the pilot waits until the
                 gesture's REAL consequence appears — a node exists, a node
                 resolved… exactly the evidence auto mode waits for. No click
                 counter: the visitor did the step, or the step is not done.

   The halo is pointer-events:none and lives above everything (z-index
   2147483000): the click goes through it to the real control underneath.
   The pilot re-measures the target's box on every probe, so a menu that is
   still animating or an accordion still unfolding cannot leave the halo in
   the wrong place. */

let mode="auto"
let gesture=null

const flare={
    style:null,
    root:null,
    tag:null,
    drop:null,
    menuHighlight:null,
    ensure(){
        if(this.root?.isConnected) return this.root
        if(!this.style?.isConnected){
            this.style=document.createElement("style")
            this.style.id="liveDemoFlareStyles"
            this.style.textContent=`
#liveDemoFlare{position:fixed;z-index:2147483000;pointer-events:none;
  border:3px solid #7de0a3;border-radius:8px;box-shadow:0 0 0 0 rgba(125,224,163,.65);
  animation:liveDemoPulse 1s ease-out infinite;
  transition:left .18s ease,top .18s ease,width .18s ease,height .18s ease}
#liveDemoFlare .liveTag{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);
  white-space:normal;width:max-content;max-width:240px;text-align:center;
  background:#0e1a27;border:1px solid #7de0a3;color:#d9ffe9;
  padding:6px 10px;border-radius:10px;font:600 12px/1.4 "Segoe UI",system-ui,sans-serif;
  box-shadow:0 2px 10px rgba(0,0,0,.5)}
#liveDemoDropTarget{position:fixed;z-index:2147483000;pointer-events:none;
  width:112px;height:58px;display:grid;place-items:center;
  border:3px dashed #7de0a3;border-radius:12px;background:rgba(12,30,22,.88);
  color:#d9ffe9;font:700 12px/1.2 "Segoe UI",system-ui,sans-serif;
  letter-spacing:.08em;text-shadow:0 1px 3px #000;box-shadow:0 0 16px rgba(125,224,163,.45);
  transform:translate(-50%,-50%);animation:liveDemoDropPulse 1s ease-in-out infinite alternate}
.node-menu .liveDemoHighlighted{position:relative;z-index:1;
  background:#244a3a!important;color:#fff!important;
  outline:3px solid #7de0a3!important;outline-offset:-3px;
  box-shadow:inset 0 0 0 2px rgba(125,224,163,.35),0 0 14px rgba(125,224,163,.8)!important;
  animation:liveDemoMenuPulse 1s ease-in-out infinite alternate}
.node-menu .liveDemoHighlighted::after{content:" ← choose this";color:#caffdf;font-size:.82em;font-weight:700}
@keyframes liveDemoPulse{0%{box-shadow:0 0 0 0 rgba(125,224,163,.7)}
  70%{box-shadow:0 0 0 18px rgba(125,224,163,0)}100%{box-shadow:0 0 0 0 rgba(125,224,163,0)}}`
        this.style.textContent+=`
@keyframes liveDemoDropPulse{from{box-shadow:0 0 8px rgba(125,224,163,.35)}to{box-shadow:0 0 20px rgba(125,224,163,.8)}}
@keyframes liveDemoMenuPulse{from{box-shadow:inset 0 0 0 2px rgba(125,224,163,.2),0 0 6px rgba(125,224,163,.4)}
  to{box-shadow:inset 0 0 0 2px rgba(125,224,163,.55),0 0 16px rgba(125,224,163,.9)}}`
            document.head.appendChild(this.style)
        }
        const root=document.createElement("div")
        root.id="liveDemoFlare"
        this.tag=document.createElement("span")
        this.tag.className="liveTag"
        this.tag.setAttribute("role","status")
        this.tag.textContent="Use the highlighted control"
        root.appendChild(this.tag)
        document.body.appendChild(root)
        this.drop=document.createElement("div")
        this.drop.id="liveDemoDropTarget"
        this.drop.textContent="DROP HERE"
        this.drop.setAttribute("aria-hidden","true")
        document.body.appendChild(this.drop)
        this.root=root
        return root
    },
    clearMenuHighlight(){
        this.menuHighlight?.classList.remove("liveDemoHighlighted")
        this.menuHighlight=null
    },
    updateDropTarget(){
        let point=null
        try{point=gesture?.dropTarget?.()}catch{}
        if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)||!this.drop) {
            if(this.drop) this.drop.style.display="none"
            return
        }
        Object.assign(this.drop.style,{
            left:`${point.x}px`,top:`${point.y}px`,display:"grid",
        })
    },
    place(el){
        this.clearMenuHighlight()
        this.tag.textContent=gesture?.label??"Use the highlighted control"
        if(el.closest?.(".node-menu")){
            this.menuHighlight=el
            el.classList.add("liveDemoHighlighted")
            this.root.style.display="none"
            this.drop.style.display="none"
            window.__liveGestureTarget=el
            return
        }
        const rect=el.getBoundingClientRect()
        const pad=6
        const box={
            left:rect.left-pad,top:rect.top-pad,
            width:rect.width+pad*2,height:rect.height+pad*2,
        }
        Object.assign(this.root.style,{
            left:`${box.left}px`,top:`${box.top}px`,
            width:`${box.width}px`,height:`${box.height}px`,
            display:box.width>0&&box.height>0?"block":"none",
        })
        const tagBelow=rect.top<this.tag.getBoundingClientRect().height+20
        this.tag.style.top=tagBelow?`${box.height+8}px`:"auto"
        this.tag.style.bottom=tagBelow?"auto":"calc(100% + 8px)"
        window.__liveGestureTarget=el
        this.updateDropTarget()
        /* expose the target to the external harness (liveSmoke) */
    },
    update(){
        if(!gesture?.target) return
        try{
            const t=gesture.target()
            if(t?.isConnected){
                if(!this.root?.isConnected) this.ensure()
                this.place(t)
            }
        }catch{/* the menu re-rendered mid-wait: retry next probe */}
    },
    hide(){
        this.clearMenuHighlight()
        this.root?.remove();this.root=null;this.tag=null
        this.drop?.remove();this.drop=null
        window.__liveGestureTarget=null
    },
}

/* Wait until the visitor performed the gesture, judged by its real evidence
   (a node exists / resolved). Returns:
     "done" — the visitor did it; run finish() only.
     "timeout" — the visitor did nothing; run act() then finish().
   While waiting, "skipGesture" (or switching back to auto) resolves with
   "cancelled" and the pilot then acts and finishes the step itself.

   A gesture may be one phase (an existing app control) or several phases
   (for example: drag an output to open a menu, then choose a compatible node).
   Each phase exposes its own real target and completion evidence. */
const waitForGesture=async (phase,waitingInfo)=>{
    if(typeof phase.prep==="function") await phase.prep()
    return new Promise(resolve=>{
        const started=Date.now()
        const wait=90000
        let settled=false
        const settle=outcome=>{
            if(settled) return
            settled=true
            gesture=null
            flare.hide()
            resolve(outcome)
        }
        gesture={
            target:phase.target,
            dropTarget:phase.dropTarget,
            label:phase.label,
            settle,
            // exposed so the page can offer "do it for me"
            skip:()=>settle("cancelled"),
        }
        try{
            const t=phase.target()
            if(t){flare.ensure();flare.place(t)}
        }catch{}
        say("waiting",{
            ...waitingInfo,hint:phase.hint??"",timeout:wait,
        })
        const probe=()=>{
            if(settled) return
            let ok=false
            try{ok=phase.whenDone()}catch{}
            if(ok){settle("done");return}
            if(Date.now()-started>wait){settle("timeout");return}
            flare.update()
            setTimeout(probe,120)
        }
        probe()
    })
}

/* ---------------------------------------------------------- auto / speed */
let delay=DEMO.speed??900
let motor=null // null = idle (step by step)
let activeTask=null
const runExclusive=async(task)=>{
    if(activeTask) return false
    activeTask=(async()=>{
        try{await task()}
        finally{activeTask=null}
    })()
    await activeTask
    return true
}
const newMotor=()=>({
    running:false,
    timer:null,
    pause(){this.running=false;this.timer&&clearTimeout(this.timer);this.timer=null},
    resume(){if(motor!==this||this.running||activeTask)return; this.schedule(nextIndexAfter(currentIndex))},
    schedule(index){
        if(index==null){this.running=false;say("alreadyDone");return}
        this.running=true
        this.timer=setTimeout(async()=>{
            this.timer=null
            try{
                const acquired=await runExclusive(()=>runStep(index))
                if(!acquired){this.running=false;return}
                if(!this.running) return
                const next=nextIndexAfter(index)
                if(next==null){this.running=false;say("done",{flow:finalReport()})}
                else{this.schedule(next)}
            }catch(error){
                this.running=false
                motor=null
                reportDriverError(error)
            }
        },delay)
    },
})



/* ----------------------------------------------------------- steps data */
let STEPS=DEMO.steps
let currentIndex=-1

const findStep=(index)=>STEPS.find(s=>s.index===index)
const nextIndexAfter=(index)=>{
    const next=[...STEPS].sort((a,b)=>a.index-b.index)
        .find(s=>s.index>index)
    return next?next.index:null
}

/* The graph is a living thing: when the pilot relocates nodes or the layout
   changes, the numbers that feed the step cards are re-measured. This is the
   one place that reads back from the RUNNING app. */
const statsNow=()=>statsForFlow(flowOf())
const chapterNameOf=(step)=>CHAPTER_NAMES[(step.narrative?.chapter??1)-1]??""
const formatCount=(value)=>new Intl.NumberFormat("en-US").format(value??0)
const narrativeText=(text,stats)=>{
    if(!stats) return text
    const peaks=formatCount(stats.peaks)
    const pairs=formatCount(stats.pairs)
    const formulas=formatCount(stats.attribution?.formulas)
    const covered=formatCount(stats.attribution?.covered)
    return text
        .replace(/\d[\d,]*\/8,377 peaks covered/g,`${covered}/${peaks} peaks covered`)
        .replace(/8,377/g,peaks)
        .replace(/15,073/g,pairs)
        .replace(/536 formula\(s\)/g,`${formulas} formula(s)`)
        .replace(/536 formulas/g,`${formulas} formulas`)
}
const describeStep=(step,stats)=>({
    index:step.index,
    chapter:chapterNameOf(step),
    title:step.title,
    kind:step.kind,
    lead:narrativeText((step.narrative?.text??"").replace(/\s+/g," ").trim(),stats),
    note:narrativeText(step.narrative?.note??"",stats),
    live:liveLine(step,stats),
    callouts:(step.narrative?.callouts??[]).map(c=>narrativeText(c.text,stats)),
    annotations:(step.narrative?.annotations??[])
        .filter(Boolean).map(a=>narrativeText(a,stats)),
    stats,
})

const reportedStepErrors=new WeakSet()
const reportDriverError=(error)=>{
    if(error&&typeof error==="object"&&reportedStepErrors.has(error)) return
    say("driverError",{message:error?.message??String(error)})
}

/* ------------------------------------------------------------ step exec */
const builders={
    loadNode(){return waitForStatus("DelimitedTextNode","resolved")},
    linkCreated(){
        flowOf().selectOnly?.()
        return Promise.all([
            waitForStatus("DelimitedTextNode","resolved"),
            waitForStatus("PeakPickingNode","resolved"),
        ])
    },
    plotLinked(){
        flowOf().selectOnly?.()
        return Promise.all([
            waitForStatus("DelimitedTextNode","resolved"),
            waitForStatus("SimpleXYPlotNode","resolved"),
        ])
    },
    fkmdLinked(){
        flowOf().selectOnly?.()
        return Promise.all([
            waitForStatus("DelimitedTextNode","resolved"),
            waitForStatus("FKMDNode","resolved"),
        ])
    },
    fkmdPlotLinked(){
        flowOf().selectOnly?.()
        return Promise.all([
            waitForStatus("FKMDNode","resolved"),
            waitForStatus("SimpleXYPlotNode","resolved"),
        ])
    },
    attrLinked(){
        flowOf().selectOnly?.()
        return waitForStatus("AttributionNode","resolved")
    },
    forestReady(){
        const attr=nodeOf("AttributionNode")
        return waitFor(()=>Boolean(attr?.forestDialog?.DOMelt?.window?.isConnected), "forest dialog in the DOM")
    },
}

/* One step, either shape:
     - a plain function      → always auto (prep not needed, no gesture);
     - a `define({...})`     → prep() first in BOTH modes; then, in click mode,
                               the halo + wait for the real consequence, and in
                               auto mode act() itself. finish() runs in both.
   The click evidence is the SAME check auto mode's builders use, so the two
   paths share one definition of "the step is really done". */
const runStep=async (index,{forceAuto=false}={})=>{
    const step=findStep(index)
    if(!step){throw new Error(`step ${index} is not in the scenario`)}
    if(index<currentIndex){
        say("needReload")
        return
    }
    currentIndex=index
    say("stepStart",{index,title:step.title,step:describeStep(step,null)})
    try{
        const b=step.build
        const interactive=!!b&&typeof b==="object"&&typeof b.prep==="function"
        if(interactive){
            await b.prep()
            if(mode==="click"&&!forceAuto){
                const phases=b.gesture?.phases??(b.gesture?[b.gesture]:[])
                let takeOver=false
                for(let phaseIndex=0;phaseIndex<phases.length;phaseIndex++){
                    const phase=phases[phaseIndex]
                    const outcome=await waitForGesture(phase,{
                        index,title:step.title,
                        phase:phaseIndex+1,phaseCount:phases.length,
                    })
                    /* A timeout or skip transfers the rest of the step to the
                       driver; act() must therefore tolerate a partial gesture. */
                    if(outcome!=="done"){
                        takeOver=true
                        say("gestureFallback",{index,outcome})
                        break
                    }
                }
                if(takeOver||!phases.length) await b.act()
                else if(phases.length) say("gestureDone",{index})
            }else{
                await b.act()
            }
            await b.finish()
        }else{
            await b?.()
        }
        await pause(step.settle??150)
        await builders[step.after]?.()
        const stats=statsNow()
        say("step",{index,title:step.title,step:describeStep(step,stats),stats})
    }catch(error){
        if(error&&typeof error==="object") reportedStepErrors.add(error)
        say("stepError",{index,title:step.title,message:error.message??String(error)})
        throw error
    }
}

/* ------------------------------------------------------- fresh bootstrap */
const start=async()=>{
    try{
        const app=requireApp()
        const readyKey=await app.tableReady
        if(readyKey==null){throw new Error("the periodic table did not load (tableReady resolved to null)")}
        if(flowOf().nodeSet.size!==0){say("needReload");return}
        currentIndex=-1
        say("ready",{
            total:STEPS.length,
            speed:DEMO.speed,
            steps:STEPS.map(({index,title,kind,narrative})=>({index,title,kind,chapter:chapterNameOf({narrative})})),
            chapters:CHAPTERS,
            flow:seriesBaseline(),
            dirty:false,
        })
    }catch(error){
        say("driverError",{message:error.message??String(error)})
    }
}
const seriesBaseline=()=>({
    title:DEMO.title,
    subtitle:DEMO.subtitle,
    data:DEMO.data,
    steps:STEPS.map(({index,title,kind,narrative})=>({index,title,kind,chapter:chapterNameOf({narrative})})),
})

/* ----------------------------------------------------------- command bus */
const onMessage=(event)=>{
    if(event.source!==parent||event.origin!==location.origin){return}
    if(!event.data||typeof event.data!=="object"){return}
    const {channel,...cmd}=event.data
    if(channel!==POST){return}
    log("command",cmd)
    if(cmd.cmd==="play"){
        if(activeTask) return
        if(!motor) motor=newMotor()
        motor.resume()
        return
    }
    if(cmd.cmd==="pause"||cmd.cmd==="step"){
        if(motor){motor.pause();motor=null}
        if(cmd.cmd==="step"){
            if(activeTask) return
            const index=nextIndexAfter(currentIndex)
            if(index===null){say("alreadyDone");return}
            runExclusive(()=>runStep(index))
                .then(()=>{
                    if(nextIndexAfter(index)==null) say("done",{flow:finalReport()})
                })
                .catch(reportDriverError)
        }
        return
    }
    if(cmd.cmd==="stepTo"){
        if(motor){motor.pause();motor=null}
        if(activeTask) return
        const target=Number(cmd.index)
        if(!Number.isInteger(target)||!findStep(target)){return}
        if(target<currentIndex){say("needReload");return}
        if(target===currentIndex){say("alreadyDone");return}
        const runThrough=async()=>{
            let index=nextIndexAfter(currentIndex)
            while(index!==null&&index<=target){
                await runStep(index,{forceAuto:true})
                index=nextIndexAfter(index)
            }
            if(nextIndexAfter(currentIndex)==null) say("done",{flow:finalReport()})
        }
        runExclusive(runThrough).catch(reportDriverError)
        return
    }
    if(cmd.cmd==="speed"){
        const value=Number(cmd.delay)
        if(Number.isFinite(value)&&value>0){delay=value}
        return
    }
    if(cmd.cmd==="setMode"){
        const wanted=cmd.mode==="click"?"click":"auto"
        if(wanted===mode) return
        if(activeTask&&!gesture) return
        /* switching back to auto while a gesture waits: the pilot stops
           waiting and performs the gesture itself, right now */
        if(mode==="click"&&gesture){gesture.skip()}
        mode=wanted
        say("modeChanged",{mode})
        return
    }
    if(cmd.cmd==="skipGesture"){
        gesture?.skip?.()
        return
    }
}

const finalReport=()=>{
    const flow=flowOf()
    const nodes={}
    for(const n of flow.nodeSet){nodes[n.constructor.name]={title:n.title,status:n.status}}
    return {nodes,links:flow.linkList?.length??0,stats:statsNow()}
}

/* Let the host attach its command handler before announcing readiness. */
setTimeout(()=>{
    window.addEventListener("message",onMessage)
    start()
},0)
