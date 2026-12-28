import {Wave,SurfaceTrace,Scatter3DTrace} from "../formats.js"
import {NodeWithRightAccordionGraph} from "./NodeWithRightAccordionGraph.js"
import {Plot3DWebGL} from "../ui/Plot3DWebGL.js"
import {Plot2D} from "../ui/Plot2D.js"
import {CE,stylize} from "../util.js"
import {wavesFromInput} from "../utils/index.js"
import {scorePairs,scoreCutoffs,scoreSecondOrder,FormulaCollection,Stoichiometry} from "../chemistry.js"
import {computePool} from "../workerPool.js"
import {SOCKET} from "../socketTypes.js"

/* LA COULEUR DU SEUIL, au niveau module : c'est elle qui départage les
   candidats (et non plus une k·MAD parmi d'autres), et trois endroits
   doivent s'accorder dessus — le paint de la barre, son étiquette et le
   readout sous le graphe. */
const OTSU_COLOR="#2ecc71"

/* L'ÉTIQUETTE D'UNE LIGNE — le symbole, et la CHARGE en exposant quand elle
   n'est pas 1. Exposants UNICODE : l'étiquette tient au-dessus d'une barre
   de 9 px. */
const SUPERSCRIPTS="⁰¹²³⁴⁵⁶⁷⁸⁹"
function rowLabel(row){
    const symbol=row?.symbol??"?"
    const charge=Math.trunc(Number(row?.charge))
    if(!Number.isFinite(charge)||charge<=1) return symbol
    return `${symbol}${String(charge).split("").map(d=>SUPERSCRIPTS[Number(d)]??d).join("")}⁺`
}


/* =====================================================================
   HoughTransformNode — the Hough accumulator of (slope, intercept), as a
   surface on [-1,1]^2.

   THE SHAPE OF THE NODE, settled first:
     • one input, one output;
     • the input is multiplexed (any number of XY waves on input 0) and
       every wave is accumulated into the SAME surface;
     • the output is ONE wave, a 3-column grid [x, y, z] already mapped
       on [-1,1]^2, which is exactly what a Rust kernel would return and
       what a BufferGeometry wants.

   THE ACCUMULATION IS THE KERNEL'S: `startResolve` flattens every accepted
   XY wave into one [masses…, intensities…] core — the layout `houghPrepare`
   splits in half — and runs `computePool.run("houghTransform", …)`. The
   worker answers with the grid, the pair count and how many peaks were fed;
   all three reach the readout and the metadata, so a refusal (<2 usable
   peaks) is NAMED instead of passing for a flat "no relation found". The
   grid sizes, the (slope, intercept) box and the view stay the node's.

   THE VIEW is a Plot3DWebGL — the 3D counterpart of Plot2DWebGL, built on
   GLSceneLayer. It used to hijack a Plot2DWebGL, and that cost four
   workarounds: a perspective camera swapped over the orthographic one (and
   over Plot2DWebGL's own `glCamera` alias), a `svg.main` hidden because it
   covered the canvas and ate the pointer, margins pinched to 8 because they
   were reserved for axes that meant nothing, and a capture-phase listener on
   the dialog to get the events back. None of that is here any more: the 3D
   layer is perspective by construction, the overlay is transparent to the
   pointer, there are no 2D margins, and the gestures live on the container.
   ===================================================================== */

/* THE (SLOPE, INTERCEPT) DOMAIN, kept in one place because three things must
   agree on it: what the node asks the kernel for, what the axis labels claim,
   and what the metadata of the output wave records. The wave's x,y are
   NORMALISED onto [-1,1] — each axis linearly mapped from this box — and the
   box travels with the wave, so the mapping stays reversible.

   The domain is deliberately NARROW: slopes within ±0.001, intercepts within
   ±0.2. A pair whose line falls outside votes for NOTHING (the kernel drops
   it, and the readout's pair count says how many survived), so this box IS
   the question the surface answers. The defaults below double as the kernel
   default (worker: bounds ?? [-0.001,0.001,-0.2,0.2]), restated here so the
   node owns what it asks for rather than inheriting it. */

