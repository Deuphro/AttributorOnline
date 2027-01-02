import {NodeWithRightAccordionGraph} from "./NodeWithRightAccordionGraph.js"
import {Plot2D} from "../ui/Plot2D.js"
import {Wave,XYTrace} from "../formats.js"
import {SOCKET} from "../socketTypes.js"
import {CE,stylize} from "../util.js"
import {wavesFromInput} from "../utils/index.js"
import {gaussianEllipse} from "../emGmm.js"
import {computePool} from "../workerPool.js"
import {
    extractWaveSeries,
    COMPARISON_METRICS,
    COMPARISON_LINKAGES,
    MAX_PCA_COMPONENTS,
    pcaMethod
} from "../comparison.js"

const COLOR_PALETTE=[
    "#4fc3f7","#ff8a65","#81c784","#ba68c8","#ffd54f","#f06292",
    "#4db6ac","#a1887f","#90a4ae","#7986cb","#dce775","#ffb74d"
]
const VIEWS=[
    ["rebinned","Rebinned profiles"],
    ["barycentric","Barycentric projection"],
    ["pca-entries","PCA - input spectra"],
    ["pca-bins","PCA - X bins"],
    ["gmm","EM / GMM clusters"],
    ["dendrogram","ACH dendrogram"]
]
const VIEW_LABELS=new Map(VIEWS)
const VIEW_DESCRIPTIONS={
    rebinned:"Each line is one input spectrum. Shared X bins are used, and each profile is normalised to sum to 1.",
    barycentric:"Each point is one input spectrum. Its position summarises the distribution across X bins; the circle marks the bin positions.",
    "pca-entries":"Each point is one input spectrum; its features are the normalised shared X bins. Nearby points have similar profiles. Click a point to pin its name and strongest X-bin loadings.",
    "pca-bins":"Each point is one shared X bin; its features are the input spectra. Click a point to pin its X range and strongest profile loadings.",
    gmm:"The same input-spectrum PCA coordinates, coloured by the EM/GMM-assigned cluster. Ellipses show the fitted component spread. Click a point to see its spectrum and cluster responsibility.",
    dendrogram:"Hierarchical clustering of input spectra using the selected distance metric and linkage."
}

const colorAt=index=>COLOR_PALETTE[Math.abs(index)%COLOR_PALETTE.length]
function layoutHeights(result){
    const heights=[]
    for(const node of result?.dendrogram?.nodes??[]){
        if(!node.leaf&&Number.isFinite(node.height)&&node.height>0) heights.push(node.height)
    }
    return heights
}
const pct=value=>Number.isFinite(value)?`${(value*100).toFixed(2)} %`:"n/a"
const fmt=value=>Number.isFinite(value)?Number(value).toPrecision(5):"n/a"
let comparisonNodeSerial=0

export class AgnosticComparisonNode extends NodeWithRightAccordionGraph{
    static menuTitle="Agnostic comparison"
    static socketTypes={
        inputs:[SOCKET.WAVE],
        outputs:[]
    }
    constructor(title,inputs,outputs,origin,destinationFlow,position={x:180,y:10}){
        super(title,inputs,outputs,origin,destinationFlow,position)
        this.parameters.binWidth=null
        this.parameters.metric="cosine"
        this.parameters.linkage="average"
        this.parameters.standardize=false
        this.parameters.pcaX=0
        this.parameters.pcaY=1
        this.parameters.gmmClusters=0
        this.parameters.view="rebinned"
        this.status="floating"
        this.error=null
        this.result=null
        this.skippedInputs=0
        this.skippedInputReasons={nonWaveValue:0,unsupportedShape:0,noFinitePoints:0}
        this.resolveRun=0
        this.resolveTimer=null
        this.inspectorSections={}
        this.controlIdPrefix=`agnostic-comparison-${++comparisonNodeSerial}`
        const inputAnchors=this.DOMelt.querySelectorAll(".input.anchor")
        if(inputAnchors[0]) inputAnchors[0].innerHTML=
            "<title>Multiplexed input: any number of XY Waves (profiled or centroided). "+
            "All inputs share one X range, one rebin grid and one normalisation.</title>"
    }

    createGraph(dialog,label){
        return new Plot2D([],`${label} graph`,this.origin,dialog.DOMelt.content)
    }

    registered(e){
        if(e.detail.msg.caster!==this||this.accordion) return
        super.registered(e)
        this.renderInspector()
        this.scheduleResolve(0)
    }

    collectInputWaves(){
        return wavesFromInput(this.inputs?.[0])
    }

    scheduleResolve(delay=60){
        if(this.resolveTimer!==null){
            clearTimeout(this.resolveTimer)
        }
        const run=++this.resolveRun
        this.status="pending"
        this.error=null
        this.renderInspector()
        this.resolveTimer=setTimeout(()=>{
            this.resolveTimer=null
            this.startResolve(run)
        },delay)
    }

    async startResolve(run=null){
        if(run===null){
            run=++this.resolveRun
        }
        if(run!==this.resolveRun) return
        if(this.resolveTimer!==null){
            clearTimeout(this.resolveTimer)
            this.resolveTimer=null
        }
        this.status="pending"
        this.renderInspector()
        await new Promise(resolve=>setTimeout(resolve,0))
        if(run!==this.resolveRun) return
        const {waves,skipped}=this.collectInputWaves()
        const extracted=extractWaveSeries(waves)
        this.skippedInputs=skipped+extracted.skipped
        this.skippedInputReasons={
            nonWaveValue:skipped,
            ...extracted.skippedReasons
        }
        if(!extracted.series.length){
            this.result=null
            this.error=null
            this.status="floating"
            if(this.graph){
                this.graph.setTraces([])
                this.graph.drawGraph()
            }
            this.renderInspector()
            return
        }
        try{
            const totalPoints=extracted.series.reduce((sum,entry)=>sum+entry.pointCount,0)
            if(totalPoints>0xffffffff) throw new RangeError("comparison inputs exceed the worker index limit")
            const xs=new Float64Array(totalPoints)
            const ys=new Float64Array(totalPoints)
            const offsets=new Uint32Array(extracted.series.length+1)
            let offset=0
            for(let index=0;index<extracted.series.length;index++){
                const entry=extracted.series[index]
                xs.set(entry.x,offset)
                ys.set(entry.y,offset)
                offset+=entry.pointCount
                offsets[index+1]=offset
            }
            const result=await computePool.run("agnosticComparison",{
                xs,ys,offsets,
                labels:extracted.series.map(entry=>entry.label),
                options:{
                    binWidth:this.parameters.binWidth,
                    metric:this.parameters.metric,
                    linkage:this.parameters.linkage,
                    standardize:this.parameters.standardize,
                    gmmClusters:this.parameters.gmmClusters
                }
            },[xs.buffer,ys.buffer,offsets.buffer])
            if(run!==this.resolveRun) return
            result.series=extracted.series
            this.result=result
            this.error=null
            this.status="resolved"
            this.drawView()
            this.renderInspector()
        }catch(error){
            if(run!==this.resolveRun) return
            this.result=null
            this.error=error instanceof Error?error.message:String(error)
            this.status="error"
            if(this.graph){
                this.graph.setTraces([])
                this.graph.drawGraph()
            }
            this.renderInspector()
        }
    }

