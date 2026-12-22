import {CE} from "../util.js"
import {Wave} from "../formats.js"
import {NodeWithAccordion} from "../core/index.js"
import {computePool} from "../workerPool.js"
import {SOCKET} from "../socketTypes.js"

// ---------------------------------------------------------------------------
//  MzmlImportNode – import .mzML files.
//
//  The XML scan and the base64 decode happen off the main thread through the
//  `mzmlParse` kernel: the WASM byte-twin `mzml_parse`
//  (XOP/rust-extension/src/mzml_parse.rs), or its pure-JS twin parseMzmlRaw
//  (scripts/mzmlParse.js) when no worker is available. Both are proven
//  byte-identical by scripts/mzmlParseParity.test.mjs. The numeric decode
//  (f32/f64/i32/i64, zlib) lives ONLY in finishSpectra, the same shared module
//  used by every path, so the endianness/rounding traps exist once. This node
//  only turns the flat spectra back into Waves.
//
//  A spectrum whose two arrays cannot be decoded is skipped and named in
//  result.skipped; a file with no readable spectrum is reported as an error
//  instead of an empty output that looks like success.
//
//  The mzML XML is the carrier of everything, so the raw text is kept for
//  round-trip persistence and re-parsed on restore.
// ---------------------------------------------------------------------------

async function parseMzml(text, {fileName = "", sourceWaveId = ""} = {}){
    if(typeof text !== "string" || !text.trim()){
        throw new Error("no mzML text to parse")
    }
    const result = await computePool.run("mzmlParse", {text, fileName, sourceWaveId})
    const spectra = result?.spectra ?? []
    if(!spectra.length){
        const reason = result?.skipped?.[0]?.reason
        throw new Error(`no readable spectrum in this mzML${reason ? ` (${reason})` : ""}`)
    }
    return spectra.map(spec => {
        const metadata = {
            title: spec.title || `${fileName || "mzML"} scan ${spec.scanNumber}`,
            sourceName: fileName || "mzML",
            fileName: fileName || "",
            scanNumber: spec.scanNumber,
            msLevel: spec.msLevel ?? 1,
            sourceWaveId: spec.sourceWaveId ?? `${sourceWaveId}:scan-${spec.scanNumber}`
        }
        if(Number.isFinite(spec.rt)) metadata.rt = spec.rt
        if(spec.polarity) metadata.polarity = spec.polarity
        return Wave.fromCoordinates(spec.mz, spec.intensity, metadata, ["m/z", "intensity"])
    })
}