export class HoughTransformNode extends NodeWithRightAccordionGraph{
    static menuTitle="Hough Transform"
    static socketTypes={
        inputs:[SOCKET.WAVE],
        outputs:[SOCKET.FORMULA_COLLECTION,SOCKET.WAVE,SOCKET.WAVE]
    }
    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        //one multiplexed input, three outputs: the 2nd-order collections, the
        //pattern points (pairs supporting the selected 2nd-order patterns) and
        //the points outside those pairs
        super(title,[[]],[[],[],[]],origin,destinationFlow,position)
        this.status="floating"
        /* grid sizes, how tall the surface is drawn, and which colormap.
           Plain numbers on `parameters` because serializeState() owns them. */
        this.parameters.gridX=256
        this.parameters.gridY=256
        this.parameters.heightScale=0.55
        /* An accumulator is peaked by nature: one relation gathers the votes of
           every pair at once, so its range is one cell against thousands. On a
           linear scale that is a flat sheet with a needle, which is why log is
           the default here and the linear scale is the opt-in. */
        this.parameters.heightScaleLog=true
        /* EN MINUSCULES : les clés de COLORMAPS (Plot3DWebGL) et les `value`
           du select sont minuscules — « Tcherenkov » ne trouvait ni l'une ni
           l'autre et la surface retombait sur la viridis par défaut. */
        this.parameters.colormap="tcherenkov"
        this.parameters.showScatter=false
        /* The (slope, intercept) box the kernel is asked for. Editable from
           the inspector and persisted with the session. */
        this.parameters.slopeMin=-0.001
        this.parameters.slopeMax=0.008
        this.parameters.interceptMin=-5
        this.parameters.interceptMax=0.2
        /* THE KERNEL'S OWN KNOBS. They live here rather than in the worker
           because they are DECISIONS the user makes about their data, and a
           default buried in kernelWorker.js is a decision nobody took:
           - keep:      the N most intense peaks, 0 = all of them. Above a few
                        hundred peaks the pair count is quadratic, and the
                        extra pairs are the weakest ones.
           - neighbours: how many occupied cells each cell averages over. THIS
                        IS THE SHAPE OF THE OCTAGONS: the kernel convolves with
                        k discrete gaussians, not with a continuous one, so a
                        small k gives a polygon with k sides and a large one
                        gives a round blob that costs a scan per cell.
           - bandwidth: the floor added to the local covariance, in cells. It
                        is what keeps a lone occupied cell from having a
                        singular one — and the ceiling, past which the ellipse
                        is wider than the grid. */
        this.parameters.keep=0
        this.parameters.neighbours=2
        this.parameters.bandwidth=0.5
        /* LA LISTE D'ÉLÉMENTS, à charge 1 par défaut : un élément = une signature,
           la masse de son isotope le plus abondant. `signatureCharges` reste
           réglable pour la suite (multichargés), mais le défaut est [1]. */
        this.parameters.signatureCharges=[1]
        this.parameters.secondOrderMaxMultiple=2
        this.parameters.secondOrderMaxElements=8
        this.surface=null
        this.collectedWaves=[]
        this.lastAnswer=null
        this._lastNetworkCore=null
        this.detection=[]
        /* LE RAPPORT QUANTITATIF DES POINTS DE MOTIFS : combien des points
           d'entrée (et de leur intensité) appartiennent aux paires identifiées
           comme les motifs de 2nd ordre sélectionnés à la sortie 0, et combien
           restent hors de ces paires. Recalculé à chaque résolution et à chaque
           changement de seuil, lu par renderReadout et inscrit dans les
           métadonnées des deux sorties de points. */
        this.networkReport=null
        /* LE SEUIL DE SÉLECTION DU GRAPHE DE SCORE : null = suivre l'Otsu
           (ce que les données devinent), une valeur = la main de l'utilisateur
           posée en glissant la barre verte. Champ d'instance, PAS persisté :
           il n'a de sens que vis-à-vis de la distribution courante, et un
           seuil relu sur une session rechargée mentirait sur des scores
           recalculés. Le bouton Guess remet null. */
        this.scoreThreshold=null
        /* Monotonic ticket — FKMDNode's pattern: a resolve waiting on the
           worker must not be overwritten by a newer one that started while it
           was still in flight. */
        this.resolveRun=0
        this.kernelErrors=[]
        const inputAnchors=this.DOMelt.querySelectorAll('.input.anchor')
        if(inputAnchors[0]) inputAnchors[0].innerHTML='<title>Input: one or more XY waves (X=mass, Y=intensity), accumulated together</title>'
        const outputAnchors=this.DOMelt.querySelectorAll('.output.anchor')
        if(outputAnchors[0]) outputAnchors[0].innerHTML='<title>Output: the 2nd-order FormulaCollection selected above the threshold</title>'
        if(outputAnchors[1]) outputAnchors[1].innerHTML='<title>Output: measurement points used by the Hough network — peaks that belong to at least one pair voting inside the domain (one XY wave per input wave)</title>'
        if(outputAnchors[2]) outputAnchors[2].innerHTML='<title>Output: measurement points not taken by the Hough network — dropped by prepare/keep or never part of a voting pair (one XY wave per input wave)</title>'
    }
    /* THE 3D PLOT IS THE ONLY ONE THIS NODE HAS. Declared here rather than
       created after super.registered(): the base class would otherwise open a
       Plot2DWebGL first, and disposing it a moment later still burns a WebGL
       context. Browsers cap those per page — Chrome at 16 — and past the cap
       it drops the OLDEST LIVE one, which belongs to a plot the user is still
       looking at. So one node, one context, from the start. */
    /* The (slopeMin, slopeMax, interceptMin, interceptMax) box the kernel is
       asked for. Read through this so the inspector and the kernel always agree. */
    bounds(){
        return [this.parameters.slopeMin,this.parameters.slopeMax,
                this.parameters.interceptMin,this.parameters.interceptMax]
    }
    /* The Hough surface lies on a VERTICAL plane of the cube, so the camera
       belongs in the horizontal one: theta 0, phi pi/2 looks the surface
       face-on. The plot's own pi/4, pi/3 is a 30-degree oblique and turns the
       surface nearly edge-on. */
    createGraph(dialog,label){
        const plot=new Plot3DWebGL([],`${label} surface`,this.origin,dialog.DOMelt.content,
            {theta:0,phi:Math.PI/2})
        const b=this.bounds()
        plot.axisLabels={x:`slope [${b[0]}, ${b[1]}]`,y:`intercept [${b[2]}, ${b[3]}]`,z:"intensity"}
        return plot
    }
    registered(e){
        if(e.detail.msg.caster!==this||this.accordion){
            return
        }
        super.registered(e)
        /* L'Hough surface est un plan vertical : l'orthographique est la vue
           naturelle (pas de perspective qui écrase le relief). */
        this.graph?.setCameraType?.(true)
        this.setupUI()
        //the first resolve runs the kernel on NO input at all: it publishes a
        //zeroed grid whose readout names the refusal, so the view is never an
        //empty grey box — and never a flat surface without saying why
        this.startResolve().then(()=>this.resolveChildren())
    }

    /* --- inspector ---------------------------------------------------- */
    setupUI(){
        if(!this.accordion) return
        const content=this.accordion.DOMelt.content
        content.replaceChildren()
        this.accordion.setSizingMode("content")
        stylize(content,{
            display:"grid",
            "grid-template-columns":"auto minmax(0, 1fr)",
            padding:"4px",
            gap:"4px",
            "align-items":"center",
            "font-size":"0.85em"
        })
        const numberField=(label,key,min,max)=>{
            const caption=CE("label",{},[label])
            const input=CE("input",{type:"number",value:this.parameters[key],min,max,step:1},[])
            stylize(input,{width:"100%","box-sizing":"border-box",fontFamily:"inherit","font-size":"0.9em"})
            input.addEventListener("change",()=>{
                const value=Math.max(min,Math.min(max,Math.trunc(Number(input.value))||min))
                this.parameters[key]=value
                input.value=value
                this.startResolve().then(()=>this.resolveChildren())
            })
            content.append(caption,input)
            return input
        }
        const decimalField=(label,key,min,max,step=0.0001,decimals=4)=>{
            const caption=CE("label",{},[label])
            const input=CE("input",{type:"number",value:this.parameters[key].toFixed(decimals),min,max,step},[])
            stylize(input,{width:"100%","box-sizing":"border-box",fontFamily:"inherit","font-size":"0.9em"})
            input.addEventListener("change",()=>{
                const value=Math.max(min,Math.min(max,Number(input.value)||this.parameters[key]))
                this.parameters[key]=value
                input.value=value.toFixed(decimals)
                this.startResolve().then(()=>this.resolveChildren())
            })
            content.append(caption,input)
            return input
        }
        this.gridXInput=numberField("grid x","gridX",8,256)
        this.gridYInput=numberField("grid y","gridY",8,256)
        this.slopeMinInput=decimalField("slope min","slopeMin",-1,1)
        this.slopeMaxInput=decimalField("slope max","slopeMax",-1,1)
        this.interceptMinInput=decimalField("intercept min","interceptMin",-10,10)
        this.interceptMaxInput=decimalField("intercept max","interceptMax",-10,10)
        this.keepInput=numberField("keep (0 = all)","keep",0,20000)
        this.neighboursInput=numberField("neighbours","neighbours",2,256)
        this.bandwidthInput=decimalField("bandwidth","bandwidth",0.05,50,0.05,2)
        const kernelHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em"}},
            ["the kernel's own settings: each cell is averaged over its n nearest occupied neighbours with a local covariance, so n is the number of sides of the blobs and bandwidth their minimum width"])
        content.append(kernelHint)
        const chargeField=(label,key,min,max)=>{
            const caption=CE("label",{},[label])
            const input=CE("input",{type:"number",value:this.parameters[key].join(" "),min,max,step:1},[])
            stylize(input,{width:"100%","box-sizing":"border-box",fontFamily:"inherit","font-size":"0.9em"})
            input.addEventListener("change",()=>{
                const charges=String(input.value).split(/[^0-9]+/)
                    .map(v=>Math.trunc(Number(v)))
                    .filter(v=>Number.isFinite(v)&&v>=min&&v<=max)
                this.parameters[key]=charges.length?charges:[1]
                input.value=this.parameters[key].join(" ")
                this.startResolve().then(()=>this.resolveChildren())
            })
            content.append(caption,input)
            return input
        }
        this.chargesInput=chargeField("signature charges","signatureCharges",1,12)
        /* PAS DE LISTE D'ÉLÉMENTS ÉCRITE : le graphe de score porte déjà un
           candidat par rang, symbole au-dessus de chaque barre — une deuxième
           copie en texte ne faisait que diverger d'un graphe qui bouge. */
        const detectionHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em"}},
            ["each peak of the accumulator is a slope; an element answers when A/z = k/(1-s) — the score graph below ranks the candidates."])
        content.append(detectionHint)
        /* LE GRAPHE DU SCORE — barres linéaires par candidat, une barre de
           seuil verte DÉPLAÇABLE à la souris (Otsu par défaut). Rendu avec
           Plot2D (SVG) au lieu d'un canvas brut. Le wrapper a une hauteur
           fixe parce que Plot2D lit clientHeight pour dessiner. */
        this.scoreWrapper=CE("div",{
            style:{"grid-column":"1 / -1",height:"150px",overflow:"hidden",cursor:"ns-resize"}
        },[])
        content.append(this.scoreWrapper)
        this.scorePlot=new Plot2D([],"HoughTransform score",this.origin,this.scoreWrapper)
        /* PAS DE ZOOM : ce graphe est une LECTURE du seuil. Les axes sont
           épinglés par renderScoreGraph (autoDomain=false) ; la molette, le
           pan et le double-clic reset remettraient des domaines que personne
           ne redemande — et les barres ne sont même plus des traces. */
        this.scorePlot.allowZoom=false
        /* TOUT LE REPEINT VIENT DU CACHE : barres, étiquettes d'éléments,
           médiane et barre de seuil sont peints par _paintScoreOverlay()
           depuis this._scoreOverlay, et l'enveloppe de drawGraph le rappelle
           après chaque redessin (resize compris). C'est ce qui fait suivre
           les étiquettes au redimensionnement : posées une fois hors du
           chemin de redraw, elles restaient accrochées à d'anciens pixels. */
        const origDrawGraph=this.scorePlot.drawGraph.bind(this.scorePlot)
        this.scorePlot.drawGraph=(...args)=>{
            const out=origDrawGraph(...args)
            this._paintScoreOverlay()
            return out
        }
        /* LA BARRE DE SEUIL PREND LA SOURIS : pointerdown dans la zone, et le
           seuil SAUTE à la hauteur du pointeur puis le suit (le motif du
           Trimmer — teleport + drag, sans aller chercher la barre au préalable).
           Plot2D ne peut pas le faire lui-même : allowZoom=false a éteint ses
           gestes, et c'est voulu. */
        this._onScorePointerDown=(event)=>this.handleScorePointerDown(event)
        this.scorePlot.container.addEventListener("pointerdown",this._onScorePointerDown)
        /* LA LIGNE DE COMMANDE DU SEUIL : le bouton Guess rend la main à
           l'Otsu, le readout dit ce qui est en vigueur — l'Otsu suivi, ou le
           seuil posé à la main. Sans ce readout, un seuil déplacé et un seuil
           Otsu se ressemblent et l'utilisateur ne sait plus ce qu'il regarde. */
        const thresholdRow=CE("div",{
            style:{"grid-column":"1 / -1",display:"flex",gap:"6px","align-items":"center"}
        },[])
        this.thresholdGuessBtn=CE("button",{
            type:"button",
            title:"Put the threshold back on the Otsu value computed from the scores"
        },["Guess"])
        stylize(this.thresholdGuessBtn,{padding:"2px 8px",cursor:"pointer"})
        this.thresholdGuessBtn.addEventListener("click",()=>this.guessScoreThreshold())
        this.thresholdReadout=CE("span",{
            style:{opacity:"0.8",whiteSpace:"nowrap",fontFamily:"ui-monospace, monospace","font-size":"0.85em"}
        },[])
        thresholdRow.append(this.thresholdGuessBtn,this.thresholdReadout)
        content.append(thresholdRow)
        const thresholdHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em"}},
            ["drag inside the graph to move the threshold — candidates below it fade to 50 %; Guess restores the Otsu cut"])
        content.append(thresholdHint)
        /* SECOND-ORDER SCORE GRAPH — même UI, même logique, sur les groupes
           synthétiques à partir des 2 premiers éléments Otsu. */
        const soHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em","margin-top":"8px"}},
            ["second order: synthetic groups from the top 2 Otsu elements, even valence only — counts in kernel Δmasses"])
        content.append(soHint)
        this.scoreWrapper2=CE("div",{
            style:{"grid-column":"1 / -1",height:"150px",overflow:"hidden",cursor:"ns-resize"}
        },[])
        content.append(this.scoreWrapper2)
        this.scorePlot2=new Plot2D([],"HoughTransform 2nd order",this.origin,this.scoreWrapper2)
        this.scorePlot2.allowZoom=false
        const origDrawGraph2=this.scorePlot2.drawGraph.bind(this.scorePlot2)
        this.scorePlot2.drawGraph=(...args)=>{
            const out=origDrawGraph2(...args)
            this._paintScoreOverlay2()
            return out
        }
        this._onScorePointerDown2=(event)=>this.handleScorePointerDown2(event)
        this.scorePlot2.container.addEventListener("pointerdown",this._onScorePointerDown2)
        const thresholdRow2=CE("div",{
            style:{"grid-column":"1 / -1",display:"flex",gap:"6px","align-items":"center"}
        },[])
        this.thresholdGuessBtn2=CE("button",{
            type:"button",
            title:"Put the threshold back on the Otsu value computed from the scores"
        },["Guess"])
        stylize(this.thresholdGuessBtn2,{padding:"2px 8px",cursor:"pointer"})
        this.thresholdGuessBtn2.addEventListener("click",()=>this.guessScoreThreshold2())
        this.thresholdReadout2=CE("span",{
            style:{opacity:"0.8",whiteSpace:"nowrap",fontFamily:"ui-monospace, monospace","font-size":"0.85em"}
        },[])
        thresholdRow2.append(this.thresholdGuessBtn2,this.thresholdReadout2)
        content.append(thresholdRow2)
        /* Second-order max multiple — limite les combinaisons testées (n1, n2 ≤ max). */
        const soMaxCaption=CE("label",{},["2nd order max multiple"])
        this.secondOrderMaxMultipleInput=CE("input",{type:"number",value:this.parameters.secondOrderMaxMultiple,min:1,max:6,step:1},[])
        stylize(this.secondOrderMaxMultipleInput,{width:"100%","box-sizing":"border-box",fontFamily:"inherit","font-size":"0.9em"})
        this.secondOrderMaxMultipleInput.addEventListener("change",()=>{
            const value=Math.max(1,Math.min(6,Math.trunc(Number(this.secondOrderMaxMultipleInput.value))||1))
            this.parameters.secondOrderMaxMultiple=value
            this.secondOrderMaxMultipleInput.value=value
            this.startResolve().then(()=>this.resolveChildren())
        })
        content.append(soMaxCaption,this.secondOrderMaxMultipleInput)
        const soMaxHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em"}},
            ["max n1/n2 for synthetic groups: CH2, C2, N2, C2H2, etc. — higher = more combinations, slower"])
        content.append(soMaxHint)
        /* Second-order max elements — limite le nombre d'éléments 1er ordre combinés. */
        const soMaxElCaption=CE("label",{},["2nd order max elements"])
        this.secondOrderMaxElementsInput=CE("input",{type:"number",value:this.parameters.secondOrderMaxElements,min:2,max:12,step:1},[])
        stylize(this.secondOrderMaxElementsInput,{width:"100%","box-sizing":"border-box",fontFamily:"inherit","font-size":"0.9em"})
        this.secondOrderMaxElementsInput.addEventListener("change",()=>{
            const value=Math.max(2,Math.min(12,Math.trunc(Number(this.secondOrderMaxElementsInput.value))||2))
            this.parameters.secondOrderMaxElements=value
            this.secondOrderMaxElementsInput.value=value
            this.startResolve().then(()=>this.resolveChildren())
        })
        content.append(soMaxElCaption,this.secondOrderMaxElementsInput)
        const soMaxElHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em"}},
            ["max first-order elements to combine (top N by score) — higher = more pairs, slower"])
        content.append(soMaxElHint)
        const scaleCaption=CE("label",{},["height scale"])
        this.scaleInput=CE("select",{},[])
        for(const [value,label] of [["log","log — ridges visible"],
                                    ["linear","linear — peak height"]]){
            this.scaleInput.append(CE("option",{value},[label]))
        }
        this.scaleInput.value=this.parameters.heightScaleLog?"log":"linear"
        stylize(this.scaleInput,{width:"100%",fontFamily:"inherit","font-size":"0.9em"})
        this.scaleInput.addEventListener("change",()=>{
            this.parameters.heightScaleLog=this.scaleInput.value==="log"
            this.applyTraces()
        })
        content.append(scaleCaption,this.scaleInput)
        const scaleHint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7","font-size":"0.9em"}},
            ["a vote count spans orders of magnitude: one relation can collect the votes of every pair at once, and on a linear scale that flattens the whole surface into a sheet"])
        content.append(scaleHint)
        const mapCaption=CE("label",{},["colormap"])
        this.mapInput=CE("select",{},[])
        for(const [value,label] of [["tcherenkov","Tcherenkov"],["viridis","viridis"],
                                    ["grayscale","grayscale"],["coolwarm","cool / warm"]]){
            this.mapInput.append(CE("option",{value},[label]))
        }
        this.mapInput.value=this.parameters.colormap
        stylize(this.mapInput,{width:"100%",fontFamily:"inherit","font-size":"0.9em"})
        this.mapInput.addEventListener("change",()=>{
            this.parameters.colormap=this.mapInput.value
            this.applyTraces()
        })
        content.append(mapCaption,this.mapInput)
        const scatterCaption=CE("label",{},["grid points"])
        this.scatterInput=CE("input",{type:"checkbox"},[])
        this.scatterInput.checked=!!this.parameters.showScatter
        stylize(this.scatterInput,{justifySelf:"start"})
        this.scatterInput.addEventListener("change",()=>{
            this.parameters.showScatter=this.scatterInput.checked
            this.applyTraces()
        })
        content.append(scatterCaption,this.scatterInput)
        const hint=CE("div",{style:{"grid-column":"1 / -1",opacity:"0.7"}},["drag: orbit · shift+drag: pan · wheel: zoom · double-click: reframe · shift+double-click: perspective ↔ orthographic"])
        content.append(hint)
        this.readout=CE("div",{style:{"grid-column":"1 / -1","white-space":"pre-wrap",opacity:"0.85"}},[])
        content.append(this.readout)
    }
    renderReadout(){
        if(!this.readout) return
        if(!this.surface){
            this.readout.textContent="no surface"
            return
        }
        const {nx,ny}=this.surface
        const lines=[
            `grid ${nx} x ${ny} = ${nx*ny} nodes — the (slope, intercept) sampling, not your data`,
            `votes in [${this.surface.zMin.toFixed(4)}, ${this.surface.zMax.toFixed(4)}]`,
            `height scale: ${this.parameters.heightScaleLog?"log":"linear"}` +
                (this.surface.zMax>0?` (max/min = ${(this.surface.zMax/Math.max(this.surface.zMin,1e-9)).toPrecision(3)})`:" — the range says nothing on a zero surface"),
            `inputs accumulated: ${this.collectedWaves.length}`,
            `peaks fed: ${this.surface.prepared} of ${this.surface.points} points`,
            `pairs voting: ${this.surface.pairs} — one line through each couple of peaks`,
        ]
        const report=this.networkReport
        if(report){
            const pct=value=>Number.isFinite(value)?`${(value*100).toFixed(2)} %`:"n/a"
            lines.push(`pattern points: ${report.networkPoints}/${report.inputPoints} (${pct(report.pointFraction)}) — excluded ${report.excludedPoints} (${pct(report.excludedPointFraction)})`)
            lines.push(`pattern intensity: ${pct(report.intensityFraction)} of input — excluded ${pct(report.excludedIntensityFraction)} (input sum ${report.inputIntensity.toPrecision(4)})`)
            lines.push(`pattern pairs: ${report.patternPairs}/${report.pairs} voting pairs — patterns selected: ${report.selectedPatterns}`)
        }
        lines.push(
            `kernel: keep ${this.parameters.keep||"all"}, ${this.parameters.neighbours} neighbours, bandwidth ${this.parameters.bandwidth}`,
            `elements: ${this.detection?.length??0} signature(s) over charges ${(this.parameters.signatureCharges??[1]).join(", ")}`,
            `domain: slope [${this.surface.bounds[0]}, ${this.surface.bounds[1]}] intercept [${this.surface.bounds[2]}, ${this.surface.bounds[3]}]`
        )
        if(this.collectedWaves.length&&!this.kernelErrors.length&&this.surface.prepared<2){
            lines.push("refused: fewer than 2 usable peaks — the zeros are the kernel's answer, not a relation")
        }
        for(const err of this.kernelErrors??[]){
            lines.push(`kernel: ${err}`)
        }
        if(this.skippedInputs){
            lines.push(`${this.skippedInputs} entrée(s) ignorée(s): pas une wave XY`)
        }
        this.readout.textContent=lines.join("\n")
    }

    /* --- detection --------------------------------------------------- */
    /* LA TABLE, UNE FOIS ET SUR DEMANDE. Le motif est celui d'AttributionNode
       et de FKMDNode, pour la même raison: la table appartient à l'ORIGIN et
       doit être ATTENDUE, jamais lue en direct — l'App la charge en tâche de
       fond, donc un nœud qui lit `origin.table` au réveil annonce "no table"
       sur une table qui est encore en vol.

       Le cache s'appelle `loadedTable` et non `table` parce que le champ et la
       méthode ne peuvent pas porter le même nom: l'affectation du constructeur
       poserait une propriété propre qui masque la méthode, et le
       `this.table()` suivant lève "this.table is not a function" — ce qui est
       arrivé, et a emporté le nœud à la création. */
    async table(){
        if(this.loadedTable) return this.loadedTable
        if(this.origin.table){
            this.loadedTable=this.origin.table
            return this.loadedTable
        }
        const loaded=await this.origin.tableReady
        this.loadedTable=loaded??null
        return this.loadedTable
    }

    /* LE PROFIL DE PENTE: la masse de votes par colonne.

       La grille est indexée cell(y)*nx + CELL(x), donc nx court sur la PENTE et
       ny sur l'intercept. Sommer une colonne revient donc à dire « combien de
       votes cette pente a recueillis, tous intercepts confondus » — ce qui est
       la FRÉQUENCE d'apparition d'une signature, mesurée par le noyau lui-même
       et non estimée par la suite.

Why this and not a peak list: the accumulator's peak in slope is the
        thing to count, and a column sum is that count already smoothed by the
        grid. A peak finder on the surface would answer the same question while
        depending on the bandwidth and the neighbour count the user just
        changed. */
    slopeProfile(){
        const answer=this.lastAnswer
        if(!answer) return null
        const {nx,ny}=this.gridSize()
        /* Use precomputed slope profile from kernel if available. */
        if(answer.slopeProfile instanceof Float64Array && answer.slopeProfile.length===nx){
            const profile=answer.slopeProfile
            let max=0
            for(const v of profile) if(v>max) max=v
            return {profile,max}
        }
        /* Fallback: compute from grid (for JS fallback path or stale kernel). */
        if(!(answer?.grid instanceof Float64Array)) return null
        if(answer.grid.length!==nx*ny) return null
        const profile=new Float64Array(nx)
        for(let iy=0;iy<ny;iy++){
            const row=iy*nx
            for(let ix=0;ix<nx;ix++){
                const v=answer.grid[row+ix]
                if(Number.isFinite(v)) profile[ix]+=v
            }
        }
        let max=0
        for(const v of profile) if(v>max) max=v
        return {profile,max}
    }

    /* UN MAXIMUM LOCAL, et le CENTROÏDE de son bassin.

       Le centroïde plutôt que la colonne elle-même: le vote d'une paire est
       réparti sur quatre cases (bilineaire, dans le noyau), donc la case la
       plus forte est décalée du centre réel de la tache. La moyenne pondérée par
       le profil, sur le bassin au-dessus de la moitié du maximum, revient au
       centre — et c'est ce centre qui est comparé à la masse NIST.

       Le bassin est borné par `mergeRadius` colonnes: sans borne, deux pics
       voisins et leurs bassins se touchent et un seul maximum les attire tous
       les deux. */
    /* Un paramètre nommé, et NON un déstructuré.

       Les tests de ce dépôt extraient le CORPS d'une méthode hors de son
       fichier et l'évaluent: `slopePeaks({profile,max})` perdrait ses deux
       paramètres avec la signature et l'appelerait sur un `profile` qui n'existe
       pas. Un paramètre nommé se reconstruit dans le harnais en une ligne,
       alors qu'un motif déconstruit demande de deviner la signature. */
    slopePeaks(summary,{mergeRadius=3}={}){
        const {profile,max}=summary
        if(!profile?.length||!(max>0)) return []
        const floor=max*1e-6
        const at=j=>profile[Math.min(profile.length-1,Math.max(0,j))]
        /* STRICT ON ONE SIDE. A plateau satisfies `>=` on both, so with a
           non-strict test a FLAT surface yields nx peaks — one per column —
           and the widget then reports a full table of elements that the data
           does not contain. A constant accumulator is the absence of a peak,
           not nx of them. */
        const isPeak=j=>at(j)>=at(j-1)&&at(j)>=at(j+1)&&(at(j)>at(j-1)||at(j)>at(j+1))&&at(j)>floor
        const candidates=[]
        for(let j=0;j<profile.length;j++) if(isPeak(j)) candidates.push(j)
        /* TWO PEAKS INSIDE THE RADIUS ARE ONE PEAK. The smoothing spreads a
           relation over several columns by construction, so taking the local
           maxima raw reports one relation three times, and the widget then
           lists the same element as if it had been found three times over. */
        const kept=[]
        for(const j of candidates){
            const previous=kept[kept.length-1]
            if(previous&&j-previous.column<=mergeRadius){
                if(at(j)>at(previous.column)) kept[kept.length-1]={column:j}
                continue
            }
            kept.push({column:j})
        }
        const out=[]
        for(const {column} of kept){
            let sum=0
            let weight=0
            for(let j=Math.max(0,column-mergeRadius);j<=Math.min(profile.length-1,column+mergeRadius);j++){
                const v=profile[j]
                if(v<max/2) continue
                sum+=j*v
                weight+=v
            }
            const centre=weight>0?sum/weight:column
            out.push({column,centre,mass:at(column),
                share:max>0?at(column)/max:0})
        }
        return out
    }

    /* LA LISTE. Les PAIRES d'abord, parce que le lien est déjà dedans.

       Le noyau rend, depuis cette version, le plan des paires qui ont voté :
       chaque paire porte sa pente ET son écart de masse, ensemble, dans le
       même enregistrement. Un histogramme global des écarts dirait quels pas
       ont eu lieu, pas QUELLE pente chacun a votée — et recoller les deux
       après coup serait une devinette, pas une lecture.

       Le classement est la SOMME DES POIDS : |1/(dm - n.A/z)| par paire, pas le compte. Quelques votes tres bons battent des votes mediocres. Les multiples partagent la pente (l'entier se simplifie dans eps/A). Le critere entier est round(dm)/round(A/z) SANS tolerance : un entier est un entier. */
    async detectElements(){
        const table=await this.table()
        const pairs=this.lastAnswer?.pairs
        if(!table||!(pairs?.length)){ this.detection=[]; return this.detection }
        const charges=this.parameters.signatureCharges??[1]
        this.detection=scorePairs(table,pairs,{charges})
        return this.detection
    }
    slopeAtColumn(profile,column){
        const [slopeMin,slopeMax]=this.bounds()
        const {nx}=this.gridSize()
        const span=slopeMax-slopeMin
        return slopeMin+span*(column/Math.max(1,nx-1))
    }

    /* LES PLANS DE PENTE sur la boîte — un plan à slope = constante, pour
       chaque candidat retenu. row.slope est la pente THÉORIQUE du
       matchmaking, ramenée sur le [-1,1] de la surface par la même formule
       que le kernel pour ses colonnes : u = (s - slopeMin)/span * 2 - 1.
       UNE SIGNATURE HORS BOÎTE NE TRACE RIENT : le matchmaking n'a pas de
       tolérance en pente (H à 7.8e-3 répond à une paire à 7e-3, boîte ou
       pas), mais hors boîte aucune paire n'a pu voter — la règle mentirait.

       Le plan vit dans le calque SVG du plot (axisRules), projeté à chaque
       image : un mur WebGL serait invisible pile dans la vue face-on où le
       nœud s'ouvre. Tous les plans sont bleus : les séries d'éléments retenues
       au-dessus du seuil — pairscore sur les isotopes les plus abondants. */
    applySlopeRules(){
        if(!this.graph) return
        const [slopeMin,slopeMax]=this.bounds()
        const span=slopeMax-slopeMin
        const rules=[]
        const cached=this._scoreOverlay
        if(cached&&Number.isFinite(cached.threshold)&&span>0){
            const {rows,scores,threshold}=cached
            for(let i=0;i<rows.length;i++){
                /* LE MÊME PRÉDICAT QUE goodSymbols : les plans sont les
                   symboles, vus de la boîte — deux règles de sélection
                   différentes finiraient par se contredire à la main. */
                if(!(scores[i]>=threshold)) continue
                const row=rows[i]
                if(!Number.isFinite(row.slope)) continue
                const u=(row.slope-slopeMin)/span*2-1
                if(u<-1||u>1) continue
                rules.push({axis:"x",value:u,
                    color:"#46BEFF",
                    label:rowLabel(row)})
            }
        }
        this.graph.axisRules=rules
        this.graph.requestOverlay?.()
    }
    /* MURS DE SECOND ORDRE — plans verticaux aux pentes des groupes 2nd ordre > Otsu.
       La pente d'un groupe synthétique de masse M est (M - round(M)) / M,
       exactement comme pour un élément 1er ordre (stepSignature: ε/(k+ε)). Couleur orange (#FF8C00). */
    applySecondOrderRules(){
        if(!this.graph||!this.detection2?.length||!this._scoreOverlay2) return
        const cached=this._scoreOverlay2
        const {rows,threshold}=cached
        if(!Number.isFinite(threshold)) return
        const [slopeMin,slopeMax]=this.bounds()
        const span=slopeMax-slopeMin
        if(!(span>0)) return
        const rules=[]
        /* Uniquement les groupes 2nd ordre AU-DESSUS du seuil Otsu (même que goodSymbols). */
        for(const row of rows){
            if(row.score < threshold) continue
            if(!Number.isFinite(row.mass)) continue
            /* Pente équivalente : (M - round(M)) / M — même formule que stepSignature (ε/(k+ε)). */
            const mass=row.mass
            const k=Math.round(mass)
            if(k<1) continue
            const epsilon=mass-k
            const slope=epsilon/mass
            const u=(slope-slopeMin)/span*2-1
            if(u<-1||u>1) continue
            rules.push({axis:"x",value:u,
                color:"#FF8C00",
                label:row.symbol})
        }
        if(rules.length){
            /* Garder les règles bleues (1er ordre), remplacer les oranges (2nd ordre). */
            const existing=(this.graph.axisRules??[]).filter(r=>r.color!=="#FF8C00")
            this.graph.axisRules=[...existing,...rules]
            this.graph.requestOverlay?.()
        }
    }

    /* Build FormulaCollection from selected 2nd order patterns (above threshold). */
    async buildSecondOrderOutput(){
        const cached=this._scoreOverlay2
        if(!cached||!Number.isFinite(cached.threshold)||!this.detection2?.length){
            return []
        }
        const {rows,threshold}=cached
        const selected=rows.filter(r=>Number.isFinite(r.score)&&r.score>=threshold)
        if(!selected.length){
            return []
        }
        const table=await this.table()
        if(!table){
            return []
        }
        const collection=new FormulaCollection({name:"Hough 2nd order",table,ppm:10})
        for(const row of selected){
            /* row.elements is [{sym, n}, ...] e.g. [{sym:"C",n:2},{sym:"H",n:4}]
               Build a stoichiometry string like "C2H4" from it. */
            const formulaStr=row.elements.map(e=>e.sym+(e.n>1?e.n:"")).join("")
            if(formulaStr){
                collection.add(formulaStr)
            }
        }
        return [collection]
    }

    /* PAS DE renderDetection : la liste écrite des candidats a été retirée —
       le graphe de score EST le classement (une barre par rang, symbole au-
       dessus, seuil déplacable), et une copie texte ne faisait qu'en diverger. */

    /* LE GRAPHE DU SCORE — barres linéaires par candidat, une barre de
       seuil VERTE DÉPLAÇABLE à la souris.

       Rendu avec Plot2D (SVG). Seule la MÉDIANE est une trace Plot2D
       (segment horizontal statique) : tout le reste — barres, seuil,
       étiquettes — est peint à la main par _paintScoreOverlay depuis le
       cache `this._scoreOverlay`, et repeinté par l'enveloppe de drawGraph
       à chaque redessin, resize compris. Les axes sont fixes : X = rang
       linéaire, Y = score linéaire.

       LE SEUIL N'EST PLUS UNE LIGNE k·MAD : k=1,2,4 et médiane encombraient
       un graphe dont la seule ligne qui compte est celle qui départage les
       candidats. Ce seuil est l'Otsu par défaut (variance inter-classes
       maximale — aucune constante arbitraire), et la main de l'utilisateur
       le déplace : `this.scoreThreshold` (champ d'instance, PAS persisté —
       un seuil relu sur une session rechargée mentirait sur une
       distribution recalculée) le fixe, Guess le remet à null et suit de
       nouveau l'Otsu. */
    renderScoreGraph(){
        if(!this.scorePlot) return
        const all=this.detection??[]
        if(!all.length){
            this._scoreOverlay=null
            this.scorePlot.setTraces([])
            this.scorePlot.drawGraph()
            this.updateThresholdReadout()
            return
        }
        const cutoffs=scoreCutoffs(all)
        const otsuScore=cutoffs?.otsu?.score??null
        /* LE SEUIL EN VIGUEUR : la main si elle existe, sinon l'Otsu. `let` :
           un seuil à la main gardé d'une session de données précédente peut
           dépasser le nouveau domaine après un recalcul, et la ligne se
           peindrait hors-zone — on le ramène dans l'axe (clamp). */
        let threshold=Number.isFinite(this.scoreThreshold)?this.scoreThreshold:otsuScore
        /* LES RANGS AFFICHÉS restent cadrés sur l'OTSU, pas sur le curseur :
           pendant un drag, le cadrage ne doit pas sauter à chaque pas — le
           seuil ne déplace que la ligne et l'estompage. scorePairs trie par
           score décroissant et otsu.score = values[cut] avec nGood = cut+1,
           donc les nGood premiers rangs sont exactement la classe « bonne »,
           plus DEUX FOIS autant des meilleurs en dessous. */
        let rows=all
        let nGood=0
        if(cutoffs?.otsu){
            nGood=cutoffs.otsu.nGood
            rows=all.slice(0,Math.min(all.length,3*nGood))
        }
        const scores=rows.map(r=>Math.max(r.score,0))
        const n=rows.length
        let lo=0
        let hi=Math.max(...scores)
        if(!(hi>lo)) hi=lo+1
        if(threshold!==null){
            threshold=Math.min(Math.max(threshold,lo),hi)
            if(this.scoreThreshold!==null) this.scoreThreshold=threshold
        }
        /* LE SEUIL EST PEINT À LA MAIN ET NON EN TRACE : il doit être
           prenable à la souris, et une trace Plot2D n'a ni pointeurs ni
           drag. Les symboles au-dessus du seuil EN VIGUEUR servent
           d'étiquette — le nom de ce qui est retenu, pas un décompte. */
        const activeGood=threshold===null?all.length:all.filter(r=>r.score>=threshold).length
        /* LES SYMBOLES RETENUS voyagent avec le cache : c'est le nom de ce qui
           est au-dessus du seuil EN VIGUEUR (les barres peintes), pas un
           décompte — ni dans l'étiquette de la ligne, ni dans le readout. */
        const goodSymbols=Number.isFinite(threshold)
            ?rows.filter((r,i)=>scores[i]>=threshold).map(rowLabel)
            :[]
        /* LE CACHE TIENT TOUT LE MOBILIER : barres, étiquettes,
           seuil — c'est ce que _paintScoreOverlay relit à chaque drawGraph. */
        this._scoreOverlay={rows,scores,lo,hi,n,threshold,otsuScore,nGood:activeGood,goodSymbols}
        /* AUCUNE TRACE : barres, étiquettes et seuil sont peints à la main
           par _paintScoreOverlay — le seuil doit être prenable à la souris,
           et une trace Plot2D n'a ni pointeurs ni drag. */
        this.scorePlot.setTraces([])
        /* AXES FIXES : le graphe de score est une lecture, pas un espace
           d'exploration. X = rang (linéaire), Y = score (linéaire). */
        this.scorePlot.parameters.axis.bottom.autoDomain=false
        this.scorePlot.parameters.axis.bottom.domain=[-0.5,n-0.5]
        this.scorePlot.parameters.axis.bottom.label="rank"
        this.scorePlot.parameters.axis.bottom.scale="linear"
        this.scorePlot.parameters.axis.left.autoDomain=false
        this.scorePlot.parameters.axis.left.domain=[lo,hi]
        this.scorePlot.parameters.axis.left.label="score"
        this.scorePlot.parameters.axis.left.scale="linear"
        this.scorePlot.drawGraph()
        /* BARRES, ÉTIQUETTES ET SEUIL sont repeints par l'enveloppe de
           drawGraph (voir setupUI) — resize compris. Il ne reste ici qu'à
           dire ce que la lecture affiche. */
        this.updateThresholdReadout()
        /* LES PLANS DE PENTE suivent le seuil : ils sortent des mêmes lignes
           que les symboles, donc un drag sur la barre verte les repeint. */
        this.applySlopeRules()
        /* Recalculer le 2nd ordre : le seuil 1er ordre a changé → éléments au-dessus d'Otsu changent. */
        this.recomputeSecondOrder()
    }
    async recomputeSecondOrder(){
        if(!this.lastAnswer?.pairs?.length) return
        const table=await this.table()
        const cached=this._scoreOverlay
        if(!cached||!Number.isFinite(cached.otsuScore)) return
        /* Seuil EFFECTIF 1er ordre : manuel (scoreThreshold) sinon Otsu. */
        const effectiveThreshold=Number.isFinite(this.scoreThreshold)?this.scoreThreshold:cached.otsuScore
        const maxMultiple=this.parameters.secondOrderMaxMultiple??2
        const maxElements=this.parameters.secondOrderMaxElements??8
        this.detection2=scoreSecondOrder(this.detection,this.lastAnswer.pairs,table,effectiveThreshold,{maxMultiple,maxElements,dmBin:this._dmBinCache})
        console.log("[HoughTransformNode] recomputeSecondOrder done", {detection2Len:this.detection2?.length, effectiveThreshold, manual:this.scoreThreshold, otsu:cached.otsuScore})
        this.renderScoreGraph2()
        this.applySecondOrderRules()
        await this.updateSecondOrderOutput()
    }
    /* TOUT LE MOBILIER DU GRAPHE, REPEINT D'UN SEUL COUP : les BARRES
       (dégradé PAR BARRE — blanc opaque au sommet, #46BEFF à 50 % au milieu,
       #01287F transparent à la base ; un dégradé unique sur toute la hauteur
       de l'axe écraserait la falaise : les bons candidats vivent en bas de
       l'axe linéaire), les ÉTIQUETTES de symbole et la barre de SEUIL.

       UNE SEULE COUCHE DESSINÉE, `.score-overlay`, APRÈS g.trace : les
       barres y sont d'abord, puis le seuil par-dessus.
       Tout y est repeint à CHAQUE drawGraph — l'enveloppe posée à la
       création du plot — ce qui inclut le resize : c'est la condition pour
       que les étiquettes SUIVENT le cadrage, elles qui auparavant étaient
       posées une fois hors du chemin de redraw et restaient accrochées à
       d'anciens pixels pendant que les barres, elles, suivaient. */
    _paintScoreOverlay(){
        const cached=this._scoreOverlay
        if(!this.scorePlot?.graphSVG) return
        const anchor=this.scorePlot.graphSVG.select(".anchor")
        if(anchor.empty()) return
        let layer=anchor.select(".score-overlay")
        if(layer.empty()) layer=anchor.append("g").attr("class","score-overlay")
        /* PLUS DE CANDIDAT : la couche précédente ne doit pas survivre — le
           cache null est l'occasion de laver, pas de faire un no-op. */
        layer.selectAll("*").remove()
        if(!cached) return
        const zone=this.scorePlot.graphzone
        if(!(zone.width>0&&zone.height>0)) return
        const {xScale,yScale}=this.scorePlot.plotScales()
        const {rows,scores,lo,hi,n,threshold,otsuScore,goodSymbols}=cached
        /* <defs> must be appended (not selected-into-existence): d3's append
           on an empty selection creates nothing, leaving fill="url(#...)"
           dangling — SVG then refuses to paint the rect at all. Le motif et
           le commentaire viennent de MassCalculatorNode.drawPeakBars. */
        let defs=anchor.select("defs")
        if(defs.empty()) defs=anchor.append("defs")
        /* l'id porte l'id du SVG : les refs url(#…) se résolvent dans tout le
           document, deux plots ne doivent pas répondre au même (règle posée
           par Plot2D.instanceCounter). */
        const gradId=`score-bar-gradient-${this.scorePlot.graphSVG.attr("id")}`
        let gradient=defs.select(`#${gradId}`)
        if(gradient.empty()){
            gradient=defs.append("linearGradient")
                .attr("id",gradId)
                .attr("x1","0%").attr("x2","0%")
                .attr("y1","0%").attr("y2","100%")
            gradient.append("stop").attr("offset","0%").attr("stop-color","#ffffff").attr("stop-opacity","1")
            gradient.append("stop").attr("offset","50%").attr("stop-color","#46BEFF").attr("stop-opacity","0.5")
            gradient.append("stop").attr("offset","100%").attr("stop-color","#01287F").attr("stop-opacity","0")
        }
        const width=Math.max(1,Math.min(6,Math.floor(80/Math.max(n,1))))
        const base=yScale(lo)
        for(let i=0;i<n;i++){
            const top=yScale(scores[i])
            layer.append("rect")
                .attr("x",xScale(i)-width/2)
                .attr("y",top)
                .attr("width",width)
                .attr("height",Math.max(0,base-top))
                .attr("fill",`url(#${gradId})`)
        }
        const xRight=xScale(n-1)+12
        /* LA BARRE DE SEUIL, VERTE, DÉPLAÇABLE : quand la main a bougé le
           seuil, l'OTSU reste affiché en pointillé — l'endroit où « Guess »
           renverrait la barre, et la distance entre la coupure subie et la
           coupure devinée. */
        if(Number.isFinite(otsuScore)&&otsuScore!==threshold){
            const oy=yScale(otsuScore)
            layer.append("line")
                .attr("x1",0).attr("x2",zone.width)
                .attr("y1",oy).attr("y2",oy)
                .attr("stroke",OTSU_COLOR)
                .attr("stroke-width",1)
                .attr("stroke-dasharray","4 3")
                .attr("opacity",0.4)
            layer.append("text")
                .attr("class","score-line-label")
                .attr("x",xRight)
                .attr("y",oy+3)
                .attr("text-anchor","start")
                .attr("font-size","9px")
                .attr("fill",OTSU_COLOR)
                .attr("opacity",0.6)
                .attr("font-family","ui-monospace, monospace")
                .text("otsu")
        }
        if(Number.isFinite(threshold)){
            const y=yScale(threshold)
            layer.append("line")
                .attr("x1",0).attr("x2",zone.width)
                .attr("y1",y).attr("y2",y)
                .attr("stroke",OTSU_COLOR)
                .attr("stroke-width",2)
            /* LA POIGNÉE, à gauche : ce que la souris prend — un repère de
               prise visible sur une ligne de 2 px, qui suit le pointeur. */
            layer.append("path")
                .attr("d",`M0,${y-4} L8,${y} L0,${y+4} Z`)
                .attr("fill",OTSU_COLOR)
            layer.append("text")
                .attr("class","score-line-label")
                .attr("x",xRight)
                .attr("y",y+3)
                .attr("text-anchor","start")
                .attr("font-size","9px")
                .attr("fill",OTSU_COLOR)
                .attr("font-family","ui-monospace, monospace")
                .text(`seuil ${threshold.toPrecision(3)} — ${goodSymbols.length?goodSymbols.join(" "):"aucun"}`)
        }
        /* LE SYMBOLE DE L'ÉLÉMENT au sommet de sa barre — en pâle (50 %)
           sous le seuil EN VIGUEUR : le candidat reste lisible comme
           contexte (c'est un rang affiché), sans rivaliser avec la classe
           « bonne ». */
        for(let i=0;i<n;i++){
            const x=xScale(i)
            const y=yScale(scores[i])
            layer.append("text")
                .attr("class","score-label")
                .attr("x",x)
                .attr("y",y-5)
                .attr("text-anchor","middle")
                .attr("font-size","9px")
                .attr("fill","rgba(255,255,255,0.9)")
                .attr("opacity",Number.isFinite(threshold)&&scores[i]<threshold?0.5:1)
                .attr("font-family","ui-monospace, monospace")
                .text(rowLabel(rows[i]))
        }
    }
    /* LA MAIN SUR LE SEUIL : pointerdown dans le graphe = le seuil SAUTE à
       la hauteur du pointeur puis le suit jusqu'au relâchement. Le motif
       (teleport + écouteurs window) vient de TrimmerNode.handleTrimPointerDown
       — et pour la même raison : les QUATRE sorties (up, cancel, blur, et
       pointercancel du tactile) doivent toutes désengager, sinon un drag
       interrompu laisse des écouteurs accrochés à window pour le reste de la
       session, en train de repeindre un nœud peut-être détruit. */
    handleScorePointerDown(event){
        if(event.button!==undefined&&event.button!==0) return
        const cached=this._scoreOverlay
        if(!cached||!this.scorePlot?.graphSVG) return
        const plot=this.scorePlot
        const rect=plot.container.getBoundingClientRect()
        const zone=plot.graphzone
        if(!(zone.width>0&&zone.height>0)) return
        const margins=plot.parameters.margins
        const {yScale}=plot.plotScales()
        const {lo,hi}=cached
        /* pixel → valeur : le pointeur projeté sur l'axe Y, clampé dans le
           domaine épinglé — on ne choisit pas un seuil hors des scores. */
        const toThreshold=(clientY)=>{
            const pixel=Math.min(Math.max(clientY-rect.top-margins.top,0),zone.height)
            return Math.min(Math.max(yScale.invert(pixel),lo),hi)
        }
        event.preventDefault()
        this.scoreThreshold=toThreshold(event.clientY)
        this.renderScoreGraph()
        const stopDrag=()=>{
            window.removeEventListener("pointermove",onMove)
            window.removeEventListener("pointerup",stopDrag)
            window.removeEventListener("pointercancel",stopDrag)
            window.removeEventListener("blur",stopDrag)
            this._scoreDragCleanup=null
            this.updateSecondOrderOutput()
        }
        const onMove=(moveEvent)=>{
            this.scoreThreshold=toThreshold(moveEvent.clientY)
            this.renderScoreGraph()
        }
        this._scoreDragCleanup=stopDrag
        window.addEventListener("pointermove",onMove)
        window.addEventListener("pointerup",stopDrag)
        window.addEventListener("pointercancel",stopDrag)
        window.addEventListener("blur",stopDrag)
    }
    /* LE SEUIL REDEVIENT CE QUE LES DONNÉES DISENT : null = suivre l'Otsu
       au prochain paint. */
    guessScoreThreshold(){
        this.scoreThreshold=null
        this.renderScoreGraph()
        this.updateSecondOrderOutput()
    }
    /* CE QUE LA LECTURE DIT DU SEUIL, à côté du bouton Guess : l'Otsu quand
       il est suivi, la valeur à la main ET l'Otsu de référence quand le
       seuil a été déplacé — sinon on compare à l'aveugle. */
    updateThresholdReadout(){
        if(!this.thresholdReadout) return
        const cached=this._scoreOverlay
        if(!cached||!Number.isFinite(cached.threshold)){
            this.thresholdReadout.textContent="aucun seuil"
            return
        }
        const fmt=(value)=>value.toPrecision(3)
        const names=(cached.goodSymbols??[]).join(" ")||"aucun"
        this.thresholdReadout.textContent=cached.otsuScore!==cached.threshold
            ?`seuil ${fmt(cached.threshold)} · otsu ${fmt(cached.otsuScore)} · ${names}`
            :`otsu ${fmt(cached.threshold)} · ${names}`
    }
    /* SECOND ORDER — même pattern que le premier ordre, sur les groupes
       synthétiques. */
    renderScoreGraph2(){
        if(!this.scorePlot2) return
        const all=this.detection2??[]
        console.log("[HoughTransformNode] renderScoreGraph2 called", {hasPlot2:!!this.scorePlot2, allLen:all.length, wrapperH:this.scoreWrapper2?.clientHeight})
        if(!all.length){
            this._scoreOverlay2=null
            this.scorePlot2.setTraces([])
            this.scorePlot2.drawGraph()
            this.updateThresholdReadout2()
            return
        }
        const cutoffs=scoreCutoffs(all)
        const otsuScore=cutoffs?.otsu?.score??null
        let threshold=Number.isFinite(this.scoreThreshold2)?this.scoreThreshold2:otsuScore
        let rows=all
        let nGood=0
        if(cutoffs?.otsu){
            nGood=cutoffs.otsu.nGood
            rows=all.slice(0,Math.min(all.length,3*nGood))
        }
        const scores=rows.map(r=>Math.max(r.score,0))
        const n=rows.length
        let lo=0
        let hi=Math.max(...scores)
        if(!(hi>lo)) hi=lo+1
        if(threshold!==null){
            threshold=Math.min(Math.max(threshold,lo),hi)
            if(this.scoreThreshold2!==null) this.scoreThreshold2=threshold
        }
        const activeGood=threshold===null?all.length:all.filter(r=>r.score>=threshold).length
        const goodSymbols=Number.isFinite(threshold)
            ?rows.filter((r,i)=>scores[i]>=threshold).map(r=>r.symbol)
            :[]
        this._scoreOverlay2={rows,scores,lo,hi,n,threshold,otsuScore,nGood:activeGood,goodSymbols}
        this.scorePlot2.setTraces([])
        this.scorePlot2.parameters.axis.bottom.autoDomain=false
        this.scorePlot2.parameters.axis.bottom.domain=[-0.5,n-0.5]
        this.scorePlot2.parameters.axis.bottom.label="rank"
        this.scorePlot2.parameters.axis.bottom.scale="linear"
        this.scorePlot2.parameters.axis.left.autoDomain=false
        this.scorePlot2.parameters.axis.left.domain=[lo,hi]
        this.scorePlot2.parameters.axis.left.label="score"
        this.scorePlot2.parameters.axis.left.scale="linear"
        this.scorePlot2.drawGraph()
        this.updateThresholdReadout2()
        this.applySecondOrderRules()
    }
    _paintScoreOverlay2(){
        const cached=this._scoreOverlay2
        if(!this.scorePlot2?.graphSVG) return
        const anchor=this.scorePlot2.graphSVG.select(".anchor")
        if(anchor.empty()) return
        let layer=anchor.select(".score-overlay")
        if(layer.empty()) layer=anchor.append("g").attr("class","score-overlay")
        layer.selectAll("*").remove()
        if(!cached) return
        const zone=this.scorePlot2.graphzone
        if(!(zone.width>0&&zone.height>0)) return
        const {xScale,yScale}=this.scorePlot2.plotScales()
        const {rows,scores,lo,hi,n,threshold,otsuScore,goodSymbols}=cached
        let defs=anchor.select("defs")
        if(defs.empty()) defs=anchor.append("defs")
        const gradId=`score-bar-gradient-${this.scorePlot2.graphSVG.attr("id")}`
        let gradient=defs.select(`#${gradId}`)
        if(gradient.empty()){
            gradient=defs.append("linearGradient")
                .attr("id",gradId)
                .attr("x1","0%").attr("x2","0%")
                .attr("y1","0%").attr("y2","100%")
            gradient.append("stop").attr("offset","0%").attr("stop-color","#ffffff").attr("stop-opacity","1")
            gradient.append("stop").attr("offset","50%").attr("stop-color","#46BEFF").attr("stop-opacity","0.5")
            gradient.append("stop").attr("offset","100%").attr("stop-color","#01287F").attr("stop-opacity","0")
        }
        const width=Math.max(1,Math.min(6,Math.floor(80/Math.max(n,1))))
        const base=yScale(lo)
        for(let i=0;i<n;i++){
            const top=yScale(scores[i])
            layer.append("rect")
                .attr("x",xScale(i)-width/2)
                .attr("y",top)
                .attr("width",width)
                .attr("height",Math.max(0,base-top))
                .attr("fill",`url(#${gradId})`)
        }
        const xRight=xScale(n-1)+12
        if(Number.isFinite(otsuScore)&&otsuScore!==threshold){
            const oy=yScale(otsuScore)
            layer.append("line")
                .attr("x1",0).attr("x2",zone.width)
                .attr("y1",oy).attr("y2",oy)
                .attr("stroke",OTSU_COLOR)
                .attr("stroke-width",1)
                .attr("stroke-dasharray","4 3")
                .attr("opacity",0.4)
            layer.append("text")
                .attr("class","score-line-label")
                .attr("x",xRight)
                .attr("y",oy+3)
                .attr("text-anchor","start")
                .attr("font-size","9px")
                .attr("fill",OTSU_COLOR)
                .attr("opacity",0.6)
                .attr("font-family","ui-monospace, monospace")
                .text("otsu")
        }
        if(Number.isFinite(threshold)){
            const y=yScale(threshold)
            layer.append("line")
                .attr("x1",0).attr("x2",zone.width)
                .attr("y1",y).attr("y2",y)
                .attr("stroke",OTSU_COLOR)
                .attr("stroke-width",2)
            layer.append("path")
                .attr("d",`M0,${y-4} L8,${y} L0,${y+4} Z`)
                .attr("fill",OTSU_COLOR)
            layer.append("text")
                .attr("class","score-line-label")
                .attr("x",xRight)
                .attr("y",y+3)
                .attr("text-anchor","start")
                .attr("font-size","9px")
                .attr("fill",OTSU_COLOR)
                .attr("font-family","ui-monospace, monospace")
                .text(`seuil ${threshold.toPrecision(3)} — ${goodSymbols.length?goodSymbols.join(" "):"aucun"}`)
        }
        for(let i=0;i<n;i++){
            const x=xScale(i)
            const y=yScale(scores[i])
            layer.append("text")
                .attr("class","score-label")
                .attr("x",x)
                .attr("y",y-5)
                .attr("text-anchor","middle")
                .attr("font-size","9px")
                .attr("fill","rgba(255,255,255,0.9)")
                .attr("opacity",Number.isFinite(threshold)&&scores[i]<threshold?0.5:1)
                .attr("font-family","ui-monospace, monospace")
                .text(rows[i].symbol)
        }
    }
    handleScorePointerDown2(event){
        if(event.button!==undefined&&event.button!==0) return
        const cached=this._scoreOverlay2
        if(!cached||!this.scorePlot2?.graphSVG) return
        const plot=this.scorePlot2
        const rect=plot.container.getBoundingClientRect()
        const zone=plot.graphzone
        if(!(zone.width>0&&zone.height>0)) return
        const margins=plot.parameters.margins
        const {yScale}=plot.plotScales()
        const {lo,hi}=cached
        const toThreshold=(clientY)=>{
            const pixel=Math.min(Math.max(clientY-rect.top-margins.top,0),zone.height)
            return Math.min(Math.max(yScale.invert(pixel),lo),hi)
        }
        event.preventDefault()
        this.scoreThreshold2=toThreshold(event.clientY)
        this.renderScoreGraph2()
        const stopDrag=()=>{
            window.removeEventListener("pointermove",onMove)
            window.removeEventListener("pointerup",stopDrag)
            window.removeEventListener("pointercancel",stopDrag)
            window.removeEventListener("blur",stopDrag)
            this._scoreDragCleanup2=null
            this.updateSecondOrderOutput()
        }
        const onMove=(moveEvent)=>{
            this.scoreThreshold2=toThreshold(moveEvent.clientY)
            this.renderScoreGraph2()
        }
        this._scoreDragCleanup2=stopDrag
        window.addEventListener("pointermove",onMove)
        window.addEventListener("pointerup",stopDrag)
        window.addEventListener("pointercancel",stopDrag)
        window.addEventListener("blur",stopDrag)
    }
    guessScoreThreshold2(){
        this.scoreThreshold2=null
        this.renderScoreGraph2()
        this.updateSecondOrderOutput()
    }
    /* Fast update of 2nd order output + child resolve, without re-running Hough transform. */
    async updateSecondOrderOutput(){
        this.outputs[0] = await this.buildSecondOrderOutput()
        this.buildNetworkOutputs(this.lastAnswer,this._lastNetworkCore)
        this.resolveChildren()
    }
    updateThresholdReadout2(){
        if(!this.thresholdReadout2) return
        const cached=this._scoreOverlay2
        if(!cached||!Number.isFinite(cached.threshold)){
            this.thresholdReadout2.textContent="aucun seuil"
            return
        }
        const fmt=(value)=>value.toPrecision(3)
        const names=(cached.goodSymbols??[]).join(" ")||"aucun"
        this.thresholdReadout2.textContent=cached.otsuScore!==cached.threshold
            ?`seuil ${fmt(cached.threshold)} · otsu ${fmt(cached.otsuScore)} · ${names}`
            :`otsu ${fmt(cached.threshold)} · ${names}`
    }

    /* --- resolve ------------------------------------------------------ */
    /* THE KERNEL RUNS HERE, off the UI thread, and its answer may land after a
       newer resolve has started: every await is followed by the ticket check,
       so a stale reply is dropped instead of repainting an old grid over a new
       one. `startResolve` never REJECTS — a kernel failure becomes a status
       and a readout line, not an unhandled promise in somebody else's
       `.then()`. */
    async startResolve(){
        this.collectInputWaves()
        const run=++this.resolveRun
        this.kernelErrors=[]
        const core=this.collectedWaves.length?this.houghCore():new Float64Array(0)
        this._lastNetworkCore=core
        let answer=null
        if(this.collectedWaves.length){
            const {nx,ny}=this.gridSize()
            try{
                answer=await computePool.run("houghTransform",{
                    core,
                    params:{nx,ny,keep:Math.max(0,Math.trunc(this.parameters.keep)||0),
                        neighbours:Math.max(2,Math.trunc(this.parameters.neighbours)||12),
                        bandwidth:Number(this.parameters.bandwidth)||2,
                        bounds:this.bounds()}
                })
            }catch(err){
                if(run!==this.resolveRun) return
                this.kernelErrors=[err.message??String(err)]
            }
        }
        if(run!==this.resolveRun) return
        this.buildSurface(answer)
        /* LA REPONSE DU NOYEAU EST GARDÉE. Le profil de pente la relit pour la
           détection, et il n'y a pas de deuxième appel au noyau: le compter une
           fois de plus coûterait O(n²) sur tous les couples de pics pour
           retrouver un tableau que l'on avait déjà sous la main. */
        this.lastAnswer=answer
        /* Cache l'index binné des Δmasses pour le 2nd ordre (O(1) par candidat au lieu de O(N)). */
        if(answer?.pairs?.length){
            const flat=answer.pairs instanceof Float64Array?answer.pairs:Float64Array.from(answer.pairs)
            const dmBin=new Map()
            for(let i=0;i<flat.length/2;i++){
                const dm=flat[2*i+1]
                if(Number.isFinite(dm)&&dm>0){
                    const bin=Math.round(dm*100)
                    const arr=dmBin.get(bin)||[]
                    arr.push(dm)
                    dmBin.set(bin,arr)
                }
            }
            this._dmBinCache=dmBin
        }else{
            this._dmBinCache=null
        }
        this.setStatus(this.kernelErrors.length?"error"
            :this.collectedWaves.length?"resolved":"floating")
        this.applyTraces()
        /* LA DÉTECTION EST ASYNCRE, parce que la table l'est — et elle est donc
           distincte du resolve: le kernel a déjà sa réponse, l'interprétation
           peut arriver après. Le billet est revérifié à l'arrivée, sinon une
           détection lente repeindrait la liste par-dessus une résolution
           plus récente. */
        await this.detectElements()
        if(run!==this.resolveRun) return
        /* La détection ne fait plus que REPEINDRE le graphe de score — la
           liste texte a été retirée, le graphique porte les candidats. */
        this.renderScoreGraph()
        /* Second-order detection: synthetic groups from top 2 Otsu elements.
           Needs otsuScore from _scoreOverlay populated by renderScoreGraph(). */
        const table=await this.table()
        const pairs=this.lastAnswer?.pairs
        const otsuThreshold=this._scoreOverlay?.otsuScore
        if(table&&pairs?.length&&Number.isFinite(otsuThreshold)){
            const maxMultiple=this.parameters.secondOrderMaxMultiple??2
            const maxElements=this.parameters.secondOrderMaxElements??8
            this.detection2=scoreSecondOrder(this.detection,pairs,table,otsuThreshold,{maxMultiple,maxElements})
        }else{
            this.detection2=[]
        }
        if(run!==this.resolveRun) return
        this.renderScoreGraph2()
        this.applySecondOrderRules()
        /* Output selected 2nd order patterns as a FormulaCollection */
        this.outputs[0] = await this.buildSecondOrderOutput()
        /* LES DEUX SORTIES DE POINTS et le rapport : les paires qui soutiennent
           les motifs sélectionnés à la sortie 0, et le complément. Calculés
           APRÈS le seuil 2nd ordre, et recalculés par updateSecondOrderOutput
           à chaque changement de seuil. */
        this.buildNetworkOutputs(this.lastAnswer,core)
        this.renderReadout()
    }
    /* THE TWO POINT OUTPUTS AND THE QUANTITATIVE REPORT.

       Output 1 = input points that belong to the pairs identified as the
       2nd-order patterns emitted at output 0. A voting pair supports a selected
       pattern when its mass difference dm is within 0.01 Da of that pattern's
       candidate mass — the same tolerance scoreSecondOrder used to count the
       row. Only the two ORIGINAL point indices of each matching voting pair are
       marked, so this is not the whole voting network.

       Output 2 = every other input point: dropped by prepare (invalid mass or
       intensity, or cut by `keep`), or kept but in no pair supporting a selected
       pattern. Written per input wave, in the input order, with the input's own
       labels so a downstream plot keeps the axis meanings. The two sets
       PARTITION the input points — the report is computed from the same mask,
       so counts and intensity sums add up to the input totals. */
    buildNetworkOutputs(answer,core){
        const totalPoints=Math.floor((core?.length??0)/2)||0
        const pairRecords=answer?.pairs instanceof Float64Array?answer.pairs
            :Float64Array.from(answer?.pairs??[])
        const pairPoints=answer?.pairPoints instanceof Float64Array?answer.pairPoints
            :Float64Array.from(answer?.pairPoints??[])
        const alignedPairs=pairPoints.length>0&&pairPoints.length===pairRecords.length
        const cached=this._scoreOverlay2
        const selected=cached&&Number.isFinite(cached.threshold)&&this.detection2?.length
            ?cached.rows.filter(r=>Number.isFinite(r.score)&&r.score>=cached.threshold)
            :[]
        const selectedMasses=[...new Set(selected.map(r=>Number(r.mass))
            .filter(m=>Number.isFinite(m)))]
        const mask=new Float64Array(totalPoints)
        let patternPairs=0
        if(alignedPairs&&selectedMasses.length){
            const dmTol=0.01
            const bins=new Set()
            for(const mass of selectedMasses){
                const bin=Math.round(mass*100)
                bins.add(bin-1); bins.add(bin); bins.add(bin+1)
            }
            const pairCount=Math.floor(pairRecords.length/2)
            for(let k=0;k<pairCount;k++){
                const dm=pairRecords[2*k+1]
                if(!Number.isFinite(dm)||!bins.has(Math.round(dm*100))) continue
                let hit=false
                for(const mass of selectedMasses){
                    if(Math.abs(dm-mass)<=dmTol){hit=true;break}
                }
                if(!hit) continue
                patternPairs++
                const a=Math.trunc(pairPoints[2*k])
                const b=Math.trunc(pairPoints[2*k+1])
                if(a>=0&&a<totalPoints) mask[a]=1
                if(b>=0&&b<totalPoints) mask[b]=1
            }
        }
        let inputIntensity=0
        let networkIntensity=0
        let networkPoints=0
        for(let p=0;p<totalPoints;p++){
            const y=core[totalPoints+p]
            const value=Number.isFinite(y)?y:0
            inputIntensity+=value
            if(mask[p]>0){
                networkPoints++
                networkIntensity+=value
            }
        }
        const excludedPoints=totalPoints-networkPoints
        const excludedIntensity=inputIntensity-networkIntensity
        const fraction=(part,whole)=>whole>0?part/whole:null
        const prepared=Math.trunc(Number(answer?.prepared))||0
        this.networkReport={
            inputPoints:totalPoints,
            networkPoints,
            excludedPoints,
            inputIntensity,
            networkIntensity,
            excludedIntensity,
            pointFraction:fraction(networkPoints,totalPoints),
            excludedPointFraction:fraction(excludedPoints,totalPoints),
            intensityFraction:fraction(networkIntensity,inputIntensity),
            excludedIntensityFraction:fraction(excludedIntensity,inputIntensity),
            prepared,
            pairs:Math.trunc(Number(answer?.count))||0,
            patternPairs,
            selectedPatterns:selected.length
        }
        const usedWaves=[]
        const excludedWaves=[]
        let offset=0
        for(const source of this.collectedWaves){
            const n=Math.floor(source.core.length/2)
            const labels=Wave.normalizeLabels(source.labels,["mass","intensity"])
            const sourceName=source.metadata?.sourceName??source.metadata?.sourceWave??source.metadata?.title??`input ${usedWaves.length+excludedWaves.length}`
            const usedX=[],usedY=[],excludedX=[],excludedY=[]
            let waveIntensity=0
            let waveNetworkIntensity=0
            for(let i=0;i<n;i++){
                const x=source.core[i]
                const y=source.core[n+i]
                const value=Number.isFinite(y)?y:0
                waveIntensity+=value
                if(mask[offset+i]>0){
                    usedX.push(x); usedY.push(y)
                    waveNetworkIntensity+=value
                }else{
                    excludedX.push(x); excludedY.push(y)
                }
            }
            const makeWave=(xs,ys,role,selectedCount,selectedIntensity)=>{
                if(!xs.length) return null
                const wave=Wave.fromCoordinates(
                    Float64Array.from(xs),
                    Float64Array.from(ys),
                    {
                        title:`${this.title} (${role})`,
                        houghRole:role,
                        sourceName,
                        sourceWave:source.metadata?.title??null,
                        inputPoints:n,
                        selectedPoints:selectedCount,
                        selectedPointFraction:fraction(selectedCount,n),
                        selectedIntensityFraction:fraction(selectedIntensity,waveIntensity),
                        networkPoints,
                        inputPointsTotal:totalPoints,
                        networkPointFraction:this.networkReport.pointFraction,
                        networkIntensityFraction:this.networkReport.intensityFraction,
                        selectedPatterns:selected.length,
                        patternPairs
                    },
                    labels
                )
                wave.touch()
                return wave
            }
            const usedWave=makeWave(usedX,usedY,"pattern points",usedX.length,waveNetworkIntensity)
            if(usedWave) usedWaves.push(usedWave)
            const excludedWave=makeWave(excludedX,excludedY,"excluded points",
                excludedX.length,waveIntensity-waveNetworkIntensity)
            if(excludedWave) excludedWaves.push(excludedWave)
            offset+=n
        }
        this.outputs[1]=usedWaves
        this.outputs[2]=excludedWaves
        this.renderReadout()
    }
    /* ONE FLAT [masses…, intensities…] CORE — the layout `houghPrepare` splits
in half. A single XY wave is already columnar that way, but concatenating
        N wave cores would interleave the two planes, so the halves are rebuilt
        per wave through `index()`, the only accessor the layout guarantees. */
    houghCore(){
        let total=0
        for(const wave of this.collectedWaves) total+=Math.floor(wave.core.length/2)
        const core=new Float64Array(total*2)
        let offset=0
        for(const wave of this.collectedWaves){
            const n=Math.floor(wave.core.length/2)
            // Wave layout for dims [n,2] is [x0..xn-1, y0..yn-1]; cum=[1,n]
            // So index(i,0)=i, index(i,1)=n+i — avoid function call in hot loop
            const half=wave.core
            for(let i=0;i<n;i++){
                core[offset+i]=half[i]
                core[total+offset+i]=half[n+i]
            }
            offset+=n
        }
        return core
    }
    /* THE GRID SIZE, clamped ONCE: the kernel returns a grid sized by the nx/ny
       it was given, and buildSurface must slice it with the SAME numbers — two
       independent clamps that ever disagree would turn into a wrong-length
       grid (or worse, a silently transposed one). */
    gridSize(){
        return {
            nx:Math.max(2,Math.trunc(this.parameters.gridX)||64),
            ny:Math.max(2,Math.trunc(this.parameters.gridY)||48)
        }
    }
    collectInputWaves(){
        const {waves,skipped}=wavesFromInput(this.inputs[0])
        const accepted=[]
        for(const wave of waves){
            //the accumulator is a relation between peaks, so only an XY wave
            //means anything on this input
            if(wave.degree===2&&wave.dims[1]===2){
                accepted.push(wave)
            }
        }
        this.collectedWaves=accepted
        this.skippedInputs=skipped+(waves.length-accepted.length)
        return accepted
    }
    /* The grid, as a 3-column Wave: dims [gridX, gridY, 3], x and y on
       [-1,1], z whatever the kernel produced. Built through the canonical
       `index()` helper so the Wave owns the layout and the geometry is derived
       from it, never the other way round.

       THE KERNEL ORDERS ITS GRID CELL(y)*nx+CELL(x) — slope across x,
       intercept up y — which is this very loop: cell (ix,iy) reads
       grid[iy*nx+ix]. A missing or wrong-length grid (<2 usable peaks, stale
       wasm, a recorded failure) is written as zeros, and the metadata says
       WHICH case it is: a flat surface must never pass for "no relation
       found" without the readout naming the refusal. */
    buildSurface(answer=null){
        const {nx,ny}=this.gridSize()
        const grid=answer?.grid
        const usable=grid instanceof Float64Array&&grid.length===nx*ny
        const prepared=Math.trunc(Number(answer?.prepared))||0
        const pairs=Math.trunc(Number(answer?.count))||0
        const wave=new Wave(nx,ny,3)
        wave.labels=Wave.normalizeLabels(["slope","intercept","intensity"])
        let zMin=Infinity
        let zMax=-Infinity
        for(let iy=0;iy<ny;iy++){
            const v=(iy/(ny-1))*2-1
            for(let ix=0;ix<nx;ix++){
                const u=(ix/(nx-1))*2-1
                const z=usable?grid[iy*nx+ix]:0
                if(z<zMin) zMin=z
                if(z>zMax) zMax=z
                wave.core[wave.index(ix,iy,0)]=u
                wave.core[wave.index(ix,iy,1)]=v
                wave.core[wave.index(ix,iy,2)]=z
            }
        }
        if(!(zMax>zMin)) zMax=zMin+1
        wave.metadata={
            title:`${this.title} (Hough surface)`,
            "hough-surface":true,
            nx,
            ny,
            zMin,
            zMax,
            domain:"[-1,1]^2",
            bounds:[...this.bounds()],
            source:usable?"kernel (computePool houghTransform)"
                :this.kernelErrors.length?`kernel error: ${this.kernelErrors[0]}`
                :answer?"kernel refused the inputs"
                :"no kernel run (no usable input)",
            prepared,
            pairs,
            collected:this.collectedWaves.length
        }
        wave.touch()
        let points=0
        for(const w of this.collectedWaves) points+=Math.floor(w.core.length/2)
        this.surface={nx,ny,wave,zMin,zMax,prepared,pairs,points,bounds:this.bounds()}
        this.surfaceWave=wave
        return wave
    }
    setStatus(status){
        this.status=status
        dispatchEvent(this.events.broadcast.nodeStatusChanged.call(this,status))
    }

    /* Pushing the traces. Separate from buildSurface on purpose: height and
       colormap are TRACE OPTIONS, and changing them re-lays the same wave
       instead of rebuilding it — a 64x48 grid is cheap, but the separation is
       what keeps that true when the kernel makes it 600x600. */
    applyTraces(){
        if(!this.graph||!this.surfaceWave) return
        const traces=[]
        traces.push(new SurfaceTrace({
            id:"hough-surface",
            title:"Hough accumulator",
            wave:this.surfaceWave,
            options:{
                colormap:this.parameters.colormap,
                height:this.parameters.heightScale,
                scale:this.parameters.heightScaleLog?"log":"linear",
                //the data's own range, so a change of grid resolution cannot
                //shift what a colour means
                heightRange:[this.surface.zMin,this.surface.zMax]
            }
        }))
        if(this.parameters.showScatter){
            /* The SAME wave read as a cloud rather than a mesh: it exercises
               Scatter3DTrace on identical data, and shows that the two traces
               agree on the geometry. It is NOT the contributing peak pairs —
               those do not exist until the Rust kernel produces them, and
               claiming otherwise here would be a lie the readout repeats. */
            traces.push(new Scatter3DTrace({
                id:"hough-nodes",
                title:"grid nodes",
                wave:this.surfaceWave,
                options:{size:2,color:"#ffffff",stride:2,opacity:0.75}
            }))
        }
        this.graph.setTraces(traces)
        /* LES PLANS DE PENTE viennent du cache de score — même resolve que les
           traces, et requestOverlay repeint le calque sans toucher au GPU. */
        this.applySlopeRules()
    }

    /* --- persistence -------------------------------------------------- */
    summarizeState(){
        /* The (slope, intercept) box asked of the kernel and how many pairs
           its detection pass found. The surface grid stays out. */
        return {
            params:{
                grid:[this.parameters.gridX??null,this.parameters.gridY??null],
                slope:[this.parameters.slopeMin??null,this.parameters.slopeMax??null],
                intercept:[this.parameters.interceptMin??null,this.parameters.interceptMax??null]
            },
            result:{
                detections:Array.isArray(this.detection)?this.detection.length:null,
                inputPoints:this.networkReport?.inputPoints??null,
                networkPoints:this.networkReport?.networkPoints??null,
                excludedPoints:this.networkReport?.excludedPoints??null,
                pointFraction:this.networkReport?.pointFraction??null,
                intensityFraction:this.networkReport?.intensityFraction??null
            }
        }
    }

    serializeState(){
        return {
            gridX:this.parameters.gridX,
            gridY:this.parameters.gridY,
            heightScale:this.parameters.heightScale,
            heightScaleLog:this.parameters.heightScaleLog,
            keep:this.parameters.keep,
            neighbours:this.parameters.neighbours,
            bandwidth:this.parameters.bandwidth,
            signatureCharges:[...this.parameters.signatureCharges],
            isotopeGaps:this.parameters.isotopeGaps,
            colormap:this.parameters.colormap,
            showScatter:this.parameters.showScatter,
            slopeMin:this.parameters.slopeMin,
            slopeMax:this.parameters.slopeMax,
            interceptMin:this.parameters.interceptMin,
            interceptMax:this.parameters.interceptMax,
            secondOrderMaxMultiple:this.parameters.secondOrderMaxMultiple,
            secondOrderMaxElements:this.parameters.secondOrderMaxElements,
            plot:this.graph?.serializeState?.()??null
        }
    }
    restoreState(state){
        if(!state) return
        for(const key of ["gridX","gridY","heightScale","keep","neighbours","bandwidth","slopeMin","slopeMax","interceptMin","interceptMax","isotopeGaps","secondOrderMaxMultiple","secondOrderMaxElements"]){
            if(Number.isFinite(state[key])) this.parameters[key]=state[key]
        }
        /* LES COLORMAPS SONT STOCKÉES EN MINUSCULES : une session d'avant
           (« Tcherenkov », « glow ») est remise à plat au chargement. */
        if(typeof state.colormap==="string") this.parameters.colormap=state.colormap.toLowerCase()
        if(typeof state.showScatter==="boolean") this.parameters.showScatter=state.showScatter
        if(typeof state.heightScaleLog==="boolean") this.parameters.heightScaleLog=state.heightScaleLog
        if(Array.isArray(state.signatureCharges)&&state.signatureCharges.length){
            this.parameters.signatureCharges=state.signatureCharges
                .map(v=>Math.trunc(Number(v)))
                .filter(v=>Number.isFinite(v)&&v>=1&&v<=12)
        }
        if(this.gridXInput) this.gridXInput.value=this.parameters.gridX
        if(this.gridYInput) this.gridYInput.value=this.parameters.gridY
        if(this.slopeMinInput) this.slopeMinInput.value=this.parameters.slopeMin.toFixed(4)
        if(this.slopeMaxInput) this.slopeMaxInput.value=this.parameters.slopeMax.toFixed(4)
        if(this.interceptMinInput) this.interceptMinInput.value=this.parameters.interceptMin.toFixed(4)
        if(this.interceptMaxInput) this.interceptMaxInput.value=this.parameters.interceptMax.toFixed(4)
        if(this.keepInput) this.keepInput.value=this.parameters.keep
        if(this.neighboursInput) this.neighboursInput.value=this.parameters.neighbours
        if(this.bandwidthInput) this.bandwidthInput.value=this.parameters.bandwidth.toFixed(2)
        if(this.chargesInput) this.chargesInput.value=(this.parameters.signatureCharges??[1]).join(" ")
        if(this.mapInput) this.mapInput.value=this.parameters.colormap
        if(this.scaleInput) this.scaleInput.value=this.parameters.heightScaleLog?"log":"linear"
        if(this.scatterInput) this.scatterInput.checked=this.parameters.showScatter
        if(this.secondOrderMaxMultipleInput) this.secondOrderMaxMultipleInput.value=this.parameters.secondOrderMaxMultiple
        if(this.secondOrderMaxElementsInput) this.secondOrderMaxElementsInput.value=this.parameters.secondOrderMaxElements
        this.startResolve().then(()=>{
            /* The camera is restored AFTER the traces: framing needs the box,
               and the box only exists once there is something in the scene.
               It is BEST-EFFORT: a camera that refuses to restore must not
               take the session import down with it (the rejection would abort
               importSession, leaving every later node uncreated) nor skip the
               children's resolve. */
            try{ this.graph?.restoreState?.(state.plot) }catch(err){
                console.warn(`[${this.title}] camera restore skipped:`,err)
            }
            this.resolveChildren()
        })
    }
    suicide(options={}){
        /* LE DRAG ÉVENTUEL SE TERMINE ICI : pointerup n'arrivera peut-être
           plus jamais (le nœud meurt sous le doigt), et laisser les
           écouteurs window vivre, c'est repeindre un cadavre à chaque
           mouvement de souris. */
        this._scoreDragCleanup?.()
        this._scoreDragCleanup2?.()
        if(this.scorePlot){
            /* Plot2D n'a pas de dispose() : on retire ses écouteurs nommés
               et on détache son conteneur du DOM. */
            try{this.scorePlot.container.removeEventListener("wheel",this.scorePlot._onWheel)}catch(e){}
            try{this.scorePlot.container.removeEventListener("dblclick",this.scorePlot._onDblClick)}catch(e){}
            try{this.scorePlot.container.removeEventListener("mousedown",this.scorePlot._onMouseDown)}catch(e){}
            try{this.scorePlot.container.removeEventListener("pointerdown",this._onScorePointerDown)}catch(e){}
            if(this.scorePlot.zoomDrawFrame) cancelAnimationFrame(this.scorePlot.zoomDrawFrame)
            if(this.scorePlot.zoomGestureTimer) clearTimeout(this.scorePlot.zoomGestureTimer)
            this.scoreWrapper?.remove()
        }
        if(this.scorePlot2){
            try{this.scorePlot2.container.removeEventListener("wheel",this.scorePlot2._onWheel)}catch(e){}
            try{this.scorePlot2.container.removeEventListener("dblclick",this.scorePlot2._onDblClick)}catch(e){}
            try{this.scorePlot2.container.removeEventListener("mousedown",this.scorePlot2._onMouseDown)}catch(e){}
            try{this.scorePlot2.container.removeEventListener("pointerdown",this._onScorePointerDown2)}catch(e){}
            if(this.scorePlot2.zoomDrawFrame) cancelAnimationFrame(this.scorePlot2.zoomDrawFrame)
            if(this.scorePlot2.zoomGestureTimer) clearTimeout(this.scorePlot2.zoomGestureTimer)
            this.scoreWrapper2?.remove()
        }
        super.suicide(options)
    }
}
