import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {methodBody} from "./sourceBody.mjs"
import {matchingTracePoints,pointCoordinates,syncGraphPin,traceSourceInfo,isMassXAxis,sourceIdentity} from "./utils/plotPointSync.js"

const simpleSource=readFileSync(new URL("./nodes/SimpleXYPlotNode.js",import.meta.url),"utf8")
const collectionSource=readFileSync(new URL("./nodes/FormulaCollectionNode.js",import.meta.url),"utf8")
const delimitedSource=readFileSync(new URL("./nodes/DelimitedTextNode.js",import.meta.url),"utf8")
const fkmdSource=readFileSync(new URL("./nodes/FKMDNode.js",import.meta.url),"utf8")
const calibrationSource=readFileSync(new URL("./nodes/CalibrationNode.js",import.meta.url),"utf8")
const trimmerSource=readFileSync(new URL("./nodes/TrimmerNode.js",import.meta.url),"utf8")
const peakPickingSource=readFileSync(new URL("./nodes/PeakPickingNode.js",import.meta.url),"utf8")
const attributionSource=readFileSync(new URL("./nodes/AttributionNode.js",import.meta.url),"utf8")
const dataCollectionSource=readFileSync(new URL("./nodes/DataCollectionImportNode.js",import.meta.url),"utf8")
const thermoSource=readFileSync(new URL("./nodes/ThermoRawNode.js",import.meta.url),"utf8")
const brukerSource=readFileSync(new URL("./nodes/BrukerBafNode.js",import.meta.url),"utf8")
const simpleApplyPinSync=new Function("matchingTracePoints","pointCoordinates",`return function(info){${methodBody(simpleSource,"applyPinSync")}}`)(
    matchingTracePoints,pointCoordinates)
const collectionApplyPinSync=new Function("syncGraphPin",`return function(info){${methodBody(collectionSource,"applyPinSync")}}`)(syncGraphPin)

function trace(id,title,metadata,labels=["m/z","intensity"],count=3){
    return {id,title,wave:{dims:[count],labels,metadata}}
}

function graph(traces){
    return {
        traces,
        pickPins:[],
        addPickPin({trace:target,tracePoint}){
            this.pickPins.push({traceId:target.id,tracePoint})
        },
        removePickPin(pin){
            this.pickPins=this.pickPins.filter(candidate=>candidate!==pin)
        },
        drawGraph(){}
    }
}

test("a source peak pins all matching targets and unpins them in reverse",()=>{
    const collectionTrace=trace("collection:cluster0","Sample — cluster 1",{
        sourceWave:"Sample",
        sourcePointIndices:[0,2,0]
    })
    const targetGraph=graph([collectionTrace])
    const selected={sourceWaveTitle:"Sample",sourcePointIndex:0,added:true}

    assert.deepEqual(matchingTracePoints(targetGraph.traces,selected).map(point=>point.pointIndex),[0,2])
    syncGraphPin(targetGraph,selected)
    assert.deepEqual(targetGraph.pickPins,[
        {traceId:"collection:cluster0",tracePoint:0},
        {traceId:"collection:cluster0",tracePoint:2}
    ])
    syncGraphPin(targetGraph,{...selected,added:false})
    assert.deepEqual(targetGraph.pickPins,[])
})

test("a FormulaCollection formula point maps back to its source peak indices",()=>{
    const formulaTrace=trace("collection:vankrevelen","collection — van Krevelen",{
        sourceWave:"Sample",
        sourcePointIndices:[[1,2]],
        formulaKeys:["C2H4O"]
    },["O/C","H/C"],1)
    const selected=traceSourceInfo(formulaTrace,0)
    const simpleTrace=trace("simple:0","Sample",{},["m/z","intensity"])

    assert.deepEqual(selected.sourcePointIndices,[1,2])
    assert.equal(selected.formulaKey,"C2H4O")
    assert.deepEqual(matchingTracePoints([simpleTrace],selected).map(point=>point.pointIndex),[1,2])
})

test("FormulaCollection points match by formula key when graph modes differ",()=>{
    const errorTrace=trace("collection:error","collection — error",{
        sourceWave:"Sample",sourcePointIndices:[3],formulaKeys:["C2H4O"]
    },["m/z","error (ppm)"],1)
    const vkTrace=trace("collection:vankrevelen","collection — van Krevelen",{
        sourceWave:"Sample",formulaKeys:["C2H4O","C3H6O"]
    },["O/C","H/C"],2)

    assert.deepEqual(matchingTracePoints([vkTrace],traceSourceInfo(errorTrace,0)),[
        {trace:vkTrace,pointIndex:0}
    ])
})

