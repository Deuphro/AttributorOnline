import {CE} from "../util.js"
import {Wave} from "../formats.js"
import {NodeWithAccordion} from "../core/index.js"
import {SOCKET} from "../socketTypes.js"

// ---------------------------------------------------------------------------
//  MzmlImportNode – import .mzML files.
//
//  Reads the XML, decodes the m/z and intensity binary arrays (base64,
//  32/64-bit float or integer, optional zlib) and publishes one Wave per
//  spectrum. A spectrum whose two arrays cannot be decoded is skipped; a file
//  with no readable spectrum is reported as an error instead of an empty
//  output that looks like success.
//
//  The mzML XML is the carrier of everything, so the raw text is kept for
//  round-trip persistence and re-parsed on restore.
// ---------------------------------------------------------------------------

const NS = {
    msLevel: "MS:1000511",
    scanStartTime: "MS:1000016",
    spectrumTitle: "MS:1000796",
    centroid: "MS:1000127",
    profile: "MS:1000128",
    positiveScan: "MS:1000130",
    negativeScan: "MS:1000129",
    mzArray: "MS:1000514",
    intensityArray: "MS:1000515",
    float32: "MS:1000521",
    float64: "MS:1000523",
    int32: "MS:1000519",
    int64: "MS:1000522",
    zlib: "MS:1000574",
    noCompression: "MS:1000576"
}

function elements(root, name){
    if(!root) return []
    const byNS = root.getElementsByTagNameNS?.("*", name)
    const list = byNS && byNS.length ? byNS : root.getElementsByTagName(name)
    return list ? [...list] : []
}

function findParam(params, accession){
    return params.find(param=>param.getAttribute("accession")===accession) ?? null
}

function hasParam(params, accession){
    return findParam(params, accession) !== null
}

function paramValue(params, accession){
    const param = findParam(params, accession)
    return param ? param.getAttribute("value") : null
}

function scanNumberFrom(spectrum, index){
    const id = spectrum.getAttribute("id") ?? ""
    const match = /scan=(\d+)/.exec(id)
    if(match) return Number(match[1])
    const indexAttr = Number.parseInt(spectrum.getAttribute("index"), 10)
    return Number.isFinite(indexAttr) ? indexAttr + 1 : index + 1
}

function scanTimeInMinutes(params){
    const value = Number(paramValue(params, NS.scanStartTime))
    if(!Number.isFinite(value)) return null
    const param = findParam(params, NS.scanStartTime)
    const unit = `${param.getAttribute("unitName") ?? ""} ${param.getAttribute("unitAccession") ?? ""}`.toLowerCase()
    if(unit.includes("second") || unit.includes("uo:0000010")) return value / 60
    return value
}

function polarityOf(params){
    if(hasParam(params, NS.positiveScan)) return "+"
    if(hasParam(params, NS.negativeScan)) return "-"
    return undefined
}

function base64ToBytes(text){
    const clean = (text ?? "").replace(/\s+/g, "")
    if(!clean) return new Uint8Array(0)
    const binary = atob(clean)
    const out = new Uint8Array(binary.length)
    for(let k = 0; k < binary.length; k++) out[k] = binary.charCodeAt(k)
    return out
}

async function inflateZlib(bytes){
    if(typeof globalThis.DecompressionStream !== "function"){
        throw new Error("zlib-compressed mzML needs DecompressionStream (use a recent browser)")
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))
    const buffer = await new Response(stream).arrayBuffer()
    return new Uint8Array(buffer)
}

function arrayLayout(params, expectedCount, byteLength){
    if(hasParam(params, NS.float32)) return {width: 4, kind: "f32"}
    if(hasParam(params, NS.float64)) return {width: 8, kind: "f64"}
    if(hasParam(params, NS.int32)) return {width: 4, kind: "i32"}
    if(hasParam(params, NS.int64)) return {width: 8, kind: "i64"}
    // No precision cvParam: infer from the payload length and the expected count.
    if(expectedCount > 0 && byteLength === expectedCount * 4) return {width: 4, kind: "f32"}
    if(expectedCount > 0 && byteLength === expectedCount * 8) return {width: 8, kind: "f64"}
    return byteLength % 8 === 0 ? {width: 8, kind: "f64"} : {width: 4, kind: "f32"}
}

