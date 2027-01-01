import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {methodBody} from "./sourceBody.mjs"
import {chromatoMassGridCoordinate} from "./chromato.js"
import {traceSourceInfo} from "./utils/plotPointSync.js"

const source=readFileSync(new URL("./nodes/ChromatoNode.js",import.meta.url),"utf8")
const scansInRegion=new Function(
    `return function(scans,axisValues){${methodBody(source,"scansInRegion")}}`
)()
const massRangeForRegion=new Function(
    `return function(){${methodBody(source,"massRangeForRegion")}}`
)()
const measureMassRange=new Function(
    `return function(scans){${methodBody(source,"measureMassRange")}}`
)()
const axisOrder=new Function(
    `return function(axis){${methodBody(source,"axisOrder")}}`
)()
const axisIndexForValue=new Function(
    `return function(axis,value,order){${methodBody(source,"axisIndexForValue")}}`
)()
const buildMarginalSums=new Function(
    `return function(mapData){${methodBody(source,"buildMarginalSums")}}`
)()
const onGraphPinChange=new Function(
    "traceSourceInfo","dispatchEvent",
    `return function(info){${methodBody(source,"onGraphPinChange")}}`
)(traceSourceInfo,()=>{})
const collectIslandMassSums=new Function(
    "chromatoMassGridCoordinate",
    `return function(scans,labels,mapData,nIslands,minMass,maxMass){${methodBody(source,"collectIslandMassSums")}}`
)(chromatoMassGridCoordinate)

test("map region keeps only scans inside its time bounds",()=>{
    const node={parameters:{region:{timeMin:1.5,timeMax:3}}}
    const scans=[{id:0},{id:1},{id:2},{id:3},{id:4}]
    const result=scansInRegion.call(node,scans,Float64Array.of(0,1.5,2,3,4))
    assert.deepEqual(result.scans.map(scan=>scan.id),[1,2,3])
    assert.deepEqual([...result.axisValues],[1.5,2,3])
})

test("selected mass bounds intersect the configured mass bounds",()=>{
    const node={
        parameters:{
            minMass:125,
            maxMass:450,
            region:{massMin:150,massMax:400}
        }
    }
    assert.deepEqual(massRangeForRegion.call(node),{minMass:150,maxMass:400})
    node.parameters.region={massMin:500,massMax:600}
    assert.deepEqual(massRangeForRegion.call(node),{minMass:500,maxMass:450})
})

test("default mass bounds follow the measured data range",()=>{
    const scans=[
        {mz:Float64Array.of(120,NaN,80),intensity:Float64Array.of(1,2,3)},
        {mz:Float64Array.of(200.5,150),intensity:Float64Array.of(4,5)}
    ]
    const range=measureMassRange.call({},scans)
    assert.deepEqual(range,{min:80,max:200.5})

    const node={
        parameters:{minMass:0,maxMass:0,region:null},
        dataMassMin:range.min,
        dataMassMax:range.max
    }
    assert.deepEqual(massRangeForRegion.call(node),{minMass:80,maxMass:200.5})
    node.parameters.region={massMin:100,massMax:190}
    assert.deepEqual(massRangeForRegion.call(node),{minMass:100,maxMass:190})
    node.parameters.minMass=90
    assert.deepEqual(massRangeForRegion.call(node),{minMass:100,maxMass:190})
})

test("island spectra keep exact measured m/z on linear and quadratic grids",()=>{
    const linearMap={
        minMass:100,gridMode:1,gridParam:1,noiseCut:5,nMass:3,nTime:1,
        massAxis:Float64Array.of(100,101,102)
    }
    const scans=[{
        mz:Float64Array.of(100.8,101.2,101.8,102.2),
        intensity:Float64Array.of(10,20,30,40)
    }]
    const labels=Uint32Array.of(0,1,0)
    const linearSums=collectIslandMassSums(scans,labels,linearMap,1,0,0)[0]
    assert.deepEqual([...linearSums.keys()].sort((a,b)=>a-b),[100.8,101.2])
    assert.deepEqual([...linearSums.values()],[10,20])

    const quadraticStep=0.0001
    const massAt=index=>1/(1/100-quadraticStep*index)
    const quadraticMap={
        minMass:100,gridMode:0,gridParam:quadraticStep,noiseCut:5,nMass:3,nTime:1,
        massAxis:Float64Array.from([0,1,2],massAt)
    }
    const quadraticScans=[{
        mz:Float64Array.of(massAt(1)+0.01,massAt(1)+0.02),
        intensity:Float64Array.of(7,11)
    }]
    const quadraticSums=collectIslandMassSums(quadraticScans,labels,quadraticMap,1,0,0)[0]
    assert.deepEqual([...quadraticSums.keys()].sort((a,b)=>a-b),[...quadraticScans[0].mz])
})

test("heatmap raster lookup handles ascending, descending and irregular axes",()=>{
    for(const axis of [Float64Array.of(10,20,30),Float64Array.of(30,20,10)]){
        const order=axisOrder(axis)
        assert.equal(axisIndexForValue(axis,19,order),1)
        assert.equal(axisIndexForValue(axis,30,order),axis[0]===30?0:2)
        assert.equal(axisIndexForValue(axis,5,order),-1)
        assert.equal(axisIndexForValue(axis,35,order),-1)
    }
    const irregular=Float64Array.of(10,30,20)
    assert.equal(axisIndexForValue(irregular,22,axisOrder(irregular)),2)
    assert.equal(axisIndexForValue(irregular,35,axisOrder(irregular)),-1)
})

