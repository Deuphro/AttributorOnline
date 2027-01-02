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
    agglomerativeMerges,
    agglomerativeTreeFromMerges,
    layoutClusterTree,
    pcaDual,
    pcaMethod,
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

test("agglomerativeMerges nearest-neighbor chain matches the exhaustive greedy hierarchy",()=>{
    const reference=(distances,n,linkage)=>{
        let active=Array.from({length:n},(_,index)=>index)
        const sizes=Array(n).fill(1)
        const map=new Map()
        for(let i=0;i<n;i++){
            for(let j=i+1;j<n;j++) map.set(i*n+j,distances[i*n+j])
        }
        const merges=[]
        let next=n
        const key=(a,b)=>Math.min(a,b)*n+Math.max(a,b)
        while(active.length>1){
            let best=null
            for(let a=0;a<active.length;a++){
                for(let b=a+1;b<active.length;b++){
                    const value=map.get(key(active[a],active[b]))
                    if(!best||value<best.value) best={a,b,value}
                }
            }
            const left=active[best.a]
            const right=active[best.b]
            const lo=Math.min(left,right)
            const hi=Math.max(left,right)
            const size=sizes[lo]+sizes[hi]
            merges.push([lo,hi,best.value,size])
            for(const other of active){
                if(other===left||other===right) continue
                const dl=map.get(key(left,other))
                const dr=map.get(key(right,other))
                const value=linkage==="complete"?Math.max(dl,dr)
                    :linkage==="single"?Math.min(dl,dr)
                    :(dl*sizes[left]+dr*sizes[right])/size
                map.set(Math.min(next,other)*n+Math.max(next,other),value)
            }
            active=active.filter(id=>id!==left&&id!==right)
            active.push(next)
            sizes[next]=size
            next++
        }
        return merges
    }
    let seed=12345
    const random=()=>{
        seed=(Math.imul(1664525,seed)+1013904223)>>>0
        return seed/4294967296
    }
    const n=10
    const distances=new Float64Array(n*n)
    for(let i=0;i<n;i++){
        for(let j=i+1;j<n;j++){
            const value=random()*10
            distances[i*n+j]=value
            distances[j*n+i]=value
        }
    }
    const hierarchy=merges=>{
        const clusters=new Map()
        for(let index=0;index<n;index++) clusters.set(index,[index])
        const out=new Map()
        for(let index=0;index<n-1;index++){
            const left=Math.trunc(merges[index*4])
            const right=Math.trunc(merges[index*4+1])
            const members=[...clusters.get(left),...clusters.get(right)].sort((a,b)=>a-b)
            out.set(members.join(","),merges[index*4+2])
            clusters.set(n+index,members)
        }
        return out
    }
    for(const linkage of ["average","complete","single"]){
        const expected=hierarchy(Float64Array.from(reference(distances,n,linkage).flat()))
        const actual=hierarchy(agglomerativeMerges(distances,n,linkage))
        assert.equal(actual.size,expected.size)
        for(const [members,height] of expected){
            assert.ok(actual.has(members),"missing cluster "+members)
            near(actual.get(members),height,1e-12)
        }
    }
})

test("pcaDual Lanczos recovers a known low-rank spectrum without forming covariance",()=>{
    const scales=[6,5,4,3,2,1]
    for(const [nSamples,nFeatures] of [[80,120],[120,80]]){
        const data=new Float64Array(nSamples*nFeatures)
        for(let component=0;component<scales.length;component++){
            for(let sample=0;sample<nSamples;sample++){
                data[sample*nFeatures+component]=scales[component]
                    *Math.cos(Math.PI*(sample+0.5)*(component+1)/nSamples)
            }
        }
        const result=pcaDual(data,nSamples,nFeatures,6)
        for(let component=0;component<6;component++){
            const expected=scales[component]*scales[component]*(nSamples/2)/(nSamples-1)
            near(result.explained[component],expected,1e-9)
            near(result.components[component*6+component],1,1e-9)
            for(let sample=0;sample<nSamples;sample++){
                near(result.scores[sample*6+component],data[sample*nFeatures+component],1e-9)
            }
        }
    }
})

test("pcaMethod reports the exact Jacobi / Lanczos switch at the shared dimension threshold",()=>{
    assert.equal(pcaMethod(null),null)
    assert.equal(pcaMethod({nSamples:64,nFeatures:500}).solver,"jacobi")
    assert.equal(pcaMethod({nSamples:500,nFeatures:64}).solver,"jacobi")
    assert.equal(pcaMethod({nSamples:65,nFeatures:500}).solver,"lanczos")
    assert.equal(pcaMethod({nSamples:500,nFeatures:65}).solver,"lanczos")
    const method=pcaMethod({nSamples:2000,nFeatures:4096})
    assert.equal(method.dimension,2000)
    assert.equal(method.threshold,64)
})

test("dendrogram layout rank-equalises skewed merge heights instead of squashing them",()=>{
    const tree=agglomerativeTreeFromMerges(["a","b","c","d"],Float64Array.from([
        0,1,0.001,2,
        2,3,0.002,3,
        4,5,100,4
    ]),4)
    const layout=layoutClusterTree(tree,{width:300,leafGap:20})
    assert.equal(layout.heightScale,"rank")
    assert.equal(layout.maxHeight,100)
    const internal=layout.nodes.filter(node=>!node.leaf)
    assert.equal(internal.length,3)
    const xs=internal.map(node=>node.x).sort((a,b)=>a-b)
    near(xs[0],100,1e-9)
    near(xs[1],200,1e-9)
    near(xs[2],300,1e-9)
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