    restoreAfterImport(){
        this.status="floating"
        if(this.inputs.some(input=>input instanceof Map&&input.size)){
            this.scheduleResolve()
        }else{
            this.drawView()
        }
    }

    refreshFromLinks(){
        this.destination?.syncInputs(this).then(()=>{
            if(this.inputs.some(input=>input instanceof Map&&input.size)){
                this.scheduleResolve()
            }else{
                this.status="floating"
                this.result=null
                this.skippedInputs=0
                this.skippedInputReasons={nonWaveValue:0,unsupportedShape:0,noFinitePoints:0}
                this.renderInspector()
                this.graph?.drawGraph?.()
            }
        })
    }

    /* ---------------- graph views ---------------- */

    makeTrace(id,title,xs,ys,metadata,labels,options={}){
        const wave=Wave.fromCoordinates(Float64Array.from(xs),Float64Array.from(ys),metadata,labels)
        wave.touch()
        const line={size:1,joinStyle:"round",capStyle:"round",miterLimit:4,...(options.line??{})}
        const marker={shape:"circle",size:4,...(options.marker??{})}
        return new XYTrace({
            id,
            title,
            wave,
            options:{color:"#4fc3f7",opacity:1,mode:"points",...options,line,marker}
        })
    }

    applySavedOptions(traces){
        const saved=this.traceOptions
        if(!Array.isArray(saved)||!saved.length) return traces
        for(const trace of traces){
            const match=saved.find(entry=>entry?.id===trace.id)
                ??saved.find(entry=>entry?.title===trace.title)
            if(!match?.options||typeof match.options!=="object") continue
            trace.options=Object.assign({},trace.options,match.options)
            match.options=trace.options
        }
        return traces
    }

    setAxes(xLabel,yLabel){
        if(!this.graph) return
        this.graph.ensureAxes?.()
        const axis=this.graph.parameters.axis
        if(axis?.bottom){ axis.bottom.autoLabel=false; axis.bottom.label=xLabel }
        if(axis?.left){ axis.left.autoLabel=false; axis.left.label=yLabel }
    }

    pcaAxes(pca){
        const k=pca?.nComponents??0
        if(!k) return {x:-1,y:-1}
        const clamp=value=>Math.max(0,Math.min(k-1,Number.isInteger(value)?value:0))
        let x=clamp(this.parameters.pcaX)
        let y=k>1?clamp(this.parameters.pcaY): -1
        if(k>1&&x===y) y=x===0?1:0
        return {x,y}
    }

    changePcaAxis(axis,value,pca){
        const key=axis==="x"?"pcaX":"pcaY"
        const otherKey=axis==="x"?"pcaY":"pcaX"
        const previous=this.pcaAxes(pca)[axis]
        this.parameters[key]=Number(value)
        if(pca.nComponents>1&&this.parameters[key]===this.parameters[otherKey]){
            this.parameters[otherKey]=previous===this.parameters[key]
                ?(this.parameters[key]===0?1:0)
                :previous
        }
        this.origin?.saveSessionSoon?.()
        this.drawView()
        this.renderInspector()
    }

    pcaComponentLabel(pca,component,missingLabel){
        return component<0
            ?missingLabel
            :`PC${component+1} (${pct(pca.explainedRatio?.[component])})`
    }

    drawView(){
        if(!this.graph) return
        const result=this.result
        if(!result||!result.nSeries||!result.nBins){
            this.graph.setTraces([])
            this.setAxes("X","Y")
            this.graph.drawGraph()
            return
        }
        const view=this.parameters.view
        let traces=[]
        if(view==="rebinned"){
            traces=this.rebinnedTraces(result)
            this.setAxes("bin centre (X)","normalised intensity")
        }else if(view==="barycentric"){
            traces=this.barycentricTraces(result)
            this.setAxes("barycentric x (bin poles on unit circle)","barycentric y")
        }else if(view==="pca-entries"){
            traces=this.pcaEntryTraces(result)
        }else if(view==="pca-bins"){
            traces=this.pcaBinTraces(result)
        }else if(view==="gmm"){
            traces=this.gmmTraces(result)
        }else if(view==="dendrogram"){
            traces=this.dendrogramTraces(result)
            this.setAxes("distance","leaf order")
        }
        this.graph.setTraces(this.applySavedOptions(traces))
        this.graph.drawGraph()
    }

    rebinnedTraces(result){
        const traces=[]
        for(let r=0;r<result.nSeries;r++){
            const entry=result.series[r]
            const xs=[]
            const ys=[]
            for(let b=0;b<result.nBins;b++){
                xs.push(result.centers[b])
                ys.push(result.normalized[r*result.nBins+b])
            }
            traces.push(this.makeTrace(
                `rebinned:${r}`,
                entry.label,
                xs,ys,
                {label:entry.label,seriesIndex:r,kind:"rebinned",binWidth:result.binWidth,nBins:result.nBins},
                ["bin centre","normalised intensity"],
                {
                    color:colorAt(r),
                    mode:"lines-between-points",
                    line:{size:1.4},
                    marker:{shape:"circle",size:2},
                    layer:"gl"
                }
            ))
        }
        return traces
    }

    barycentricTraces(result){
        const traces=[]
        const bary=result.barycentric
        if(!bary) return traces
        for(let r=0;r<result.nSeries;r++){
            traces.push(this.makeTrace(
                `barycentric:${r}`,
                result.series[r].label,
                [bary.points[2*r]],[bary.points[2*r+1]],
                {label:result.series[r].label,seriesIndex:r,kind:"barycentric"},
                ["barycentric x","barycentric y"],
                {
                    color:colorAt(r),
                    mode:"points",
                    marker:{shape:"circle",size:7},
                    layer:"gl"
                }
            ))
        }
        if(bary.nCols>=3){
            const px=[]
            const py=[]
            for(let j=0;j<bary.nCols;j++){
                px.push(bary.poles[2*j])
                py.push(bary.poles[2*j+1])
            }
            px.push(bary.poles[0])
            py.push(bary.poles[1])
            traces.push(this.makeTrace(
                "barycentric:poles",
                `bin poles (${bary.nCols})`,
                px,py,
                {kind:"barycentric-poles",nBins:bary.nCols},
                ["barycentric x","barycentric y"],
                {
                    color:"#78909c",
                    mode:"lines-between-points",
                    line:{size:1},
                    marker:{shape:"circle",size:0},
                    layer:"gl"
                }
            ))
        }
        return traces
    }

