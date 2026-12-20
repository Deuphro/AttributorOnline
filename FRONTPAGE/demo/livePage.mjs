/* livePage.mjs — shell page of the live demo (FRONTPAGE/demo/live.html).

   Hosts the real application in an iframe (?live=1) where liveDemo.mjs builds
   the pipeline one step at a time. This module turns the driver's postMessage
   stream into the UI: table of contents, progress, transport buttons and the
   narrative card that quotes the numbers the running graph actually produced.

   Protocol (parent <-> driver):
     driver -> here : ready{total,steps,flow,dirty} | stepStart{index,title} |
                      step{index,title,step,stats} | done{flow} |
                      stepError|driverError{message} | needReload | alreadyDone
     here -> driver : {channel:"attributor-live-demo",cmd:"step"|"play"|"pause",
                       cmd:"stepTo",index} or cmd:"speed"|delay */
const POST="attributor-live-demo"
const $=id=>document.getElementById(id)
const frame=$("appFrame")
const els={
    total:$("bTotal"),status:$("bStatus"),progFill:$("progFill"),progPct:$("progPct"),
    toc:$("toc"),stageTitle:$("stageTitle"),stageStatus:$("stageStatus"),
    overlay:$("overlay"),ovTitle:$("ovTitle"),ovText:$("ovText"),banner:$("banner"),
    stepChapter:$("stepChapter"),stepNum:$("stepNum"),stepTitle:$("stepTitle"),
    stepLead:$("stepLead"),stepLive:$("stepLive"),stepCallouts:$("stepCallouts"),
    stepAnno:$("stepAnno"),btnStep:$("btnStep"),btnAuto:$("btnAuto"),
    btnRestart:$("btnRestart"),selSpeed:$("selSpeed"),
    btnModeAuto:$("btnModeAuto"),btnModeClick:$("btnModeClick"),
}
const state={total:0,current:-1,steps:[],speedMs:750,mode:"auto"}
let pending=false
let running=false
let waitingForGesture=false

function send(cmd,patch={}){
    frame.contentWindow?.postMessage?.({channel:POST,cmd,...patch},"*")
}
function banner(text,kind){
    els.banner.textContent=text
    els.banner.className=`banner visible${kind==="error"?" errb":""}`
}
function setRunning(run){
    running=run
    els.btnAuto.textContent=run?"⏸ Pause":"▶ Auto-play"
    els.stageStatus.textContent=run?"playing":(state.current>=state.total-1?"finished":"paused")
}

