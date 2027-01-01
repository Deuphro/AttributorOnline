import {NodeWithRightAccordionGraph} from "./NodeWithRightAccordionGraph.js"
import {Accordion} from "../ui/Accordion.js"
import {Wave,XYTrace} from "../formats.js"
import {SOCKET} from "../socketTypes.js"
import {CE,stylize} from "../util.js"
import {VirtualTable} from "../ui/VirtualTable.js"
import {matchingTracePoints,pointCoordinates,traceSourceInfo} from "../utils/plotPointSync.js"
import {wavesFromInput} from "../utils/index.js"
import {computePool} from "../workerPool.js"
import {
    CHROMATO_STATUS,
    chromatoMassGridCoordinate,
    unpackChromatoMap,
    unpackChromatoIslands
} from "../chromato.js"

const AXIS_LABELS={
    rt:"Retention time (min)",
    raster:"Scan position",
    index:"Scan index"
}
const MASS_LABEL="Mass/Charge (m/z)"

const STATUS_MESSAGES={
    [CHROMATO_STATUS.EMPTY]:"No scans to map: connect a multiplexed Wave (one XY wave per scan).",
    [CHROMATO_STATUS.NO_SIGNAL]:"No signal above the noise threshold.",
    [CHROMATO_STATUS.TOO_LARGE]:"The map would exceed the kernel limits (too many masses × scans)."
}