function decodeValues(bytes, {width, kind}){
    const count = Math.floor(bytes.length / width)
    const out = new Float64Array(count)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for(let k = 0; k < count; k++){
        const offset = k * width
        if(kind === "f32") out[k] = view.getFloat32(offset, true)
        else if(kind === "f64") out[k] = view.getFloat64(offset, true)
        else if(kind === "i32") out[k] = view.getInt32(offset, true)
        else out[k] = Number(view.getBigInt64(offset, true))
    }
    return out
}

async function decodeArray(element, expectedCount){
    const params = elements(element, "cvParam")
    const binary = elements(element, "binary")[0]
    if(!binary) return null
    let bytes = base64ToBytes(binary.textContent)
    if(hasParam(params, NS.zlib)) bytes = await inflateZlib(bytes)
    return decodeValues(bytes, arrayLayout(params, expectedCount, bytes.length))
}

async function parseMzml(text, {fileName = "", sourceWaveId = ""} = {}){
    const documentNode = new DOMParser().parseFromString(text, "application/xml")
    if(elements(documentNode, "parsererror").length){
        throw new Error("the file is not valid XML")
    }
    const spectra = elements(documentNode, "spectrum")
    if(!spectra.length){
        throw new Error("no <spectrum> found in this mzML")
    }
    const waves = []
    const problems = []
    for(let index = 0; index < spectra.length; index++){
        const spectrum = spectra[index]
        const spectrumParams = elements(spectrum, "cvParam")
        const expectedCount = Number.parseInt(spectrum.getAttribute("defaultArrayLength"), 10) || 0
        let mz = null
        let intensity = null
        try{
            for(const arrayElement of elements(spectrum, "binaryDataArray")){
                const arrayParams = elements(arrayElement, "cvParam")
                if(hasParam(arrayParams, NS.mzArray)){
                    mz = await decodeArray(arrayElement, expectedCount)
                }else if(hasParam(arrayParams, NS.intensityArray)){
                    intensity = await decodeArray(arrayElement, expectedCount)
                }
            }
        }catch(error){
            problems.push(`spectrum ${index + 1}: ${error?.message ?? error}`)
            continue
        }
        if(!mz || !intensity) continue
        const count = Math.min(mz.length, intensity.length)
        if(!count) continue
        const scanNumber = scanNumberFrom(spectrum, index)
        const title = paramValue(spectrumParams, NS.spectrumTitle)
        const metadata = {
            title: title || `${fileName || "mzML"} scan ${scanNumber}`,
            sourceName: fileName || "mzML",
            fileName: fileName || "",
            scanNumber,
            msLevel: Number(paramValue(spectrumParams, NS.msLevel)) || 1,
            sourceWaveId: `${sourceWaveId}:scan-${scanNumber}`
        }
        const rt = scanTimeInMinutes(spectrumParams)
        if(rt !== null) metadata.rt = rt
        const polarity = polarityOf(spectrumParams)
        if(polarity) metadata.polarity = polarity
        waves.push(Wave.fromCoordinates(
            mz.length === count ? mz : mz.slice(0, count),
            intensity.length === count ? intensity : intensity.slice(0, count),
            metadata,
            ["m/z", "intensity"]
        ))
    }
    if(!waves.length){
        const detail = problems.length ? `: ${problems[0]}` : ""
        throw new Error(`no readable spectrum in this mzML${detail}`)
    }
    return waves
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
        const dropzone = CE("div",{className:"dropzone",style:{padding:"20px",textAlign:"center",border:"2px dashed #555",borderRadius:"5px",cursor:"pointer"}},[
            "Drop .mzML file here"
        ])
        dropzone.addEventListener("dragover",e=>{e.preventDefault();dropzone.classList.add("dragover")})
        dropzone.addEventListener("dragleave",()=>dropzone.classList.remove("dragover"))
        dropzone.addEventListener("drop",e=>{
            e.preventDefault()
            dropzone.classList.remove("dragover")
            for(const file of e.dataTransfer.files) this.readFile(file)
        })
        const loader = CE("input",{type:"file",accept:".mzml",style:{display:"none"}},[])
        loader.addEventListener("change",e=>{for(const f of e.target.files) this.readFile(f); e.target.value=""})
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