/* ----------------------------------------------------------- render pieces */
function renderToc({chapters,steps}){
    const groups=new Map()
    for(const s of steps){
        if(!groups.has(s.chapter)) groups.set(s.chapter,[])
        groups.get(s.chapter).push(s)
    }
    els.toc.replaceChildren()
    const head=document.createElement("div")
    head.className="toc-head";head.textContent="Chapters & steps"
    els.toc.appendChild(head)
    for(const chapter of chapters){
        const items=groups.get(chapter)??[]
        const sec=document.createElement("section")
        sec.className="toc-chapter"
        const title=document.createElement("div")
        title.className="toc-chapter-title"
        const num=chapters.indexOf(chapter)+1
        title.innerHTML=`<span class="toc-chapter-num">${String(num).padStart(2,"0")}</span>${chapter}<small>${items.length}</small>`
        const ul=document.createElement("ul")
        for(const s of items){
            const a=document.createElement("a")
            a.href="#" ;a.dataset.index=s.index
            a.className="waiting"
            a.textContent=s.title
            a.addEventListener("click",e=>{e.preventDefault();gotoStep(s.index)})
            ul.appendChild(a)
        }
        sec.appendChild(title);sec.appendChild(ul)
        els.toc.appendChild(sec)
    }
    els.tocLinks=[...els.toc.querySelectorAll("a[data-index]")]
}
function refreshToc(){
    if(!els.tocLinks) return
    for(const el of els.tocLinks){
        const i=+el.dataset.index
        el.className=i<state.current?"done":(i===state.current||(i===state.current+1&&pending)?"active":"waiting")
    }
}
function renderStep(step){
    if(!step) return
    els.stepChapter.textContent=step.chapter??""
    els.stepNum.textContent=String(step.index+1).padStart(2,"0")
    els.stepTitle.textContent=step.title
    els.stepLead.textContent=step.lead??""
    els.stepLive.textContent=step.live??""
    els.stepCallouts.replaceChildren(...(step.callouts??[]).map(c=>{
        const el=document.createElement("span");el.className="callout";el.textContent=c;return el
    }))
    els.stepAnno.replaceChildren(...(step.annotations??[]).map(a=>{
        const el=document.createElement("div");el.className="annotation"
        el.innerHTML=a.replace(/`([^`]+)`/g,"<code>$1</code>");return el
    }))
}
function renderProgress(){
    const pct=state.total?Math.round(((state.current+1)/state.total)*100):0
    els.progFill.style.width=`${pct}%`
    els.progPct.textContent=`${state.current+1}/${state.total} · ${pct}%`
}

/* ----------------------------------------------------------- transport */
function stepOnce(){
    /* while a gesture waits, the next-step button means "do it FOR me" */
    if(waitingForGesture){send("skipGesture");return}
    if(state.current>=state.total-1||pending) return
    pending=true
    refreshToc()
    send("step")
}
function gotoStep(index){
    if(index<0||index>=state.total||pending) return
    pending=true
    refreshToc()
    send("stepTo",{index})
}
function setMode(mode){
    state.mode=mode
    els.btnModeAuto.setAttribute("aria-pressed",mode==="auto")
    els.btnModeClick.setAttribute("aria-pressed",mode==="click")
    send("setMode",{mode})
}
function setAuto(on){
    setRunning(on)
    send(on?"play":"pause")
}
els.btnStep.addEventListener("click",()=>stepOnce())
els.btnAuto.addEventListener("click",()=>setAuto(!running))
els.btnRestart.addEventListener("click",()=>location.reload())
els.btnModeAuto.addEventListener("click",()=>setMode("auto"))
els.btnModeClick.addEventListener("click",()=>setMode("click"))
els.selSpeed.addEventListener("change",()=>{
    state.speedMs=+els.selSpeed.value
    send("speed",{delay:state.speedMs})
})

/* ----------------------------------------------------------- messages */
window.addEventListener("message",event=>{
    const msg=event.data
    if(!msg||typeof msg!=="object"||!msg.type) return
    switch(msg.type){
        case "ready":{
            state.total=msg.total
            state.steps=msg.steps
            renderToc({chapters:[...new Set(msg.steps.map(s=>s.chapter))],steps:msg.steps})
            els.total.textContent=`${msg.total} steps`
            els.status.textContent=msg.dirty?"replay":"fresh"
            els.overlay.classList.add("hidden")
            els.stageTitle.textContent=`${msg.flow?.title??"Attributor"} — ready`
            els.stageStatus.textContent="ready"
            send("speed",{delay:state.speedMs})
            refreshToc()
            renderProgress()
            break
        }
        case "stepStart":{
            pending=true
            els.stageStatus.textContent=`running ${String(msg.index+1).padStart(2,"0")}…`
            refreshToc()
            break
        }
        case "waiting":{
            pending=true
            waitingForGesture=true
            els.btnStep.textContent="⚡ Do it for me"
            els.stageStatus.textContent="your turn"
            els.stageStatus.className="stage-status turn"
            banner(`👆 ${msg.hint||"Your turn"} — the real control you need is highlighted in the app. Click it!`)
            break
        }
        case "gestureDone":{
            waitingForGesture=false
            els.btnStep.textContent="Load next step"
            els.stageStatus.className="stage-status"
            els.stageStatus.textContent="click acknowledged"
            banner("")
            break
        }
        case "modeChanged":{
            state.mode=msg.mode
            els.btnModeAuto.setAttribute("aria-pressed",msg.mode==="auto")
            els.btnModeClick.setAttribute("aria-pressed",msg.mode==="click")
            break
        }
        case "step":{
            state.current=msg.index
            pending=false
            waitingForGesture=false
            els.btnStep.textContent="Load next step"
            renderStep(msg.step)
            renderProgress()
            refreshToc()
            els.status.textContent=`${msg.stats?.nodes??0} nodes · ${msg.stats?.links??0} links on screen`
            els.stageStatus.textContent="done"
            els.stageStatus.className="stage-status"
            banner("")
            break
        }
        case "done":{
            state.current=(msg.flow?.nodes?Object.keys(msg.flow.nodes).length:0)===state.total?state.current:state.total-1
            setRunning(false)
            els.stageStatus.textContent="finished"
            renderProgress()
            refreshToc()
            break
        }
        case "stepError":
        case "driverError":{
            banner(`The driver reported a problem: ${msg.message}`,"error")
            els.stageStatus.textContent="error"
            els.stageStatus.className="stage-status err"
            pending=false
            setRunning(false)
            break
        }
        case "needReload":{
            banner("Replay is not possible after the fact — reload the page to restart.","error")
            els.stageStatus.textContent="needs reload"
            pending=false
            setRunning(false)
            break
        }
        case "alreadyDone":{
            setRunning(false)
            els.stageStatus.textContent="finished"
            break
        }
    }
})


