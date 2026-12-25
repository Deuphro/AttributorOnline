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
    card:$("card"),
    stepChapter:$("stepChapter"),stepNum:$("stepNum"),stepTitle:$("stepTitle"),
    stepLead:$("stepLead"),stepLive:$("stepLive"),stepCallouts:$("stepCallouts"),
    stepAnno:$("stepAnno"),btnPrev:$("btnPrev"),btnStep:$("btnStep"),btnAuto:$("btnAuto"),
    btnRestart:$("btnRestart"),selSpeed:$("selSpeed"),
    btnModeAuto:$("btnModeAuto"),btnModeClick:$("btnModeClick"),
}
const state={total:0,current:-1,steps:[],speedMs:1400,mode:"click",ready:false,navigationTarget:null}
let pending=false
let running=false
let waitingForGesture=false

function send(cmd,patch={}){
    if(location.protocol==="file:") return
    const targetOrigin=new URL(frame.src,location.href).origin
    if(targetOrigin!==location.origin){
        banner("The live demo must be served from the same origin as its app frame.","error")
        return
    }
    frame.contentWindow?.postMessage?.({channel:POST,cmd,...patch},targetOrigin)
}
function banner(text,kind){
    els.banner.textContent=text
    els.banner.className=`banner${text?" visible":""}${kind==="error"?" errb":""}`
}
function setRunning(run){
    running=run
    els.btnAuto.textContent=run?"⏸ Pause":"▶ Auto-play"
    els.stageStatus.textContent=run?"playing":(state.current>=state.total-1?"finished":"paused")
    refreshControls()
}
function refreshStepLabel(){
    els.btnStep.textContent=waitingForGesture
        ?"⚡ Do it for me"
        :state.current<0?"Start guided step":"Next step →"
}
function refreshControls(){
    const navigationDisabled=pending||running
    els.btnPrev.disabled=!state.ready||pending||running||state.current<=0
    els.btnStep.disabled=!state.ready||(pending||running)&&!waitingForGesture
        ||state.current>=state.total-1&&!waitingForGesture
    els.btnAuto.disabled=!state.ready||pending&&!running
    els.btnModeAuto.disabled=!state.ready||pending||running
    els.btnModeClick.disabled=!state.ready||pending||running
    els.toc.classList.toggle("busy",navigationDisabled)
    for(const link of els.tocLinks??[]){
        link.tabIndex=navigationDisabled?-1:0
        link.setAttribute("aria-disabled",String(navigationDisabled))
    }
    for(const button of els.chapterButtons??[]) button.disabled=navigationDisabled
    refreshStepLabel()
}

