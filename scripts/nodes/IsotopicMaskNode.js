import {NodeWithAccordion} from "../core/index.js"
import {Accordion} from "../ui/Accordion.js"
import {Dialog} from "../ui/Dialog.js"
import {FormulaCollection} from "../chemistry.js"
import {CE,stylize} from "../util.js"
import {SortedPoints,proposalsByPoint} from "../attribution.js"
import {sourceIdentity} from "../utils/plotPointSync.js"
import {AttributionForestMethods} from "./AttributionForestMethods.js"
import {AttributionNode} from "./AttributionNode.js"
import {SOCKET} from "../socketTypes.js"

const INSPECTION_METHODS=[
    "createHoverSyncEvent",
    "handleHoverSync",
    "applyHoverSync",
    "inspectionWaveKey",
    "inspectionMarriage",
    "inspectionScoresFor",
    "fillInspectionBody",
    "renderInspection",
    "applyInspectionChoice",
    "applyInspectionChoices",
    "applyEmClusterMarriages",
    "hasEmClusterUndo",
    "revertEmClusterMarriages",
    "resetInspectionChoice",
    "republishInspection"
]

export class IsotopicMaskNode extends NodeWithAccordion {
    static menuTitle="Isotopic mask"
    static socketTypes={
        inputs:[SOCKET.FORMULA_COLLECTION],
        outputs:[SOCKET.FORMULA_COLLECTION]
    }

    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        super(title,[[]],[[]],origin,destinationFlow,position)
        this.parameters={
            ...this.parameters,
            ppm:10
        }
        this.funnelElement=null
        this.funnelLightA=null
        this.funnelHeavyA=null
        this.funnelXAxis="intensity"
        this.funnelYAxis="delta"
        this.funnelEm=false
        this.funnelEmK="auto"
        this.funnelMaskCache=new Map()
        this.clusterEnvelopeCache=new Map()
        this.funnelPlots=[]
        this.recapChartByInput=new Map()
        this.attributions=[]
        this.inputCollections=[]
        this.inputWaves=[]
        this.lastCollections=[]
        this.inspectionChoices=new Map()
        this.inspectionScores=new Map()
        this.emClusterUndo=new Map()
        this.inspectionWaveIndex=0
        this.inspectionOnlyAmbiguous=false
        this.inspectionOpenKey=null
        this.excludedInputs=new Set()
        this.forestInputTitlesOf=null
        this.forestInputTitles=[]
        this.events.broadcast.hoverSync=this.createHoverSyncEvent.bind(this)
        this.events.listen.hoverSync=this.handleHoverSync.bind(this)
    }

    registered(e){
        super.registered(e)
        const {channel,registrationName,label,caster}=e.detail.msg
        if(caster!==this||this.funnelDialog){
            return
        }
        const rightContent=this.origin.main.querySelector(".vertical.right.content")
        this.accordionRight=new Accordion(`${label} — controls`,this.origin,rightContent)
        this.accordionRight.setSizingMode("content")
        channel.register(`${registrationName}:settings`,this.accordionRight,`${label} — controls`)
        this.funnelDialog=new Dialog(`${label} — funnel`,this.origin,this.origin.midCentralContent)
        const dismisser=this.funnelDialog.DOMelt.dismisser
        if(dismisser){
            dismisser.handleClick=undefined
            dismisser.classList.add("disabled")
            dismisser.setAttribute("aria-disabled","true")
        }
        stylize(this.funnelDialog.DOMelt.window,{
            top:"0px",
            left:"0px",
            width:"100%",
            height:"100%"
        })
        channel.register(`${registrationName}:funnel`,this.funnelDialog,`${label} — funnel`)
        this.setupCenter()
        this.setupRightPanel()
        this.renderInputPanel()
        this.renderForestRecap()
        this.renderInspection()
        this.setFunnelVisible(true)
    }

    setStatus(status){
        this.status=status
        dispatchEvent(this.events.broadcast.nodeStatusChanged.call(this,status))
    }

    setFunnelVisible(visible){
        if(!this.funnelDialog){
            return
        }
        this.funnelDialog.DOMelt.window.style.display=visible?"grid":"none"
        if(visible){
            this.funnelDialog.DOMelt.window.focus?.()
        }
    }

    reveal(){
        this.setFunnelVisible(true)
        this.refreshFromLinks()
        super.reveal()
    }

    async startResolve(){
        await this.resolve()
    }

    async resolveAndPropagate(){
        await this.resolve()
        await this.resolveChildren()
    }

    refreshFromLinks(){
        this.destination?.syncInputs(this).then(()=>{
            const hasData=this.inputs.some(input=>input instanceof Map&&input.size>0)
            if(hasData){
                this.startResolve()
                return
            }
            this.lastCollections=[]
            this.inputCollections=[]
            this.inputWaves=[]
            this.attributions=[]
            this.outputs[0]=[]
            this.renderInputPanel()
            this.renderForestRecap()
            this.renderInspection()
            this.setStatus("floating")
        })
    }

    async resolve(){
        this.setStatus("pending")
        const collections=this.collectCollections()
        this.lastCollections=collections
        const chosen=[]
        for(let index=0;index<collections.length;index++){
            const key=this.collectionKey(collections[index],index)
            if(!this.excludedInputs.has(key)) chosen.push(collections[index])
        }
        this.inputCollections=chosen
        this.inputWaves=chosen.map((collection,index)=>this.waveFromCollection(collection,index))
        this.attributions=chosen.map((collection,index)=>this.attributionFromCollection(collection,index))
        this.inspectionScores=new Map()
        this.emClusterUndo=new Map()
        this.funnelMaskCache=new Map()
        this.clusterEnvelopeCache=new Map()
        this.forestInputTitlesOf=null
        this.seedInspectionChoices()
        this.outputs[0]=this.publishable(this.attributions)
        this.renderInputPanel()
        this.renderForestRecap()
        this.renderInspection()
        this.setStatus(collections.length?"resolved":"floating")
    }

    collectCollections(){
        const collections=[]
        const seen=new Set()
        for(const input of this.inputs){
            if(!(input instanceof Map)) continue
            for(const [,values] of input){
                for(const output of values??[]){
                    this.collectFromOutput(output,collections,seen)
                }
            }
        }
        return collections
    }

    collectFromOutput(value,collections,seen,depth=0){
        if(value==null||depth>16) return
        if(typeof value==="object"){
            if(seen.has(value)) return
            seen.add(value)
        }
        if(value instanceof FormulaCollection){
            collections.push(value)
            return
        }
        if(Array.isArray(value)){
            for(const child of value){
                this.collectFromOutput(child,collections,seen,depth+1)
            }
            return
        }
        if(value instanceof Map){
            for(const child of value.values()){
                this.collectFromOutput(child,collections,seen,depth+1)
            }
        }
    }

    collectionKey(collection,index){
        const points=collection?.points??[]
        for(const point of points){
            if(typeof point?.sourceWaveId==="string"&&point.sourceWaveId.length){
                return `id:${point.sourceWaveId}`
            }
        }
        const name=collection?.name
        if(typeof name==="string"&&name.length) return `name:${name}`
        return `index:${index}`
    }

    waveFromCollection(collection,index){
        const points=collection?.points??[]
        let sourceWaveId=null
        let sourceName=null
        for(const point of points){
            if(!sourceWaveId&&typeof point?.sourceWaveId==="string"&&point.sourceWaveId.length){
                sourceWaveId=point.sourceWaveId
            }
            if(!sourceName){
                const candidate=point?.sourceName??point?.sourceWaveTitle
                if(typeof candidate==="string"&&candidate.length) sourceName=candidate
            }
            if(sourceWaveId&&sourceName) break
        }
        const name=sourceName??collection?.name??`input ${index+1}`
        return {
            metadata:{
                ...(sourceWaveId?{sourceWaveId}:{}),
                sourceName:name,
                sourceWave:name,
                title:name,
                collection:collection?.name??name
            }
        }
    }

    attributionFromCollection(collection){
        const points=collection?.points??[]
        let maxIndex=-1
        for(const point of points){
            if(Number.isInteger(point?.index)&&point.index>maxIndex){
                maxIndex=point.index
            }
        }
        const length=Math.max(0,maxIndex+1)
        const xs=new Array(length).fill(0)
        const ys=new Array(length).fill(0)
        for(const point of points){
            const index=point?.index
            if(!Number.isInteger(index)||index<0||index>=length) continue
            const mz=Number(point.mz)
            xs[index]=Number.isFinite(mz)?mz:0
            const intensity=Number(point.intensity??0)
            ys[index]=Number.isFinite(intensity)?intensity:0
        }
        const peakList=new SortedPoints(xs,ys)
        const entries=[]
        const seen=new Set()
        for(const entry of collection?.entries??[]){
            if(!entry?.formula||typeof entry.key!=="string") continue
            for(const link of entry.proposals??[]){
                const index=link?.source?.index
                if(!Number.isInteger(index)) continue
                const identity=`${index}\u0000${entry.key}`
                if(seen.has(identity)) continue
                seen.add(identity)
                const measuredMz=Number(link.mz)
                const errorPpm=Number.isFinite(link.errorPpm)?link.errorPpm:null
                entries.push({
                    formula:entry.formula,
                    key:entry.key,
                    notation:entry.notation??String(entry.formula),
                    mz:entry.mz,
                    mass:entry.mass??entry.formula.mass,
                    charge:entry.charge??entry.formula.charge,
                    molecule:entry.molecule??entry.formula.moleculeKey,
                    logProbability:Number.isFinite(entry.logProbability)?entry.logProbability:null,
                    recipe:null,
                    target:{
                        index,
                        mz:measuredMz,
                        intensity:Number(link.intensity??0),
                        errorPpm
                    },
                    errorPpm,
                    inWindow:true
                })
            }
        }
        return {
            entries,
            peakList,
            pointCount:points.length,
            keptMatches:null,
            truncated:false,
            matched:entries.length,
            survived:entries.length,
            diagnostics:[...(collection?.diagnostics??[])],
            sourcePoints:points
        }
    }

    seedInspectionChoices(){
        for(let index=0;index<this.attributions.length;index++){
            const result=this.attributions[index]
            const wave=this.inputWaves[index]
            if(!result||!wave) continue
            const waveKey=this.inspectionWaveKey(wave,index)
            const proposals=proposalsByPoint(result.entries)
            for(const point of result.sourcePoints??[]){
                if(!Number.isInteger(point?.index)) continue
                if(!Object.prototype.hasOwnProperty.call(point,"marriage")) continue
                const choiceKey=`${waveKey}#${point.index}`
                if(this.inspectionChoices.has(choiceKey)) continue
                const list=proposals.get(point.index)??[]
                const fallback=list.length?list[0].key:null
                if(point.marriage!==fallback){
                    this.inspectionChoices.set(choiceKey,point.marriage??null)
                }
            }
        }
    }

    publishable(published){
        const ppm=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):10
        return published.map((result,index)=>{
            const wave=this.inputWaves[index]??null
            const identity=sourceIdentity(wave)
            const name=identity.name??"isotopic mask"
            const collection=new FormulaCollection({name,table:null,ppm})
            const seen=new Set()
            const items=[]
            for(const entry of result.entries??[]){
                if(!entry?.formula||typeof entry.key!=="string") continue
                if(seen.has(entry.key)) continue
                seen.add(entry.key)
                items.push({
                    formula:entry.formula,
                    sourceText:entry.notation??String(entry.formula)
                })
            }
            collection.addAll(items)
            for(const entry of result.entries??[]){
                const added=collection.find(entry.key)
                if(!added) continue
                added.logProbability=entry.logProbability??null
                added.recipe=entry.recipe??null
                added.sievedInWindow=entry.inWindow
            }
            const peakList=result.peakList
            const proposals=proposalsByPoint(result.entries)
            const waveKey=this.inspectionWaveKey(wave,index)
            const metaByIndex=new Map()
            for(const point of result.sourcePoints??[]){
                if(Number.isInteger(point?.index)) metaByIndex.set(point.index,point)
            }
            const points=[]
            if(peakList?.length){
                for(let pointIndex=0;pointIndex<peakList.length;pointIndex++){
                    const mz=peakList.x[pointIndex]
                    if(!Number.isFinite(mz)||mz===0) continue
                    const pointProposals=proposals.get(pointIndex)??[]
                    const {marriage}=this.inspectionMarriage(waveKey,pointIndex,pointProposals)
                    const meta=metaByIndex.get(pointIndex)??{}
                    points.push({
                        mz,
                        key:marriage??undefined,
                        marriage,
                        index:pointIndex,
                        intensity:peakList.y[pointIndex]??0,
                        proposals:pointProposals,
                        sourceWaveTitle:meta.sourceWaveTitle??identity.name??name,
                        sourceWaveId:meta.sourceWaveId??identity.id??undefined,
                        sourceName:meta.sourceName??identity.name??name
                    })
                }
            }
            collection.setPoints(points)
            collection.diagnostics.push(...(result.diagnostics??[]))
            collection.attributionCount=(result.entries??[]).length
            collection.matched=result.matched
            collection.truncated=!!result.truncated
            return collection
        })
    }

    collectInputWaves(){
        return {waves:this.inputWaves,skipped:[]}
    }

    setupCenter(){
        const content=this.funnelDialog.DOMelt.content
        stylize(content,{
            display:"grid",
            gridTemplateRows:"minmax(0,1fr)",
            padding:"0",
            overflow:"hidden"
        })
        const scroller=CE("div",{className:"im-views"},[])
        stylize(scroller,{
            height:"100%",
            overflowY:"auto",
            overflowX:"hidden",
            display:"flex",
            flexDirection:"column",
            gap:"10px",
            alignContent:"start",
            padding:"10px",
            boxSizing:"border-box"
        })
        content.appendChild(scroller)
        this.forestRecapHost=CE("div",{className:"im-funnels"},[])
        this.inspectionBox=CE("div",{className:"im-inspection"},[])
        stylize(this.inspectionBox,{
            borderTop:"1px solid rgba(255,255,255,0.14)",
            paddingTop:"6px"
        })
        stylize(this.forestRecapHost,{display:"flex",flexDirection:"column",gap:"6px"})
        scroller.append(this.forestRecapHost,this.inspectionBox)
    }

    setupRightPanel(){
        if(!this.accordionRight) return
        const content=this.accordionRight.DOMelt.content
        content.replaceChildren()
        stylize(content,{
            display:"flex",
            flexDirection:"column",
            gap:"6px",
            padding:"6px"
        })
        this.funnelControlsHost=CE("div",{className:"im-controls"},[])
        stylize(this.funnelControlsHost,{
            display:"flex",flexDirection:"column",gap:"6px"
        })
        content.appendChild(this.funnelControlsHost)
        this.renderFunnelControlsPanel()
    }

    renderFunnelControlsPanel(rows){
        if(!this.funnelControlsHost) return
        const list=rows??(this.attributions??[])
            .map((_,index)=>this.forestRecap(index))
            .filter(Boolean)
        this.funnelControlsHost.replaceChildren()
        this.funnelControlsHost.appendChild(this.renderFunnelControls(list))
        /* LA LISTE DES SWAPS EST ICI, dans le widget droit du nœud. Une entrée
           par spectre: l'EM a déjà tourné pendant le dessin du graphe central,
           donc `mask.__emOriginKeys` est posée. Plusieurs spectres ne doivent
           pas mélanger leurs mariages: chacun a son titre et sa liste. */
        const host=CE("div",{className:"im-em-swaps"},[])
        stylize(host,{display:"flex",flexDirection:"column",gap:"8px"})
        for(const row of list){
            const block=CE("div",{},[])
            stylize(block,{display:"flex",flexDirection:"column",gap:"3px"})
            if(list.length>1){
                const heading=CE("div",{},[row.title??`spectrum ${row.inputIndex+1}`])
                stylize(heading,{fontSize:"0.72em",opacity:"0.6",
                    borderTop:"1px solid rgba(255,255,255,0.10)",
                    paddingTop:"4px"})
                block.appendChild(heading)
            }
            const mask=this.funnelMaskFor(row.inputIndex)
            block.appendChild(this.renderFunnelEmSwaps(row,mask))
            host.appendChild(block)
        }
        this.funnelControlsHost.appendChild(host)
    }

    renderInputPanel(){
        const content=this.accordion?.DOMelt?.content
        if(!content) return
        content.replaceChildren()
        stylize(content,{
            display:"flex",
            flexDirection:"column",
            gap:"4px",
            padding:"4px"
        })
        const heading=CE("div",{},["Isotopic mask — inputs"])
        stylize(heading,{fontWeight:"bold",fontSize:"0.9em"})
        const note=CE("div",{},[
            "Every FormulaCollection wired to the input is re-read. Uncheck one to "
            +"leave it out of the mask."
        ])
        stylize(note,{fontSize:"0.72em",opacity:"0.6",lineHeight:"1.35"})
        content.append(heading,note)
        const collections=this.lastCollections??[]
        if(!collections.length){
            const empty=CE("div",{},["Connect a FormulaCollection (Attribution output 0)."])
            stylize(empty,{fontSize:"0.78em",opacity:"0.65",marginTop:"6px"})
            content.appendChild(empty)
            return
        }
        const actions=CE("div",{},[])
        stylize(actions,{display:"flex",gap:"6px",marginTop:"4px"})
        const allButton=CE("button",{type:"button"},["All"])
        const noneButton=CE("button",{type:"button"},["None"])
        for(const button of [allButton,noneButton]){
            stylize(button,{fontSize:"0.8em",padding:"1px 6px",cursor:"pointer"})
        }
        allButton.addEventListener("click",()=>{
            this.excludedInputs.clear()
            this.resolveAndPropagate()
        })
        noneButton.addEventListener("click",()=>{
            for(let index=0;index<this.lastCollections.length;index++){
                this.excludedInputs.add(this.collectionKey(this.lastCollections[index],index))
            }
            this.resolveAndPropagate()
        })
        actions.append(allButton,noneButton)
        content.appendChild(actions)
        const list=CE("div",{},[])
        stylize(list,{display:"flex",flexDirection:"column",gap:"2px",marginTop:"4px"})
        for(let index=0;index<collections.length;index++){
            const collection=collections[index]
            const key=this.collectionKey(collection,index)
            const line=CE("label",{},[])
            stylize(line,{
                display:"grid",
                gridTemplateColumns:"auto minmax(0,1fr)",
                gap:"6px",
                alignItems:"start",
                padding:"3px 4px",
                borderRadius:"3px",
                background:this.excludedInputs.has(key)?"transparent":"rgba(255,255,255,0.04)"
            })
            const checkbox=CE("input",{type:"checkbox"},[])
            checkbox.checked=!this.excludedInputs.has(key)
            checkbox.addEventListener("change",()=>{
                if(checkbox.checked) this.excludedInputs.delete(key)
                else this.excludedInputs.add(key)
                this.resolveAndPropagate()
            })
            const text=CE("div",{},[])
            stylize(text,{display:"flex",flexDirection:"column",gap:"1px",minWidth:"0"})
            const name=CE("div",{},[collection.name??`input ${index+1}`])
            stylize(name,{fontSize:"0.8em",overflow:"hidden"})
            const counts=CE("div",{},[
                `${collection.entries?.length??0} formula(s) · ${collection.points?.length??0} peak(s)`
            ])
            stylize(counts,{fontSize:"0.7em",opacity:"0.6"})
            text.append(name,counts)
            line.append(checkbox,text)
            list.appendChild(line)
        }
        content.appendChild(list)
    }

    serializeState(){
        return {
            ppm:this.parameters?.ppm??10,
            funnelElement:this.funnelElement,
            funnelLightA:this.funnelLightA,
            funnelHeavyA:this.funnelHeavyA,
            funnelXAxis:this.funnelXAxis,
            funnelYAxis:this.funnelYAxis,
            funnelEm:!!this.funnelEm,
            funnelEmK:this.funnelEmK,
            inspectionChoices:[...(this.inspectionChoices??new Map()).entries()],
            excludedInputs:[...(this.excludedInputs??new Set())]
        }
    }

    restoreState(state){
        if(!state||typeof state!=="object") return
        if(Number.isFinite(state.ppm)&&state.ppm>0) this.parameters.ppm=state.ppm
        this.funnelElement=typeof state.funnelElement==="string"?state.funnelElement:null
        this.funnelLightA=Number.isInteger(state.funnelLightA)?state.funnelLightA:null
        this.funnelHeavyA=Number.isInteger(state.funnelHeavyA)?state.funnelHeavyA:null
        this.funnelXAxis=typeof state.funnelXAxis==="string"?state.funnelXAxis:"intensity"
        this.funnelYAxis=typeof state.funnelYAxis==="string"?state.funnelYAxis:"delta"
        this.funnelEm=!!state.funnelEm
        this.funnelEmK=state.funnelEmK??"auto"
        if(Array.isArray(state.inspectionChoices)){
            this.inspectionChoices=new Map(state.inspectionChoices)
        }
        if(Array.isArray(state.excludedInputs)){
            this.excludedInputs=new Set(state.excludedInputs)
        }
    }

    suicide(options={}){
        for(const plot of this.funnelPlots??[]){
            this.origin?.resizeObserver?.unobserve?.(plot.container)
            plot.dispose?.()
        }
        this.funnelPlots=[]
        this.funnelDialog?.suicide()
        this.accordionRight?.suicide()
        super.suicide(options)
    }
}

for(const name of Object.getOwnPropertyNames(AttributionForestMethods.prototype)){
    if(name==="constructor") continue
    Object.defineProperty(
        IsotopicMaskNode.prototype,
        name,
        Object.getOwnPropertyDescriptor(AttributionForestMethods.prototype,name)
    )
}
for(const name of Object.getOwnPropertyNames(AttributionForestMethods)){
    if(["length","name","prototype"].includes(name)) continue
    Object.defineProperty(
        IsotopicMaskNode,
        name,
        Object.getOwnPropertyDescriptor(AttributionForestMethods,name)
    )
}
for(const name of INSPECTION_METHODS){
    const descriptor=Object.getOwnPropertyDescriptor(AttributionNode.prototype,name)
    if(descriptor){
        Object.defineProperty(IsotopicMaskNode.prototype,name,descriptor)
    }
}