test("multi-formula sync messages resolve only traces of the same source",()=>{
    const first=trace("collection:first","Sample — first",{
        sourceWave:"Sample",sourceWaveId:"wave-1",formulaKeys:["A","B"]
    },["m/z","error (ppm)"],2)
    const second=trace("collection:second","Sample — second",{
        sourceWave:"Sample",sourceWaveId:"wave-2",formulaKeys:["A","B"]
    },["m/z","error (ppm)"],2)

    assert.deepEqual(matchingTracePoints([first,second],{
        sourceWaveId:"wave-2",formulaKeys:["B"]
    }),[{trace:second,pointIndex:1}])
    assert.deepEqual(matchingTracePoints([first,second],{
        sourceWaveId:"wave-1",formulaKeys:["A","B"]
    }),[{trace:first,pointIndex:0},{trace:first,pointIndex:1}])
})

test("FKMD preserves formula keys so source-only sync messages still resolve",()=>{
    assert.match(fkmdSource,/formulaKeys:wave\.metadata\.formulaKeys\.slice\(0,pointCount\)/)
    const fkmdTrace=trace("fkmd:0","Sample → FKMD (F-KMD)",{
        sourceName:"Sample",sourceWaveId:"wave-1",formulaKeys:["A","B"]
    },["m/z","intensity"],2)

    assert.deepEqual(matchingTracePoints([fkmdTrace],{
        sourceWaveId:"wave-1",formulaKeys:["B"]
    }),[{trace:fkmdTrace,pointIndex:1}])
})

test("SimpleXYPlot and FormulaCollection pin each other by source peak",()=>{
    const rawTrace=trace("channel-1:0","Sample",{},["m/z","intensity"])
    const collectionTrace=trace("collection:error","Sample — error",{
        sourceWave:"Sample",sourcePointIndices:[2,0,2],formulaKeys:["A","B","C"]
    },["m/z","error (ppm)"])
    const rawGraph=graph([rawTrace])
    const collectionGraph=graph([collectionTrace])
    const simplePlot={
        graph:rawGraph,
        matchesCriteria(){return true}
    }
    const collectionPlot={graph:collectionGraph}

    simpleApplyPinSync.call(simplePlot,{...traceSourceInfo(collectionTrace,0),added:true})
    assert.deepEqual(rawGraph.pickPins,[{traceId:"channel-1:0",tracePoint:2}])

    collectionApplyPinSync.call(collectionPlot,{
        sourceWaveTitle:"Sample",sourcePointIndex:2,added:true
    })
    assert.deepEqual(collectionGraph.pickPins,[
        {traceId:"collection:error",tracePoint:0},
        {traceId:"collection:error",tracePoint:2}
    ])
})

test("duplicate wave titles do not pin unrelated traces when source IDs differ",()=>{
    const first=trace("first:0","Sample",{sourceWaveId:"channel-1"},["m/z","intensity"])
    const second=trace("second:0","Sample",{sourceWaveId:"channel-2"},["m/z","intensity"])

    assert.deepEqual(matchingTracePoints([first,second],{
        sourceWaveId:"channel-2",
        sourceWaveTitle:"Sample",
        sourcePointIndex:1
    }),[{trace:second,pointIndex:1}])
    assert.deepEqual(matchingTracePoints([first,second],{
        sourceWaveId:"missing-channel",
        sourceWaveTitle:"Sample",
        sourcePointIndex:1
    }),[])
})

test("source identity is created at DelimitedText and preserved by transforms",()=>{
    assert.match(delimitedSource,/sourceWaveId:this\.sourceWaveId\(\)/)
    assert.match(fkmdSource,/sourceWaveId:wave\.metadata\?\.sourceWaveId/)
    assert.match(calibrationSource,/sourceWaveId:xyWave\.metadata\?\.sourceWaveId/)
    assert.match(collectionSource,/sourceWaveId/)
    assert.match(collectionSource,/target\.source\?\.sourceWaveId/)
})

test("sourceIdentity prefers sourceName, then sourceWave, then title",()=>{
    assert.deepEqual(sourceIdentity({metadata:{sourceName:"file.raw",sourceWave:"parent",title:"Peak Picking (peaks)",sourceWaveId:"id-1"}}),{
        id:"id-1",name:"file.raw",pointIndices:null
    })
    assert.equal(sourceIdentity({metadata:{sourceWave:"older",title:"Peak Picking (peaks)"}}).name,"older")
    assert.equal(sourceIdentity({metadata:{title:"just a title"}}).name,"just a title")
    assert.equal(sourceIdentity({metadata:{title:"derived",collection:"c1"}}).name,"derived")
})