export class MzmlImportNode extends NodeWithAccordion{
    static menuTitle = "mzML file"
    static socketTypes = {
        inputs: [],
        outputs: [SOCKET.WAVE]
    }
    constructor(title, origin, destinationFlow, position = {x:180, y:10}){
        super(title, [], [[]], origin, destinationFlow, position)
        /* The import state lives under parameters.mzml, NOT parameters.source.
           parameters.source is the shape sessionStore and createNodeForHistory
           reserve for the delimited-text / thermo / bruker nodes: it carries a
           binary `raw` and expects the node to have an `updateLabel`. Our
           payload is XML text, so putting it there made the local-session
           skeleton drop it (its whitelist only knows `raw`) and made the undo
           path call a missing updateLabel. serializeState/restoreState are the
           only carriers now. */
        this.parameters.mzml = {
            sourceWaveId: globalThis.crypto?.randomUUID?.() ?? `source-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            fileName: "",
            rawText: "",
            error: null
        }
        this._parsedText = null
        this._parsedWaves = null
    }
    // ---------------------------------------------------------------------
    // SERIALISATION (state persistence)
    summarizeState(){
        /* The file and how many spectra it decoded. The raw XML text is not
           summarised — it is the whole payload, and nothing there is a count. */
        const mzml=this.parameters?.mzml??{}
        return {
            params:{
                fileName:mzml.fileName||null
            },
            result:{
                spectra:Array.isArray(this._parsedWaves)?this._parsedWaves.length:0,
                error:mzml.error??null
            }
        }
    }

    serializeState(){
        return {
            source: {
                sourceWaveId: this.parameters.mzml.sourceWaveId,
                fileName: this.parameters.mzml.fileName,
                rawText: this.parameters.mzml.rawText ? Array.from(new TextEncoder().encode(this.parameters.mzml.rawText)) : undefined
            },
            status: this.status
        }
    }
    // ---------------------------------------------------------------------
    // RESTORE STATE
    restoreState(state){
        if(state?.source){
            const savedId = state.source.sourceWaveId
            this.parameters.mzml.sourceWaveId = savedId ?? this.parameters.mzml.sourceWaveId
            this.parameters.mzml.fileName = state.source.fileName ?? ""
            const raw = state.source.rawText
            if(typeof raw === "string"){
                this.parameters.mzml.rawText = raw
            }else if(raw){
                this.parameters.mzml.rawText = new TextDecoder().decode(new Uint8Array(raw))
            }else{
                this.parameters.mzml.rawText = ""
            }
        }
        this.status = state?.status ?? (this.parameters.mzml.fileName ? "resolved" : "floating")
        this.updateLabel(this.parameters.mzml.fileName)
        this.renderAccordion()
    }
    // ---------------------------------------------------------------------
    // RESOLUTION
    async startResolve(){
        const state = this.parameters.mzml
        if(!state.rawText){
            this._parsedText = null
            this._parsedWaves = null
            this.outputs[0] = []
            this.status = "floating"
            this.renderAccordion()
            return
        }
        this.status = "pending"
        try{
            if(this._parsedText !== state.rawText || !this._parsedWaves){
                this._parsedWaves = await parseMzml(state.rawText, {
                    fileName: state.fileName,
                    sourceWaveId: state.sourceWaveId
                })
                this._parsedText = state.rawText
            }
            this.outputs[0] = this._parsedWaves
            state.error = null
            this.status = "resolved"
        }catch(error){
            console.error("[MzmlImportNode] mzML parse failed", error)
            this.outputs[0] = []
            this._parsedText = null
            this._parsedWaves = null
            state.error = error?.message ?? String(error)
            this.status = "error"
        }
        this.renderAccordion()
    }
    // ---------------------------------------------------------------------
    // UI – node registration
    registered(e){
        const {caster} = e.detail.msg
        if(caster !== this || this.accordion){
            return
        }
        super.registered(e)
        this.renderAccordion()
    }
    // ---------------------------------------------------------------------
    // UI – accordion content
    renderAccordion(){
        if(!this.accordion) return
        const state = this.parameters.mzml
        this.accordion.DOMelt.content.replaceChildren()
        this.accordion.setSizingMode("content")
        const content = CE("div",{style:{display:"grid",gap:"8px",minHeight:"0"}},[])
        const dropzone = CE("div",{className:"dropzone",style:{padding:"20px",textAlign:"center",border:"2px dashed #555",borderRadius:"5px",cursor:"pointer"}},[])
        dropzone.addEventListener("dragover",e=>{e.preventDefault();dropzone.classList.add("dragover")})
        dropzone.addEventListener("dragleave",()=>dropzone.classList.remove("dragover"))
        dropzone.addEventListener("drop",e=>{
            e.preventDefault()
            dropzone.classList.remove("dragover")
            for(const file of e.dataTransfer.files) this.readFile(file)
        })
        const loader = CE("input",{type:"file",accept:".mzml",style:{display:"none"}},[])
        loader.addEventListener("change",(e)=>{for(const f of e.target.files) this.readFile(f); e.target.value=""})
        dropzone.addEventListener("click",()=>loader.click())
        content.appendChild(dropzone)
        if(state.fileName){
            content.appendChild(CE("div",{style:{fontSize:"13px",color:"#c9d2e0",marginTop:"6px"}},[
                `${state.fileName}`
            ]))
            if(state.error){
                content.appendChild(CE("div",{style:{fontSize:"13px",color:"#ffb3b3"}},[
                    `Parse error: ${state.error}`
                ]))
            }else if(this.outputs[0]?.length){
                const spectraCount = this.outputs[0].length
                const points = this.outputs[0].reduce((sum,wave)=>sum+(wave.dims?.[0] ?? 0),0)
                content.appendChild(CE("div",{style:{fontSize:"13px",color:"#9fd39f"}},[
                    `${spectraCount} spectra · ${points} points`
                ]))
            }
            content.appendChild(CE("button",{type:"button",handleClick:()=>{this.clear()},style:{marginTop:"6px",fontSize:"13px"}},["Clear"]))
        }
        this.accordion.DOMelt.content.appendChild(content)
    }


    // ---------------------------------------------------------------------
    // FILE READER
    readFile(file){
        if(!file) return
        const name = file.name
        if(!name.toLowerCase().endsWith(".mzml")) return
        const reader = new FileReader()
        reader.onload = ()=>{
            this.parameters.mzml.fileName = name
            this.parameters.mzml.rawText = reader.result
            this.parameters.mzml.error = null
            this._parsedText = null
            this._parsedWaves = null
            this.updateLabel(name)
            this.startResolve().then(()=>this.resolveChildren())
        }
        reader.readAsText(file)
    }
    // ---------------------------------------------------------------------
    // TITLE
    updateLabel(fileName){
        const label = fileName || "mzML file"
        this.title = label
        this.events.label = label
        const titleElement = this.DOMelt?.querySelector("#nodeTitle")
        if(titleElement) titleElement.textContent = label
        if(this.accordion){
            this.accordion.title = label
            const handler = this.accordion.DOMelt?.handler?.querySelector(".accordion.handler.label")
            if(handler) handler.textContent = label
        }
        this.fitWidthToTitle()
    }
    // ---------------------------------------------------------------------
    // STATUS helper
    setStatus(status){
        this.status = status
        dispatchEvent(this.events.broadcast.nodeStatusChanged.call(this,status))
    }
    // ---------------------------------------------------------------------
    clear(){
        this.parameters.mzml.fileName = ""
        this.parameters.mzml.rawText = ""
        this.parameters.mzml.error = null
        this._parsedText = null
        this._parsedWaves = null
        this.outputs[0] = []
        this.updateLabel("")
        this.setStatus("floating")
        this.renderAccordion()
    }
}