/* ----------------------------------------------------------- render pieces */
function renderToc({chapters,steps}){
    const groups=new Map()
    for(const s of steps){
        if(!groups.has(s.chapter)) groups.set(s.chapter,[])
        groups.get(s.chapter).push(s)
    }
    const chapterDetails=Array.isArray(chapters)?chapters:chapters.map(title=>({title}))
    els.toc.replaceChildren()
    const head=document.createElement("div")
    head.className="toc-head";head.textContent="Chapters & steps"
    els.toc.appendChild(head)
    const guide=document.createElement("p")
    guide.className="toc-guide"
    guide.textContent="Select a chapter or step to jump there. Earlier steps are rebuilt automatically; use Next step to learn each action."
    els.toc.appendChild(guide)
    for(const chapter of chapterDetails){
        const items=groups.get(chapter.title)??[]
        const sec=document.createElement("section")
        sec.className="toc-chapter"
        const title=document.createElement("button")
        title.type="button"
        title.className="toc-chapter-title"
        const num=chapter.num??String(chapterDetails.indexOf(chapter)+1).padStart(2,"0")
        const number=document.createElement("span")
        number.className="toc-chapter-num";number.textContent=num
        const label=document.createElement("span")
        label.textContent=chapter.title
        const count=document.createElement("small")
        count.textContent=`0/${items.length}`
        title.append(number,label,count)
        if(chapter.sub) title.title=chapter.sub
        title.addEventListener("click",()=>items[0]&&gotoStep(items[0].index))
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
    els.chapterButtons=[...els.toc.querySelectorAll(".toc-chapter-title")]
}
function refreshToc(){
    if(!els.tocLinks) return
    for(const el of els.tocLinks){
        const i=+el.dataset.index
        el.className=i<state.current?"done":(i===state.current||(i===state.current+1&&pending)?"active":"waiting")
    }
    for(const button of els.chapterButtons??[]){
        const items=[...button.closest(".toc-chapter").querySelectorAll("a[data-index]")]
        const completed=items.filter(item=>+item.dataset.index<state.current).length
        button.querySelector("small").textContent=`${completed}/${items.length}`
        button.classList.toggle("current",items.some(item=>+item.dataset.index===state.current))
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
    els.progFill.parentElement.setAttribute("aria-valuenow",String(pct))
}
function keepCurrentStepInView(){
    const cardHeight=els.card.getBoundingClientRect().height
    const bannerHeight=els.banner.classList.contains("visible")?els.banner.offsetHeight+10:0
    const frameTop=frame.getBoundingClientRect().top
    const desiredTop=cardHeight+bannerHeight+18
    if(frameTop>window.innerHeight*.58||frameTop<desiredTop-12){
        const top=Math.max(0,window.scrollY+frameTop-desiredTop)
        window.scrollTo({top,behavior:"smooth"})
    }
}

/* ----------------------------------------------------------- transport */
function stepOnce(){
    /* while a gesture waits, the next-step button means "do it FOR me" */
    if(waitingForGesture){send("skipGesture");return}
    if(state.current>=state.total-1||pending) return
    pending=true
    refreshToc()
    refreshControls()
    send("step")
}
function gotoStep(index){
    if(index<0||index>=state.total||pending||running||index===state.current) return
    if(index<state.current){
        state.current=-1
        state.ready=false
        state.navigationTarget=index
        pending=true
        refreshToc()
        renderProgress()
        refreshControls()
        els.overlay.classList.remove("hidden")
        els.ovTitle.textContent="Restarting the guided demo"
        els.ovText.textContent="Rebuilding the session from the beginning so every step remains valid."
        frame.src=frame.getAttribute("src")
        return
    }
    pending=true
    state.navigationTarget=index
    refreshToc()
    refreshControls()
    send("stepTo",{index})
}
function setMode(mode){
    state.mode=mode
    els.btnModeAuto.setAttribute("aria-pressed",mode==="auto")
    els.btnModeClick.setAttribute("aria-pressed",mode==="click")
    send("setMode",{mode})
    refreshControls()
}
function setAuto(on){
    setRunning(on)
    send(on?"play":"pause")
}
els.btnStep.addEventListener("click",()=>stepOnce())
els.btnPrev.addEventListener("click",()=>gotoStep(state.current-1))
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
    if(event.source!==frame.contentWindow||event.origin!==new URL(frame.src,location.href).origin) return
    const msg=event.data
    if(!msg||typeof msg!=="object"||msg.channel!==POST||!msg.type) return
    switch(msg.type){
        case "ready":{
            state.ready=true
            state.total=msg.total
            state.steps=msg.steps
            if(Number.isFinite(msg.speed)&&msg.speed>0){
                state.speedMs=msg.speed
                els.selSpeed.value=String(msg.speed)
            }
            renderToc({chapters:msg.chapters??[...new Set(msg.steps.map(s=>s.chapter))],steps:msg.steps})
            els.total.textContent=`${msg.total} steps`
            els.status.textContent=msg.dirty?"replay":"fresh"
            els.overlay.classList.add("hidden")
            els.stageTitle.textContent=`${msg.flow?.title??"Attributor"} — ready`
            els.stageStatus.textContent="ready"
            send("speed",{delay:state.speedMs})
            send("setMode",{mode:state.mode})
            refreshControls()
            if(state.navigationTarget!==null){
                pending=true
                refreshControls()
                send("stepTo",{index:state.navigationTarget})
            }else if(state.mode==="click"){
                setAuto(true)
            }
            refreshToc()
            renderProgress()
            break
        }
        case "stepStart":{
            pending=true
            els.stageStatus.textContent=`running ${String(msg.index+1).padStart(2,"0")}…`
            renderStep(msg.step)
            refreshToc()
            refreshControls()
            keepCurrentStepInView()
            break
        }
        case "waiting":{
            pending=true
            waitingForGesture=true
            const phaseLabel=msg.phaseCount>1?` ${msg.phase}/${msg.phaseCount}`:""
            els.stageStatus.textContent=`your turn${phaseLabel}`
            els.stageStatus.className="stage-status turn"
            banner(`👆 ${msg.hint||"Your turn"} — the real control is highlighted. If you do nothing for ${Math.round((msg.timeout??90000)/1000)} seconds, the demo will complete this step for you.`)
            refreshControls()
            keepCurrentStepInView()
            break
        }
        case "gestureFallback":{
            waitingForGesture=false
            els.stageStatus.className="stage-status"
            els.stageStatus.textContent="pilot completing step"
            banner("No gesture was completed; the demo is finishing this step for you.")
            refreshControls()
            break
        }
        case "gestureDone":{
            waitingForGesture=false
            els.stageStatus.className="stage-status"
            els.stageStatus.textContent="click acknowledged"
            banner("")
            refreshControls()
            break
        }
        case "modeChanged":{
            state.mode=msg.mode
            els.btnModeAuto.setAttribute("aria-pressed",msg.mode==="auto")
            els.btnModeClick.setAttribute("aria-pressed",msg.mode==="click")
            refreshControls()
            break
        }
        case "step":{
            const completingNavigation=state.navigationTarget!==null
                &&msg.index>=state.navigationTarget
            state.current=msg.index
            const continuingNavigation=state.navigationTarget!==null&&msg.index<state.navigationTarget
            pending=continuingNavigation
            if(!continuingNavigation) state.navigationTarget=null
            waitingForGesture=false
            renderStep(msg.step)
            renderProgress()
            refreshToc()
            els.status.textContent=`${msg.stats?.nodes??0} nodes · ${msg.stats?.links??0} links on screen`
            els.stageStatus.textContent="done"
            els.stageStatus.className="stage-status"
            banner("")
            refreshControls()
            if(completingNavigation&&state.mode==="click"&&state.current<state.total-1){
                setAuto(true)
            }
            break
        }
        case "done":{
            state.current=state.total-1
            state.navigationTarget=null
            pending=false
            setRunning(false)
            els.stageStatus.textContent="finished"
            els.stageStatus.className="stage-status"
            renderProgress()
            refreshToc()
            refreshControls()
            break
        }
        case "stepError":
        case "driverError":{
            banner(`The driver reported a problem: ${msg.message}`,"error")
            pending=false
            waitingForGesture=false
            state.navigationTarget=null
            setRunning(false)
            els.stageStatus.textContent="error"
            els.stageStatus.className="stage-status err"
            refreshControls()
            break
        }
        case "needReload":{
            banner("Replay is not possible after the fact — reload the page to restart.","error")
            pending=false
            waitingForGesture=false
            state.navigationTarget=null
            setRunning(false)
            els.stageStatus.textContent="needs reload"
            els.stageStatus.className="stage-status err"
            refreshControls()
            break
        }
        case "alreadyDone":{
            setRunning(false)
            els.stageStatus.textContent="finished"
            els.stageStatus.className="stage-status"
            pending=false
            waitingForGesture=false
            refreshControls()
            break
        }
    }
})

if(location.protocol==="file:"){
    els.ovTitle.textContent="Serve this demo over HTTP"
    els.ovText.textContent="The live app and its guided driver need a shared web origin. Open FRONTPAGE/demo/live.html from the project's local web server instead of file://."
    els.stageStatus.textContent="HTTP required"
    banner("The live demo cannot communicate with its app frame from file://. Open it through the project's web server.","error")
}


