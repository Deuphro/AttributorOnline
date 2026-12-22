import {NodeWithAccordion} from "../core/index.js"
import {SOCKET} from "../socketTypes.js"
import {CE,stylize} from "../util.js"
import {computePool} from "../workerPool.js"
import {wavesFromInput} from "../utils/index.js"
import {
    buildMzmlRequest,
    describeStream,
    streamsFromWaves
} from "../mzmlOntology.js"

/* -------------------------------------------------------------------------
   MZMLExportNode — la surface d'export « par lien ».

   C'est un SINK : aucune sortie. L'utilisateur branche une ou plusieurs sorties
   spectrales sur son entrée unique (multiplexée), le nœud collecte les Waves via
   wavesFromInput et les propose à l'export. Aucun nœud PRODUCTEUR de spectre ne
   gagne de bouton : c'est ici, et seulement ici (plus la fenêtre globale), que
   l'export existe — décision produit explicite.

   L'encodage se fait dans le noyau Rust mzmlEncode (XML + base64 + little-endian).
   Ce nœud ne fait que rassembler, lister, laisser cocher, puis déclencher et
   télécharger. Les ontologies PSI-MS sont décidées dans mzmlOntology.js.
   ------------------------------------------------------------------------- */
export class MZMLExportNode extends NodeWithAccordion{
    static menuTitle="mzML Export"
    static socketTypes={
        inputs:[SOCKET.WAVE],
        outputs:[]
    }
    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        super(title,[[]],[],origin,destinationFlow,position)
        this.status="floating"
        this.parameters.enabled=true
        this.parameters.compression="none"
        this.parameters.precision=64
        this.parameters.fileName="attributor.mzML"
        /* La sélection par Wave, tenue hors de `parameters` : elle suit les
           câbles, pas les réglages. Une Wave qui revient après un re-resolve
           garde la case qu'elle avait. */
        this.enabledByWave=new Map()
        this.inputWaves=[]
        this.skippedInputs=0
        this.exporting=false
        this.lastDiagnostics=[]
        const anchors=this.DOMelt.querySelectorAll(".input.anchor")
        if(anchors[0]){
            anchors[0].innerHTML="<title>Wave outputs to export (multiplexed)</title>"
        }
    }

    /* Un SINK ne publie rien : il lit, il liste, il exporte. `startResolve` est
       le nom que le graphe appelle ; on y fait la collecte. */
    async startResolve(){
        const {waves,skipped}=wavesFromInput(this.inputs[0])
        this.inputWaves=waves
        this.skippedInputs=skipped
        this.status=waves.length?"resolved":"floating"
        this.renderAccordion()
    }

    waveEnabled(wave){
        return this.enabledByWave.get(wave)!==false
    }

    setWaveEnabled(wave,enabled){
        this.enabledByWave.set(wave,enabled)
    }

    selectedWaves(){
        return this.inputWaves.filter(wave=>this.waveEnabled(wave))
    }

    renderAccordion(){
        if(!this.accordion){
            return
        }
        this.accordion.DOMelt.content.replaceChildren()
        this.accordion.setSizingMode("content")
        const root=CE("div",{style:{display:"grid",gap:"10px",padding:"12px",fontSize:"13px"}},[])
        this.accordion.DOMelt.content.appendChild(root)

        root.appendChild(CE("div",{style:{fontSize:"13px",color:"#c9d2e0",lineHeight:"1.4"}},[
            "Wave outputs to export (multiplexed). Check the streams to include, then export a single mzML file."
        ]))

        if(!this.inputWaves.length){
            root.appendChild(CE("div",{style:{color:"#8592a6",fontSize:"13px",padding:"6px 0"}},[
                "No Wave connected. Link one or more spectrum outputs to this node's input."
            ]))
            if(this.skippedInputs){
                root.appendChild(this.diagnosticBadge(
                    `${this.skippedInputs} linked value(s) were not Waves and were ignored.`))
            }
            return
        }

        const list=CE("div",{style:{display:"grid",gap:"4px",maxHeight:"320px",overflow:"auto"}},[])
        const streams=this.streamsForAccordion()
        streams.forEach((entry,index)=>{
            list.appendChild(this.renderRow(entry,index))
        })
        root.appendChild(list)

        const selected=this.selectedWaves().length
        root.appendChild(CE("div",{style:{color:"#8592a6",fontSize:"13px"}},[
            `${this.inputWaves.length} wave(s) · ${selected} selected`
        ]))

        root.appendChild(this.renderControls())
        root.appendChild(this.renderExportButton())

        if(this.lastDiagnostics.length){
            const diag=CE("div",{style:{display:"grid",gap:"3px"}},[])
            for(const message of this.lastDiagnostics){
                diag.appendChild(this.diagnosticBadge(message))
            }
            root.appendChild(diag)
        }
    }

    /* Le sink n'a pas d'`outputs` : on part de ses `inputWaves` collectées, en
       réutilisant l'entrée d'inventaire standard (kind/reason/params/ontologies). */
    streamsForAccordion(){
        return streamsFromWaves(this.inputWaves, this)
    }

    renderRow(entry,index){
        const enabled=this.waveEnabled(entry.wave)
        const checkbox=CE("input",{
            type:"checkbox",
            checked:enabled,
            style:{marginTop:"2px"},
            handleChange:e=>{
                this.setWaveEnabled(entry.wave,e.target.checked)
                e.target.closest(".mzml-row")?.style.setProperty("opacity",e.target.checked?"1":"0.5")
            }
        })
        const info=CE("div",{style:{display:"grid",gap:"2px"}},[
            CE("div",{style:{fontWeight:"600",color:entry.valid?"#e6ebf2":"#ff9a9a",fontSize:"13px"}},[
                describeStream(entry)
            ]),
            CE("div",{style:{color:"#8592a6",fontSize:"13px"}},[
                `source: ${entry.source??"unknown"} · ${entry.nodeTitle}`
            ])
        ])
        if(entry.valid===false){
            info.appendChild(CE("div",{style:{color:"#ff9a9a",fontSize:"13px"}},[
                `not exportable: ${entry.reason}`
            ]))
        }
        const row=CE("label",{
            className:"mzml-row",
            style:{
                display:"grid",
                gridTemplateColumns:"auto 1fr",
                gap:"8px",
                padding:"6px 8px",
                border:"1px solid #2a3242",
                borderRadius:"6px",
                background:"#11151d",
                opacity:enabled?"1":"0.5",
                cursor:entry.valid?"pointer":"default"
            }
        },[checkbox,info])
        /* Une Wave invalide n'est pas sélectionnable : on la montre grisée pour
           que l'utilisateur voie POURQUOI elle ne part pas, mais on ne l'exporte
           jamais. */
        if(!entry.valid){
            checkbox.disabled=true
            checkbox.checked=false
            this.setWaveEnabled(entry.wave,false)
        }
        return row
    }

    renderControls(){
        const fileInput=CE("input",{
            type:"text",
            value:this.parameters.fileName,
            handleInput:e=>{this.parameters.fileName=e.target.value},
            style:{
                background:"#0b0e14",
                color:"#e6ebf2",
                border:"1px solid #2a3242",
                borderRadius:"5px",
                padding:"5px 8px",
                fontSize:"13px",
                width:"100%"
            }
        })
        const compression=CE("select",{
            value:this.parameters.compression,
            handleChange:e=>{this.parameters.compression=e.target.value},
            style:this.selectStyle()
        },[CE("option",{value:"none"},["no compression"])])
        const precision=CE("select",{
            value:String(this.parameters.precision),
            handleChange:e=>{this.parameters.precision=Number(e.target.value)},
            style:this.selectStyle()
        },[
            CE("option",{value:"64"},["64-bit float"]),
            CE("option",{value:"32"},["32-bit float"])
        ])
        return CE("div",{style:{display:"grid",gap:"6px"}},[
            this.labelled("File name",fileInput),
            CE("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"8px"}},[
                this.labelled("Compression",compression),
                this.labelled("Precision",precision)
            ])
        ])
    }

    labelled(text,control){
        return CE("label",{style:{display:"grid",gap:"3px",color:"#8592a6",fontSize:"13px"}},[
            text,
            control
        ])
    }

    selectStyle(){
        return {
            background:"#0b0e14",
            color:"#e6ebf2",
            border:"1px solid #2a3242",
            borderRadius:"5px",
            padding:"5px 8px",
            fontSize:"13px",
            width:"100%"
        }
    }

    renderExportButton(){
        const button=CE("button",{
            type:"button",
            handleClick:()=>this.exportSelected(),
            style:{
                background:"rgba(201,224,43,0.16)",
                color:"#c9e02b",
                border:"1px solid #495162",
                borderRadius:"6px",
                padding:"8px 12px",
                fontSize:"13px",
                cursor:this.exporting?"wait":"pointer"
            }
        },[this.exporting?"Encoding…":"Exporter .mzML"])
        button.disabled=this.exporting||this.selectedWaves().length===0
        return button
    }

    diagnosticBadge(message){
        return CE("div",{
            style:{
                border:"1px solid #5a3030",
                background:"#1c1216",
                color:"#ffb3b3",
                borderRadius:"5px",
                padding:"5px 8px",
                fontSize:"13px"
            }
        },[message])
    }

    async exportSelected(){
        if(this.exporting){
            return
        }
        const waves=this.selectedWaves()
        if(!waves.length){
            return
        }
        this.exporting=true
        this.lastDiagnostics=[]
        this.status="pending"
        this.renderAccordion()
        try{
            const request=buildMzmlRequest({
                software:{name:"AttributorOnline",version:"0.1.0"},
                waves,
                options:{precision:this.parameters.precision,compression:this.parameters.compression}
            })
            if(!request.spectra.length){
                this.lastDiagnostics=["No exportable spectrum among the selected waves."]
                this.status="resolved"
                return
            }
            const result=await computePool.run("mzmlEncode",request)
            const diagnostics=[...(request.skipped??[]).map(s=>`${s.title}: ${s.reason}`)]
            if(Array.isArray(result?.diagnostics)){
                diagnostics.push(...result.diagnostics)
            }
            this.lastDiagnostics=diagnostics
            this.download(result.bytes)
            this.status="resolved"
        }catch(error){
            console.error("[MZMLExportNode] export failed",error)
            this.lastDiagnostics=[`Export failed: ${error?.message??String(error)}`]
            this.status="error"
        }finally{
            this.exporting=false
            this.renderAccordion()
        }
    }

    download(bytes){
        const fileName=this.parameters.fileName||"attributor.mzML"
        const blob=new Blob([bytes],{type:"application/x-mzml"})
        const url=URL.createObjectURL(blob)
        const link=document.createElement("a")
        link.href=url
        link.download=fileName
        document.body.appendChild(link)
        link.click()
        link.remove()
        /* Révoquer tout de suite détacherait l'URL avant que le navigateur ait
           fini de lire le Blob sur certains moteurs : on laisse un tour. */
        setTimeout(()=>URL.revokeObjectURL(url),1000)
    }

    summarizeState(){
        /* The export target and how many waves are waiting on the input.
           The waves themselves never leave the node. */
        return {
            params:{
                fileName:this.parameters.fileName??null,
                compression:this.parameters.compression??null,
                precision:this.parameters.precision??null
            },
            result:{
                waves:Array.isArray(this.inputWaves)?this.inputWaves.length:0,
                enabled:Array.isArray(this.inputWaves)?this.inputWaves.reduce((sum,wave,index)=>sum+((this.enabledByWave?.get(wave)??this.parameters.enabled!==false)?1:0),0):0
            }
        }
    }

    serializeState(){
        return {
            enabled:!!this.parameters.enabled,
            compression:this.parameters.compression,
            precision:this.parameters.precision,
            fileName:this.parameters.fileName,
            status:this.status
        }
    }

    restoreState(state){
        if(!state){
            return
        }
        if(typeof state.enabled==="boolean"){
            this.parameters.enabled=state.enabled
        }
        if(state.compression==="none"||state.compression==="zlib"){
            this.parameters.compression=state.compression
        }
        if(state.precision===32||state.precision===64){
            this.parameters.precision=state.precision
        }
        if(typeof state.fileName==="string"){
            this.parameters.fileName=state.fileName
        }
        this.status=state.status??"floating"
        this.renderAccordion()
    }
}
