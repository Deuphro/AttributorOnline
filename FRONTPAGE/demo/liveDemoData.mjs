/* -------------------------------------------------------------------------
   liveDemoData.mjs — LIVE SCENARIO for the in-iframe guided demo
   (FRONTPAGE/demo/live.html).

   Same story as the screenshot walkthrough, told LIVE: the steps listed
   here BUILD the pipeline inside the running application, one bounded action
   at a time. The NARRATIVE text, the callouts and the annotations are reused
   verbatim from demoData.mjs (single source of truth) so the two demos never
   drift apart.

   This module holds NO postMessage plumbing: it only answers two questions
     1/ what to do for each step            (DEMO.steps[i].build)
     2/ what numbers the running app shows  (statsForFlow(flow))

   The builder mirror the EXACT gestures the application performs itself:
   menu CustomEvents, flow.linkNodes, destination.syncInputs, startResolve,
   accordion unfold, graph dialog focus. The demo mode in the App
   (?live=1 & demo:true) disables autosave, so nothing here is persisted.
   ------------------------------------------------------------------------- */

import {steps as NARRATIVE} from "./demoData.mjs"

/* ------------------------------------------------------------- helpers */
const app=()=>globalThis.Attributor
const flowOf=()=>app().channel.get("mainFlow")
const nodeOf=(cls)=>[...flowOf().nodeSet].find(n=>n.constructor.name===cls)
const allOf=(cls)=>[...flowOf().nodeSet].filter(n=>n.constructor.name===cls)
const lastOf=(cls)=>allOf(cls).at(-1)
const byId=(id)=>NARRATIVE.find(s=>s.id===id)
const pause=(ms)=>new Promise(resolve=>setTimeout(resolve,ms))
const createNode=(title,type)=>dispatchEvent(
    new CustomEvent("createNode",{detail:{msg:{title,type}}})
)
const settle=(node)=>{
    if(node.accordion?.parameters?.folded) node.accordion.unfold?.()
    node.revealPanels?.()
}

/* The demo dataset: same file the walkthrough uses. */
export const DATA={
    file:"data/testData/processed_07105a.txt",
    name:"processed_07105a",
}

/* Forest readout is EXPENSIVE to derive, so its probe is filled once by the
   step that grows the network and read by the stats reporter afterwards. */
export const forestProbe={vertices:0,components:0,graphs:0}
let forestRunBefore=0


/* ------------------------------------------------------------ build steps
   Every step is one of two shapes:
     - a plain `build()` function   → always plays itself (auto mode);
     - an INTERACTIVE step: `prep()` (silent setup), `act()` (the auto
       gesture), `finish()` (work after the node exists / was resolved) and
       one or more gesture phases. In click mode the driver highlights each
       phase's real target and waits for its real consequence. In auto mode
       `prep()+act()+finish()` are composed, so the two paths cannot drift.
   ------------------------------------------------------------------------- */
const define=(parts)=>parts

/* menu gestures: the flow menu is a real nav in the workspace (`#topContent
   .flow.workspace .menu.container`). Leaves are `div.parent` whose text is
   EXACTLY the label; their click handler dispatches the same `createNode`
   CustomEvent `act()` uses — which is what makes the gesture AND auto mode
   build through one code path. */
const openMenu=(category)=>{
    const container=document.querySelector("#topContent .flow.workspace .menu.container")
    if(!container) throw new Error("the flow menu is not in the DOM")
    const cat=[...container.querySelectorAll(":scope > .menu > .parent")]
        .find(p=>(p.firstChild?.textContent??"").trim().startsWith(category))
    if(!cat) throw new Error(`flow menu category not found: ${category}`)
    if(!cat.classList.contains("open")){
        cat.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}))
    }
    return cat
}
const flowMenuLeaf=(category,label)=>{
    const container=document.querySelector("#topContent .flow.workspace .menu.container")
    if(!container) return null
    const cat=[...container.querySelectorAll(":scope > .menu > .parent")]
        .find(p=>(p.firstChild?.textContent??"").trim().startsWith(category))
    if(!cat) return null
    return [...cat.querySelectorAll(".parent")]
        .find(p=>(p.firstChild?.textContent??"").trim()===label&&p!==cat)??null
}
const peakPickingMenuItem=()=>[...document.querySelectorAll(".node-menu .node-menu-item")]
    .find(item=>item.textContent.trim()==="Peak Picking")??null