test("traceSourceInfo reports the original source name, not the last node title",()=>{
    const derived=trace("Peak Picking:0","Peak Picking (peaks)",{
        sourceName:"sample.raw",sourceWave:"sample.raw",title:"Peak Picking (peaks)",sourceWaveId:"file-1"
    },["m/z","intensity"])
    const info=traceSourceInfo(derived,0)
    assert.equal(info.sourceWaveTitle,"sample.raw")
    assert.equal(info.sourceWaveId,"file-1")
})

test("per-point source ids link a grouped centroid to its exact spectrum point",()=>{
    const centroids=trace("chromato:peaks","Peak centroids",{
        sourceWaveIds:["run:peak-1","run:peak-2"],
        sourcePointIndices:[1,3]
    },["m/z","RT"],2)
    const spectrum=trace("spectrum:2","Peak 2",{
        sourceWaveId:"run:peak-2"
    },["m/z","intensity"],5)
    const fromCentroid=traceSourceInfo(centroids,1)
    assert.equal(fromCentroid.sourceWaveId,"run:peak-2")
    assert.equal(fromCentroid.sourcePointIndex,3)
    assert.deepEqual(matchingTracePoints([spectrum],fromCentroid),[
        {trace:spectrum,pointIndex:3}
    ])
    assert.deepEqual(matchingTracePoints([centroids],{
        sourceWaveId:"run:peak-2",sourcePointIndex:4
    }),[{trace:centroids,pointIndex:1}])
})

test("matchingTracePoints uses sourceName when no sourceWaveId is carried",()=>{
    const derived=trace("derived:0","Peak Picking (peaks)",{
        sourceName:"sample.raw",title:"Peak Picking (peaks)",sourcePointIndices:[2]
    },["m/z","intensity"])
    assert.deepEqual(matchingTracePoints([derived],{
        sourceWaveTitle:"sample.raw",sourcePointIndex:2
    }),[{trace:derived,pointIndex:0}])
})

test("source nodes assign sourceName and transforms propagate it",()=>{
    assert.match(dataCollectionSource,/sourceName:item\.name/)
    assert.match(thermoSource,/sourceName:this\.parameters\.source\.fileName/)
    assert.match(delimitedSource,/sourceName:this\.parameters\.source\.fileName/)
    assert.match(brukerSource,/sourceName:this\.parameters\.source\.fileName/)
    for(const transform of [trimmerSource,peakPickingSource,fkmdSource,calibrationSource]){
        assert.match(transform,/sourceName:/)
    }
    assert.match(collectionSource,/sourceName:sourceWaveTitle/)
    assert.match(attributionSource,/sourceIdentity/)
})