//map discontinuities and sparse ion tracks into [m/z × axis] maps and Hoshen–Kopelman islands
export class ChromatoNode extends NodeWithRightAccordionGraph{
    static menuTitle="Chromatogram"
    static socketTypes={
        inputs:[SOCKET.WAVE],
        outputs:[SOCKET.WAVE]
    }

    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        super(title,[[]],[[]],origin,destinationFlow,position)
        this.events.broadcast.pinSync=this.createPinSyncEvent.bind(this)
        this.events.broadcast.hoverSync=this.createHoverSyncEvent.bind(this)
        this.events.listen.pinSync=this.handlePinSync.bind(this)
        this.events.listen.hoverSync=this.handleHoverSync.bind(this)
        this.events.listen.POINT_SELECTED=this.handlePointSelected.bind(this)
        this.parameters.noiseCut=0
        this.parameters.noiseSigma=2
        this.parameters.minMass=0
        this.parameters.maxMass=0
        this.parameters.minPixels=30
        this.parameters.minTimePoints=10
        this.parameters.dropSingleMass=true
        this.parameters.axisKind="auto"
        this.accordionLeft=null
        this.peakTable=null
        this.peakTableRows=null
        this.mapData=null
        this.islandData=null
        this.dataMassMin=null
        this.dataMassMax=null
        this.peaks=[]
        this.peakWaves=[]
        this.tic=new Float64Array(0)
        this.totalSpectrum=new Float64Array(0)
        this.selectedPeak=null
        this.scanCount=0
        this.skippedCount=0
        this.axisKind="index"
        this.axisLabel=AXIS_LABELS.index
        this.computeMessage=null
        this.resolveRun=0
        this.regionSelecting=false
        this.regionDraft=null
        this.heatmapCanvas=null
        this.heatmapContext=null
        this.heatmapHighlightCanvas=null
        this.heatmapHighlightContext=null
        this.heatmapPixelIslands=null
        this.heatmapIslandPixelCache=new Map()
        this.heatmapHighlightIsland=null
        this.hoveredPeakIndex=null
        this.ticCanvas=null
        this.spectrumCanvas=null
        this.heatmapMax=0
        this._regionStart=null
        this._regionMove=null
        this._regionEnd=null
        this._regionKeyDown=null
        const inputAnchor=this.DOMelt.querySelectorAll(".input.anchor")[0]
        if(inputAnchor) inputAnchor.innerHTML="<title>Input: multiplexed scans (one XY wave per scan, X = m/z, Y = intensity, metadata.rt if available)</title>"
        const outputAnchor=this.DOMelt.querySelectorAll(".output.anchor")[0]
        if(outputAnchor) outputAnchor.innerHTML="<title>Output: one extracted peak spectrum per island (XY wave, metadata.rt/mz/area, sourceWaveId) — ready for Attribution</title>"
    }

    createGraph(dialog,label){
        const graph=super.createGraph(dialog,label,{onDraw:graph=>this.drawHeatmap(graph)})
        graph.parameters.baseMargins={...graph.parameters.baseMargins,top:30,left:160,bottom:150}
        graph.updateMargins()
        graph.drawGraph()
        return graph
    }

    registered(e){
        const {channel,registrationName,label,caster}=e.detail.msg
        if(caster!==this||this.accordionLeft) return
        super.registered(e)
        this.accordionLeft=new Accordion(
            `${label} — setup`,
            this.origin,
            this.origin.main.querySelector(".vertical.left.content")
        )
        this.accordionLeft.setSizingMode("content")
        channel.register(`${registrationName}:setup`,this.accordionLeft,`${label} — setup`)
        this.renderSetupPanel()
        this.renderInspector()
        this.startResolve().catch(error=>this.failResolve(error))
    }

    revealPanels(){
        super.revealPanels()
        const left=this.accordionLeft
        if(!left) return
        if(left.parameters?.folded) left.unfold()
        this.scrollPanelTo(left)
    }

    setStatus(status){
        this.status=status
        dispatchEvent(this.events.broadcast.nodeStatusChanged.call(this,status))
    }

    summarizeState(){
        return {
            params:{
                noiseCut:this.parameters.noiseCut,
                noiseSigma:this.parameters.noiseSigma,
                minMass:this.parameters.minMass,
                maxMass:this.parameters.maxMass,
                minPixels:this.parameters.minPixels,
                minTimePoints:this.parameters.minTimePoints,
                dropSingleMass:!!this.parameters.dropSingleMass,
                axisKind:this.parameters.axisKind
            },
            result:{
                scans:this.scanCount,
                grid:this.mapData?.status===CHROMATO_STATUS.OK
                    ?{nMass:this.mapData.nMass,nTime:this.mapData.nTime,gridMode:this.mapData.gridMode===0?"quadratic":"linear"}
                    :null,
                islands:this.islandData?this.islandData.nIslands:0,
                totalIslands:this.islandData?this.islandData.nTotal:0
            }
        }
    }

    serializeState(){
        const graphState=super.serializeState?.()??{}
        return {
            noiseCut:this.parameters.noiseCut,
            noiseSigma:this.parameters.noiseSigma,
            minMass:this.parameters.minMass,
            maxMass:this.parameters.maxMass,
            minPixels:this.parameters.minPixels,
            minTimePoints:this.parameters.minTimePoints,
            dropSingleMass:!!this.parameters.dropSingleMass,
            axisKind:this.parameters.axisKind,
            region:this.parameters.region??null,
            selectedPeak:this.selectedPeak,
            ...graphState
        }
    }

    restoreState(state){
        if(!state) return
        super.restoreState(state)
        for(const key of ["noiseCut","noiseSigma","minMass","maxMass","minPixels","minTimePoints"]){
            if(Number.isFinite(state[key])) this.parameters[key]=state[key]
        }
        if(typeof state.dropSingleMass==="boolean") this.parameters.dropSingleMass=state.dropSingleMass
        if(typeof state.axisKind==="string") this.parameters.axisKind=state.axisKind
        if(state.region&&Number.isFinite(state.region.timeMin)&&Number.isFinite(state.region.timeMax)
            &&Number.isFinite(state.region.massMin)&&Number.isFinite(state.region.massMax)){
            this.parameters.region={
                timeMin:Math.min(state.region.timeMin,state.region.timeMax),
                timeMax:Math.max(state.region.timeMin,state.region.timeMax),
                massMin:Math.min(state.region.massMin,state.region.massMax),
                massMax:Math.max(state.region.massMin,state.region.massMax)
            }
        }else{
            this.parameters.region=null
        }
        if(Number.isInteger(state.selectedPeak)) this.selectedPeak=state.selectedPeak
        this.renderSetupPanel()
        this.renderInspector()
    }

    suicide(options={}){
        this.disposeHeatmap()
        this.disposePeakTable()
        this.accordionLeft?.suicide()
        this.accordionLeft=null
        super.suicide(options)
    }

    /* --- panels ------------------------------------------------------- */

    field(label,value,onCommit,{step="any",min=null}={}){
        const row=CE("label",{},[])
        stylize(row,{display:"grid",gridTemplateColumns:"minmax(0,1fr) auto",gap:"6px",alignItems:"center"})
        const caption=CE("span",{},[label])
        stylize(caption,{fontSize:"0.78em",opacity:"0.8"})
        const input=CE("input",{type:"number"},[])
        input.value=String(value)
        input.step=step
        if(min!==null) input.min=String(min)
        stylize(input,{width:"7em",minWidth:"0"})
        input.addEventListener("change",()=>{
            const parsed=Number(input.value)
            if(Number.isFinite(parsed)){
                onCommit(parsed)
                this.resolveAndPropagate()
            }
        })
        row.append(caption,input)
        return row
    }

    checkbox(label,checked,onCommit){
        const row=CE("label",{},[])
        stylize(row,{display:"flex",gap:"6px",alignItems:"center",fontSize:"0.78em"})
        const input=CE("input",{type:"checkbox"},[])
        input.checked=!!checked
        input.addEventListener("change",()=>{
            onCommit(input.checked)
            this.resolveAndPropagate()
        })
        row.append(input,CE("span",{},[label]))
        return row
    }

    renderSetupPanel(){
        const content=this.accordionLeft?.DOMelt?.content
        if(!content) return
        content.replaceChildren()
        stylize(content,{display:"flex",flexDirection:"column",gap:"5px",padding:"4px",minWidth:"0"})
        const heading=CE("div",{},["Chromatogram — input & parameters"])
        stylize(heading,{fontWeight:"bold",fontSize:"0.9em"})
        content.appendChild(heading)

        const info=CE("div",{},[this.scanCount
            ?`${this.scanCount} scan(s) received${this.skippedCount?` · ${this.skippedCount} skipped`:""}`
            :"Connect multiplexed scans (one XY wave per scan, X = m/z, Y = intensity)."])
        stylize(info,{fontSize:"0.72em",opacity:"0.65",lineHeight:"1.35"})
        content.appendChild(info)

        const denoise=CE("div",{},[])
        stylize(denoise,{display:"grid",gap:"3px",marginTop:"4px"})
        const noiseLabel=CE("div",{},["Noise"])
        stylize(noiseLabel,{fontSize:"0.76em",fontWeight:"bold",opacity:"0.85"})
        denoise.append(noiseLabel)
        denoise.append(this.field("Fixed cut (0 = auto FAT)",this.parameters.noiseCut,v=>{this.parameters.noiseCut=Math.max(0,v)}))
        denoise.append(this.field("Auto σ",this.parameters.noiseSigma,v=>{this.parameters.noiseSigma=Math.max(0,v)}))
        const minMassDisplay=Number(this.parameters.minMass)>0?Number(this.parameters.minMass):(this.dataMassMin??0)
        const maxMassDisplay=Number(this.parameters.maxMass)>0?Number(this.parameters.maxMass):(this.dataMassMax??0)
        denoise.append(this.field("Min m/z (0 = data)",minMassDisplay,v=>{this.parameters.minMass=Math.max(0,v)}))
        denoise.append(this.field("Max m/z (0 = data)",maxMassDisplay,v=>{this.parameters.maxMass=Math.max(0,v)}))
        content.appendChild(denoise)

        const islands=CE("div",{},[])
        stylize(islands,{display:"grid",gap:"3px",marginTop:"4px"})
        const islandLabel=CE("div",{},["Islands"])
        stylize(islandLabel,{fontSize:"0.76em",fontWeight:"bold",opacity:"0.85"})
        islands.append(islandLabel)
        islands.append(this.field("Min pixels",this.parameters.minPixels,v=>{this.parameters.minPixels=Math.max(0,Math.trunc(v))}))
        islands.append(this.field("Min time span",this.parameters.minTimePoints,v=>{this.parameters.minTimePoints=Math.max(0,Math.trunc(v))}))
        islands.append(this.checkbox("Drop single-mass islands",this.parameters.dropSingleMass,v=>{this.parameters.dropSingleMass=v}))
        content.appendChild(islands)

        const axisRow=CE("label",{},[])
        stylize(axisRow,{display:"grid",gridTemplateColumns:"minmax(0,1fr) auto",gap:"6px",alignItems:"center",marginTop:"4px"})
        const axisCaption=CE("span",{},["Axis"])
        stylize(axisCaption,{fontSize:"0.78em",opacity:"0.8"})
        const select=CE("select",{},[])
        for(const [value,text] of [["auto","Auto"],["rt","Retention time"],["raster","Raster"],["index","Scan index"]]){
            const option=CE("option",{value},[text])
            select.appendChild(option)
        }
        select.value=this.parameters.axisKind
        select.addEventListener("change",()=>{
            this.parameters.axisKind=select.value
            this.resolveAndPropagate()
        })
        axisRow.append(axisCaption,select)
        content.appendChild(axisRow)

        const regionControls=CE("div",{},[])
        stylize(regionControls,{display:"flex",gap:"5px",alignItems:"center",marginTop:"4px"})
        const regionButton=CE("button",{type:"button"},[
            this.regionSelecting?"Drag a zone on the map…":"Select mass/time zone"
        ])
        regionButton.disabled=!this.mapData||this.mapData.status!==CHROMATO_STATUS.OK
        regionButton.addEventListener("click",()=>{
            this.regionSelecting=!this.regionSelecting
            this.regionDraft=null
            this.updateRegionSelectionMode()
            this.renderSetupPanel()
        })
        regionControls.appendChild(regionButton)
        if(this.parameters.region){
            const clearButton=CE("button",{type:"button"},["Clear zone"])
            clearButton.addEventListener("click",()=>{
                this.parameters.region=null
                this.regionDraft=null
                this.resolveAndPropagate()
            })
            regionControls.appendChild(clearButton)
        }
        content.appendChild(regionControls)
        if(this.parameters.region){
            const region=this.parameters.region
            const description=CE("div",{},[
                `${this.axisLabel}: ${this.format(region.timeMin)}–${this.format(region.timeMax)} · m/z ${this.format(region.massMin)}–${this.format(region.massMax)}`
            ])
            stylize(description,{fontSize:"0.7em",opacity:"0.7"})
            content.appendChild(description)
        }
    }

    renderInspector(){
        const content=this.accordion?.DOMelt?.content
        if(!content) return
        content.replaceChildren()
        stylize(content,{display:"flex",flexDirection:"column",gap:"5px",padding:"4px",minWidth:"0"})
        const heading=CE("div",{},["Chromatogram — inspection"])
        stylize(heading,{fontWeight:"bold",fontSize:"0.9em"})
        content.appendChild(heading)

        const mapData=this.mapData
        if(!mapData||mapData.status!==CHROMATO_STATUS.OK){
            this.disposePeakTable()
            const message=CE("div",{},[this.computeMessage??"No map yet."])
            stylize(message,{fontSize:"0.78em",opacity:"0.7"})
            content.appendChild(message)
            return
        }

        const summary=CE("div",{},[])
        summary.append(
            CE("div",{},[`${mapData.nMass} mass bins × ${mapData.nTime} scans · cut ${mapData.noiseCut.toPrecision(4)}`]),
            CE("div",{},[`${mapData.gridMode===0?"quadratic":"linear"} grid · ${this.islandData?.nIslands??0} island(s) / ${this.islandData?.nTotal??0} found`])
        )
        stylize(summary,{fontSize:"0.72em",opacity:"0.7",lineHeight:"1.35"})
        content.appendChild(summary)
        const projectionNote=CE("div",{},[
            "The side plots sum the heatmap grid. Extracted spectra keep the measured m/z values."
        ])
        stylize(projectionNote,{fontSize:"0.7em",opacity:"0.7",lineHeight:"1.35"})
        content.appendChild(projectionNote)

        if(this.selectedPeak!==null&&this.peaks[this.selectedPeak]){
            const peak=this.peaks[this.selectedPeak]
            const detail=CE("div",{},[])
            for(const line of [
                `Peak ${peak.id}`,
                `${this.axisLabel}: ${this.format(peak.rt)}`,
                `m/z: ${this.format(peak.mz)} (σ ${this.format(peak.sigmaMass)})`,
                `area: ${this.format(peak.area)} · ${peak.pixels} heatmap cells`,
                `spectrum: ${peak.spectrumPoints} measured m/z points`,
                `t span: ${this.format(peak.timeMin)} → ${this.format(peak.timeMax)}`
            ]){
                detail.appendChild(CE("div",{},[line]))
            }
            stylize(detail,{display:"flex",flexDirection:"column",gap:"1px",fontSize:"0.76em",
                border:"1px solid rgba(255,255,255,0.12)",borderRadius:"4px",padding:"4px 6px"})
            content.appendChild(detail)
        }

        if(!this.peaks.length){
            this.disposePeakTable()
            const empty=CE("div",{},["No island survived the filters."])
            stylize(empty,{fontSize:"0.76em",opacity:"0.65"})
            content.appendChild(empty)
            return
        }
        const peaksHeading=CE("div",{},[
            `Detected peaks · click a row to highlight it (${this.peaks.length})`
        ])
        stylize(peaksHeading,{fontSize:"0.72em",opacity:"0.75"})
        content.appendChild(peaksHeading)
        if(!this.peakTable){
            this.peakTable=new VirtualTable({
                rowHeight:30,
                columns:[
                    {key:"id",label:"Peak",width:"3.6em",align:"right"},
                    {key:"rt",label:"RT",width:"minmax(4.4em,0.9fr)",align:"right",
                        displayValue:peak=>this.format(peak.rt)},
                    {key:"mz",label:"m/z",width:"minmax(5em,1fr)",align:"right",
                        displayValue:peak=>this.format(peak.mz)},
                    {key:"area",label:"Area",width:"minmax(4.8em,1fr)",align:"right",
                        sortDescendingByDefault:true,displayValue:peak=>this.format(peak.area)},
                    {key:"spectrumPoints",label:"m/z pts",width:"5em",align:"right"}
                ],
                rows:this.peaks,
                maxVisibleRows:12,
                fixedHeight:false,
                rowKey:peak=>peak.id,
                rowClass:peak=>peak.index===this.selectedPeak?"selected":"",
                onHover:peak=>{
                    this.peakTable?.setHoveredRow(peak.id)
                    this.hoverPeakFromList(peak)
                },
                onLeave:()=>this.clearPeakHover(),
                onRowElement:element=>{
                    element.tabIndex=0
                    element.setAttribute("role","button")
                    element.addEventListener("click",event=>{
                        event.stopPropagation()
                        if(element._row) this.selectPeak(element._row.index)
                    })
                    element.addEventListener("keydown",event=>{
                        if(event.key!=="Enter"&&event.key!==" ") return
                        event.preventDefault()
                        event.stopPropagation()
                        if(element._row) this.selectPeak(element._row.index)
                    })
                },
                afterRow:(element,peak)=>{
                    element.setAttribute("aria-label",
                        `Peak ${peak.id}, RT ${this.format(peak.rt)}, m/z ${this.format(peak.mz)}, area ${this.format(peak.area)}, ${peak.spectrumPoints} measured m/z points`
                    )
                    element.setAttribute("aria-pressed",String(peak.index===this.selectedPeak))
                },
                classes:{
                    table:"sat-table",
                    head:"sat-head",
                    headRow:"sat-head-row",
                    headCell:"sat-head-cell",
                    headText:"sat-head-text",
                    headSort:"sat-head-sort",
                    rows:"fc-viewport-wrap sat-rows",
                    row:"sat-row",
                    cell:"sat-cell"
                }
            })
            stylize(this.peakTable.grid,{
                position:"relative",minHeight:"0",minWidth:"0",overflowY:"auto",contain:"strict"
            })
            this.peakTableRows=this.peaks
        }else if(this.peakTableRows!==this.peaks){
            this.peakTableRows=this.peaks
            this.peakTable.setRows(this.peaks)
        }else{
            this.peakTable.list.paint()
        }
        const visibleRows=Math.min(12,Math.max(1,this.peaks.length))
        stylize(this.peakTable.element,{
            height:`${visibleRows*30+24}px`,maxHeight:"45vh",minHeight:"0",minWidth:"0"
        })
        content.appendChild(this.peakTable.element)
        if(this.selectedPeak!==null){
            const selectedRow=this.peakTable.list.rows.findIndex(
                peak=>peak.index===this.selectedPeak
            )
            if(selectedRow>=0) this.peakTable.list.scrollToRow(selectedRow)
        }
    }

    selectPeak(index){
        if(!Number.isInteger(index)||index<0||index>=this.peaks.length) return
        const trace=this.graph?.traces.find(candidate=>candidate.id==="chromato:peaks")
        const peak=this.peaks[index]
        if(trace&&this.graph?.togglePickPin){
            this.graph.togglePickPin({
                trace,tracePoint:index,x:peak.mz,y:peak.rt
            })
            return
        }
        this.selectedPeak=this.selectedPeak===index?null:index
        this.drawChromatoGraph()
        this.renderInspector()
    }

    createPinSyncEvent(info){
        return new CustomEvent("pinSync",{detail:{msg:info,emitter:this}})
    }

    createHoverSyncEvent(info){
        return new CustomEvent("hoverSync",{detail:{msg:info,emitter:this}})
    }

    handlePinSync(event){
        if(event.detail.emitter===this) return
        this.applyPinSync(event.detail.msg)
    }

    handleHoverSync(event){
        if(event.detail.emitter===this) return
        this.applyHoverSync(event.detail.msg)
    }

    handlePointSelected(event){
        if(event.detail.emitter===this) return
        const msg=event.detail.msg??{}
        this.applyPinSync({...msg,added:true})
    }

    onGraphPinChange(info){
        if(info?.traceId!=="chromato:peaks"||!Number.isInteger(info.tracePoint)) return
        if(info.added===false){
            if(this.selectedPeak===info.tracePoint) this.selectedPeak=null
        }else{
            this.selectedPeak=info.tracePoint
        }
        const trace=this.graph?.traces.find(candidate=>candidate.id===info.traceId)
        const sourceInfo=traceSourceInfo(trace,info.tracePoint)
        dispatchEvent(this.events.broadcast.pinSync({
            ...info,
            traceTitle:trace?.title??info.traceTitle,
            ...sourceInfo,
            pointSelected:true
        }))
        if(info.added&&trace){
            globalThis.dispatchEvent(this.createPointSelectedEvent({
                type:"POINT_SELECTED",
                pointId:`${trace.title}:${info.tracePoint}`,
                traceId:info.traceId,
                pointIndex:info.tracePoint,
                ...sourceInfo,
                mass:info.x,
                x:info.x,
                y:info.y,
                traceTitle:trace.title,
                isMass:true
            }))
        }
        this.renderInspector()
        this.drawChromatoGraph()
    }

    createPointSelectedEvent(message){
        return new CustomEvent("POINT_SELECTED",{detail:{msg:message,emitter:this}})
    }

    onGraphHoverChange(info){
        if(!info){
            this.peakTable?.clearHoveredRow()
            this.setHeatmapHoveredPeak(null)
            dispatchEvent(this.events.broadcast.hoverSync(null))
            return
        }
        if(info.traceId!=="chromato:peaks"){
            this.setHeatmapHoveredPeak(null)
            return
        }
        const trace=this.graph?.traces.find(candidate=>candidate.id===info.traceId)
        const peak=this.peaks[info.tracePoint]
        if(!trace||!peak) return
        this.peakTable?.setHoveredRow(peak.id)
        this.setHeatmapHoveredPeak(info.tracePoint)
        dispatchEvent(this.events.broadcast.hoverSync({
            traceId:info.traceId,
            tracePoint:info.tracePoint,
            traceTitle:trace.title,
            x:info.x,
            y:info.y,
            px:info.px,
            py:info.py,
            ...traceSourceInfo(trace,info.tracePoint)
        }))
    }

    hoverPeakFromList(peak){
        const trace=this.graph?.traces.find(candidate=>candidate.id==="chromato:peaks")
        if(!trace||!peak) return
        const {xScale,yScale}=this.graph.plotScales()
        this.graph.showPickHover?.({
            trace,tracePoint:peak.index,x:peak.mz,y:peak.rt
        })
        this.onGraphHoverChange({
            traceId:trace.id,
            tracePoint:peak.index,
            x:peak.mz,
            y:peak.rt,
            px:xScale(peak.mz),
            py:yScale(peak.rt)
        })
    }

    clearPeakHover(){
        this.peakTable?.clearHoveredRow()
        this.graph?.hidePickHover?.()
        this.onGraphHoverChange(null)
    }

    applyHoverSync(info){
        if(!this.graph) return
        if(info===null){
            this.peakTable?.clearHoveredRow()
            this.setHeatmapHoveredPeak(null)
            this.graph.hidePickHover?.()
            return
        }
        const matches=matchingTracePoints(this.graph.traces,info)
            .filter(({trace})=>trace.id==="chromato:peaks")
        if(!matches.length) return
        const points=matches.map(({trace,pointIndex})=>{
            const {x,y}=pointCoordinates(this.graph,trace,pointIndex,info.x,info.y)
            return {trace,tracePoint:pointIndex,x,y}
        })
        this.peakTable?.setHoveredRow(this.peaks[matches[0].pointIndex]?.id)
        this.setHeatmapHoveredPeak(matches[0].pointIndex)
        if(typeof this.graph.showPickHovers==="function") this.graph.showPickHovers(points)
        else this.graph.showPickHover?.(points[0])
    }

    applyPinSync(info){
        if(!this.graph) return
        const matches=matchingTracePoints(this.graph.traces,info)
            .filter(({trace})=>trace.id==="chromato:peaks")
        if(!matches.length) return
        for(const {trace,pointIndex} of matches){
            const peak=this.peaks[pointIndex]
            if(!peak) continue
            const {x,y}=pointCoordinates(this.graph,trace,pointIndex,info.x,info.y)
            const pin=this.graph.pickPins.find(
                item=>item.traceId===trace.id&&item.tracePoint===pointIndex
            )
            if(info.added){
                this.selectedPeak=pointIndex
                if(!pin) this.graph.addPickPin({trace,tracePoint:pointIndex,x,y,px:0,py:0})
                else{
                    pin.x=x
                    pin.y=y
                    this.graph.syncPickOverlay?.()
                }
            }else{
                if(pin) this.graph.removePickPin(pin)
                if(this.selectedPeak===pointIndex) this.selectedPeak=null
            }
        }
        this.renderInspector()
        this.drawChromatoGraph()
    }

    disposePeakTable(){
        this.peakTable?.dispose()
        this.peakTable=null
        this.peakTableRows=null
    }

    format(value){
        if(!Number.isFinite(value)) return "—"
        const abs=Math.abs(value)
        if(abs!==0&&(abs<0.01||abs>=10000)) return value.toExponential(3)
        return value.toPrecision(5)
    }

    /* --- resolving ----------------------------------------------------- */

    resolveAndPropagate(){
        this.startResolve()
            .then(()=>this.resolveChildren())
            .catch(error=>this.failResolve(error))
    }

    collectScans(){
        const {waves,skipped}=wavesFromInput(this.inputs[0])
        const scans=[]
        let refused=skipped
        for(const wave of waves){
            if(!(wave instanceof Wave)||wave.degree!==2||wave.dims[1]!==2||wave.dims[0]<1){
                refused++
                continue
            }
            const n=wave.dims[0]
            scans.push({
                mz:wave.core.subarray(0,n),
                intensity:wave.core.subarray(n,2*n),
                metadata:wave.metadata??{}
            })
        }
        return {scans,refused}
    }

    measureMassRange(scans){
        let min=Infinity
        let max=-Infinity
        for(const scan of scans){
            const mz=scan.mz
            for(let i=0;i<mz.length;i++){
                const mass=mz[i]
                if(!Number.isFinite(mass)) continue
                if(mass<min) min=mass
                if(mass>max) max=mass
            }
        }
        return Number.isFinite(min)&&Number.isFinite(max)?{min,max}:{min:null,max:null}
    }

    resolveAxis(scans){
        const mode=this.parameters.axisKind
        const rtValues=new Float64Array(scans.length)
        const rasterValues=new Float64Array(scans.length)
        let rtOk=true
        let rasterOk=true
        for(let i=0;i<scans.length;i++){
            const meta=scans[i].metadata
            const rt=meta.rt
            const raster=meta.rasterPosition??meta.raster
            if(Number.isFinite(rt)) rtValues[i]=rt
            else rtOk=false
            if(Number.isFinite(raster)) rasterValues[i]=raster
            else rasterOk=false
        }
        if(mode==="rt"&&rtOk) return {kind:"rt",values:rtValues}
        if(mode==="raster"&&rasterOk) return {kind:"raster",values:rasterValues}
        if(mode==="auto"){
            if(rtOk) return {kind:"rt",values:rtValues}
            if(rasterOk) return {kind:"raster",values:rasterValues}
        }
        const values=new Float64Array(scans.length)
        for(let i=0;i<scans.length;i++) values[i]=i
        return {kind:"index",values}
    }

    scansInRegion(scans,axisValues){
        const region=this.parameters.region
        if(!region) return {scans,axisValues}
        const selectedScans=[]
        const selectedAxis=[]
        for(let index=0;index<scans.length;index++){
            const value=axisValues[index]
            if(value<region.timeMin||value>region.timeMax) continue
            selectedScans.push(scans[index])
            selectedAxis.push(value)
        }
        return {scans:selectedScans,axisValues:Float64Array.from(selectedAxis)}
    }

    massRangeForRegion(){
        const region=this.parameters.region
        const configuredMin=Number(this.parameters.minMass)
        const configuredMax=Number(this.parameters.maxMass)
        const dataMin=Number(this.dataMassMin)
        const dataMax=Number(this.dataMassMax)
        let minMass=configuredMin>0?configuredMin:(Number.isFinite(dataMin)?dataMin:0)
        let maxMass=configuredMax>0?configuredMax:(Number.isFinite(dataMax)?dataMax:0)
        if(region){
            minMass=minMass>0?Math.max(minMass,region.massMin):region.massMin
            maxMass=maxMass>0?Math.min(maxMass,region.massMax):region.massMax
        }
        return {minMass,maxMass}
    }

    async startResolve(){
        const run=++this.resolveRun
        this.setStatus("pending")
        this.computeMessage=null

        const {scans,refused}=this.collectScans()
        this.scanCount=scans.length
        this.skippedCount=refused
        if(!scans.length){
            this.mapData=null
            this.islandData=null
            this.dataMassMin=null
            this.dataMassMax=null
            this.tic=new Float64Array(0)
            this.totalSpectrum=new Float64Array(0)
            this.peaks=[]
            this.peakWaves=[]
            this.outputs[0]=[]
            this.setStatus(refused?"error":"floating")
            this.renderSetupPanel()
            this.renderInspector()
            this.drawChromatoGraph()
            return
        }

        const axis=this.resolveAxis(scans)
        this.axisKind=axis.kind
        this.axisLabel=AXIS_LABELS[axis.kind]??AXIS_LABELS.index
        const regionResult=this.scansInRegion(scans,axis.values)
        if(!regionResult.scans.length){
            this.mapData=null
            this.islandData=null
            this.dataMassMin=null
            this.dataMassMax=null
            this.tic=new Float64Array(0)
            this.totalSpectrum=new Float64Array(0)
            this.peaks=[]
            this.peakWaves=[]
            this.outputs[0]=[]
            this.computeMessage="No scans fall inside the selected time range."
            this.setStatus("floating")
            this.renderSetupPanel()
            this.renderInspector()
            this.drawChromatoGraph()
            return
        }
        const selectedScans=regionResult.scans
        const selectedAxis=regionResult.axisValues
        const dataMassRange=this.measureMassRange(selectedScans)
        this.dataMassMin=dataMassRange.min
        this.dataMassMax=dataMassRange.max
        let total=0
        for(const scan of selectedScans) total+=scan.mz.length
        const mz=new Float64Array(total)
        const intensity=new Float64Array(total)
        const offsets=new Float64Array(selectedScans.length+1)
        let cursor=0
        for(let index=0;index<selectedScans.length;index++){
            const scan=selectedScans[index]
            mz.set(scan.mz,cursor)
            intensity.set(scan.intensity,cursor)
            cursor+=scan.mz.length
            offsets[index+1]=cursor
        }
        const {minMass,maxMass}=this.massRangeForRegion()

        let flatMap
        try{
            flatMap=await computePool.run("chromatoMap",{
                mz,
                intensity,
                offsets,
                axis:selectedAxis,
                noise:Number(this.parameters.noiseCut)>0?Number(this.parameters.noiseCut):0,
                noiseSigma:Number(this.parameters.noiseSigma),
                minMass,
                maxMass
            })
        }catch(error){
            if(run!==this.resolveRun) return
            this.failResolve(error)
            return
        }
        if(run!==this.resolveRun) return
        const mapData=unpackChromatoMap(flatMap)
        this.mapData=mapData
        const marginals=mapData.status===CHROMATO_STATUS.OK
            ?this.buildMarginalSums(mapData)
            :{tic:new Float64Array(0),spectrum:new Float64Array(0)}
        this.tic=marginals.tic
        this.totalSpectrum=marginals.spectrum
        this.heatmapMax=0
        for(const value of mapData.map){
            if(value>this.heatmapMax) this.heatmapMax=value
        }
        if(mapData.status!==CHROMATO_STATUS.OK){
            this.islandData=null
            this.peaks=[]
            this.peakWaves=[]
            this.outputs[0]=[]
            this.computeMessage=STATUS_MESSAGES[mapData.status]??"Map refused by kernel."
            this.setStatus(mapData.status===CHROMATO_STATUS.NO_SIGNAL||mapData.status===CHROMATO_STATUS.TOO_LARGE?"error":"floating")
            this.renderSetupPanel()
            this.renderInspector()
            this.drawChromatoGraph()
            return
        }

        let flatIslands
        try{
            flatIslands=await computePool.run("chromatoIslands",{
                map:mapData.map,
                nMass:mapData.nMass,
                nTime:mapData.nTime,
                massAxis:mapData.massAxis,
                timeAxis:mapData.timeAxis,
                minPixels:Number(this.parameters.minPixels),
                minTimePoints:Number(this.parameters.minTimePoints),
                dropSingleMass:!!this.parameters.dropSingleMass
            })
        }catch(error){
            if(run!==this.resolveRun) return
            this.failResolve(error)
            return
        }
        if(run!==this.resolveRun) return
        const islandData=unpackChromatoIslands(flatIslands)
        this.islandData=islandData

        const nIslands=islandData.nIslands
        const labels=islandData.labels
        const islandMassSums=this.collectIslandMassSums(
            selectedScans,labels,mapData,nIslands,minMass,maxMass
        )

        const registrationKey=this.events?.registrationId??this.title
        const peaks=[]
        const peakWaves=[]
        for(let k=0;k<nIslands;k++){
            const id=k+1
            const rt=islandData.timeCentroid[k]
            const area=islandData.intensity[k]
            const massSums=islandMassSums[k]
            const massesSorted=[...massSums.keys()].sort((a,b)=>a-b)
            let measuredIntensity=0
            let weightedMass=0
            let weightedMassSquared=0
            for(const mass of massesSorted){
                const intensity=massSums.get(mass)
                measuredIntensity+=intensity
                weightedMass+=mass*intensity
            }
            const mzCentroid=measuredIntensity>0?weightedMass/measuredIntensity:islandData.massCentroid[k]
            let centroidPointIndex=null
            let centroidDistance=Infinity
            for(let i=0;i<massesSorted.length;i++){
                const mass=massesSorted[i]
                weightedMassSquared+=massSums.get(mass)*Math.pow(mass-mzCentroid,2)
                const distance=Math.abs(mass-mzCentroid)
                if(distance<centroidDistance){
                    centroidDistance=distance
                    centroidPointIndex=i
                }
            }
            const sigmaMass=measuredIntensity>0
                ?Math.sqrt(weightedMassSquared/measuredIntensity):islandData.sigmaMass[k]
            const sourceWaveId=`${registrationKey}:peak-${id}`
            const peak={
                id,
                index:k,
                rt,
                mz:mzCentroid,
                area,
                pixels:islandData.pixels[k],
                spectrumPoints:massesSorted.length,
                centroidPointIndex,
                sourceWaveId,
                sigmaMass,
                sigmaTime:islandData.sigmaTime[k],
                massMin:massesSorted[0]??islandData.massMin[k],
                massMax:massesSorted[massesSorted.length-1]??islandData.massMax[k],
                timeMin:islandData.timeMin[k],
                timeMax:islandData.timeMax[k],
                timeAtMax:islandData.timeAtMax[k]
            }
            peaks.push(peak)

            const masses=new Float64Array(massesSorted.length)
            const intensities=new Float64Array(massesSorted.length)
            for(let i=0;i<massesSorted.length;i++){
                masses[i]=massesSorted[i]
                intensities[i]=massSums.get(massesSorted[i])
            }
            const wave=Wave.fromCoordinates(masses,intensities,{
                title:`Peak ${id}`,
                sourceName:`Peak ${id}`,
                sourceWaveId,
                peakId:id,
                rt,
                mz:mzCentroid,
                area,
                pixels:peak.pixels,
                axisKind:axis.kind,
                axisLabel:this.axisLabel,
                chromato:{...peak}
            },["m/z","intensity"])
            peakWaves.push(wave)
        }

        this.peaks=peaks
        this.peakWaves=peakWaves
        this.outputs[0]=peakWaves
        if(this.selectedPeak!==null&&(this.selectedPeak<0||this.selectedPeak>=peaks.length)){
            this.selectedPeak=null
        }
        this.setStatus("resolved")
        this.renderSetupPanel()
        this.renderInspector()
        this.drawChromatoGraph()
    }

    collectIslandMassSums(scans,labels,mapData,nIslands,minMass,maxMass){
        const sums=Array.from({length:nIslands},()=>new Map())
        const firstGridCoordinate=chromatoMassGridCoordinate(
            mapData.massAxis[0],mapData.minMass,mapData.gridMode,mapData.gridParam
        )
        const firstGridIndex=Math.floor(firstGridCoordinate+0.5)
        for(let scanIndex=0;scanIndex<scans.length;scanIndex++){
            const scan=scans[scanIndex]
            for(let point=0;point<scan.mz.length;point++){
                const mass=scan.mz[point]
                const intensity=scan.intensity[point]
                if(!Number.isFinite(mass)||!Number.isFinite(intensity)||intensity<=mapData.noiseCut) continue
                if(minMass>0&&mass<minMass) continue
                if(maxMass>0&&mass>maxMass) continue
                const gridCoordinate=chromatoMassGridCoordinate(
                    mass,mapData.minMass,mapData.gridMode,mapData.gridParam
                )
                if(!Number.isFinite(gridCoordinate)||gridCoordinate<0) continue
                const row=Math.floor(gridCoordinate+0.5)-firstGridIndex
                if(row<0||row>=mapData.nMass) continue
                const islandId=labels[row*mapData.nTime+scanIndex]
                if(islandId<=0) continue
                const bucket=sums[islandId-1]
                bucket.set(mass,(bucket.get(mass)??0)+intensity)
            }
        }
        return sums
    }

    failResolve(error){
        const message=error?.message??String(error)
        this.mapData=null
        this.islandData=null
        this.dataMassMin=null
        this.dataMassMax=null
        this.tic=new Float64Array(0)
        this.totalSpectrum=new Float64Array(0)
        this.peaks=[]
        this.peakWaves=[]
        this.outputs[0]=[]
        this.computeMessage=`Chromatogram kernel failed: ${message}`
        this.setStatus("error")
        this.renderSetupPanel()
        this.renderInspector()
        this.drawChromatoGraph()
    }

    /* --- central graph ------------------------------------------------- */

    drawChromatoGraph(){
        const graph=this.graph
        if(!graph) return
        const mapData=this.mapData
        const islandData=this.islandData
        if(!mapData||mapData.status!==CHROMATO_STATUS.OK||!islandData){
            graph.setTraces([])
            graph.drawGraph()
            return
        }

        const nMass=mapData.nMass
        const nTime=mapData.nTime
        let timeMin=Infinity
        let timeMax=-Infinity
        for(const value of mapData.timeAxis){
            if(value<timeMin) timeMin=value
            if(value>timeMax) timeMax=value
        }
        const massMin=mapData.massAxis[0]
        const massMax=mapData.massAxis[nMass-1]
        const bounds=Wave.fromCoordinates(
            Float64Array.of(massMin,massMax),
            Float64Array.of(timeMin,timeMax),
            {title:"Map bounds"},
            [MASS_LABEL,this.axisLabel]
        )
        const traces=[new XYTrace({
            id:"chromato:map-bounds",
            title:"Map bounds",
            wave:bounds,
            options:{hidden:true,mode:"points",marker:{size:0}}
        })]
        if(islandData.nIslands>0){
            const x=new Float64Array(islandData.nIslands)
            const y=new Float64Array(islandData.nIslands)
            const sourceWaveIds=new Array(islandData.nIslands)
            const sourcePointIndices=new Array(islandData.nIslands)
            for(let k=0;k<islandData.nIslands;k++){
                x[k]=islandData.massCentroid[k]
                y[k]=islandData.timeCentroid[k]
                const peak=this.peaks[k]
                sourceWaveIds[k]=typeof peak?.sourceWaveId==="string"?peak.sourceWaveId:null
                sourcePointIndices[k]=Number.isInteger(peak?.centroidPointIndex)?peak.centroidPointIndex:null
            }
            traces.push(new XYTrace({
                id:"chromato:peaks",
                title:"Peak centroids",
                wave:Wave.fromCoordinates(x,y,{
                    title:"Peak centroids",
                    sourceWaveIds,
                    sourcePointIndices
                },[MASS_LABEL,this.axisLabel]),
                options:{layer:"gl",color:"#ff7868",mode:"points",marker:{shape:"circle",size:4}}
            }))
        }
        if(this.selectedPeak!==null&&this.peaks[this.selectedPeak]){
            const peak=this.peaks[this.selectedPeak]
            traces.push(new XYTrace({
                id:"chromato:selected",
                title:`Selected peak ${peak.id}`,
                wave:Wave.fromCoordinates(
                    Float64Array.of(peak.mz),Float64Array.of(peak.rt),
                    {title:`Peak ${peak.id}`},[MASS_LABEL,this.axisLabel]
                ),
                options:{layer:"svg",color:"#ffc247",mode:"points",marker:{shape:"ring",size:8}}
            }))
        }
        graph.setTraces(traces)
        graph.syncAxisLabels()
        graph.drawGraph()
    }

    buildMarginalSums(mapData){
        const tic=new Float64Array(mapData.nTime)
        const spectrum=new Float64Array(mapData.nMass)
        for(let row=0;row<mapData.nMass;row++){
            const base=row*mapData.nTime
            for(let column=0;column<mapData.nTime;column++){
                const intensity=mapData.map[base+column]
                tic[column]+=intensity
                spectrum[row]+=intensity
            }
        }
        return {tic,spectrum}
    }

    ensureHeatmapCanvas(graph){
        if(this.heatmapCanvas?.parentElement!==graph.container){
            this.heatmapCanvas=CE("canvas",{className:"chromato-map"},[])
            stylize(this.heatmapCanvas,{
                position:"absolute",zIndex:"-2",pointerEvents:"none",display:"block"
            })
            graph.container.insertBefore(this.heatmapCanvas,graph.container.firstChild)
            this.heatmapContext=this.heatmapCanvas.getContext("2d",{alpha:true})
            this._regionStart=event=>this.beginRegionSelection(event,graph)
            this._regionMove=event=>this.moveRegionSelection(event,graph)
            this._regionEnd=event=>this.endRegionSelection(event,graph)
            this._regionClick=event=>{
                if(this._ignoreNextMapClick){
                    this._ignoreNextMapClick=false
                    event.preventDefault()
                    event.stopPropagation()
                    return
                }
                if(this.regionSelecting||event.button!==0) return
                const point=this.regionPoint(event,graph)
                if(!point) return
                const {xScale,yScale}=graph.plotScales()
                let closestIndex=-1
                let closestDistance=100
                for(let index=0;index<this.peaks.length;index++){
                    const peak=this.peaks[index]
                    const dx=xScale(peak.mz)-xScale(point.mass)
                    const dy=yScale(peak.rt)-yScale(point.time)
                    const distance=dx*dx+dy*dy
                    if(distance<closestDistance){
                        closestIndex=index
                        closestDistance=distance
                    }
                }
                if(closestIndex<0) return
                event.preventDefault()
                event.stopPropagation()
                this.selectedPeak=this.selectedPeak===closestIndex?null:closestIndex
                this.renderInspector()
                this.drawChromatoGraph()
            }
            graph.container.addEventListener("mousedown",this._regionStart,true)
            graph.container.addEventListener("click",this._regionClick,true)
            window.addEventListener("mousemove",this._regionMove)
            window.addEventListener("mouseup",this._regionEnd)
            this.updateRegionSelectionMode()
        }
        if(this.heatmapHighlightCanvas?.parentElement!==graph.container){
            this.heatmapHighlightCanvas=CE("canvas",{className:"chromato-highlight"},[])
            stylize(this.heatmapHighlightCanvas,{
                position:"absolute",zIndex:"-1",pointerEvents:"none",display:"block"
            })
            graph.container.insertBefore(
                this.heatmapHighlightCanvas,this.heatmapCanvas.nextSibling
            )
            this.heatmapHighlightContext=this.heatmapHighlightCanvas.getContext("2d",{alpha:true})
        }
    }

    axisOrder(axis){
        if(!axis.length) return 0
        const order=axis[axis.length-1]>=axis[0]?1:-1
        for(let index=1;index<axis.length;index++){
            if((axis[index]-axis[index-1])*order<0) return 0
        }
        return order
    }

    axisIndexForValue(axis,value,order){
        if(!axis.length) return 0
        let minimum=Infinity
        let maximum=-Infinity
        for(let index=0;index<axis.length;index++){
            if(axis[index]<minimum) minimum=axis[index]
            if(axis[index]>maximum) maximum=axis[index]
        }
        if(value<minimum||value>maximum) return -1
        if(!order){
            let closest=0
            let distance=Infinity
            for(let index=0;index<axis.length;index++){
                const next=Math.abs(axis[index]-value)
                if(next<distance){
                    closest=index
                    distance=next
                }
            }
            return closest
        }
        let low=0
        let high=axis.length-1
        while(low<high){
            const middle=(low+high)>>1
            if((axis[middle]<value)===(order>0)) low=middle+1
            else high=middle
        }
        if(low===0) return 0
        return Math.abs(axis[low]-value)<Math.abs(axis[low-1]-value)?low:low-1
    }

    drawHeatmap(graph=this.graph){
        const mapData=this.mapData
        if(!graph) return
        if(!mapData||mapData.status!==CHROMATO_STATUS.OK){
            if(this.heatmapContext&&this.heatmapCanvas){
                this.heatmapContext.clearRect(0,0,this.heatmapCanvas.width,this.heatmapCanvas.height)
            }
            if(this.heatmapHighlightContext&&this.heatmapHighlightCanvas){
                this.heatmapHighlightContext.clearRect(
                    0,0,this.heatmapHighlightCanvas.width,this.heatmapHighlightCanvas.height
                )
            }
            this.heatmapPixelIslands=null
            this.heatmapIslandPixelCache=new Map()
            this.heatmapHighlightIsland=null
            for(const canvas of [this.ticCanvas,this.spectrumCanvas]){
                const context=canvas?.getContext("2d")
                if(context) context.clearRect(0,0,canvas.width,canvas.height)
            }
            return
        }
        this.ensureHeatmapCanvas(graph)
        const zone=graph.graphzone
        if(!(zone.width>0&&zone.height>0)) return
        const canvas=this.heatmapCanvas
        const context=this.heatmapContext
        const ratio=Math.min(2,window.devicePixelRatio||1)
        const width=Math.max(1,Math.round(zone.width*ratio))
        const height=Math.max(1,Math.round(zone.height*ratio))
        canvas.width=width
        canvas.height=height
        canvas.style.left=`${graph.parameters.margins.left}px`
        canvas.style.top=`${graph.parameters.margins.top}px`
        canvas.style.width=`${zone.width}px`
        canvas.style.height=`${zone.height}px`
        const highlight=this.heatmapHighlightCanvas
        if(highlight){
            if(highlight.width!==width) highlight.width=width
            if(highlight.height!==height) highlight.height=height
            highlight.style.left=canvas.style.left
            highlight.style.top=canvas.style.top
            highlight.style.width=canvas.style.width
            highlight.style.height=canvas.style.height
        }

        const {xScale,yScale}=graph.plotScales()
        const columns=new Int32Array(width)
        const rows=new Int32Array(height)
        const massOrder=this.axisOrder(mapData.massAxis)
        const timeOrder=this.axisOrder(mapData.timeAxis)
        for(let x=0;x<width;x++){
            columns[x]=this.axisIndexForValue(mapData.massAxis,xScale.invert((x+0.5)/ratio),massOrder)
        }
        for(let y=0;y<height;y++){
            rows[y]=this.axisIndexForValue(mapData.timeAxis,yScale.invert((y+0.5)/ratio),timeOrder)
        }
        const image=context.createImageData(width,height)
        const pixelIslands=new Uint32Array(width*height)
        const labels=this.islandData?.labels??null
        const denominator=Math.log1p(Math.max(1,this.heatmapMax))
        for(let y=0;y<height;y++){
            const rowOffset=rows[y]
            if(rowOffset<0) continue
            for(let x=0;x<width;x++){
                const column=columns[x]
                if(column<0) continue
                const cell=column*mapData.nTime+rowOffset
                const value=mapData.map[cell]
                if(!(value>0)) continue
                if(labels){
                    const islandId=labels[cell]
                    if(islandId>0) pixelIslands[y*width+x]=islandId
                }
                const level=Math.min(1,Math.log1p(value)/denominator)
                let red,green,blue
                if(level<0.58){
                    const blend=level/0.58
                    red=Math.round(5+35*blend)
                    green=Math.round(12+145*blend)
                    blue=Math.round(38+190*blend)
                }else{
                    const blend=(level-0.58)/0.42
                    red=Math.round(40+215*blend)
                    green=Math.round(157+82*blend)
                    blue=Math.round(228-156*blend)
                }
                const offset=(y*width+x)*4
                image.data[offset]=red
                image.data[offset+1]=green
                image.data[offset+2]=blue
                image.data[offset+3]=255
            }
        }
        context.putImageData(image,0,0)
        this.heatmapPixelIslands=pixelIslands
        this.heatmapIslandPixelCache=new Map()
        this.heatmapHighlightIsland=null
        this.drawHeatmapRegion(context,graph,ratio)
        this.drawMarginalPlots(graph)
        this.drawHeatmapHighlight()
    }

    setHeatmapHoveredPeak(index){
        const next=Number.isInteger(index)&&index>=0&&index<this.peaks.length?index:null
        if(this.hoveredPeakIndex===next) return
        this.hoveredPeakIndex=next
        this.drawHeatmapHighlight()
    }

    drawHeatmapHighlight(){
        const canvas=this.heatmapHighlightCanvas
        const context=this.heatmapHighlightContext
        if(!canvas||!context) return
        const width=canvas.width
        const height=canvas.height
        const source=this.heatmapPixelIslands
        const islandId=Number.isInteger(this.hoveredPeakIndex)?this.hoveredPeakIndex+1:0
        const canPaint=islandId>0&&source&&source.length===width*height&&width>0&&height>0
        const target=canPaint?islandId:0
        if(this.heatmapHighlightIsland===target) return
        context.clearRect(0,0,width,height)
        this.heatmapHighlightIsland=target
        if(!target) return
        let pixels=this.heatmapIslandPixelCache.get(target)
        if(!pixels){
            let count=0
            for(let offset=0;offset<source.length;offset++){
                if(source[offset]===target) count++
            }
            pixels=new Uint32Array(count)
            let at=0
            for(let offset=0;offset<source.length;offset++){
                if(source[offset]===target) pixels[at++]=offset
            }
            this.heatmapIslandPixelCache.set(target,pixels)
        }
        if(!pixels.length) return
        const image=context.createImageData(width,height)
        for(const offset of pixels){
            const dataOffset=offset*4
            image.data[dataOffset]=255
            image.data[dataOffset+1]=226
            image.data[dataOffset+2]=140
            image.data[dataOffset+3]=165
        }
        context.putImageData(image,0,0)
    }

    ensureMarginalCanvases(graph){
        if(this.ticCanvas?.parentElement===graph.container
            &&this.spectrumCanvas?.parentElement===graph.container) return
        this.ticCanvas=CE("canvas",{className:"chromato-tic"},[])
        this.spectrumCanvas=CE("canvas",{className:"chromato-spectrum"},[])
        for(const canvas of [this.ticCanvas,this.spectrumCanvas]){
            stylize(canvas,{
                position:"absolute",zIndex:"0",pointerEvents:"none",display:"block"
            })
            graph.container.insertBefore(canvas,graph.container.firstChild)
        }
    }

    prepareMarginalCanvas(canvas,left,top,width,height,ratio){
        if(!(width>0&&height>0)) return null
        const pixelWidth=Math.max(1,Math.round(width*ratio))
        const pixelHeight=Math.max(1,Math.round(height*ratio))
        if(canvas.width!==pixelWidth) canvas.width=pixelWidth
        if(canvas.height!==pixelHeight) canvas.height=pixelHeight
        canvas.style.left=`${left}px`
        canvas.style.top=`${top}px`
        canvas.style.width=`${width}px`
        canvas.style.height=`${height}px`
        const context=canvas.getContext("2d")
        context.setTransform(ratio,0,0,ratio,0,0)
        context.clearRect(0,0,width,height)
        return context
    }

    marginalFraction(value,maximum){
        return maximum>0?Math.log1p(Math.max(0,value))/Math.log1p(maximum):0
    }

    maxMarginalValue(values){
        let maximum=0
        for(const value of values){
            if(value>maximum) maximum=value
        }
        return maximum
    }

    drawMarginalPlots(graph){
        const mapData=this.mapData
        if(!mapData||mapData.status!==CHROMATO_STATUS.OK||!this.tic.length) return
        this.ensureMarginalCanvases(graph)
        const margin=graph.parameters.margins
        const zone=graph.graphzone
        const ratio=Math.min(2,window.devicePixelRatio||1)
        const {xScale,yScale}=graph.plotScales()

        const ticContext=this.prepareMarginalCanvas(
            this.ticCanvas,0,0,margin.left,margin.top+zone.height,ratio
        )
        if(ticContext){
            const panelLeft=8
            const panelRight=margin.left-52
            const panelWidth=panelRight-panelLeft
            const panelTop=margin.top
            const panelHeight=zone.height
            const maxTic=this.maxMarginalValue(this.tic)
            ticContext.fillStyle="rgba(8,15,25,0.55)"
            ticContext.fillRect(panelLeft,panelTop,panelWidth,panelHeight)
            ticContext.fillStyle="#cbd5df"
            ticContext.font="10px sans-serif"
            ticContext.textAlign="center"
            ticContext.fillText("TIC · log intensity",(panelLeft+panelRight)/2,13)
            ticContext.strokeStyle="rgba(190,205,220,0.55)"
            ticContext.lineWidth=1
            ticContext.beginPath()
            ticContext.moveTo(panelLeft,panelTop-5)
            ticContext.lineTo(panelRight,panelTop-5)
            ticContext.stroke()
            for(const fraction of [0,1]){
                const value=maxTic*fraction
                const x=panelLeft+panelWidth*this.marginalFraction(value,maxTic)
                ticContext.beginPath()
                ticContext.moveTo(x,panelTop-8)
                ticContext.lineTo(x,panelTop-2)
                ticContext.stroke()
                ticContext.fillStyle="#aebbc9"
                ticContext.textAlign=fraction===0?"left":"right"
                ticContext.fillText(this.format(value),x,panelTop-10)
            }
            ticContext.save()
            ticContext.beginPath()
            ticContext.rect(panelLeft,panelTop,panelWidth,panelHeight)
            ticContext.clip()
            ticContext.beginPath()
            for(let index=0;index<this.tic.length;index++){
                const x=panelLeft+panelWidth*this.marginalFraction(this.tic[index],maxTic)
                const y=panelTop+yScale(mapData.timeAxis[index])
                if(index===0) ticContext.moveTo(x,y)
                else ticContext.lineTo(x,y)
            }
            ticContext.strokeStyle="#f1bf4b"
            ticContext.lineWidth=1.5
            ticContext.stroke()
            ticContext.restore()
        }

        const spectrumContext=this.prepareMarginalCanvas(
            this.spectrumCanvas,0,margin.top+zone.height,
            graph.container.clientWidth,margin.bottom,ratio
        )
        if(!spectrumContext) return
        const panelTop=68
        const panelBottom=margin.bottom-10
        if(panelBottom<=panelTop) return
        const maxSpectrum=this.maxMarginalValue(this.totalSpectrum)
        spectrumContext.fillStyle="#cbd5df"
        spectrumContext.font="10px sans-serif"
        spectrumContext.textAlign="center"
        spectrumContext.fillText(
            "Total mass spectrum · heatmap grid",
            margin.left+zone.width/2,60
        )
        spectrumContext.fillStyle="rgba(8,15,25,0.55)"
        spectrumContext.fillRect(margin.left,panelTop,zone.width,panelBottom-panelTop)
        spectrumContext.strokeStyle="rgba(190,205,220,0.42)"
        spectrumContext.lineWidth=1
        for(const fraction of [0,0.5,1]){
            const value=maxSpectrum*fraction
            const y=panelBottom-(panelBottom-panelTop)*this.marginalFraction(value,maxSpectrum)
            spectrumContext.beginPath()
            spectrumContext.moveTo(margin.left,y)
            spectrumContext.lineTo(margin.left+zone.width,y)
            spectrumContext.stroke()
            spectrumContext.fillStyle="#aebbc9"
            spectrumContext.textAlign="right"
            spectrumContext.fillText(this.format(value),margin.left-7,y+3)
        }
        spectrumContext.save()
        spectrumContext.beginPath()
        spectrumContext.rect(margin.left,panelTop,zone.width,panelBottom-panelTop)
        spectrumContext.clip()
        spectrumContext.beginPath()
        for(let index=0;index<this.totalSpectrum.length;index++){
            const x=margin.left+xScale(mapData.massAxis[index])
            const y=panelBottom-(panelBottom-panelTop)
                *this.marginalFraction(this.totalSpectrum[index],maxSpectrum)
            if(index===0) spectrumContext.moveTo(x,y)
            else spectrumContext.lineTo(x,y)
        }
        spectrumContext.lineTo(margin.left+xScale(mapData.massAxis[this.totalSpectrum.length-1]),panelBottom)
        spectrumContext.lineTo(margin.left+xScale(mapData.massAxis[0]),panelBottom)
        spectrumContext.closePath()
        spectrumContext.fillStyle="rgba(78,174,224,0.28)"
        spectrumContext.fill()
        spectrumContext.strokeStyle="#55b5e8"
        spectrumContext.lineWidth=1.25
        spectrumContext.stroke()
        spectrumContext.restore()
    }

    drawHeatmapRegion(context,graph,ratio){
        const region=this.regionDraft??this.parameters.region
        if(!region) return
        const {xScale,yScale}=graph.plotScales()
        const left=xScale(region.massMin)*ratio
        const right=xScale(region.massMax)*ratio
        const top=yScale(region.timeMax)*ratio
        const bottom=yScale(region.timeMin)*ratio
        context.save()
        context.fillStyle="rgba(255,190,70,0.12)"
        context.strokeStyle="#ffc247"
        context.lineWidth=2*ratio
        context.setLineDash([6*ratio,4*ratio])
        context.fillRect(left,top,right-left,bottom-top)
        context.strokeRect(left,top,right-left,bottom-top)
        context.restore()
    }

    regionPoint(event,graph){
        const rect=graph.container.getBoundingClientRect()
        const x=event.clientX-rect.left-graph.parameters.margins.left
        const y=event.clientY-rect.top-graph.parameters.margins.top
        const zone=graph.graphzone
        if(x<0||y<0||x>zone.width||y>zone.height) return null
        const {xScale,yScale}=graph.plotScales()
        return {mass:xScale.invert(x),time:yScale.invert(y)}
    }

    beginRegionSelection(event,graph){
        if(!this.regionSelecting||event.button!==0) return
        const point=this.regionPoint(event,graph)
        if(!point) return
        event.preventDefault()
        event.stopPropagation()
        this._ignoreNextMapClick=true
        this._regionAnchor=point
        this.regionDraft={timeMin:point.time,timeMax:point.time,massMin:point.mass,massMax:point.mass}
        this.drawHeatmap(graph)
    }

    moveRegionSelection(event,graph){
        if(!this._regionAnchor) return
        const point=this.regionPoint(event,graph)
        if(!point) return
        this.regionDraft={
            timeMin:Math.min(this._regionAnchor.time,point.time),
            timeMax:Math.max(this._regionAnchor.time,point.time),
            massMin:Math.min(this._regionAnchor.mass,point.mass),
            massMax:Math.max(this._regionAnchor.mass,point.mass)
        }
        this.drawHeatmap(graph)
    }

    endRegionSelection(event,graph){
        if(!this._regionAnchor) return
        this.moveRegionSelection(event,graph)
        this._regionAnchor=null
        const region=this.regionDraft
        this.regionDraft=null
        this.regionSelecting=false
        if(region&&region.timeMin<region.timeMax&&region.massMin<region.massMax){
            this.parameters.region=region
            this.updateRegionSelectionMode()
            this.renderSetupPanel()
            this.resolveAndPropagate()
        }else{
            this.updateRegionSelectionMode()
            this.renderSetupPanel()
            this.drawHeatmap(graph)
        }
    }

    updateRegionSelectionMode(){
        if(this.graph?.container){
            this.graph.container.style.cursor=this.regionSelecting?"crosshair":""
        }
    }

    disposeHeatmap(){
        if(this._regionStart) this.graph?.container?.removeEventListener("mousedown",this._regionStart,true)
        if(this._regionClick) this.graph?.container?.removeEventListener("click",this._regionClick,true)
        if(this._regionMove) window.removeEventListener("mousemove",this._regionMove)
        if(this._regionEnd) window.removeEventListener("mouseup",this._regionEnd)
        this.heatmapCanvas?.remove()
        this.heatmapCanvas=null
        this.heatmapContext=null
        this.heatmapHighlightCanvas?.remove()
        this.heatmapHighlightCanvas=null
        this.heatmapHighlightContext=null
        this.heatmapPixelIslands=null
        this.heatmapIslandPixelCache=new Map()
        this.heatmapHighlightIsland=null
        this.hoveredPeakIndex=null
        this._regionStart=null
        this._regionMove=null
        this._regionEnd=null
        this._regionClick=null
    }

    restoreAfterImport(){
        super.restoreAfterImport()
        this.renderSetupPanel()
        this.renderInspector()
    }
}