    pcaEntryTraces(result){
        const pca=result.pcaEntries
        const traces=[]
        if(!pca) return traces
        const k=pca.nComponents
        const {x,y}=this.pcaAxes(pca)
        const xLabel=this.pcaComponentLabel(pca,x,"PC1 (n/a)")
        const yLabel=this.pcaComponentLabel(pca,y,"PC2 (n/a)")
        this.setAxes(xLabel,yLabel)
        for(let r=0;r<result.nSeries;r++){
            const trace=this.makeTrace(
                `pca-entry:${r}`,
                result.series[r].label,
                [pca.scores[r*k+x]??0],[y>=0?pca.scores[r*k+y]??0:0],
                {label:result.series[r].label,seriesIndex:r,kind:"pca-entry"},
                [xLabel,yLabel],
                {
                    color:colorAt(r),
                    mode:"points",
                    marker:{shape:"circle",size:7},
                    layer:"gl"
                }
            )
            trace.pickDetails=()=>{
                const details=[["Input spectrum",result.series[r].label]]
                for(const component of [x,y]){
                    if(component<0) continue
                    const loadings=this.pcaLoadingDetails(
                        pca,component,
                        feature=>`X bin ${fmt(result.centers[feature])}`,
                        3
                    )
                    if(loadings.length){
                        details.push([`Largest PC${component+1} loadings`,loadings.join("; ")])
                    }
                }
                return details
            }
            traces.push(trace)
        }
        return traces
    }

    pcaLoadingDetails(pca,component,labelForFeature,limit=3){
        const k=pca.nComponents
        if(component<0||component>=k) return []
        const ranked=[]
        for(let feature=0;feature<pca.nFeatures;feature++){
            const loading=pca.components[feature*k+component]
            if(Number.isFinite(loading)) ranked.push({feature,loading})
        }
        ranked.sort((a,b)=>Math.abs(b.loading)-Math.abs(a.loading))
        return ranked.slice(0,limit).map(({feature,loading})=>
            `${labelForFeature(feature)} (${loading>=0?"+":""}${fmt(loading)})`
        )
    }

    pcaBinTraces(result){
        const pca=result.pcaBins
        const traces=[]
        if(!pca) return traces
        const k=pca.nComponents
        const {x,y}=this.pcaAxes(pca)
        const xLabel=`bin ${this.pcaComponentLabel(pca,x,"PC1 (n/a)")}`
        const yLabel=y<0?"PC2 (n/a)":`bin ${this.pcaComponentLabel(pca,y,"PC2 (n/a)")}`
        this.setAxes(xLabel,yLabel)
        const xs=[]
        const ys=[]
        for(let b=0;b<result.nBins;b++){
            xs.push(pca.scores[b*k+x]??0)
            ys.push(y>=0?pca.scores[b*k+y]??0:0)
        }
        const trace=this.makeTrace(
            "pca-bins",
            `bins (${result.nBins})`,
            xs,ys,
            {kind:"pca-bins",nBins:result.nBins},
            [xLabel,yLabel],
            {
                color:"#4fc3f7",
                mode:"points",
                marker:{shape:"circle",size:4},
                layer:"gl"
            }
        )
        trace.pickDetails=bin=>{
            if(bin<0||bin>=result.nBins) return null
            const center=result.centers[bin]
            const halfWidth=result.binWidth/2
            const details=[
                ["X bin",`${fmt(Math.max(result.minX,center-halfWidth))} - ${fmt(Math.min(result.maxX,center+halfWidth))}`],
                ["Bin centre",fmt(center)]
            ]
            for(const component of [x,y]){
                if(component<0) continue
                const loadings=this.pcaLoadingDetails(
                    pca,component,
                    feature=>result.series[feature]?.label??`input ${feature+1}`,
                    3
                )
                if(loadings.length){
                    details.push([`Largest PC${component+1} loadings`,loadings.join("; ")])
                }
            }
            return details
        }
        traces.push(trace)
        return traces
    }

    gmmTraces(result){
        const pca=result.pcaEntries
        const gmm=result.gmm
        const traces=[]
        if(!pca||!gmm) return traces
        const k=pca.nComponents
        const xLabel=`PC1 (${pct(pca.explainedRatio?.[0])})`
        const yLabel=k>1?`PC2 (${pct(pca.explainedRatio?.[1])})`:"PC2 (n/a)"
        this.setAxes(xLabel,yLabel)
        const groups=new Map()
        for(let r=0;r<result.nSeries;r++){
            const label=gmm.labels?.[r]??0
            if(!groups.has(label)) groups.set(label,{xs:[],ys:[],seriesIndices:[]})
            const group=groups.get(label)
            group.xs.push(pca.scores[r*k]??0)
            group.ys.push(k>1?pca.scores[r*k+1]??0:0)
            group.seriesIndices.push(r)
        }
        for(const [cluster,group] of [...groups.entries()].sort((a,b)=>a[0]-b[0])){
            const trace=this.makeTrace(
                `gmm:cluster:${cluster}`,
                `cluster ${cluster+1} (${group.xs.length})`,
                group.xs,group.ys,
                {kind:"gmm-points",cluster,labels:group.seriesIndices.map(index=>result.series[index].label)},
                [xLabel,yLabel],
                {
                    color:colorAt(cluster),
                    mode:"points",
                    marker:{shape:"circle",size:7},
                    layer:"gl"
                }
            )
            trace.pickDetails=point=>{
                const seriesIndex=group.seriesIndices[point]
                if(seriesIndex===undefined) return null
                const responsibility=gmm.responsibilities?.[seriesIndex*gmm.k+cluster]
                return [
                    ["Input spectrum",result.series[seriesIndex].label],
                    ["Assigned cluster",String(cluster+1)],
                    ...(Number.isFinite(responsibility)?[["Cluster responsibility",pct(responsibility)]]:[])
                ]
            }
            traces.push(trace)
        }
        for(let c=0;c<gmm.k;c++){
            const ellipse=gaussianEllipse(gmm.means[c],gmm.covariances[c],{radius:2,samples:64})
            if(!ellipse?.length) continue
            const xs=ellipse.map(point=>point[0]??point.x)
            const ys=ellipse.map(point=>point[1]??point.y)
            if(xs.length){ xs.push(xs[0]); ys.push(ys[0]) }
            traces.push(this.makeTrace(
                `gmm:ellipse:${c}`,
                `GMM component ${c+1}`,
                xs,ys,
                {kind:"gmm-ellipse",cluster:c},
                [xLabel,yLabel],
                {
                    color:colorAt(c),
                    mode:"lines-between-points",
                    line:{size:1.5},
                    marker:{shape:"circle",size:0},
                    layer:"gl"
                }
            ))
        }
        return traces
    }

    dendrogramTraces(result){
        const layout=result.dendrogram
        const traces=[]
        if(!layout) return traces
        if(layout.links.length){
            const xs=[]
            const ys=[]
            for(const link of layout.links){
                // Orthogonal dendrogram segments: horizontal from the child to
                // the parent distance, then vertical at the parent distance.
                xs.push(link.x2,link.x1, link.x1,link.x1)
                ys.push(link.y2,link.y2, link.y2,link.y1)
            }
            traces.push(this.makeTrace(
                "dendro:links",
                "links",
                xs,ys,
                {kind:"dendrogram-links"},
                ["merge distance (rank-spaced)","leaf order"],
                {
                    color:"#8ab4f8",
                    mode:"segments",
                    line:{size:1.2},
                    marker:{shape:"circle",size:0}
                }
            ))
        }
        if(layout.leaves.length){
            traces.push(this.makeTrace(
                "dendro:leaves",
                "leaves",
                layout.leaves.map(()=>0),
                layout.leaves.map(leaf=>leaf.y),
                {kind:"dendrogram-leaves"},
                ["merge distance (rank-spaced)","leaf order"],
                {
                    color:"#c9e02b",
                    mode:"points",
                    marker:{shape:"circle",size:4},
                    layer:"gl"
                }
            ))
        }
        return traces
    }