test("raw scan selection uses a sortable virtual table",()=>{
    assert.match(dataCollectionSource,/import \{VirtualTable\} from "\.\.\/ui\/VirtualTable\.js"/)
    const scanList=methodBody(dataCollectionSource,"buildScanList")
    assert.match(scanList,/new VirtualTable\(/)
    for(const label of ["Scan","RT","Points"])
        assert.match(scanList,new RegExp(`label:"${label}"`))
    assert.match(scanList,/selection:\{/)
    assert.match(scanList,/isChecked:scan=>/)
    assert.match(scanList,/onToggle:\(scan,enabled\)=>/)
    assert.match(scanList,/maxVisibleRows:8/)
    assert.match(scanList,/Enable every scan of this file/)
    assert.match(scanList,/Disable every scan of this file/)
    assert.match(methodBody(dataCollectionSource,"renderAccordion"),/this\.disposeScanTables\(\)/)
    assert.match(methodBody(dataCollectionSource,"suicide"),/this\.disposeScanTables\(\)/)

    const setAllScansEnabled=new Function(
        "return function(item,enabled){"+methodBody(dataCollectionSource,"setAllScansEnabled")+"}"
    )()
    const item={id:"raw-1",spectra:[{}, {}, {}]}
    let propagated=0
    let painted=0
    const node={
        parameters:{enabledScans:{}},
        scanTables:[{itemId:item.id,table:{list:{paint(){painted++}}}}],
        rebuildAndPropagate(){propagated++}
    }
    setAllScansEnabled.call(node,item,false)
    assert.deepEqual(node.parameters.enabledScans[item.id],{0:false,1:false,2:false})
    assert.equal(propagated,1)
    assert.equal(painted,1)
})

test("raw session payload is compact and decoded spectra are rebuilt after restore",()=>{
    const bytesToBase64=new Function("bytes",methodBody(dataCollectionSource,"bytesToBase64"))
    const base64ToBytes=new Function("encoded",methodBody(dataCollectionSource,"base64ToBytes"))
    const largeRaw=Uint8Array.from({length:65537},(_,index)=>index%256)
    const largeEncoded=bytesToBase64(largeRaw)
    assert.equal(largeEncoded.length,Math.ceil(largeRaw.length/3)*4)
    assert.deepEqual([...base64ToBytes(largeEncoded)],[...largeRaw])
    const ImportStateProbe=new Function(
        "Base","bytesToBase64","base64ToBytes",
        `return class extends Base {
            serializeState(){${methodBody(dataCollectionSource,"serializeState")}}
            restoreState(state){${methodBody(dataCollectionSource,"restoreState")}}
            rebuildWaves(){}
            renderAccordion(){}
            setStatus(status){this.status=status}
        }`
    )(class{
        serializeState(){return {parentState:true}}
        restoreState(){}
    },bytesToBase64,base64ToBytes)
    const node=new ImportStateProbe()
    node.parameters={
        dataItems:[{
            id:"raw-1",type:"raw",raw:new Uint8Array([1,2,3]),
            spectra:[{mz:[100,101],intensity:[5,6]}],
            wave:[{notSerializable:true}],options:{dataType:"auto"}
        }],
        selectedForOutput:"raw-1",
        selectedForMultiplex:["raw-1"],
        enabledScans:{"raw-1":[true]}
    }
    node.status="resolved"

    const state=node.serializeState()
    const item=state.dataItems[0]
    assert.equal(item.raw,undefined)
    assert.equal(item.rawBase64,"AQID")
    assert.equal(item.spectra,undefined)
    assert.equal(item.wave,undefined)
    assert.deepEqual(item.options,{dataType:"auto"})
    assert.deepEqual(node.parameters.dataItems[0].spectra,[{mz:[100,101],intensity:[5,6]}],
        "serializing must not discard the live decoded spectra")
    assert.equal(state.parentState,true)

    const restored=new ImportStateProbe()
    restored.parameters={dataItems:[]}
    restored.restoreState(state)
    assert.deepEqual([...restored.parameters.dataItems[0].raw],[1,2,3])
    assert.equal(restored.parameters.dataItems[0].rawBase64,undefined)
    assert.equal(restored.parameters.dataItems[0].spectra,undefined)
    assert.match(methodBody(dataCollectionSource,"startResolve"),/item\.raw\?\.length&&!item\.spectra/)
    const emptyRestored=new ImportStateProbe()
    emptyRestored.parameters={dataItems:[]}
    emptyRestored.restoreState({...state,dataItems:[],status:"resolved"})
    assert.equal(emptyRestored.status,"floating")

    const DataFreeProbe=new Function(
        "Base",
        `return class extends Base {
            serializeDataFreeState(){${methodBody(dataCollectionSource,"serializeDataFreeState")}}
        }`
    )(class{serializeState(){return null}})
    const dataFreeNode=new DataFreeProbe()
    dataFreeNode.parameters={dataItems:[{raw:new Uint8Array(1_000_000)}]}
    assert.deepEqual(dataFreeNode.serializeDataFreeState(),{
        dataItems:[],selectedForOutput:null,enabledScans:{},
        selectedForMultiplex:[],status:"floating"
    })
})

test("an empty data collection stays floating after resolve and removal",async()=>{
    const startResolve=new Function(
        `return async function(){${methodBody(dataCollectionSource,"startResolve")}}`
    )()
    const rebuildAndPropagate=new Function(methodBody(dataCollectionSource,"rebuildAndPropagate"))
    const node={
        parameters:{dataItems:[]},
        status:"resolved",
        setStatus(status){this.status=status},
        rebuildWaves(){this.rebuilt=true},
        renderAccordion(){this.rendered=true},
        resolveChildren(){this.propagated=true}
    }

    await startResolve.call(node)
    assert.equal(node.status,"floating")
    assert.equal(node.rebuilt,true)
    assert.equal(node.rendered,true)

    node.status="resolved"
    await rebuildAndPropagate.call(node)
    assert.equal(node.status,"floating")
    assert.equal(node.propagated,true)
})

test("plots name a trace from its source, not from the producing node",()=>{
    assert.match(simpleSource,/const identity=sourceIdentity\(wave\)/)
    assert.match(simpleSource,/title:identity\.name\?\?wave\.metadata\.title\?\?parent\.title/)
    assert.match(simpleSource,/id:`\$\{identity\.id\?\?parentKey\}:\$\{traceIndex\}`/)
})

test("only explicitly mass-labelled x axes qualify as a mass",()=>{
    assert.equal(isMassXAxis(trace("mz","mass",{},["m/z","intensity"])),true)
    assert.equal(isMassXAxis(trace("ratio","ratio",{},["O/C","H/C"])),false)
    assert.equal(isMassXAxis(trace("unknown","unknown",{},["x","y"])),false)
})
