import {test} from "node:test"
import assert from "node:assert/strict"
import {
    COMPARISON_METRICS,
    COMPARISON_LINKAGES,
    MAX_COMPARISON_BINS,
    extractWaveSeries,
    xRange,
    rebinAndNormalize,
    barycentricProjection,
    pairDistance,
    similarityFromDistance,
    pairwiseComparison,
    agglomerativeTree,
    agglomerativeTreeFromMerges,
    layoutClusterTree,
    pcaDual,
    analyzeComparison
} from "./comparison.js"
import {computePool} from "./workerPool.js"

const near=(actual,expected,epsilon=1e-9)=>{
    assert.ok(Math.abs(actual-expected)<=epsilon,`expected ${actual} to be within ${epsilon} of ${expected}`)
}
const series=(label,x,y)=>({label,x:Float64Array.from(x),y:Float64Array.from(y)})

test("extractWaveSeries keeps finite points, labels duplicates and skips bad waves",()=>{
    const wave=(meta,core,dims=[3,2])=>({degree:2,dims,core:Float64Array.from(core),metadata:meta,labels:["x","y"]})
    const same={degree:3,dims:[2,2,2],core:new Float64Array(8)}
    const empty={degree:2,dims:[2,2],core:new Float64Array([NaN,Infinity,0,1])}
    const result=extractWaveSeries([
        wave({title:"sample"},[0,1,2,10,20,30]),
        same,
        wave({title:"sample"},[0,1,1,5,6,7]),
        empty,
        wave({title:"sample"},[0,NaN,2,4,5,6])
    ])
    assert.equal(result.skipped,2)
    assert.deepEqual(result.skippedReasons,{unsupportedShape:1,noFinitePoints:1})
    assert.deepEqual(result.series.map(entry=>entry.label),["sample","sample #2","sample #3"])
    assert.deepEqual(Array.from(result.series[0].x),[0,1,2])
    assert.deepEqual(Array.from(result.series[0].y),[10,20,30])
    assert.deepEqual(Array.from(result.series[2].x),[0,2])
    assert.deepEqual(Array.from(result.series[2].y),[4,6])
})

test("xRange finds global min/max and smallest positive X gap across all inputs",()=>{
    const range=xRange([
        series("a",[0,1,2],[1,1,1]),
        series("b",[0,0.5,2],[1,1,1])
    ])
    assert.equal(range.minX,0)
    assert.equal(range.maxX,2)
    near(range.minGap,0.5)
    near(range.autoBinWidth,1)
    assert.equal(range.points,6)
    assert.equal(range.unique,4)
    assert.equal(xRange([]).minX,null)
    assert.equal(xRange([series("flat",[1,1,1],[1,1,1])]).autoBinWidth,1)
})

test("rebinAndNormalize accumulates bins and makes each input row sum to one",()=>{
    const result=rebinAndNormalize([
        series("a",[0,0.2,0.8,1.2,1.8],[1,2,3,4,5]),
        series("b",[0,1,2],[10,0,0])
    ],{minX:0,maxX:2,binWidth:1})
    assert.equal(result.nRows,2)
    assert.equal(result.nBins,2)
    assert.deepEqual(Array.from(result.centers),[0.5,1.5])
    assert.deepEqual(Array.from(result.rows),[6/15,9/15,1,0])
    assert.deepEqual(Array.from(result.rowSums),[15,10])
    near(result.rows[0]+result.rows[1],1)
    near(result.rows[2]+result.rows[3],1)
})

test("rebinning caps high-resolution inputs instead of creating hundreds of thousands of bins",()=>{
    const xs=[]
    const ys=[]
    for(let i=0;i<100000;i++){
        xs.push(i/100000)
        ys.push(1)
    }
    const result=rebinAndNormalize([
        series("large",xs,ys)
    ],{minX:0,maxX:1,binWidth:1e-6})
    assert.equal(result.nBins,MAX_COMPARISON_BINS)
    assert.ok(result.requestedBins>MAX_COMPARISON_BINS)
    near(result.binWidth,1/MAX_COMPARISON_BINS)
    assert.equal(result.rows.length,MAX_COMPARISON_BINS)
})