const canvasDropPoint=()=>{
    const field=flowOf().field?.node?.()
    if(!field) throw new Error("the flow canvas is unavailable")
    const rect=field.getBoundingClientRect()
    return {
        x:Math.min(rect.right-24,rect.left+rect.width*.58),
        y:Math.min(rect.bottom-24,rect.top+rect.height*.35),
    }
}
const dragOutputToCanvas=async()=>{
    const flow=flowOf()
    const source=nodeOf("DelimitedTextNode")
    const anchor=source?.DOMelt?.querySelector(".output.anchor")
    if(!anchor) throw new Error("the Delimited Text output is unavailable")
    const anchorRect=anchor.getBoundingClientRect()
    const {x:clientX,y:clientY}=canvasDropPoint()
    anchor.dispatchEvent(new MouseEvent("mousedown",{
        bubbles:true,cancelable:true,button:0,buttons:1,clientX:anchorRect.left+anchorRect.width/2,
        clientY:anchorRect.top+anchorRect.height/2,view:window
    }))
    document.dispatchEvent(new MouseEvent("mousemove",{
        bubbles:true,cancelable:true,button:0,buttons:1,clientX,clientY,view:window
    }))
    document.dispatchEvent(new MouseEvent("mouseup",{
        bubbles:true,cancelable:true,button:0,buttons:0,clientX,clientY,view:window
    }))
    await pause(40)
}
/* Set the F-KMD field and its parameter; act() explicitly parses and resolves it. */
const typeNotation=(node,text)=>{
    node.parameters.notation=text
    if(node.notationInput) node.notationInput.value=text
}

