import {test} from "node:test"
import assert from "node:assert/strict"
import {
    comparison_agglomerative,
    comparison_barycentric,
    comparison_pairwise,
    comparison_pca,
    comparison_rebin
} from "../XOP/rust-extension/pkg-node/attribrustor.js"
import {
    agglomerativeMerges,
    barycentricProjection,
    pairwiseComparison,
    pcaDual,
    rebinAndNormalize
} from "./comparison.js"

const near=(actual,expected,tolerance=1e-9)=>{
    const scale=Math.max(1,Math.abs(actual),Math.abs(expected))
    assert.ok(
        Math.abs(actual-expected)<=tolerance*scale,
        `expected ${actual} to be within ${tolerance} of ${expected}`
    )
}
const nearArrays=(actual,expected,tolerance=1e-9)=>{
    assert.equal(actual.length,expected.length)
    for(let index=0;index<actual.length;index++){
        near(actual[index],expected[index],tolerance)
    }
}

function unpackPca(flat){
    const nSamples=flat[0],nFeatures=flat[1],nComponents=flat[2],totalVariance=flat[3]
    let offset=4
    const take=length=>{
        const values=flat.slice(offset,offset+length)
        offset+=length
        return values
    }
    return {
        nSamples,nFeatures,nComponents,totalVariance,
        scores:take(nSamples*nComponents),
        components:take(nFeatures*nComponents),
        explained:take(nComponents),
        explainedRatio:take(nComponents),
        means:take(nFeatures),
        stds:take(nFeatures)
    }
}

test("Rust rebinning, barycentric projection and every pair metric match JavaScript",()=>{
    const xs=Float64Array.from([0,1,2,3, 0,1,2,3])
    const ys=Float64Array.from([10,0,0,0, 0,0,0,10])
    const offsets=Uint32Array.from([0,4,8])
    const rebinnedFlat=comparison_rebin(xs,ys,offsets,2,0,3)
    const rebinned=rebinAndNormalize([
        {label:"A",x:xs.subarray(0,4),y:ys.subarray(0,4)},
        {label:"B",x:xs.subarray(4),y:ys.subarray(4)}
    ],{minX:0,maxX:3,binWidth:2})
    const nRows=rebinned.nRows,nBins=rebinned.nBins
    let offset=10+nBins
    const matrixLength=nRows*nBins
    nearArrays(rebinnedFlat.slice(offset+matrixLength,offset+2*matrixLength),rebinned.rows)
    offset+=2*matrixLength
    nearArrays(rebinnedFlat.slice(offset+nRows,offset+2*nRows),rebinned.rowSums)
    const boundedFlat=comparison_rebin(xs,ys,offsets,1,1,2)
    const bounded=rebinAndNormalize([
        {label:"A",x:xs.subarray(0,4),y:ys.subarray(0,4)},
        {label:"B",x:xs.subarray(4),y:ys.subarray(4)}
    ],{minX:1,maxX:2,binWidth:1})
    assert.equal(boundedFlat[0],bounded.minX)
    assert.equal(boundedFlat[1],bounded.maxX)
    const boundedRowsStart=10+bounded.nBins+2*bounded.nRows*bounded.nBins
    nearArrays(
        boundedFlat.slice(boundedRowsStart,boundedRowsStart+bounded.rows.length),
        bounded.rows
    )

    const barycentric=comparison_barycentric(rebinned.rows,nRows,nBins)
    const expectedBarycentric=barycentricProjection(rebinned.rows,nRows,nBins)
    nearArrays(barycentric.slice(0,nRows*2),expectedBarycentric.points)
    nearArrays(barycentric.slice(nRows*2),expectedBarycentric.poles)

    for(const [metricId,metric] of ["cosine","bray","hellinger","euclidean"].entries()){
        const flat=comparison_pairwise(rebinned.rows,nRows,nBins,metricId)
        const expected=pairwiseComparison(rebinned.rows,nRows,nBins,metric)
        nearArrays(flat.slice(0,nRows*nRows),expected.distances)
        nearArrays(flat.slice(nRows*nRows),expected.similarities)
    }
})

test("Rust average-linkage merges preserve the JS hierarchy",()=>{
    const distances=Float64Array.from([
        0,0.1,0.9,
        0.1,0,0.8,
        0.9,0.8,0
    ])
    const merges=comparison_agglomerative(distances,3,0)
    nearArrays(merges.slice(0,4),[0,1,0.1,2])
    nearArrays(merges.slice(4,8),[2,3,0.85,3])
})

test("Rust covariance and dual PCA match scores, loadings and variance",()=>{
    const datasets=[
        {data:Float64Array.from([-2,0,2,0,0,0,0,0]),nSamples:4,nFeatures:2},
        {data:Float64Array.from({length:4*40},(_,index)=>{
            const sample=Math.floor(index/40)
            const feature=index%40
            return Math.sin(sample*0.7+feature*0.13)+sample*feature*0.001
        }),nSamples:4,nFeatures:40}
    ]
    for(const {data,nSamples,nFeatures} of datasets){
        for(const standardize of [false,true]){
            const rust=unpackPca(comparison_pca(
                data,nSamples,nFeatures,Math.min(2,nSamples,nFeatures),standardize
            ))
            const js=pcaDual(
                data,nSamples,nFeatures,Math.min(2,nSamples,nFeatures),{standardize}
            )
            near(rust.totalVariance,js.totalVariance,1e-8)
            nearArrays(rust.scores,js.scores,1e-7)
            nearArrays(rust.components,js.components,1e-7)
            nearArrays(rust.explained,js.explained,1e-7)
            nearArrays(rust.explainedRatio,js.explainedRatio,1e-7)
            nearArrays(rust.means,js.means,1e-10)
            nearArrays(rust.stds,js.stds,1e-10)
        }
    }
})

test("Rust Lanczos PCA matches JavaScript on both large-matrix branches",()=>{
    const scales=[6,5,4,3,2,1]
    for(const [nSamples,nFeatures] of [[80,120],[120,80]]){
        const data=new Float64Array(nSamples*nFeatures)
        for(let component=0;component<scales.length;component++){
            for(let sample=0;sample<nSamples;sample++){
                data[sample*nFeatures+component]=scales[component]
                    *Math.cos(Math.PI*(sample+0.5)*(component+1)/nSamples)
            }
        }
        const rust=unpackPca(comparison_pca(data,nSamples,nFeatures,6,false))
        const js=pcaDual(data,nSamples,nFeatures,6)
        nearArrays(rust.scores,js.scores,1e-9)
        nearArrays(rust.components,js.components,1e-9)
        nearArrays(rust.explained,js.explained,1e-9)
        nearArrays(rust.explainedRatio,js.explainedRatio,1e-9)
    }
})

test("Rust nearest-neighbor-chain merges match JavaScript for every linkage",()=>{
    const n=40
    const distances=new Float64Array(n*n)
    let seed=987654321
    for(let i=0;i<n;i++){
        for(let j=i+1;j<n;j++){
            seed=(Math.imul(1664525,seed)+1013904223)>>>0
            const value=(seed/4294967296)*10
            distances[i*n+j]=value
            distances[j*n+i]=value
        }
    }
    for(const [linkageId,linkage] of ["average","complete","single"].entries()){
        const rust=comparison_agglomerative(distances,n,linkageId)
        const js=agglomerativeMerges(distances,n,linkage)
        nearArrays(rust,js,1e-12)
    }
})
