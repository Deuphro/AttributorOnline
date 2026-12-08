/* -------------------------------------------------------------------------
   scripts/mzmlOntology.js — MODULE PUR (aucun DOM).

   Ce fichier porte TOUTES les décisions d'ontologie PSI-MS de l'export mzML :
   quel accession pour un format source, pour une étape de traitement, pour la
   polarité ; et la classification/inventaire des Waves du graphe. Le noyau
   Rust ne fait que SÉRIALISER ces décisions (escape XML, little-endian, base64) :
   c'est ici, sans build WASM, que la table est lisible et testable.

   RÈGLE : aucun accession n'est inventé. Chaque valeur ci-dessous a été
   vérifiée dans le fichier officiel psi-ms.obo
   (https://raw.githubusercontent.com/HUPO-PSI/psi-ms-CV/master/psi-ms.obo).
   Le tableau du prompt contenait plusieurs erreurs — MS:1000580 n'est PAS
   « mzML format » mais « MSn spectrum », MS:1000614 n'est PAS Thermo RAW mais
   « ProteinLynx Global Server » — elles sont corrigées ici, avec la valeur
   réellement présente dans l'OBO. Voir scripts/mzmlOntology.test.mjs.
   ------------------------------------------------------------------------- */
import {Wave} from "./formats.js"

/* ---- accessions vérifiées (psi-ms.obo) --------------------------------- */

export const CV = {
    mzMLFormat: {cvRef: "MS", accession: "MS:1000584", name: "mzML format"},
    mzArray: {cvRef: "MS", accession: "MS:1000514", name: "m/z array"},
    intensityArray: {cvRef: "MS", accession: "MS:1000515", name: "intensity array"},
    float32: {cvRef: "MS", accession: "MS:1000521", name: "32-bit float"},
    float64: {cvRef: "MS", accession: "MS:1000523", name: "64-bit float"},
    noCompression: {cvRef: "MS", accession: "MS:1000576", name: "no compression"},
    zlib: {cvRef: "MS", accession: "MS:1000574", name: "zlib compression"},
    msLevel: {cvRef: "MS", accession: "MS:1000511", name: "ms level"},
    scanStartTime: {cvRef: "MS", accession: "MS:1000016", name: "scan start time"},
    centroid: {cvRef: "MS", accession: "MS:1000127", name: "centroid spectrum"},
    profile: {cvRef: "MS", accession: "MS:1000128", name: "profile spectrum"},
    spectrumTitle: {cvRef: "MS", accession: "MS:1000796", name: "spectrum title"},
    positiveScan: {cvRef: "MS", accession: "MS:1000130", name: "positive scan"},
    negativeScan: {cvRef: "MS", accession: "MS:1000129", name: "negative scan"},
    conversionToMzml: {cvRef: "MS", accession: "MS:1000544", name: "Conversion to mzML"},
    //source formats
    thermoRaw: {cvRef: "MS", accession: "MS:1000563", name: "Thermo RAW format"},
    thermoNativeId: {cvRef: "MS", accession: "MS:1000768", name: "Thermo nativeID format"},
    brukerBaf: {cvRef: "MS", accession: "MS:1000815", name: "Bruker BAF format"},
    brukerBafNativeId: {cvRef: "MS", accession: "MS:1000772", name: "Bruker BAF nativeID format"},
    tabDelimited: {cvRef: "MS", accession: "MS:1000914", name: "tab delimited text format"},
    //processing steps
    dataFiltering: {cvRef: "MS", accession: "MS:1001486", name: "data filtering"},
    peakPicking: {cvRef: "MS", accession: "MS:1000035", name: "peak picking"},
    mzCalibration: {cvRef: "MS", accession: "MS:1001485", name: "m/z calibration"},
    dataProcessingAction: {cvRef: "MS", accession: "MS:1000543", name: "data processing action"},
    //software
    customSoftware: {cvRef: "MS", accession: "MS:1000799", name: "custom unreleased software tool"},
    //units
    minute: {cvRef: "UO", accession: "UO:0000031", name: "minute"}
}

/* ---- mapping nœud producteur → format source ---------------------------- */

/* Le type du nœud qui a PRODUIT la wave. Les nœuds de transformation ne
   changent pas le format source : une wave trimée reste une wave Thermo. La
   chaîne d'ascendance (metadata.sourceName / sourceWaveId) est donc consultée
   en second recours quand le producteur n'est pas un import direct. */