const build={
    /* 0 — home: the app is its own welcome screen */
    async home(){
        await pause(400)
    },

    /* 1 — the dataset: the visitor clicks Data ▸ Delimited text in the REAL
       menu; the pilot then loads the file's text into the fresh node. */
    delimited:define({
        async prep(){},
        async act(){
            createNode("Delimited text","delimitedText")
            await pause(600)
        },
        async finish(){
            const flow=flowOf()
            const node=nodeOf("DelimitedTextNode")
            const res=await fetch(DATA.file)
            if(!res.ok) throw new Error(`fetch ${DATA.file} -> ${res.status}`)
            const raw=await res.text()
            node.parameters.source.raw=raw
            node.parameters.source.fileName=`${DATA.name}.txt`
            node.updateLabel(node.parameters.source.fileName)
            node.parameters.source.pairs=node.parseRaw()
            await node.startResolve()
            node.renderAccordion?.()
            node.setPosition({x:40,y:40})
            flow.revealNode(node)
            flow.select(node)
            node.revealPanels?.()
            if(node.accordion?.parameters?.folded) node.accordion.unfold()
        },
        gesture:{
            hint:"Data ▸ Delimited text",
            label:"Click Delimited Text in the Data menu",
            prep:()=>openMenu("Data"),
            target:()=>flowMenuLeaf("Data","Delimited text"),
            whenDone:()=>Boolean(nodeOf("DelimitedTextNode")),
        },
    }),

    /* 2 — create Peak Picking from the source output and let the flow wire it. */
    peakPicking:define({
        async prep(){},
        async act(){
            if(nodeOf("PeakPickingNode")) return
            if(!peakPickingMenuItem()) await dragOutputToCanvas()
            const item=peakPickingMenuItem()
            if(!item) throw new Error("dragging from the source did not open the compatible-node menu")
            item.click()
            await pause(120)
        },
        async finish(){
            const flow=flowOf()
            const pp=nodeOf("PeakPickingNode")
            if(!pp) throw new Error("Peak Picking was not created from the compatible-node menu")
            await pp.destination.syncInputs(pp)
            await pp.startResolve()
            flow.select(pp)
            flow.revealNode(pp)
            settle(pp)
        },
        gesture:{
            phases:[
                {
                    hint:"Drag the Delimited Text output to an empty area of the canvas",
                    label:"Drag from this output, then release on DROP HERE",
                    target:()=>nodeOf("DelimitedTextNode")?.DOMelt?.querySelector(".output.anchor")??null,
                    dropTarget:canvasDropPoint,
                    whenDone:()=>Boolean(peakPickingMenuItem()),
                },
                {
                    hint:"Choose Peak Picking in the compatible-node menu",
                    label:"Choose Peak Picking in this menu",
                    target:peakPickingMenuItem,
                    whenDone:()=>Boolean(nodeOf("PeakPickingNode")),
                },
            ],
        },
    }),

    /* 3 — create the first XY plot from the app's Display menu. */
    xyPlot:define({
        async prep(){openMenu("Display")},
        async act(){
            if(allOf("SimpleXYPlotNode").length) return
            createNode("XY plot","simpleXYPlot")
            await pause(600)
        },
        async finish(){
            const flow=flowOf()
            const src=nodeOf("DelimitedTextNode")
            const pp=nodeOf("PeakPickingNode")
            const plot=lastOf("SimpleXYPlotNode")
            plot.setPosition({x:720,y:40})
            flow.linkNodes({source:src,sourceIndex:0,target:plot,targetIndex:0,record:false,relayout:false})
            flow.linkNodes({source:pp,sourceIndex:0,target:plot,targetIndex:0,record:false,relayout:false})
            flow.updateLinks()
            await plot.destination.syncInputs(plot)
            await plot.startResolve()
            plot.graphDialog?.focus()
            plot.revealPanels?.()
            if(plot.accordion?.parameters?.folded) plot.accordion.unfold()
            flow.select(plot)
            plot.revealPanels?.()
        },
        gesture:{
            hint:"Display ▸ Simple XY plot",
            label:"Click Simple XY plot in the Display menu",
            target:()=>flowMenuLeaf("Display","Simple XY plot"),
            whenDone:()=>allOf("SimpleXYPlotNode").length>=1,
        },
    }),

    /* 4 — F-KMD derivation: the visitor TYPES the reference formula (CH2)
       in the node's own notation field and presses Enter; the pilot wired
       the source before handing over. */
    fkmd:define({
        async prep(){
            createNode("F-KMD","fkmd")
            await pause(600)
            const flow=flowOf()
            const src=nodeOf("DelimitedTextNode")
            const fkmd=nodeOf("FKMDNode")
            for(const plot of allOf("SimpleXYPlotNode")){
                plot.graphDialog?.fold()
                plot.graphDialog?.blur?.()
            }
            fkmd.setPosition({x:360,y:40})
            flow.linkNodes({source:src,sourceIndex:0,target:fkmd,targetIndex:0,record:false,relayout:false})
            flow.updateLinks()
            await fkmd.destination.syncInputs(fkmd)
            flow.revealNode(fkmd)
            flow.select(fkmd)
            settle(fkmd)
        },
        async act(){
            const fkmd=nodeOf("FKMDNode")
            typeNotation(fkmd,"CH2")
            await fkmd.readFormula()
            await fkmd.startResolve()
        },
        async finish(){
            const fkmd=nodeOf("FKMDNode")
            flowOf().select(fkmd)
            settle(fkmd)
            flowOf().revealNode(fkmd)
        },
        gesture:{
            hint:"Type CH2 in the notation field, then press Enter",
            label:"Type CH2 in this field, then press Enter",
            prep:async()=>{
                const fkmd=nodeOf("FKMDNode")
                fkmd.notationInput?.focus?.()
                fkmd.notationInput?.select?.()
                fkmd.notationInput?.scrollIntoView?.({block:"center",inline:"nearest"})
            },
            target:()=>{
                const fkmd=nodeOf("FKMDNode")
                return fkmd?.notationInput?.isConnected?fkmd.notationInput:null
            },
            whenDone:()=>{
                const fkmd=nodeOf("FKMDNode")
                return fkmd?.notationInput?.value.trim()==="CH2"
                    &&fkmd?.parameters?.notation==="CH2"
                    &&Boolean(fkmd?.formula?.mz>0)&&fkmd?.status==="resolved"
            },
        },
    }),

    /* 5 — add the F-KMD plot from the app's Display menu. */
    fkmdPlot:define({
        async prep(){openMenu("Display")},
        async act(){
            if(allOf("SimpleXYPlotNode").length>=2) return
            createNode("F-KMD plot","simpleXYPlot")
            await pause(600)
        },
        async finish(){
            const flow=flowOf()
            const fkmd=nodeOf("FKMDNode")
            const plot2=lastOf("SimpleXYPlotNode")
            plot2.setPosition({x:360,y:120})
            flow.linkNodes({source:fkmd,sourceIndex:0,target:plot2,targetIndex:0,record:false,relayout:false})
            flow.updateLinks()
            await plot2.destination.syncInputs(plot2)
            await plot2.startResolve()
            const first=allOf("SimpleXYPlotNode").find(n=>n!==plot2)
            first?.graphDialog?.fold()
            first?.graphDialog?.blur?.()
            plot2.graphDialog?.unfold?.()
            plot2.graphDialog?.focus?.()
            flow.revealNode(plot2)
            plot2.revealPanels?.()
        },
        gesture:{
            hint:"Display ▸ Simple XY plot",
            label:"Click Simple XY plot in the Display menu",
            target:()=>flowMenuLeaf("Display","Simple XY plot"),
            whenDone:()=>allOf("SimpleXYPlotNode").length>=2,
        },
    }),

    /* 6 — Attribution: the visitor clicks Chemistry ▸ Attribution, then the
       pilot branches the peak list output onto it and resolves. */
    attribution:define({
        async prep(){},
        async act(){
            createNode("Attribution","attribution")
            await pause(600)
        },
        async finish(){
            const flow=flowOf()
            const pp=nodeOf("PeakPickingNode")
            const attr=nodeOf("AttributionNode")
            attr.setPosition({x:920,y:30})
            flow.revealNode(attr)
            flow.linkNodes({source:pp,sourceIndex:0,target:attr,targetIndex:0,record:false,relayout:false})
            flow.updateLinks()
            await attr.destination.syncInputs(attr)
            await attr.startResolve()
            flow.select(attr)
            settle(attr)
        },
        gesture:{
            hint:"Chemistry ▸ Attribution",
            label:"Click Attribution in the Chemistry menu",
            prep:()=>openMenu("Chemistry"),
            target:()=>flowMenuLeaf("Chemistry","Attribution"),
            whenDone:()=>Boolean(nodeOf("AttributionNode")),
        },
    }),

    /* 7 — the readout close-up: same node, panel scrolled to the top */
    async attributionReadout(){
        const flow=flowOf()
        const attr=nodeOf("AttributionNode")
        flow.select(attr)
        attr.revealPanels?.()
        const container=attr.accordion?.DOMelt?.container
        if(container?.isConnected){
            const panel=container.parentElement
            if(panel) panel.scrollTop=0
        }
        await pause(200)
    },

    /* 8 — grow the measurement network from the real Attribution control. */
    forest:define({
        async prep(){
            const flow=flowOf()
            const attr=nodeOf("AttributionNode")
            flow.select(attr)
            attr.revealPanels?.()
            if(attr.accordion?.parameters?.folded) attr.accordion.unfold?.()
            attr.forestButton?.scrollIntoView?.({block:"center",inline:"nearest"})
            forestRunBefore=attr.forestRun??0
        },
        async act(){
            const attr=nodeOf("AttributionNode")
            if(!attr?.startForest) throw new Error("AttributionNode has no startForest")
            await attr.startForest()
        },
        async finish(){
            const attr=nodeOf("AttributionNode")
            const batches=attr.buildForestGraphs?.()??attr.forestGraphs??[]
            const vertices=batches.reduce((acc,b)=>
                acc+(b?.graphs??[]).reduce((s,g)=>s+(g?.vertices?.length??0),0),0)
            const graphs=batches.reduce((acc,b)=>acc+(b?.graphs?.length??0),0)
            let components=0
            for(const batch of attr.forestComponents??[]){
                components+=(batch?.components?.length??0)
            }
            forestProbe.vertices=vertices
            forestProbe.graphs=graphs
            forestProbe.components=components
            attr.forestDialog?.focus?.()
            attr.revealPanels?.()
            await pause(400)
        },
        gesture:{
            hint:"Attribution ▸ Grow network",
            label:"Click Grow network in the Attribution panel",
            target:()=>{
                const button=nodeOf("AttributionNode")?.forestButton
                return button?.isConnected?button:null
            },
            whenDone:()=>{
                const attr=nodeOf("AttributionNode")
                return (attr?.forestRun??0)>forestRunBefore&&!attr?.forestBusy
            },
        },
    }),

    /* 9 — the wrap-up: everything folded back, one clean layout */
    async wrapup(){
        const flow=flowOf()
        const src=nodeOf("DelimitedTextNode")
        const pp=nodeOf("PeakPickingNode")
        const plots=allOf("SimpleXYPlotNode")
        const plot=plots[0]
        const plot2=plots[plots.length-1]
        const fkmd=nodeOf("FKMDNode")
        const attr=nodeOf("AttributionNode")
        for(const p of plots){p.graphDialog?.fold();p.graphDialog?.blur?.()}
        const row1={y:24},row2={y:112}
        for(const n of [src,pp,plot,fkmd,plot2,attr]) n.setPosition(
            n===src?{x:20,...row1}:
            n===pp?{x:250,...row1}:
            n===plot?{x:480,...row1}:
            n===fkmd?{x:20,...row2}:
            n===plot2?{x:250,...row2}:
            {x:480,...row2})
        flow.updateLinks()
        flow.revealNode(src)
        flow.select(src)
        src.revealPanels?.()
        await pause(300)
    },
}

