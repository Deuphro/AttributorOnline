/* -------------------------------------------------------------------------
   Test — node scripts/mzmlOntology.test.mjs

   Le module d'ontologie est PUR (aucun DOM), donc il se teste pour de vrai ici,
   sans navigateur ni build WASM. On vérifie trois choses :

     1. les accessions PSI-MS sont celles de psi-ms.obo — le tableau du prompt
        en contenait plusieurs fausses, et une fausse accession dans un mzML est
        pire qu'aucune : elle affirme une chose fausse au validateur ;
     2. la classification des Waves refuse ce qui produirait un fichier invalide ;
     3. buildMzmlRequest assemble le payload que le noyau Rust sérialise, et
        écarte proprement ce qui ne peut pas partir.

   Style du dépôt : ok()/test() à la main, compte imprimé, exitCode=1 en échec.
   ------------------------------------------------------------------------- */
import {Wave} from "./formats.js"
import {
    CV,
    NODE_SOURCE_CV,
    NODE_PROCESS_CV,
    classifyWave,
    isExportable,
    extractXY,
    guessSource,
    polarityParam,
    scanTimeOf,
    msLevelOf,
    sourceCvParams,
    cvParamsFor,
    buildMzmlRequest,
    spectraInventory,
    streamsFromWaves,
    describeStream,
    waveTitle
} from "./mzmlOntology.js"

let passed=0
const failures=[]
const test=(name,fn)=>{
    try{ fn(); passed++; console.log(`  ok   ${name}`) }
    catch(e){ failures.push(name); console.log(`  FAIL ${name}\n       ${e.message}`) }
}
const ok=(value,msg)=>{ if(!value) throw new Error(msg??"expected a truthy value") }
const eq=(a,b,msg)=>{
    const left=JSON.stringify(a)
    const right=JSON.stringify(b)
    if(left!==right) throw new Error(`${msg??"values differ"}: ${left} !== ${right}`)
}

function makeWave(xs,ys,metadata={}){
    return Wave.fromCoordinates(Float64Array.from(xs),Float64Array.from(ys),metadata)
}

console.log("ontology accessions are the ones in psi-ms.obo")
test("mzML format is MS:1000584, not MS:1000580",()=>{
    eq(CV.mzMLFormat.accession,"MS:1000584")
    eq(CV.mzMLFormat.name,"mzML format")
})
test("Thermo RAW is MS:1000563 (MS:1000614 is ProteinLynx, a past error)",()=>{
    eq(CV.thermoRaw.accession,"MS:1000563")
    eq(CV.thermoRaw.name,"Thermo RAW format")
})
test("Bruker BAF is MS:1000815 (MS:1001286 is an IPI database)",()=>{
    eq(CV.brukerBaf.accession,"MS:1000815")
})
test("tab delimited text is MS:1000914 (MS:1000566 is ISB mzXML)",()=>{
    eq(CV.tabDelimited.accession,"MS:1000914")
})
test("scan time is MS:1000016 'scan start time'",()=>{
    eq(CV.scanStartTime.accession,"MS:1000016")
    eq(CV.scanStartTime.name,"scan start time")
})
test("unit minute is UO:0000031",()=>{
    eq(CV.minute.accession,"UO:0000031")
    eq(CV.minute.cvRef,"UO")
})

console.log("node → source / process mappings")
test("ThermoRawNode maps to Thermo RAW + nativeID",()=>{
    eq(NODE_SOURCE_CV.ThermoRawNode.length,2)
    eq(NODE_SOURCE_CV.ThermoRawNode[0].accession,"MS:1000563")
    eq(NODE_SOURCE_CV.ThermoRawNode[1].accession,"MS:1000768")
})
test("BrukerBafNode maps to Bruker BAF + nativeID",()=>{
    eq(NODE_SOURCE_CV.BrukerBafNode[0].accession,"MS:1000815")
    eq(NODE_SOURCE_CV.BrukerBafNode[1].accession,"MS:1000772")
})
test("processing steps map to honest accessions only",()=>{
    eq(NODE_PROCESS_CV.PeakPickingNode.accession,"MS:1000035")
    eq(NODE_PROCESS_CV.TrimmerNode.accession,"MS:1001486")
    eq(NODE_PROCESS_CV.CalibrationNode.accession,"MS:1001485")
})

console.log("guessing the source format")
test("file extensions decide the source",()=>{
    eq(guessSource({sourceName:"sample.raw"}),"Thermo")
    eq(guessSource({sourceName:"acq.d"}),"Bruker")
    eq(guessSource({fileName:"list.csv"}),"Delimited")
    eq(guessSource({}),null)
})
test("sourceCvParams turns a label into cvParams",()=>{
    eq(sourceCvParams("Thermo")[0].accession,"MS:1000563")
    eq(sourceCvParams(null).length,0)
})

console.log("metadata helpers")
test("scanTimeOf reads rt into a minute scan start time",()=>{
    const scan=scanTimeOf({rt:1.5})
    eq(scan.value,1.5)
    eq(scan.unitAccession,"UO:0000031")
    eq(scanTimeOf({}),null)
})
test("msLevelOf defaults to 1",()=>{
    eq(msLevelOf({}),1)
    eq(msLevelOf({msLevel:2}),2)
})
test("polarity maps only when unambiguous",()=>{
    eq(polarityParam({polarity:"+"}).accession,"MS:1000130")
    eq(polarityParam({polarity:"-"}).accession,"MS:1000129")
    eq(polarityParam({}),null)
})