test("marginal projections sum the map by scan and by mass without losing intensity",()=>{
    const mapData={nMass:2,nTime:3,map:Float64Array.of(1,2,3,4,5,6)}
    const result=buildMarginalSums.call({},mapData)
    assert.deepEqual([...result.tic],[5,7,9])
    assert.deepEqual([...result.spectrum],[6,15])
    assert.equal(result.tic.reduce((sum,value)=>sum+value,0),21)
    assert.equal(result.spectrum.reduce((sum,value)=>sum+value,0),21)
})

test("selected region survives graph state export and restore",()=>{
    const RegionStateProbe=new Function(
        "Base",
        `return class extends Base {
            serializeState(){${methodBody(source,"serializeState")}}
            restoreState(state){${methodBody(source,"restoreState")}}
            renderSetupPanel(){}
            renderInspector(){}
        }`
    )(class{
        serializeState(){return {graph:true}}
        restoreState(){}
    })
    const sourceNode=new RegionStateProbe()
    sourceNode.parameters={
        noiseCut:0,noiseSigma:2,minMass:0,maxMass:0,minPixels:3,
        minTimePoints:2,dropSingleMass:true,axisKind:"auto",
        region:{timeMin:1,timeMax:4,massMin:100,massMax:300}
    }
    sourceNode.selectedPeak=null
    sourceNode.status="resolved"
    const state=sourceNode.serializeState()
    assert.deepEqual(state.region,sourceNode.parameters.region)

    const restored=new RegionStateProbe()
    restored.parameters={region:null}
    restored.restoreState(state)
    assert.deepEqual(restored.parameters.region,state.region)
})

test("main chromatogram graph uses mass-time bounds and peak centroids, not TIC",()=>{
    const draw=methodBody(source,"drawChromatoGraph")
    assert.match(draw,/title:"Map bounds"/)
    assert.match(draw,/title:"Peak centroids"/)
    assert.match(draw,/options:\{layer:"gl"/)
    assert.match(draw,/options:\{layer:"svg"/)
    assert.match(draw,/sourceWaveIds/)
    assert.match(draw,/sourcePointIndices/)
    assert.match(source,/const MASS_LABEL="Mass\/Charge \(m\/z\)"/)
    assert.doesNotMatch(draw,/chromato:tic/)
    assert.match(source,/Select mass\/time zone/)
    assert.match(source,/this\.resolveAndPropagate\(\)/)
    assert.match(source,/drawMarginalPlots\(graph\)/)
    assert.match(methodBody(source,"drawMarginalPlots"),/graph\.plotScales\(\)/)
    assert.match(methodBody(source,"ensureHeatmapCanvas"),/zIndex:"-2"/)
    assert.match(source,/top:30,left:160,bottom:150/)
})

test("WebGL peak pins select and unpin the matching chromatogram peak",()=>{
    const calls=[]
    const node={
        selectedPeak:null,
        peaks:[{},{}],
        events:{broadcast:{pinSync:info=>({type:"pinSync",detail:{msg:info,emitter:node}})}},
        renderInspector(){calls.push("inspector")},
        drawChromatoGraph(){calls.push("graph")}
    }
    onGraphPinChange.call(node,{traceId:"chromato:peaks",tracePoint:1,added:true})
    assert.equal(node.selectedPeak,1)
    onGraphPinChange.call(node,{traceId:"chromato:peaks",tracePoint:1,added:false})
    assert.equal(node.selectedPeak,null)
    node.selectedPeak=0
    onGraphPinChange.call(node,{traceId:"chromato:peaks",tracePoint:1,added:false})
    assert.equal(node.selectedPeak,0)
    assert.equal(calls.length,6)
})

test("hovering a peak lights its contributing heatmap island pixels",()=>{
    const draw=methodBody(source,"drawHeatmap")
    const highlight=methodBody(source,"drawHeatmapHighlight")
    assert.match(draw,/pixelIslands/)
    assert.match(draw,/drawHeatmapHighlight\(\)/)
    assert.match(highlight,/createImageData/)
    assert.match(methodBody(source,"ensureHeatmapCanvas"),/zIndex:"-1"/)
    assert.match(methodBody(source,"onGraphHoverChange"),/setHeatmapHoveredPeak/)
    assert.match(methodBody(source,"applyHoverSync"),/setHeatmapHoveredPeak/)
})

test("inspector lists selectable peaks in a virtual sortable table with exact spectrum counts",()=>{
    const inspector=methodBody(source,"renderInspector")
    assert.match(inspector,/new VirtualTable/)
    assert.match(inspector,/label:"Peak"/)
    assert.match(inspector,/label:"RT"/)
    assert.match(inspector,/label:"m\/z"/)
    assert.match(inspector,/label:"Area"/)
    assert.match(inspector,/label:"m\/z pts"/)
    assert.match(inspector,/fixedHeight:false/)
    assert.match(source,/spectrumPoints:massesSorted\.length/)
    assert.match(inspector,/measured m\/z points/)
})