    /* ---------------- inspector ---------------- */

    section(root,title,open=true){
        const details=document.createElement("details")
        details.open=this.inspectorSections[title]??open
        details.style.minWidth="0"
        const summary=document.createElement("summary")
        summary.textContent=title
        summary.style.cursor="pointer"
        details.append(summary)
        root.append(details)
        return details
    }

    controlRow(label,control,extra,help){
        const controlId=`${this.controlIdPrefix}-${label.toLowerCase().replace(/[^a-z0-9]+/g,"-")}`
        control.id=controlId
        const row=CE("div",{
            style:{
                display:"grid",
                gridTemplateColumns:extra?"auto minmax(0,1fr) auto":"auto minmax(0,1fr)",
                alignItems:"center",
                gap:"4px 7px",
                margin:"4px 0",
                fontSize:"0.86em"
            }
        },[])
        row.append(
            CE("label",{htmlFor:controlId,style:{opacity:0.85,color:"var(--text-muted, inherit)"}},[label]),
            control
        )
        if(extra) row.append(extra)
        if(help){
            const description=CE("div",{
                id:`${controlId}-help`,
                style:{
                    gridColumn:"1 / -1",
                    fontSize:"0.8em",
                    opacity:0.72,
                    margin:"-3px 0 2px",
                    color:"var(--text-muted, inherit)"
                }
            },[help])
            control.setAttribute("aria-describedby",description.id)
            row.append(description)
        }
        return row
    }

    buildPcaLoadingsTable(result,pca,view){
        const {x,y}=this.pcaAxes(pca)
        const k=pca.nComponents
        const features=Array.from({length:pca.nFeatures},(_,feature)=>({
            feature,
            x:pca.components[feature*k+x]??0,
            y:y>=0?pca.components[feature*k+y]??0:0
        }))
        features.sort((a,b)=>Math.max(Math.abs(b.x),Math.abs(b.y))
            -Math.max(Math.abs(a.x),Math.abs(a.y)))
        const rows=features.slice(0,10)
        const maxAbs=Math.max(0,...rows.flatMap(row=>[Math.abs(row.x),Math.abs(row.y)]))
        const featureLabel=view==="pca-bins"
            ?feature=>result.series[feature]?.label??`input ${feature+1}`
            :feature=>`X ~ ${fmt(result.centers[feature])}`
        const table=CE("table",{style:{borderCollapse:"collapse",fontSize:"0.8em",width:"100%"}},[])
        const head=CE("tr",{},[])
        for(const label of ["Feature",this.pcaComponentLabel(pca,x,"PC1"),...(y>=0?[this.pcaComponentLabel(pca,y,"PC2")]:[])]){
            head.append(CE("th",{style:{textAlign:"left",padding:"2px 4px",borderBottom:"1px solid var(--border, #555)"}},[label]))
        }
        table.append(head)
        const loadingCell=(value,component)=>{
            const cell=CE("td",{
                title:`${this.pcaComponentLabel(pca,component,"PC")} loading ${fmt(value)}`,
                style:{padding:"2px 4px",whiteSpace:"nowrap"}
            },[])
            const content=CE("div",{style:{display:"flex",alignItems:"center",gap:"4px"}},[])
            const text=CE("span",{style:{fontFamily:"monospace",minWidth:"48px"}},[fmt(value)])
            const track=CE("div",{
                style:{position:"relative",width:"64px",height:"8px",background:"var(--border, #555)",borderRadius:"2px",overflow:"hidden"}
            },[])
            track.setAttribute("aria-hidden","true")
            const width=maxAbs>0?Math.abs(value)/maxAbs*100:0
            track.append(CE("div",{
                style:{
                    position:"absolute",
                    top:"0",
                    bottom:"0",
                    width:`${width/2}%`,
                    left:value<0?`${50-width/2}%`:"50%",
                    background:value<0?"#ff8a65":"#4fc3f7"
                }
            },[]))
            content.append(text,track)
            cell.append(content)
            return cell
        }
        for(const rowData of rows){
            const row=CE("tr",{},[])
            row.append(CE("td",{style:{padding:"2px 4px",maxWidth:"130px",overflow:"hidden",textOverflow:"ellipsis"}},[
                featureLabel(rowData.feature)
            ]))
            row.append(loadingCell(rowData.x,x))
            if(y>=0) row.append(loadingCell(rowData.y,y))
            table.append(row)
        }
        return table
    }

    statusSummary(result){
        const emptyRows=result
            ?Array.from(result.rowSums??[]).filter(sum=>!(sum>0)).length
            :0
        if(!result){
            if(this.status==="pending") return "Computing comparison…"
            if(this.status==="error") return `Comparison failed: ${this.error}`
            if(this.skippedInputs) return `No usable XY wave input (${this.skippedInputs} skipped)`
            return "Waiting for XY wave input"
        }
        const parts=[
            `${result.nSeries} spectrum${result.nSeries===1?"":"s"}`,
            `${result.nBins} bin${result.nBins===1?"":"s"}`
        ]
        if(this.skippedInputs) parts.push(`${this.skippedInputs} skipped`)
        if(emptyRows) parts.push(`${emptyRows} empty row${emptyRows===1?"":"s"}`)
        const pcaSolver=pcaMethod(result.pcaEntries)
        if(pcaSolver?.solver==="lanczos") parts.push("PCA Lanczos (dim "+pcaSolver.dimension+")")
        if(this.status==="pending") parts.unshift("Computing…")
        return parts.join(" · ")
    }

    renderStatusBanner(root,result){
        const muted="var(--text-muted, rgba(255,255,255,0.68))"
        const tone=this.status==="error"
            ?{color:"var(--error, #ff8a65)",border:"rgba(255,138,101,0.45)"}
            :this.status==="pending"
                ?{color:"var(--warn, #ffd54f)",border:"rgba(255,213,79,0.4)"}
                :result
                    ?{color:"#81c784",border:"rgba(129,199,132,0.4)"}
                    :{color:muted,border:"var(--border, #555)"}
        const banner=CE("div",{
            role:"status",
            style:{
                display:"flex",
                alignItems:"center",
                gap:"7px",
                padding:"5px 8px",
                margin:"0 0 6px",
                borderRadius:"4px",
                border:`1px solid ${tone.border}`,
                background:"var(--surface, rgba(255,255,255,0.04))",
                fontSize:"0.86em"
            }
        },[])
        banner.append(
            CE("span",{
                "aria-hidden":"true",
                style:{width:"8px",height:"8px",borderRadius:"50%",background:tone.color,flex:"0 0 auto"}
            },[]),
            CE("span",{style:{minWidth:"0",overflowWrap:"anywhere"}},[this.statusSummary(result)])
        )
        root.append(banner)
    }