test("barycentricProjection puts a one-bin mass on its circle pole and a uniform row near the centre",()=>{
    const rows=Float64Array.from([1,0,0,0, 0.25,0.25,0.25,0.25, 0,0,0,1])
    const result=barycentricProjection(rows,3,4)
    near(result.points[0],1)
    near(result.points[1],0)
    near(result.points[2],0,1e-12)
    near(result.points[3],0,1e-12)
    near(result.points[4],0,1e-12)
    near(result.points[5],-1)
    near(result.poles[0],1)
    near(result.poles[2],0)
    near(result.poles[4],-1)
})

test("pairwise distances and similarities behave on identical and disjoint profiles",()=>{
    const left=Float64Array.from([1,0,0])
    const same=Float64Array.from([1,0,0])
    const right=Float64Array.from([0,0,1])
    for(const metric of Object.keys(COMPARISON_METRICS)){
        near(pairDistance(left,same,3,metric),0)
        near(similarityFromDistance(0,metric),1)
    }
    near(similarityFromDistance(pairDistance(left,right,3,"cosine"),"cosine"),0)
    near(similarityFromDistance(pairDistance(left,right,3,"bray"),"bray"),0)
    near(similarityFromDistance(pairDistance(left,right,3,"hellinger"),"hellinger"),0)
    near(similarityFromDistance(pairDistance(
        Float64Array.from([1]),Float64Array.from([-1]),1,"cosine"
    ),"cosine"),-1)
    assert.ok(similarityFromDistance(pairDistance(left,right,3,"euclidean"),"euclidean")<1)
    const pairwise=pairwiseComparison(Float64Array.from([1,0, 1,0, 0,1]),3,2,"cosine")
    near(pairwise.distances[1],0)
    near(pairwise.distances[2],1)
    near(pairwise.similarities[2],0)
    assert.equal(pairwise.similarities[0],1)
    near(pairwise.similarities[1],1)
})

test("agglomerativeTree merges nearest profiles first and layout exposes every leaf and link",()=>{
    const tree=agglomerativeTree(["a","b","c"],Float64Array.from([
        0,0.1,0.9,
        0.1,0,0.8,
        0.9,0.8,0
    ]),3,"average")
    assert.equal(tree.leaf,false)
    assert.equal(tree.size,3)
    const pair=tree.children.find(child=>!child.leaf)
    assert.ok(pair)
    near(pair.height,0.1)
    assert.deepEqual(Array.from(pair.members).sort(),[0,1])
    const layout=layoutClusterTree(tree,{width:300,leafGap:20})
    assert.equal(layout.leaves.length,3)
    assert.deepEqual(layout.leaves.map(leaf=>leaf.label).sort(),["a","b","c"])
    assert.equal(layout.links.length,4)
    assert.equal(layout.nodes.length,5)
    assert.equal(layout.height,60)
})

test("agglomerativeTreeFromMerges reconstructs the Rust merge contract",()=>{
    const tree=agglomerativeTreeFromMerges(["a","b","c"],Float64Array.from([
        0,1,0.1,2,
        2,3,0.85,3
    ]),3)
    assert.equal(tree.size,3)
    assert.equal(tree.children[1].height,0.1)
    assert.deepEqual(tree.children[1].members,[0,1])
})

test("pcaDual gives the same leading direction and variance in the covariance and Gram branches",()=>{
    const twoD=Float64Array.from([
        -2,0, 2,0, 0,0, 0,0
    ])
    const direct=pcaDual(twoD,4,2,2)
    near(direct.explainedRatio[0],1,1e-8)
    assert.ok(Math.abs(direct.components[0])>0.999)
    near(direct.scores[0],-2,1e-8)
    near(direct.scores[2],2,1e-8)

    const wide=new Float64Array(4*40)
    for(let i=0;i<4;i++) wide[i*40]=(i<2?(i===0?-2:2):0)
    const dual=pcaDual(wide,4,40,2)
    near(dual.explainedRatio[0],1,1e-8)
    near(dual.scores[0],-2,1e-8)
    near(dual.scores[2],2,1e-8)
    near(dual.components[0],1,1e-8)
})

