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