    renderInputDiagnostics(container,result){
        const emptyRows=result
            ?Array.from(result.rowSums??[]).map((sum,index)=>({sum,index})).filter(entry=>!(entry.sum>0))
            :[]
        const skippedDetails=[
            ["non-Wave linked values",this.skippedInputReasons.nonWaveValue],
            ["unsupported XY shapes",this.skippedInputReasons.unsupportedShape],
            ["waves without finite X/Y pairs",this.skippedInputReasons.noFinitePoints]
        ].filter(([,count])=>count>0)
        if(!skippedDetails.length&&!emptyRows.length) return
        const block=CE("div",{
            style:{
                display:"grid",
                gap:"3px",
                margin:"4px 0 6px",
                padding:"5px 7px",
                borderRadius:"4px",
                borderLeft:"3px solid #ffb74d",
                background:"rgba(255,183,77,0.08)",
                fontSize:"0.82em"
            }
        },[])
        for(const [label,count] of skippedDetails){
            block.append(CE("div",{},[`${count} ignored: ${label}.`]))
        }
        if(emptyRows.length){
            const names=emptyRows.slice(0,6).map(({index})=>result.series[index]?.label??`input ${index+1}`)
            const more=emptyRows.length>names.length?` and ${emptyRows.length-names.length} more`:""
            block.append(CE("div",{},[
                `${emptyRows.length} profile(s) have no positive rebinned total. They are retained as zero rows in PCA and clustering: ${names.join(", ")}${more}.`
            ]))
        }
        container.append(block)
    }

    renderRangeInfo(container,result){
        if(result?.range?.minX===null||result?.range?.minX===undefined) return
        const grid=CE("div",{
            style:{
                display:"grid",
                gridTemplateColumns:"max-content minmax(0,1fr)",
                gap:"1px 9px",
                margin:"5px 0 4px",
                padding:"5px 7px",
                borderRadius:"4px",
                border:"1px solid var(--border, #555)",
                background:"var(--surface, rgba(255,255,255,0.03))",
                fontSize:"0.8em"
            }
        },[])
        const add=(label,value)=>{
            grid.append(
                CE("span",{style:{opacity:0.72}},[label]),
                CE("span",{style:{fontFamily:"monospace",minWidth:"0",overflowWrap:"anywhere"}},[value])
            )
        }
        add("X range",`${fmt(result.range.minX)} … ${fmt(result.range.maxX)}`)
        add("Min gap",fmt(result.range.minGap))
        add("Auto bin width",fmt(result.range.autoBinWidth))
        add("Used bin width",fmt(result.binWidth))
        container.append(grid)
    }

    renderViewTabs(container){
        let selected=VIEW_LABELS.has(this.parameters.view)?this.parameters.view:"rebinned"
        const tabBar=CE("div",{
            role:"tablist",
            "aria-label":"Comparison view",
            style:{display:"flex",flexWrap:"wrap",gap:"3px",margin:"4px 0 3px"}
        },[])
        for(const [id,label] of VIEWS){
            const active=id===selected
            const button=CE("button",{
                type:"button",
                role:"tab",
                title:VIEW_DESCRIPTIONS[id]??label,
                style:{
                    padding:"3px 8px",
                    fontSize:"0.8em",
                    cursor:"pointer",
                    borderRadius:"4px",
                    border:`1px solid ${active?"var(--accent, #4fc3f7)":"var(--border, #555)"}`,
                    background:active?"rgba(79,195,247,0.18)":"transparent",
                    color:"inherit",
                    fontWeight:active?"600":"400"
                }
            },[label])
            button.setAttribute("aria-selected",String(active))
            button.addEventListener("click",()=>{
                if(this.parameters.view===id) return
                this.parameters.view=id
                this.origin?.saveSessionSoon?.()
                this.drawView()
                this.renderInspector()
            })
            tabBar.append(button)
        }
        container.append(tabBar)
        const description=CE("div",{
            style:{fontSize:"0.8em",opacity:0.78,margin:"3px 0 5px"}
        },[VIEW_DESCRIPTIONS[selected]??""])
        container.append(description)
        return selected
    }