export const NODE_SOURCE_CV = {
    ThermoRawNode: [CV.thermoRaw, CV.thermoNativeId],
    BrukerBafNode: [CV.brukerBaf, CV.brukerBafNativeId],
    DelimitedTextNode: [CV.tabDelimited],
    DataCollectionImportNode: [CV.tabDelimited]
}

/* Le libellé ("Thermo"/"Bruker"/"Delimited") associé à un type de nœud
   producteur, pour que l'inventaire connaisse la source même quand la metadata
   ne porte pas de nom de fichier (une wave dérivée, par exemple). */
export function sourceLabelForNode(nodeType) {
    if (nodeType === "ThermoRawNode") return "Thermo"
    if (nodeType === "BrukerBafNode") return "Bruker"
    if (nodeType === "DelimitedTextNode" || nodeType === "DataCollectionImportNode") return "Delimited"
    return null
}

/* ---- mapping nœud → étape de data processing ---------------------------- */

/* Seules les étapes qui TRANFORMENT un spectre ont une accession honnête.
   Attribution / Stoichiométrie ne GENERENT pas de spectre : si une wave semble
   en venir, on ne pose rien plutôt qu'un faux cvParam. */
export const NODE_PROCESS_CV = {
    TrimmerNode: CV.dataFiltering,
    PeakPickingNode: CV.peakPicking,
    CalibrationNode: CV.mzCalibration,
    FKMDNode: CV.dataProcessingAction
}

/* ---- helpers métadonnées ------------------------------------------------ */

export function waveTitle(wave) {
    const m = wave?.metadata ?? {}
    return m.title || m.sourceName || m.sourceWaveId || "wave"
}

export function scanTimeOf(metadata) {
    const rt = metadata?.rt
    if (!Number.isFinite(rt)) return null
    return {
        value: rt,
        unitCvRef: CV.minute.cvRef,
        unitAccession: CV.minute.accession,
        unitName: CV.minute.name
    }
}

export function msLevelOf(metadata) {
    const level = metadata?.msLevel
    return Number.isFinite(level) ? Math.trunc(level) : 1
}

/* Polarité : la metadata peut porter "+"/"positive" ou "-"/"negative". Toute
   autre valeur (absente, ambiguë) ne pose AUCUN cvParam — mieux vaut rien qu'un
   signe inventé. */
export function polarityParam(metadata) {
    const raw = metadata?.polarity ?? metadata?.scanPolarity
    if (raw === "+" || raw === "+1" || raw === 1 || raw === "positive") return {...CV.positiveScan}
    if (raw === "-" || raw === "-1" || raw === -1 || raw === "negative") return {...CV.negativeScan}
    return null
}

/* Devine le format source depuis les métadonnées, quand le type de nœud
   producteur n'est pas disponible. Reste volontairement simple et documenté :
   la complétude vient de NODE_SOURCE_CV quand le producteur est connu. */
export function guessSource(metadata) {
    const name = String(metadata?.sourceName ?? metadata?.fileName ?? "").toLowerCase()
    if (metadata?.sourceType) {
        const declared = String(metadata.sourceType).toLowerCase()
        if (declared.includes("thermo") || declared.includes("raw")) return "Thermo"
        if (declared.includes("bruker") || declared.includes("baf") || declared.includes("fid")) return "Bruker"
        if (declared.includes("delimited") || declared.includes("text") || declared.includes("csv")) return "Delimited"
    }
    if (name.endsWith(".raw")) return "Thermo"
    if (name.endsWith(".d") || name.endsWith(".baf") || name.endsWith(".baf_idx") || name.endsWith(".fid")) return "Bruker"
    if (name.endsWith(".txt") || name.endsWith(".csv") || name.endsWith(".tsv")) return "Delimited"
    return null
}

/* Les cvParams d'un format source, depuis un libellé "Thermo"/"Bruker"/"Delimited". */
export function sourceCvParams(sourceLabel) {
    if (sourceLabel === "Thermo") return [CV.thermoRaw, CV.thermoNativeId].map(cvParamOf)
    if (sourceLabel === "Bruker") return [CV.brukerBaf, CV.brukerBafNativeId].map(cvParamOf)
    if (sourceLabel === "Delimited") return [CV.tabDelimited].map(cvParamOf)
    return []
}

