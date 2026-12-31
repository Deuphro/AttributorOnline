import {NodeWithRightAccordionGraph} from "./NodeWithRightAccordionGraph.js"
import {Wave,XYTrace} from "../formats.js"
import {SOCKET} from "../socketTypes.js"
import {CE,stylize} from "../util.js"
import {wavesFromInput} from "../utils/index.js"

//shows the chromatogram rebuilt from peak spectra (X = time, Y = area) and annotates attributed peaks with their formulas
export class ChromatoPresenterNode extends NodeWithRightAccordionGraph{
    static menuTitle="Chromatogram presenter"
    static socketTypes={
        inputs:[SOCKET.WAVE,SOCKET.FORMULA_COLLECTION]
    }

    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        super(title,[[],[]],[],origin,destinationFlow,position)
        this.peaks=[]
        this.formulasBySource=new Map()
        this.selectedPeak=null
        this.axisLabel="Retention time (min)"
        this.resolveRun=0
        const waveAnchor=this.DOMelt.querySelectorAll(".input.anchor")[0]
        if(waveAnchor) waveAnchor.innerHTML="<title>Input 0: peak spectra from the Chromatogram node (multiplexed XY waves carrying metadata.rt/area/sourceWaveId)</title>"
        const collectionAnchor=this.DOMelt.querySelectorAll(".input.anchor")[1]
        if(collectionAnchor) collectionAnchor.innerHTML="<title>Input 1: FormulaCollection from Attribution (read through sourceWaveId)</title>"
    }

    registered(e){
        if(e.detail.msg.caster!==this||this.accordion) return
        super.registered(e)
        this.renderInspector()
        this.startResolve().catch(error=>this.failResolve(error))
    }

    setStatus(status){
        this.status=status
        dispatchEvent(this.events.broadcast.nodeStatusChanged.call(this,status))
    }

    summarizeState(){
        let attributed=0
        let total=0
        for(const peak of this.peaks){
            const list=this.formulasBySource.get(peak.sourceWaveId)??[]
            if(list.length) attributed++
            total+=list.length
        }
        return {
            params:{},
            result:{
                peaks:this.peaks.length,
                attributedPeaks:attributed,
                formulas:total
            }
        }
    }

    serializeState(){
        const graphState=super.serializeState?.()??{}
        return {
            selectedPeak:this.selectedPeak,
            ...graphState
        }
    }

    restoreState(state){
        if(!state) return
        super.restoreState(state)
        if(Number.isInteger(state.selectedPeak)) this.selectedPeak=state.selectedPeak
        this.renderInspector()
    }

    restoreAfterImport(){
        super.restoreAfterImport()
        this.renderInspector()
    }

    /* --- inputs ------------------------------------------------------- */

    collectPeaks(){
        const {waves}=wavesFromInput(this.inputs[0])
        const peaks=[]
        let axisLabel=null
        for(let index=0;index<waves.length;index++){
            const wave=waves[index]
            if(!(wave instanceof Wave)||wave.degree!==2||wave.dims[1]!==2) continue
            const meta=wave.metadata??{}
            const info=meta.chromato&&typeof meta.chromato==="object"?meta.chromato:{}
            const rt=Number.isFinite(info.rt)?info.rt
                :Number.isFinite(meta.rt)?meta.rt
                :Number.isFinite(meta.timeCentroid)?meta.timeCentroid:index
            const area=Number.isFinite(info.area)?info.area
                :Number.isFinite(meta.area)?meta.area:0
            const mz=Number.isFinite(info.mz)?info.mz
                :Number.isFinite(meta.mz)?meta.mz:null
            if(!axisLabel&&typeof meta.axisLabel==="string"&&meta.axisLabel.length){
                axisLabel=meta.axisLabel
            }
            peaks.push({
                index,
                peakId:Number.isInteger(info.id)?info.id:(Number.isInteger(meta.peakId)?meta.peakId:null),
                title:meta.sourceName??meta.title??`Peak ${index+1}`,
                rt,
                area,
                mz,
                sourceWaveId:typeof meta.sourceWaveId==="string"?meta.sourceWaveId:null,
                axisKind:typeof meta.axisKind==="string"?meta.axisKind:null
            })
        }
        const fallbackKind=peaks.find(peak=>peak.axisKind)?.axisKind??"rt"
        const fallbackLabel=fallbackKind==="rt"?"Retention time (min)"
            :fallbackKind==="raster"?"Scan position":"Scan index"
        this.axisLabel=axisLabel??fallbackLabel
        return peaks
    }

    collectFormulasBySource(){
        const bySource=new Map()
        const add=(sourceId,item)=>{
            if(typeof sourceId!=="string"||!sourceId.length) return
            let list=bySource.get(sourceId)
            if(!list){
                list=[]
                bySource.set(sourceId,list)
            }
            if(list.some(existing=>existing.key===item.key)) return
            list.push(item)
        }
        const anchor=this.inputs[1]
        if(!(anchor instanceof Map)) return bySource
        for(const values of anchor.values()){
            for(const linkOutputs of values instanceof Array?values:[values]){
                for(const value of linkOutputs instanceof Array?linkOutputs:[linkOutputs]){
                    const collection=value
                    if(!collection||typeof collection!=="object") continue
                    for(const entry of collection.entries??[]){
                        if(!entry||typeof entry.key!=="string") continue
                        const notation=entry.notation??String(entry.formula??entry.key)
                        for(const target of entry.targets??[]){
                            const source=target?.source??{}
                            const sourceId=source.sourceWaveId??target.sourceWaveId
                            add(sourceId,{
                                key:entry.key,
                                notation,
                                errorPpm:Number.isFinite(target.errorPpm)?target.errorPpm:(Number.isFinite(entry.errorPpm)?entry.errorPpm:null),
                                sourcePoint:Number.isInteger(source.index)?source.index:(Number.isInteger(target.index)?target.index:null)
                            })
                        }
                    }
                    for(const point of collection.points??[]){
                        const sourceId=point?.sourceWaveId
                        if(typeof sourceId!=="string") continue
                        const key=typeof point.marriage==="string"?point.marriage
                            :typeof point.key==="string"?point.key:null
                        if(!key) continue
                        const entry=collection.find?.(key)??null
                        const notation=entry?.notation??key
                        const target=(entry?.targets??[]).find(item=>item?.source===point)??null
                        add(sourceId,{
                            key,
                            notation,
                            errorPpm:target&&Number.isFinite(target.errorPpm)?target.errorPpm:null,
                            sourcePoint:Number.isInteger(point.index)?point.index:null
                        })
                    }
                }
            }
        }
        for(const list of bySource.values()){
            list.sort((a,b)=>a.key.localeCompare(b.key))
        }
        return bySource
    }

    /* --- resolving ----------------------------------------------------- */

    async startResolve(){
        const run=++this.resolveRun
        this.setStatus("pending")
        const peaks=this.collectPeaks()
        const bySource=this.collectFormulasBySource()
        if(run!==this.resolveRun) return
        this.peaks=peaks
        this.formulasBySource=bySource
        if(this.selectedPeak!==null&&(this.selectedPeak<0||this.selectedPeak>=peaks.length)){
            this.selectedPeak=null
        }
        this.setStatus(peaks.length?"resolved":"floating")
        this.renderInspector()
        this.drawChromatogramGraph()
    }

    failResolve(error){
        this.peaks=[]
        this.formulasBySource=new Map()
        this.setStatus("error")
        this.renderInspector()
        this.drawChromatogramGraph(error?.message??String(error))
    }

    /* --- central graph ------------------------------------------------- */

    drawChromatogramGraph(errorMessage=null){
        const graph=this.graph
        if(!graph) return
        const peaks=this.peaks
        if(!peaks.length){
            graph.setTraces([])
            graph.drawGraph()
            return
        }
        const traces=[]
        const allX=new Float64Array(peaks.length)
        const allY=new Float64Array(peaks.length)
        const attributedX=[]
        const attributedY=[]
        for(let i=0;i<peaks.length;i++){
            const peak=peaks[i]
            allX[i]=peak.rt
            allY[i]=peak.area
            if((this.formulasBySource.get(peak.sourceWaveId)??[]).length){
                attributedX.push(peak.rt)
                attributedY.push(peak.area)
            }
        }
        traces.push(new XYTrace({
            id:"chromato:all",
            title:errorMessage?`Chromatogram (${errorMessage})`:"Chromatogram",
            wave:Wave.fromCoordinates(allX,allY,{title:"Chromatogram"},[this.axisLabel,"Peak area"]),
            options:{color:"#3498db",mode:"sticks-to-zero",line:{size:1.5},marker:{shape:"circle",size:0}}
        }))
        if(attributedX.length){
            traces.push(new XYTrace({
                id:"chromato:attributed",
                title:"Attributed peaks",
                wave:Wave.fromCoordinates(Float64Array.from(attributedX),Float64Array.from(attributedY),{title:"Attributed peaks"},[this.axisLabel,"Peak area"]),
                options:{color:"#e74c3c",mode:"points",marker:{shape:"circle",size:7}}
            }))
        }
        if(this.selectedPeak!==null&&peaks[this.selectedPeak]){
            const peak=peaks[this.selectedPeak]
            traces.push(new XYTrace({
                id:"chromato:selected",
                title:`Selected: ${peak.title}`,
                wave:Wave.fromCoordinates(Float64Array.of(peak.rt),Float64Array.of(peak.area),{title:peak.title},[this.axisLabel,"Peak area"]),
                options:{color:"#f39c12",mode:"points",marker:{shape:"circle",size:11}}
            }))
        }
        graph.setTraces(traces)
        graph.syncAxisLabels()
        graph.drawGraph()
    }

    onGraphPinChange(info){
        if(!info||info.traceId!=="chromato:all") return
        const index=info.tracePoint
        if(!Number.isInteger(index)||!this.peaks[index]) return
        this.selectedPeak=index
        this.drawChromatogramGraph()
        this.renderInspector()
    }

    /* --- right panel --------------------------------------------------- */

    format(value){
        if(!Number.isFinite(value)) return "—"
        const abs=Math.abs(value)
        if(abs!==0&&(abs<0.01||abs>=10000)) return value.toExponential(3)
        return value.toPrecision(5)
    }

    renderInspector(){
        const content=this.accordion?.DOMelt?.content
        if(!content) return
        content.replaceChildren()
        stylize(content,{display:"flex",flexDirection:"column",gap:"5px",padding:"4px",minWidth:"0"})
        const heading=CE("div",{},["Chromatogram — attribution"])
        stylize(heading,{fontWeight:"bold",fontSize:"0.9em"})
        content.appendChild(heading)

        if(!this.peaks.length){
            const empty=CE("div",{},["Connect peak spectra from the Chromatogram node on input 0 and the Attribution output on input 1."])
            stylize(empty,{fontSize:"0.75em",opacity:"0.65",lineHeight:"1.35"})
            content.appendChild(empty)
            return
        }

        let attributed=0
        let formulaCount=0
        for(const peak of this.peaks){
            const list=this.formulasBySource.get(peak.sourceWaveId)??[]
            if(list.length) attributed++
            formulaCount+=list.length
        }
        const summary=CE("div",{},[`${this.peaks.length} peak(s) · ${attributed} attributed · ${formulaCount} formula(s)`])
        stylize(summary,{fontSize:"0.72em",opacity:"0.7"})
        content.appendChild(summary)

        if(this.selectedPeak!==null&&this.peaks[this.selectedPeak]){
            const peak=this.peaks[this.selectedPeak]
            const list=this.formulasBySource.get(peak.sourceWaveId)??[]
            const detail=CE("div",{},[])
            stylize(detail,{display:"flex",flexDirection:"column",gap:"2px",fontSize:"0.76em",
                border:"1px solid rgba(255,255,255,0.12)",borderRadius:"4px",padding:"4px 6px"})
            detail.appendChild(CE("div",{},[`${peak.title} · ${this.axisLabel}: ${this.format(peak.rt)}`]))
            detail.appendChild(CE("div",{},[`area ${this.format(peak.area)}${peak.mz!==null?` · m/z ${this.format(peak.mz)}`:""}`]))
            if(!list.length){
                detail.appendChild(CE("div",{},["No attributed formula."]))
            }else{
                for(const formula of list){
                    const errorParts=Number.isFinite(formula.errorPpm)?` (${formula.errorPpm.toFixed(2)} ppm)`:""
                    detail.appendChild(CE("div",{},[`${formula.notation}${errorParts}`]))
                }
            }
            content.appendChild(detail)
        }

        const rows=CE("div",{},[])
        stylize(rows,{display:"flex",flexDirection:"column",gap:"2px",overflowY:"auto",maxHeight:"45vh",minWidth:"0"})
        for(let index=0;index<this.peaks.length;index++){
            const peak=this.peaks[index]
            const list=this.formulasBySource.get(peak.sourceWaveId)??[]
            const notations=list.map(item=>item.notation).join(", ")
            const label=`${peak.title} · ${this.format(peak.rt)} · ${this.format(peak.area)}${notations?` — ${notations}`:""}`
            const button=CE("button",{type:"button"},[label])
            stylize(button,{
                textAlign:"left",fontSize:"0.74em",padding:"2px 5px",cursor:"pointer",
                background:index===this.selectedPeak?"rgba(243,156,18,0.25)":"transparent",
                border:"1px solid rgba(255,255,255,0.10)",borderRadius:"3px",
                whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"
            })
            button.title=label
            button.addEventListener("click",()=>{
                this.selectedPeak=(this.selectedPeak===index)?null:index
                this.drawChromatogramGraph()
                this.renderInspector()
            })
            rows.appendChild(button)
        }
        content.appendChild(rows)
    }
}