console.log("classifying waves")
test("a strictly-increasing [n,2] wave is a spectrum",()=>{
    const wave=makeWave([1,2,3],[10,20,30])
    eq(classifyWave(wave).kind,"xy")
    ok(isExportable(wave))
})
test("a 1D wave is not a spectrum",()=>{
    const wave=new Wave([5])
    wave.core=Float64Array.from([1,2,3,4,5])
    eq(classifyWave(wave).kind,"1d")
    ok(!isExportable(wave))
})
test("a non-increasing m/z is refused, with a reason",()=>{
    const wave=makeWave([1,3,2],[10,20,30])
    const result=classifyWave(wave)
    eq(result.kind,"invalid")
    ok(/increasing/.test(result.reason),`reason was: ${result.reason}`)
})
test("extractXY returns non-interleaved x and y",()=>{
    const {x,y,count}=extractXY(makeWave([1,2,3],[4,5,6]))
    eq(count,3)
    eq(Array.from(x),[1,2,3])
    eq(Array.from(y),[4,5,6])
})

console.log("cvParamsFor builds the UI chips")
test("an exportable stream carries the array/precision/compression chips",()=>{
    const entry={wave:makeWave([1,2,3],[4,5,6],{rt:2,msLevel:2,sourceName:"a.raw"}),kind:"xy"}
    const chips=cvParamsFor(entry).map(chip=>chip.accession)
    ok(chips.includes("MS:1000514"),"m/z array chip missing")
    ok(chips.includes("MS:1000515"),"intensity array chip missing")
    ok(chips.includes("MS:1000523"),"64-bit float chip missing")
    ok(chips.includes("MS:1000511"),"ms level chip missing")
    ok(chips.includes("MS:1000016"),"scan time chip missing")
    ok(chips.includes("MS:1000563"),"Thermo source chip missing")
})
test("a non-spectrum wave has no chips",()=>{
    eq(cvParamsFor({wave:null,kind:"invalid"}).length,0)
})

console.log("buildMzmlRequest assembles the kernel payload")
test("valid waves become spectra, invalid ones are skipped with a reason",()=>{
    const good=makeWave([1,2,3],[4,5,6],{title:"s1",rt:1.2,msLevel:1,sourceName:"a.raw",scanNumber:7})
    const bad=makeWave([3,2,1],[1,2,3],{title:"brokén"})
    const request=buildMzmlRequest({waves:[good,bad]})
    eq(request.spectra.length,1)
    eq(request.skipped.length,1)
    ok(request.spectra[0].x instanceof Float64Array,"x must be a Float64Array")
    eq(request.spectra[0].id,"scan=7")
    eq(request.spectra[0].scanTime.value,1.2)
})
test("source files are de-duplicated by format",()=>{
    const a=makeWave([1,2],[1,2],{sourceName:"a.raw"})
    const b=makeWave([1,2],[1,2],{sourceName:"b.raw"})
    const request=buildMzmlRequest({waves:[a,b]})
    eq(request.sourceFiles.length,1)
    eq(request.sourceFiles[0].cvParams[0].accession,"MS:1000563")
})
test("data processing stops leaking objects so it can be serialised",()=>{
    const wave=makeWave([1,2],[1,2])
    const request=buildMzmlRequest({waves:[wave]})
    eq(request.software.name,"AttributorOnline")
    eq(request.dataProcessing.length,0)
})

console.log("inventory + describe")
test("spectraInventory lists only Wave outputs",()=>{
    const wave=makeWave([1,2,3],[4,5,6],{title:"inv",rt:0.5,msLevel:1})
    const node={title:"Producer",constructor:{name:"ThermoRawNode"},outputs:[[wave,"not a wave"]]}
    const inventory=spectraInventory([node])
    eq(inventory.length,1)
    eq(inventory[0].nodeTitle,"Producer")
    eq(inventory[0].source,"Thermo")
    ok(inventory[0].valid)
    ok(/inv/.test(describeStream(inventory[0])))
})
test("streamsFromWaves lists a sink's collected input waves",()=>{
    const sink={constructor:{name:"MZMLExportNode"},title:"Sink",outputs:[]}
    const waves=[makeWave([1,2,3],[4,5,6],{title:"s1",rt:1,msLevel:1})]
    const entries=streamsFromWaves(waves,sink)
    eq(entries.length,1)
    eq(entries[0].nodeTitle,"Sink")
    ok(entries[0].valid)
    eq(spectraInventory([sink]).length,0)
})
test("waveTitle falls back through the metadata chain",()=>{
    eq(waveTitle({metadata:{title:"T"}}),"T")
    eq(waveTitle({metadata:{sourceName:"S"}}),"S")
    eq(waveTitle({metadata:{}}),"wave")
})

console.log("")
if(failures.length){
    console.log(`${passed} passed, ${failures.length} failed`)
    process.exitCode=1
}else{
    console.log(`${passed} passed, 0 failed`)
}