test("analyzeComparison derives auto bin width, normalises rows and aligns all representations",()=>{
    const a=series("A",[0,1,2,3],[10,0,0,0])
    const b=series("B",[0,1,2,3],[10,0,0,0])
    const c=series("C",[0,1,2,3],[0,0,0,10])
    const result=analyzeComparison([a,b,c],{metric:"cosine",linkage:"average",gmmClusters:2,seed:7})
    assert.equal(result.nSeries,3)
    assert.equal(result.nBins,2)
    near(result.binWidth,2)
    near(result.range.minGap,1)
    assert.deepEqual(Array.from(result.centers),[1,3])
    assert.deepEqual(Array.from(result.normalized),[1,0, 1,0, 0,1])
    assert.deepEqual(Array.from(result.rowSums),[10,10,10])
    near(result.pairwise.similarities[1],1)
    near(result.pairwise.similarities[2],0)
    near(result.barycentric.points[0],1)
    near(result.barycentric.points[4],-1)
    assert.equal(result.tree.size,3)
    assert.equal(result.dendrogram.leaves.length,3)
    assert.equal(result.pcaEntries.nSamples,3)
    assert.equal(result.pcaBins.nSamples,2)
    assert.equal(result.gmm.k,2)
    near(
        Array.from({length:2},(_,index)=>result.normalized[index]+result.normalized[2+index]+result.normalized[4+index])
            .reduce((sum,value)=>sum+value,0),
        3
    )
    const manual=analyzeComparison([a,b,c],{binWidth:1,metric:"hellinger",linkage:"complete",standardize:true,gmmClusters:0})
    assert.equal(manual.nBins,3)
    assert.equal(manual.metric,"hellinger")
    assert.equal(manual.linkage,"complete")
    assert.equal(manual.standardize,true)
    assert.ok(manual.gmm)
})

test("analyzeComparison exposes the available metric and linkage registries",()=>{
    assert.deepEqual(Object.keys(COMPARISON_METRICS).sort(),["bray","cosine","euclidean","hellinger"])
    assert.deepEqual(Object.keys(COMPARISON_LINKAGES).sort(),["average","complete","single"])
    assert.equal(analyzeComparison([],{}).nSeries,0)
})

test("analyzeComparison exposes up to six PCA components for both spectra and X bins",()=>{
    const inputs=Array.from({length:8},(_,sampleIndex)=>series(
        `sample ${sampleIndex+1}`,
        [0,1,2,3,4,5,6,7],
        Array.from({length:8},(_,binIndex)=>
            (sampleIndex+1)*(binIndex+1)+(sampleIndex===binIndex?3:0)
        )
    ))
    const result=analyzeComparison(inputs,{binWidth:1})
    assert.equal(result.pcaEntries.nComponents,6)
    assert.equal(result.pcaBins.nComponents,6)
    assert.equal(result.pcaEntries.scores.length,8*6)
    assert.equal(result.pcaBins.scores.length,7*6)
})

test("worker-pool comparison fallback preserves the flattened inputs and analysis shape",async()=>{
    const inputs=[
        series("A",[0,1,2,3],[10,0,0,0]),
        series("B",[0,1,2,3],[10,0,0,0]),
        series("C",[0,1,2,3],[0,0,0,10])
    ]
    const xs=Float64Array.from(inputs.flatMap(entry=>Array.from(entry.x)))
    const ys=Float64Array.from(inputs.flatMap(entry=>Array.from(entry.y)))
    const offsets=Uint32Array.from([0,4,8,12])
    const result=await computePool.run("agnosticComparison",{
        xs,ys,offsets,labels:inputs.map(entry=>entry.label),
        options:{metric:"cosine",linkage:"average",gmmClusters:2,seed:7}
    })
    assert.deepEqual(Array.from(result.normalized),[1,0,1,0,0,1])
    assert.equal(result.tree.size,3)
    assert.equal(result.gmm.k,2)
    assert.deepEqual(Array.from(xs),[0,1,2,3,0,1,2,3,0,1,2,3])
})