export function cvParamOf(term, value) {
    const param = {cvRef: term.cvRef, accession: term.accession, name: term.name}
    if (value !== undefined) param.value = value
    return param
}

/* ---- classification d'une Wave ----------------------------------------- */

/* Trois issues : "xy" (un spectre exploitable), "1d" (une trace 1D, pas un
   spectre m/z), "invalid" (raison). Une Wave n'est un spectre que si elle est
   [n,2] ET si ses m/z sont strictement croissants : un plateau ou une inversion
   produirait un fichier bien formé mais faux, donc on refuse. */
export function classifyWave(wave) {
    if (!(wave instanceof Wave)) {
        return {kind: "invalid", reason: "not a Wave"}
    }
    const dims = wave.dims ?? []
    if (dims.length === 1) {
        return {kind: "1d", reason: "1D trace, not a 2D m/z / intensity wave"}
    }
    if (dims.length !== 2 || dims[1] !== 2) {
        return {kind: "invalid", reason: `unexpected dimensions [${dims.join(", ")}]`}
    }
    const n = dims[0]
    if (!(n > 0)) {
        return {kind: "invalid", reason: "empty spectrum (no points)"}
    }
    if (!wave.core || wave.core.length < n * 2) {
        return {kind: "invalid", reason: "core is shorter than its dimensions claim"}
    }
    let previous = -Infinity
    for (let i = 0; i < n; i++) {
        const x = wave.core[i]
        if (!Number.isFinite(x)) {
            return {kind: "invalid", reason: `non-finite m/z at point ${i}`}
        }
        if (!(x > previous)) {
            return {kind: "invalid", reason: `m/z is not strictly increasing at point ${i}`}
        }
        previous = x
    }
    return {kind: "xy", reason: null}
}

export function isExportable(wave) {
    return classifyWave(wave).kind === "xy"
}

/* Extrait x et y d'une Wave [n,2] au format core plat [x0..xN, y0..yN]. */
export function extractXY(wave) {
    const n = wave.dims[0]
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    for (let i = 0; i < n; i++) {
        x[i] = wave.core[i]
        y[i] = wave.core[n + i]
    }
    return {x, y, count: n}
}

/* ---- chips d'ontologies pour l'UI -------------------------------------- */

/* Les cvParams RECOMMANDÉS pour un flux : c'est ce que la fenêtre globale
   affiche en chips, accession + name, comme demandé par le produit. */
export function cvParamsFor(stream) {
    const wave = stream?.wave
    const kind = stream?.kind ?? (wave ? classifyWave(wave).kind : "invalid")
    if (kind !== "xy") return []
    const metadata = wave.metadata ?? {}
    const chips = [
        CV.mzArray,
        CV.intensityArray,
        stream?.precision === 32 ? CV.float32 : CV.float64,
        stream?.compression === "zlib" ? CV.zlib : CV.noCompression,
        CV.msLevel,
        stream?.centroid === false ? CV.profile : CV.centroid
    ].map(term => cvParamOf(term))
    if (Number.isFinite(metadata.rt)) chips.push(cvParamOf(CV.scanStartTime))
    const polarity = polarityParam(metadata)
    if (polarity) chips.push(polarity)
    const source = stream?.source ?? guessSource(metadata)
    for (const param of sourceCvParams(source)) chips.push(param)
    if (stream?.process?.length) {
        for (const term of stream.process) chips.push(cvParamOf(term))
    }
    return chips
}

/* ---- inventaire du graphe ---------------------------------------------- */

/* Toutes les Waves publiées par les nœuds, avec leurs métadonnées et le verdict
   de classification. Pure : ne lit que `node.outputs`, `node.title` et le type
   de la classe. La fenêtre globale et le nœud sink partagent cette lecture. */
export function spectraInventory(nodes) {
    const inventory = []
    for (const node of nodes ?? []) {
        const nodeType = node?.constructor?.name ?? "Node"
        const outputs = Array.isArray(node?.outputs) ? node.outputs : []
        for (let slot = 0; slot < outputs.length; slot++) {
            const values = outputs[slot]
            if (!Array.isArray(values)) continue
            for (const value of values) {
                if (!(value instanceof Wave)) continue
                inventory.push(streamEntry(node, nodeType, value, slot))
            }
        }
    }
    return inventory
}

export function streamsFromNode(node) {
    return spectraInventory([node])
}