/* --------------------------------------------------------------- scenario */
export const CHAPTERS=[
    {num:"I",title:"Explore the raw spectrum",sub:"Select a dataset · detect peaks · visualise"},
    {num:"II",title:"Derive the Kendrick mass scale",sub:"F-KMD mass-defect derivation"},
    {num:"III",title:"Attribute formulas to peaks",sub:"Branch the peak list · plan · attribute"},
    {num:"IV",title:"Wrap-up",sub:"The complete session pipeline"},
]

export const DEMO={
    title:"Attributor Online — guided demo, live",
    subtitle:"Build the session one step at a time in the real application; auto-play is optional.",
    data:DATA,
    speed:1400,
    steps:[
        {index:0,kind:"home",   title:byId("01").title,  narrative:byId("01"),  build:build.home,            after:null,             settle:300},
        {index:1,kind:"node",   title:byId("02").title,  narrative:byId("02"),  build:build.delimited,       after:"loadNode",        settle:900},
        {index:2,kind:"node",   title:byId("03").title,  narrative:{
            ...byId("03"),
            text:"Drag from the Delimited Text output to an empty area of the canvas and choose Peak Picking in the compatible-node menu. Attributor creates the node already wired to the source; the demo then resolves its persistence diagram and peak list.",
        },build:build.peakPicking,after:"linkCreated",settle:800},
        {index:3,kind:"node",   title:byId("04").title,  narrative:byId("04"),  build:build.xyPlot,         after:"plotLinked",      settle:900},
        {index:4,kind:"node",   title:byId("05").title,  narrative:byId("05"),  build:build.fkmd,           after:"fkmdLinked",      settle:800},
        {index:5,kind:"dialog", title:byId("05b").title, narrative:byId("05b"), build:build.fkmdPlot,       after:"fkmdPlotLinked",  settle:900},
        {index:6,kind:"node",   title:byId("06").title,  narrative:byId("06"),  build:build.attribution,    after:"attrLinked",      settle:1000},
        {index:7,kind:"reveal", title:byId("06b").title, narrative:byId("06b"), build:build.attributionReadout, after:null,          settle:400},
        {index:8,kind:"dialog", title:byId("06c").title, narrative:byId("06c"), build:build.forest,         after:"forestReady",     settle:800},
        {index:9,kind:"wrapup", title:byId("07").title,  narrative:byId("07"),  build:build.wrapup,         after:null,              settle:600},
    ],
}