    renderLegend(container,result,view){
        if(!result?.nSeries) return
        let entries=[]
        if(view==="gmm"&&result.gmm){
            const counts=new Map()
            for(const label of result.gmm.labels??[]){
                counts.set(label,(counts.get(label)??0)+1)
            }
            entries=[...counts.entries()]
                .sort((a,b)=>a[0]-b[0])
                .map(([cluster,count])=>({
                    color:colorAt(cluster),
                    label:`cluster ${cluster+1} (${count})`
                }))
        }else if(view==="rebinned"||view==="barycentric"||view==="pca-entries"){
            entries=result.series.map((entry,index)=>({
                color:colorAt(index),
                label:entry.label
            }))
        }else if(view==="dendrogram"){
            entries=[
                {color:"#8ab4f8",label:"links"},
                {color:"#c9e02b",label:"leaves"}
            ]
        }
        if(!entries.length) return
        const wrap=CE("div",{
            style:{
                display:"flex",
                flexWrap:"wrap",
                gap:"3px 5px",
                margin:"5px 0 2px",
                maxHeight:"96px",
                overflowY:"auto"
            }
        },[])
        for(const entry of entries){
            const chip=CE("span",{
                title:entry.label,
                style:{
                    display:"inline-flex",
                    alignItems:"center",
                    gap:"4px",
                    maxWidth:"100%",
                    padding:"1px 6px",
                    borderRadius:"999px",
                    border:"1px solid var(--border, #555)",
                    background:"var(--surface, rgba(255,255,255,0.03))",
                    fontSize:"0.78em"
                }
            },[])
            chip.append(
                CE("span",{
                    "aria-hidden":"true",
                    style:{width:"8px",height:"8px",borderRadius:"50%",background:entry.color,flex:"0 0 auto"}
                },[]),
                CE("span",{
                    style:{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",maxWidth:"160px"}
                },[entry.label])
            )
            wrap.append(chip)
        }
        container.append(wrap)
    }

    renderReadout(container,result){
        if(!result||!result.nSeries){
            container.append(CE("div",{style:{opacity:0.75}},[
                this.status==="pending"?"computing…":"nothing to compare"
            ]))
            return
        }
        const entries=result.pcaEntries
        const bins=result.pcaBins
        const gmm=result.gmm
        const explainedSummary=pca=>{
            if(!pca?.explainedRatio?.length) return "n/a"
            const ratios=Array.from(pca.explainedRatio)
            const cumulative=ratios.reduce((sum,value)=>sum+value,0)
            return `${ratios.map(pct).join(" / ")} (shown: ${pct(cumulative)})`
        }
        const rows=[
            ["Inputs",String(result.nSeries)],
            ["Shared X bins",String(result.nBins)],
            ["Barycentric poles",`${result.nBins} (unit circle)`],
            ["PCA — input spectra",explainedSummary(entries)],
            ["PCA — X bins",explainedSummary(bins)],
            ["EM / GMM",gmm
                ?`${gmm.k} component(s), ${gmm.iterations} iter, BIC ${fmt(gmm.bic)}, logL ${fmt(gmm.logLikelihood)}`
                :"not enough samples"]
        ]
        const solverLabel=pca=>{
            const method=pcaMethod(pca)
            if(!method) return "n/a"
            return (method.solver==="lanczos"?"Lanczos (implicit)":"Jacobi (exact)")
                +" - dim "+method.dimension+" "+(method.solver==="lanczos"?">":"<=")+" "+method.threshold
        }
        rows.push(["PCA solver - input spectra",solverLabel(entries)])
        rows.push(["PCA solver - X bins",solverLabel(bins)])
        const grid=CE("div",{
            style:{
                display:"grid",
                gridTemplateColumns:"max-content minmax(0,1fr)",
                gap:"2px 9px",
                padding:"5px 7px",
                borderRadius:"4px",
                border:"1px solid var(--border, #555)",
                background:"var(--surface, rgba(255,255,255,0.03))",
                fontSize:"0.82em"
            }
        },[])
        for(const [label,value] of rows){
            grid.append(
                CE("span",{style:{opacity:0.72}},[label]),
                CE("span",{style:{fontFamily:"monospace",minWidth:"0",overflowWrap:"anywhere"}},[value])
            )
        }
        container.append(grid)
    }

    renderInspector(){
        const root=this.accordion?.DOMelt?.content
        if(!root) return
        root.querySelectorAll(":scope > details").forEach(details=>{
            const title=details.querySelector(":scope > summary")?.textContent
            if(title) this.inspectorSections[title]=details.open
        })
        stylize(root,{
            display:"block",
            minWidth:"0",
            overflow:"auto",
            padding:"6px 7px",
            fontSize:"0.9em",
            lineHeight:"1.35"
        })
        root.replaceChildren()
        const result=this.result
        this.renderStatusBanner(root,result)

        const settings=this.section(root,"Inputs & rebinning",true)
        this.renderInputDiagnostics(settings,result)
        this.renderRangeInfo(settings,result)
        const binInput=CE("input",{
            type:"number",
            min:0,
            step:"any",
            value:this.parameters.binWidth??"",
            placeholder:"auto = 2 × min gap",
            title:"Rebin width. Empty or 0 = 2 × smallest positive gap between two distinct X values in all inputs.",
            style:{width:"130px",padding:"2px 4px",fontSize:"0.9em"}
        },[])
        const autoButton=CE("button",{
            type:"button",
            title:"Reset bin width to 2 × the smallest X gap",
            style:{padding:"2px 7px",cursor:"pointer",fontSize:"0.85em"}
        },["Auto"])
        autoButton.addEventListener("click",()=>{
            this.parameters.binWidth=null
            this.origin?.saveSessionSoon?.()
            this.scheduleResolve()
        })
        const binRow=this.controlRow(
            "Bin width",
            binInput,
            autoButton,
            "All inputs share this X grid. Empty or 0 uses twice the smallest positive gap between distinct X values; each rebinned profile is normalised to sum to 1."
        )
        binInput.addEventListener("change",()=>{
            const value=parseFloat(binInput.value)
            this.parameters.binWidth=Number.isFinite(value)&&value>0?value:null
            this.origin?.saveSessionSoon?.()
            this.scheduleResolve()
        })
        settings.append(binRow)

        const viewSection=this.section(root,"View",true)
        const view=this.renderViewTabs(viewSection)
        if(result&&(view==="pca-entries"||view==="pca-bins")){
            const pca=view==="pca-entries"?result.pcaEntries:result.pcaBins
            if(pca?.nComponents){
                const axes=this.pcaAxes(pca)
                const axisGrid=CE("div",{
                    style:{
                        display:"grid",
                        gridTemplateColumns:"auto minmax(0,1fr) auto minmax(0,1fr)",
                        alignItems:"center",
                        gap:"4px 7px",
                        margin:"4px 0 2px",
                        fontSize:"0.86em"
                    }
                },[])
                for(const axis of ["x","y"]){
                    const id=`${this.controlIdPrefix}-pca-${axis}`
                    const label=CE("label",{htmlFor:id,style:{opacity:0.85}},[`${axis.toUpperCase()} component`])
                    const select=CE("select",{
                        id,
                        disabled:axis==="y"&&pca.nComponents<2,
                        title:"Choose which principal component to display. The percentage is the variance explained by that component.",
                        style:{padding:"2px 4px",fontSize:"0.9em",minWidth:"0"}
                    },[])
                    for(let component=0;component<pca.nComponents;component++){
                        select.appendChild(new Option(
                            `PC${component+1} (${pct(pca.explainedRatio?.[component])})`,
                            String(component)
                        ))
                    }
                    select.value=String(axes[axis]>=0?axes[axis]:0)
                    select.addEventListener("change",()=>{
                        this.changePcaAxis(axis,select.value,pca)
                    })
                    axisGrid.append(label,select)
                }
                viewSection.append(axisGrid)
                const solvers=pcaMethod(pca)
                if(solvers){
                    viewSection.append(CE("div",{
                        title:solvers.solver==="lanczos"
                            ?"Lanczos solver: implicit covariance/Gram operator for the leading components; effective dimension "+solvers.dimension+" > "+solvers.threshold+", so the dense matrix is never formed."
                            :"Jacobi solver: exact dense eigendecomposition of the covariance/Gram matrix; effective dimension "+solvers.dimension+" <= "+solvers.threshold+".",
                        style:{fontSize:"0.8em",opacity:0.82,margin:"2px 0 4px",fontFamily:"monospace",overflowWrap:"anywhere"}
                    },["PCA solver: "+(solvers.solver==="lanczos"
                        ?"Lanczos (implicit covariance/Gram)"
                        :"Jacobi (exact dense)")+" - dim "+solvers.dimension+" (threshold "+solvers.threshold+")"]))
                }
            }
        }
        this.renderLegend(viewSection,result,view)

        const analysis=this.section(root,"Analysis settings",true)
        const metricSelect=CE("select",{title:"Distance used for the similarity matrix and ACH",
            style:{padding:"2px 4px",fontSize:"0.9em",minWidth:"0"}},[])
        for(const [id,meta] of Object.entries(COMPARISON_METRICS)){
            metricSelect.appendChild(new Option(meta.label,id))
        }
        metricSelect.value=this.parameters.metric
        metricSelect.addEventListener("change",()=>{
            this.parameters.metric=COMPARISON_METRICS[metricSelect.value]?metricSelect.value:"cosine"
            this.origin?.saveSessionSoon?.()
            this.scheduleResolve()
        })
        analysis.append(this.controlRow(
            "Distance metric",
            metricSelect,
            null,
            `${COMPARISON_METRICS[this.parameters.metric]?.description??""}. Used for the similarity matrix and hierarchical clustering; it does not change the PCA.`
        ))

        const linkageSelect=CE("select",{title:"Linkage for the agglomerative clustering (ACH)",
            style:{padding:"2px 4px",fontSize:"0.9em",minWidth:"0"}},[])
        for(const [id,meta] of Object.entries(COMPARISON_LINKAGES)){
            linkageSelect.appendChild(new Option(meta.label,id))
        }
        linkageSelect.value=this.parameters.linkage
        linkageSelect.addEventListener("change",()=>{
            this.parameters.linkage=COMPARISON_LINKAGES[linkageSelect.value]?linkageSelect.value:"average"
            this.origin?.saveSessionSoon?.()
            this.scheduleResolve()
        })
        analysis.append(this.controlRow(
            "Hierarchical linkage",
            linkageSelect,
            null,
            `${COMPARISON_LINKAGES[this.parameters.linkage]?.description??""} This changes how clusters are joined in the dendrogram.`
        ))

        const stdCheck=CE("input",{
            type:"checkbox",
            checked:Boolean(this.parameters.standardize),
            title:"Standardise each feature to unit variance before PCA; unchecked = centre only."
        },[])
        stdCheck.addEventListener("change",()=>{
            this.parameters.standardize=stdCheck.checked
            this.origin?.saveSessionSoon?.()
            this.scheduleResolve()
        })
        analysis.append(this.controlRow(
            "Standardise PCA features",
            stdCheck,
            null,
            "On: scale each feature to unit variance before PCA. Off: centre features only. This affects the PCA and GMM views, not the distance matrix."
        ))

        const gmmInput=CE("input",{
            type:"number",
            min:0,
            max:20,
            step:1,
            value:this.parameters.gmmClusters,
            title:"Number of EM/GMM components. 0 = automatic choice by BIC.",
            style:{width:"65px",padding:"2px 4px",fontSize:"0.9em"}
        },[])
        gmmInput.addEventListener("change",()=>{
            const value=parseInt(gmmInput.value,10)
            this.parameters.gmmClusters=Number.isFinite(value)&&value>=0?value:0
            this.origin?.saveSessionSoon?.()
            this.scheduleResolve()
        })
        analysis.append(this.controlRow(
            "GMM components",
            gmmInput,
            null,
            "Use 0 to select automatically by BIC; otherwise request a fixed count. The fit is limited by the number of input spectra."
        ))

        const refreshButton=CE("button",{
            type:"button",
            title:"Recompute from the current inputs",
            style:{padding:"3px 9px",cursor:"pointer",fontSize:"0.85em",marginTop:"4px"}
        },["Refresh"])
        refreshButton.addEventListener("click",()=>this.scheduleResolve())
        analysis.append(refreshButton)

        const summary=this.section(root,"Comparison readout",true)
        this.renderReadout(summary,result)

        if(result&&(view==="pca-entries"||view==="pca-bins")){
            const pca=view==="pca-entries"?result.pcaEntries:result.pcaBins
            if(pca?.nComponents){
                const loadings=this.section(root,"PCA loading contributions",true)
                loadings.append(CE("div",{
                    style:{fontSize:"0.82em",opacity:0.75,margin:"3px 0"}
                },["Features ranked by the largest absolute loading on either displayed component. Blue = positive; orange = negative."]))
                loadings.append(this.buildPcaLoadingsTable(result,pca,view))
            }
        }

        const similarity=this.section(root,"Similarity & ACH",true)
        if(result&&result.nSeries){
            similarity.append(this.buildSimilarityMatrix(result))
            const dendro=this.buildDendrogramSvg(result)
            if(dendro){
                const wrap=CE("div",{
                    style:{
                        marginTop:"6px",
                        overflowX:"auto",
                        overflowY:"auto",
                        maxHeight:"480px",
                        border:"1px solid var(--border, #555)",
                        borderRadius:"3px",
                        background:"var(--surface, rgba(255,255,255,0.03))"
                    }
                },[])
                wrap.append(dendro)
                similarity.append(wrap)
                const distinct=new Set(layoutHeights(result)).size
                similarity.append(CE("div",{
                    style:{fontSize:"0.78em",opacity:0.75,margin:"3px 1px 0"}
                },["Rectangular dendrogram, " + result.dendrogram.leaves.length +
                    " leaves. Branch spacing is rank-equalised across " +
                    (distinct||1) + " distinct merge height(s) so skewed distances stay readable; hover labels for full names."]))
            }
        }else{
            similarity.append(CE("div",{style:{opacity:0.75}} ,["no similarity matrix yet"]))
        }

        const clusters=this.section(root,"EM / GMM components",false)
        if(result?.gmm){
            const gmm=result.gmm
            const table=CE("table",{style:{borderCollapse:"collapse",fontSize:"0.82em",width:"100%"}},[])
            const head=CE("tr",{},[])
            for(const text of ["#","n","weight","mean PC1","mean PC2"]){
                head.append(CE("th",{style:{textAlign:"left",padding:"2px 4px",borderBottom:"1px solid var(--border, #555)"}},[text]))
            }
            table.append(head)
            for(let c=0;c<gmm.k;c++){
                const row=CE("tr",{},[])
                const values=[
                    String(c+1),
                    String(gmm.counts?.[c]??0),
                    fmt(gmm.weights?.[c]),
                    fmt(gmm.means?.[c]?.[0]),
                    fmt(gmm.means?.[c]?.[1])
                ]
                for(const value of values){
                    row.append(CE("td",{style:{padding:"1px 4px",fontFamily:"monospace"}},[value]))
                }
                table.append(row)
            }
            clusters.append(table)
        }else{
            clusters.append(CE("div",{style:{opacity:0.75}} ,["no EM/GMM fit"]))
        }
    }

    buildSimilarityMatrix(result){
        const n=Math.min(result.nSeries,20)
        const wrap=CE("div",{style:{overflow:"auto",maxHeight:"210px",border:"1px solid var(--border, #555)",borderRadius:"3px"}},[])
        const table=CE("table",{style:{borderCollapse:"collapse",fontSize:"0.78em"}},[])
        const header=CE("tr",{},[])
        header.append(CE("th",{style:{padding:"2px 4px",position:"sticky",left:"0",background:"var(--surface, var(--bg, #111))"}},[""]))
        for(let j=0;j<n;j++){
            const label=result.series[j].label
            const cut=label.length>9?`${label.slice(0,8)}…`:label
            header.append(CE("th",{title:label,style:{padding:"2px 3px",fontWeight:"500",whiteSpace:"nowrap"}},[cut]))
        }
        table.append(header)
        const sim=result.pairwise?.similarities
        const minSimilarity=result.metric==="cosine"?-1:0
        for(let i=0;i<n;i++){
            const row=CE("tr",{},[])
            const label=result.series[i].label
            const cut=label.length>11?`${label.slice(0,10)}…`:label
            row.append(CE("th",{title:label,style:{padding:"2px 4px",textAlign:"left",fontWeight:"500",whiteSpace:"nowrap",position:"sticky",left:"0",background:"var(--surface, var(--bg, #111))"}},[cut]))
            for(let j=0;j<n;j++){
                const index=i*result.nSeries+j
                const value=Number.isFinite(sim?.[index])?sim[index]:0
                const bounded=Math.max(minSimilarity,Math.min(1,value))
                const inten=(bounded-minSimilarity)/(1-minSimilarity)
                row.append(CE("td",{
                    title:`${label} vs ${result.series[j].label}: similarity ${fmt(value)}`,
                    style:{
                        padding:"1px 4px",
                        textAlign:"right",
                        fontFamily:"monospace",
                        background:`rgba(79,195,247,${0.08+0.55*inten})`,
                        color:inten>0.55?"#081018":"inherit"
                    }
                },[value.toFixed(2)]))
            }
            table.append(row)
        }
        wrap.append(table)
        const metric=COMPARISON_METRICS[result.metric]
        const legend=CE("div",{
            style:{display:"grid",gridTemplateColumns:"auto minmax(0,1fr) auto",alignItems:"center",gap:"5px",margin:"5px 4px 2px",fontSize:"0.78em"}
        },[])
        legend.append(CE("span",{},[String(minSimilarity)]))
        legend.append(CE("div",{
            title:"Darker blue indicates greater similarity",
            style:{height:"8px",borderRadius:"2px",background:"linear-gradient(90deg, rgba(79,195,247,0.08), rgba(79,195,247,0.63))"}
        },[]))
        legend.append(CE("span",{},["1"]))
        wrap.append(legend)
        wrap.append(CE("div",{
            style:{padding:"2px 5px 4px",opacity:0.78,fontSize:"0.78em"}
        },[
            `${result.metric==="cosine"?"-1 = opposite, 0 = orthogonal, 1 = identical.":"0 = least similar, 1 = identical."} ${metric?.similarityDescription??""} Darker blue means more similar.`
        ]))
        if(result.nSeries>n){
            wrap.append(CE("div",{style:{padding:"3px 5px",opacity:0.7,fontSize:"0.8em"}},[
                `matrix shown for the first ${n} of ${result.nSeries} inputs`
            ]))
        }
        return wrap
    }

    buildDendrogramSvg(result){
        const layout=result.dendrogram
        if(!layout||!layout.leaves.length) return null
        const ns="http://www.w3.org/2000/svg"
        const el=(tag,attrs={})=>{
            const node=document.createElementNS(ns,tag)
            for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value))
            return node
        }
        const leftPad=150
        const rightPad=24
        const topPad=10
        const bottomPad=10
        const plotWidth=Math.max(160,layout.width)
        const width=leftPad+plotWidth+rightPad
        const height=Math.max(1,layout.height)+topPad+bottomPad
        const svg=el("svg",{
            viewBox:`0 0 ${width} ${height}`,
            width:`${width}px`,
            height:`${height}px`,
            role:"img",
            "aria-label":"Agglomerative clustering dendrogram"
        })
        svg.style.display="block"
        svg.style.maxWidth="none"
        for(const link of layout.links){
            svg.append(el("path",{
                d:`M ${leftPad+link.x2} ${topPad+link.y2} H ${leftPad+link.x1} V ${topPad+link.y1}`,
                fill:"none",
                stroke:"#8ab4f8",
                "stroke-width":1.2,
                "vector-effect":"non-scaling-stroke"
            }))
        }
        for(const node of layout.nodes){
            if(node.leaf) continue
            svg.append(el("circle",{
                cx:leftPad+node.x,
                cy:topPad+node.y,
                r:1.6,
                fill:"#8ab4f8",
                opacity:0.8
            }))
        }
        for(const leaf of layout.leaves){
            const y=topPad+leaf.y
            svg.append(el("circle",{cx:leftPad,cy:y,r:2.4,fill:"#c9e02b"}))
            const label=el("text",{
                x:leftPad-6,
                y:y+3.5,
                fill:"currentColor",
                "font-size":10,
                "font-family":"sans-serif",
                "text-anchor":"end"
            })
            const name=String(leaf.label??"")
            label.textContent=name.length>22?name.slice(0,21)+"...":name
            const tooltip=el("title",{})
            tooltip.textContent=name
            label.append(tooltip)
            svg.append(label)
        }
        return svg
    }

    /* ---------------- persistence ---------------- */

    serializeState(){
        return {
            ...(super.serializeState?.()??{}),
            binWidth:this.parameters.binWidth,
            metric:this.parameters.metric,
            linkage:this.parameters.linkage,
            standardize:this.parameters.standardize,
            pcaX:this.parameters.pcaX,
            pcaY:this.parameters.pcaY,
            gmmClusters:this.parameters.gmmClusters,
            view:this.parameters.view
        }
    }

    restoreState(state){
        if(!state||typeof state!=="object") return
        if(state.binWidth===null||(Number.isFinite(state.binWidth)&&state.binWidth>0)){
            this.parameters.binWidth=state.binWidth
        }
        if(COMPARISON_METRICS[state.metric]) this.parameters.metric=state.metric
        if(COMPARISON_LINKAGES[state.linkage]) this.parameters.linkage=state.linkage
        if(typeof state.standardize==="boolean") this.parameters.standardize=state.standardize
        if(Number.isInteger(state.pcaX)&&state.pcaX>=0&&state.pcaX<MAX_PCA_COMPONENTS){
            this.parameters.pcaX=state.pcaX
        }
        if(Number.isInteger(state.pcaY)&&state.pcaY>=0&&state.pcaY<MAX_PCA_COMPONENTS){
            this.parameters.pcaY=state.pcaY
        }
        if(Number.isFinite(state.gmmClusters)&&state.gmmClusters>=0){
            this.parameters.gmmClusters=Math.trunc(state.gmmClusters)
        }
        if(VIEW_LABELS.has(state.view)) this.parameters.view=state.view
        super.restoreState?.(state)
    }

    summarizeState(){
        const result=this.result
        return {
            params:{
                binWidth:this.parameters.binWidth,
                metric:this.parameters.metric,
                linkage:this.parameters.linkage,
                standardize:this.parameters.standardize,
                pcaX:this.parameters.pcaX,
                pcaY:this.parameters.pcaY,
                gmmClusters:this.parameters.gmmClusters,
                view:this.parameters.view
            },
            result:{
                inputs:result?.nSeries??0,
                bins:result?.nBins??0,
                minX:result?.range?.minX??null,
                maxX:result?.range?.maxX??null,
                minGap:result?.range?.minGap??null,
                autoBinWidth:result?.range?.autoBinWidth??null,
                binWidth:result?.binWidth??null,
                pcaEntryVariance:result?.pcaEntries?.explainedRatio?.length
                    ?Array.from(result.pcaEntries.explainedRatio):null,
                pcaBinVariance:result?.pcaBins?.explainedRatio?.length
                    ?Array.from(result.pcaBins.explainedRatio):null,
                gmmComponents:result?.gmm?.k??0,
                gmmBic:result?.gmm?.bic??null
            }
        }
    }
}