/* Un SINK comme MZMLExportNode ne publie rien (`outputs` vide) : ses Waves
   vivent dans `inputWaves`. On les transforme en entrées d'inventaire avec le
   même format que spectraInventory, sans les faire apparaître une seconde fois
   dans l'inventaire global (qui ne regarde que `outputs`). */
export function streamsFromWaves(waves, node = null) {
    const nodeType = node?.constructor?.name ?? "Node"
    return (waves ?? []).map((wave, index) => streamEntry(node, nodeType, wave, index))
}

function streamEntry(node, nodeType, wave, slot) {
    const metadata = wave.metadata ?? {}
    const classification = classifyWave(wave)
    const source = sourceLabelForNode(nodeType) ?? guessSource(metadata)
    const process = []
    const processTerm = NODE_PROCESS_CV[nodeType]
    if (processTerm) process.push(processTerm)
    const entry = {
        node,
        nodeTitle: node?.title ?? nodeType,
        nodeType,
        slot,
        wave,
        metadata,
        title: waveTitle(wave),
        source,
        process,
        kind: classification.kind,
        valid: classification.kind === "xy",
        reason: classification.reason,
        points: wave.dims?.[0] ?? 0,
        msLevel: msLevelOf(metadata),
        rt: Number.isFinite(metadata.rt) ? metadata.rt : null,
        scanNumber: metadata.scanNumber ?? null,
        precision: 64,
        compression: "none",
        centroid: true
    }
    entry.params = cvParamsFor(entry)
    return entry
}

/* ---- construction du payload du noyau ---------------------------------- */

/* Transforme un lot de Waves en payload pour mzmlEncode. Ne garde de chaque wave
   que ce que le noyau sérialise : {id,title,msLevel,scanTime,polarity,count,x,y,
   compression,precision,centroid}. Les Waves invalides sont écartées et listées
   dans `skipped`. */
export function buildMzmlRequest({software, waves, options = {}, streams = null} = {}) {
    const spectra = []
    const skipped = []
    const sourceFiles = new Map()
    const dataProcessing = new Map()
    const precision = options.precision === 32 ? 32 : 64
    const compression = "none" // zlib est un point d'extension non implémenté

    const items = streams ?? (waves ?? []).map(wave => ({wave}))
    for (const item of items) {
        const wave = item.wave
        const classification = classifyWave(wave)
        if (classification.kind !== "xy") {
            skipped.push({title: waveTitle(wave), reason: classification.reason})
            continue
        }
        const metadata = wave.metadata ?? {}
        const {x, y, count} = extractXY(wave)
        const scanNumber = Number.isFinite(metadata.scanNumber) ? Math.trunc(metadata.scanNumber) : null
        spectra.push({
            id: scanNumber != null ? `scan=${scanNumber}` : `spectrum=${spectra.length + 1}`,
            title: waveTitle(wave),
            msLevel: msLevelOf(metadata),
            scanTime: scanTimeOf(metadata),
            polarity: polarityParam(metadata),
            count,
            x,
            y,
            compression,
            precision: item.precision === 32 ? 32 : precision,
            centroid: item.centroid === false ? false : true
        })
        const source = item.source ?? guessSource(metadata)
        if (source && !sourceFiles.has(source)) {
            sourceFiles.set(source, {
                id: `SF${sourceFiles.size}`,
                name: metadata.sourceName || metadata.fileName || source,
                cvParams: sourceCvParams(source)
            })
        }
        for (const term of item.process ?? []) {
            if (term && term.accession && !dataProcessing.has(term.accession)) {
                dataProcessing.set(term.accession, cvParamOf(term))
            }
        }
    }

    return {
        software: {
            name: software?.name ?? "AttributorOnline",
            version: software?.version ?? "0.1.0"
        },
        sourceFiles: [...sourceFiles.values()],
        dataProcessing: [...dataProcessing.values()],
        spectra,
        skipped
    }
}

/* Libellé court d'une entrée d'inventaire, pour les lignes de la fenêtre et du
   nœud : « wave.title · N pts · MSn · t=rt ». */
export function describeStream(entry) {
    const parts = [`${entry.title}`, `${entry.points} pts`, `MS${entry.msLevel}`]
    if (Number.isFinite(entry.rt)) parts.push(`t=${entry.rt}`)
    if (!entry.valid) parts.push(`(${entry.reason})`)
    return parts.join(" · ")
}