/* ------------------------------------------------------------- live stats
   Read back the numbers the RUNNING app has resolved. Called after every
   step so the cards and the header badges always quote the actual state of
   the graph on screen — never a hard-coded figure that would drift from what
   the visitor can see. */
export const statsForFlow=(flow)=>{
    const node=(cls)=>[...flow.nodeSet].find(n=>n.constructor.name===cls)
    const plots=[...flow.nodeSet].filter(n=>n.constructor.name==="SimpleXYPlotNode")
    const src=node("DelimitedTextNode")
    const pp=node("PeakPickingNode")
    const fkmd=node("FKMDNode")
    const attr=node("AttributionNode")
    const a0=attr?.attributions?.[0]??null
    const entries=a0?.entries??[]
    const covered=new Set(entries.map(e=>e.target?.index)
        .filter(x=>x!==undefined&&x!==null)).size
    return {
        nodes:flow.nodeSet.size,
        links:flow.linkList?.length??0,
        pairs:src?.parameters?.source?.pairs?.length??0,
        srcStatus:src?.status??null,
        peaks:pp?.outputs?.[0]?.[0]?.dims?.[0]??0,
        ppStatus:pp?.status??null,
        fkmd:{
            mz:fkmd?.formula?.mz??null,
            points:fkmd?.outputs?.[0]?.[0]?.dims?.[0]??0,
            status:fkmd?.status??null,
        },
        traces:plots.map(p=>({
            title:p.title,
            status:p.status,
            traces:(p.graph?.traces??[]).map(t=>({title:t.title,points:t.pointCount})),
        })),
        attribution:{
            formulas:entries.length,
            covered,
            points:a0?.pointCount??0,
            groups:attr?.parameters?.combining?.map(g=>g.group)??[],
            status:attr?.status??null,
        },
        forest:{...forestProbe},
    }
}
