/* Agnostic comparison pipeline: x-range, rebinning, row normalisation,
   barycentric projection, pairwise similarity, agglomerative clustering,
   dual PCA (samples or bins) and 2D EM/GMM. Pure functions, no DOM. */
import {fitGmm2d} from "./emGmm.js"

export const COMPARISON_METRICS={
    cosine:{
        label:"Cosine",
        description:"1 - cosine similarity of the normalised bin profiles",
        similarityDescription:"Cosine similarity (1 - cosine distance), from -1 to 1."
    },
    bray:{
        label:"Bray-Curtis",
        description:"sum |a-b| / sum (a+b) on the normalised bin profiles",
        similarityDescription:"1 - Bray-Curtis distance, from 0 to 1."
    },
    hellinger:{
        label:"Hellinger",
        description:"Euclidean distance between square-rooted normalised profiles",
        similarityDescription:"1 - Hellinger distance, from 0 to 1."
    },
    euclidean:{
        label:"Euclidean",
        description:"Euclidean distance on the normalised bin profiles",
        similarityDescription:"1 / (1 + Euclidean distance), from 0 to 1."
    }
}

export const COMPARISON_LINKAGES={
    average:{label:"Average",description:"Join clusters using the average distance between their members."},
    complete:{label:"Complete",description:"Join clusters using the largest distance between their members."},
    single:{label:"Single",description:"Join clusters using the smallest distance between their members."}
}

export const MAX_COMPARISON_BINS=4096
export const MAX_PCA_COMPONENTS=6
export const PCA_JACOBI_DIM_LIMIT=64
export function pcaMethod(pca){
    if(!pca?.nSamples||!pca?.nFeatures) return null
    const dimension=Math.min(pca.nSamples,pca.nFeatures)
    const solver=dimension<=PCA_JACOBI_DIM_LIMIT?"jacobi":"lanczos"
    return {solver,dimension,threshold:PCA_JACOBI_DIM_LIMIT}
}

const finite=value=>Number.isFinite(value)

export function extractWaveSeries(waves){
    const series=[]
    const skippedReasons={unsupportedShape:0,noFinitePoints:0}
    const usedNames=new Map()
    for(let index=0;index<(waves?.length??0);index++){
        const wave=waves[index]
        if(!wave||wave.degree!==2||wave.dims?.[1]!==2||!wave.core){
            skippedReasons.unsupportedShape++
            continue
        }
        const n=Math.floor(wave.dims[0]??0)
        const xs=new Float64Array(n)
        const ys=new Float64Array(n)
        let count=0
        for(let i=0;i<n;i++){
            const x=wave.core[i]
            const y=wave.core[n+i]
            if(!finite(x)||!finite(y)) continue
            xs[count]=x
            ys[count]=y
            count++
        }
        if(!count){
            skippedReasons.noFinitePoints++
            continue
        }
        const rawName=wave.metadata?.sourceName??wave.metadata?.sourceWave??wave.metadata?.title??wave.title??`input ${index+1}`
        const base=String(rawName||`input ${index+1}`)
        const seen=usedNames.get(base)??0
        usedNames.set(base,seen+1)
        const label=seen?`${base} #${seen+1}`:base
        series.push({
            id:`series-${index}`,
            index,
            label,
            sourceName:rawName??null,
            x:xs.subarray(0,count),
            y:ys.subarray(0,count),
            pointCount:count,
            metadata:wave.metadata??{},
            labels:Array.isArray(wave.labels)?wave.labels:null
        })
    }
    return {
        series,
        skipped:Object.values(skippedReasons).reduce((sum,count)=>sum+count,0),
        skippedReasons
    }
}

export function xRange(series){
    // Collect the finite X values in a Float64Array and use the native numeric
    // TypedArray sort: same global range/min-gap definition, without a JS array
    // of boxed numbers and without a comparator callback.
    let points=0
    let minX=Infinity
    let maxX=-Infinity
    for(const entry of series??[]){
        const x=entry.x
        for(let i=0;i<x.length;i++){
            const value=x[i]
            if(!finite(value)) continue
            points++
            if(value<minX) minX=value
            if(value>maxX) maxX=value
        }
    }
    if(!points) return {minX:null,maxX:null,minGap:null,autoBinWidth:null,points:0,unique:0}
    const xs=new Float64Array(points)
    let offset=0
    for(const entry of series??[]){
        const x=entry.x
        for(let i=0;i<x.length;i++){
            const value=x[i]
            if(finite(value)) xs[offset++]=value
        }
    }
    xs.sort()
    let minGap=Infinity
    let unique=1
    let previous=xs[0]
    for(let i=1;i<xs.length;i++){
        const value=xs[i]
        if(value===previous) continue
        unique++
        const gap=value-previous
        if(gap>0&&gap<minGap) minGap=gap
        previous=value
    }
    if(!finite(minGap)) minGap=null
    const span=maxX-minX
    const autoBinWidth=minGap!==null?2*minGap:(span>0?span:1)
    return {minX,maxX,minGap,autoBinWidth,points,unique}
}

export function rebinAndNormalize(series,{minX,maxX,binWidth}={}){
    const list=series??[]
    const nRows=list.length
    if(!nRows||!finite(minX)||!finite(maxX)||!finite(binWidth)||!(binWidth>0)){
        return {nRows:0,nBins:0,centers:new Float64Array(0),rows:new Float64Array(0),
            rawRows:new Float64Array(0),sums:new Float64Array(0),rowSums:new Float64Array(0)}
    }
    const span=maxX-minX
    const requestedBins=span<=0?1:Math.max(1,Math.ceil(span/binWidth-1e-12))
    const nBins=Math.min(requestedBins,MAX_COMPARISON_BINS)
    const effectiveBinWidth=span<=0
        ?binWidth
        :requestedBins>MAX_COMPARISON_BINS?span/nBins:binWidth
    const centers=new Float64Array(nBins)
    for(let b=0;b<nBins;b++) centers[b]=span<=0?minX:minX+(b+0.5)*effectiveBinWidth
    const rawRows=new Float64Array(nRows*nBins)
    const sums=new Float64Array(nRows)
    for(let r=0;r<nRows;r++){
        const entry=list[r]
        for(let i=0;i<entry.x.length;i++){
            const x=entry.x[i]
            const y=entry.y[i]
            if(!finite(x)||!finite(y)) continue
            if(x<minX||x>maxX) continue
            let b=span<=0?0:Math.floor((x-minX)/effectiveBinWidth)
            if(b<0) b=0
            if(b>=nBins) b=nBins-1
            rawRows[r*nBins+b]+=y
            sums[r]+=y
        }
    }
    const rows=new Float64Array(nRows*nBins)
    const rowSums=new Float64Array(nRows)
    for(let r=0;r<nRows;r++){
        let total=0
        for(let b=0;b<nBins;b++) total+=rawRows[r*nBins+b]
        rowSums[r]=total
        if(total>0){
            for(let b=0;b<nBins;b++) rows[r*nBins+b]=rawRows[r*nBins+b]/total
        }
    }
    return {nRows,nBins,centers,rows,rawRows,sums,rowSums,minX,maxX,
        binWidth:effectiveBinWidth,requestedBins}
}

export function barycentricProjection(rows,nRows,nCols){
    if(!nRows||!nCols){
        return {points:new Float64Array(0),poles:new Float64Array(0),nRows:0,nCols:0}
    }
    const points=new Float64Array(nRows*2)
    const poles=new Float64Array(nCols*2)
    const cosines=new Float64Array(nCols)
    const sines=new Float64Array(nCols)
    const twoPi=2*Math.PI
    // Precompute the unit-circle coordinates once; the projection then only
    // accumulates weight * table[bin] instead of calling cos/sin per row * bin.
    for(let j=0;j<nCols;j++){
        const theta=twoPi*j/nCols
        cosines[j]=Math.cos(theta)
        sines[j]=Math.sin(theta)
        poles[2*j]=cosines[j]
        poles[2*j+1]=sines[j]
    }
    for(let r=0;r<nRows;r++){
        let total=0
        for(let j=0;j<nCols;j++) total+=rows[r*nCols+j]
        if(!(total>0)) continue
        let x=0
        let y=0
        for(let j=0;j<nCols;j++){
            const weight=rows[r*nCols+j]/total
            if(weight===0) continue
            x+=weight*cosines[j]
            y+=weight*sines[j]
        }
        points[2*r]=x
        points[2*r+1]=y
    }
    return {points,poles,nRows,nCols}
}

export function pairDistance(a,b,nCols,metric="cosine"){
    if(metric==="cosine"){
        let dot=0
        let na=0
        let nb=0
        for(let j=0;j<nCols;j++){
            const x=a[j]
            const y=b[j]
            dot+=x*y
            na+=x*x
            nb+=y*y
        }
        if(!(na>0)||!(nb>0)) return 1
        return 1-dot/Math.sqrt(na*nb)
    }
    if(metric==="bray"){
        let diff=0
        let sum=0
        for(let j=0;j<nCols;j++){
            const x=a[j]
            const y=b[j]
            diff+=Math.abs(x-y)
            sum+=Math.abs(x+y)
        }
        return sum>0?diff/sum:0
    }
    if(metric==="hellinger"){
        let sum=0
        for(let j=0;j<nCols;j++){
            const d=Math.sqrt(Math.max(0,a[j]))-Math.sqrt(Math.max(0,b[j]))
            sum+=d*d
        }
        return Math.sqrt(0.5*sum)
    }
    let sum=0
    for(let j=0;j<nCols;j++){
        const d=a[j]-b[j]
        sum+=d*d
    }
    return Math.sqrt(sum)
}

export function similarityFromDistance(distance,metric="cosine"){
    if(metric==="cosine"){
        const value=1-distance
        return Math.max(-1,Math.min(1,value))
    }
    if(metric==="euclidean") return 1/(1+Math.max(0,distance))
    return Math.max(0,1-distance)
}

export function pairwiseComparison(rows,nRows,nCols,metric="cosine"){
    const distances=new Float64Array(nRows*nRows)
    const similarities=new Float64Array(nRows*nRows)
    // Method: move per-profile work out of the O(n^2) pair loop.
    // - cosine: precompute each row norm once; each pair only needs its dot product.
    // - Hellinger: precompute sqrt(max(0, x)) once; each pair only needs squared differences.
    const norms=metric==="cosine"?new Float64Array(nRows):null
    if(norms){
        for(let row=0;row<nRows;row++){
            let sum=0
            const start=row*nCols
            for(let bin=0;bin<nCols;bin++){
                const value=rows[start+bin]
                sum+=value*value
            }
            norms[row]=Math.sqrt(sum)
        }
    }
    const sqrtRows=metric==="hellinger"?new Float64Array(nRows*nCols):null
    if(sqrtRows){
        for(let index=0;index<sqrtRows.length;index++){
            sqrtRows[index]=Math.sqrt(Math.max(0,rows[index]))
        }
    }
    for(let i=0;i<nRows;i++){
        const iStart=i*nCols
        for(let j=i+1;j<nRows;j++){
            const jStart=j*nCols
            let d
            if(metric==="cosine"){
                let dot=0
                for(let bin=0;bin<nCols;bin++) dot+=rows[iStart+bin]*rows[jStart+bin]
                d=!(norms[i]>0)||!(norms[j]>0)?1:1-dot/(norms[i]*norms[j])
            }else if(metric==="hellinger"){
                let sum=0
                for(let bin=0;bin<nCols;bin++){
                    const difference=sqrtRows[iStart+bin]-sqrtRows[jStart+bin]
                    sum+=difference*difference
                }
                d=Math.sqrt(0.5*sum)
            }else if(metric==="bray"){
                let difference=0
                let total=0
                for(let bin=0;bin<nCols;bin++){
                    const x=rows[iStart+bin]
                    const y=rows[jStart+bin]
                    difference+=Math.abs(x-y)
                    total+=Math.abs(x+y)
                }
                d=total>0?difference/total:0
            }else{
                let sum=0
                for(let bin=0;bin<nCols;bin++){
                    const difference=rows[iStart+bin]-rows[jStart+bin]
                    sum+=difference*difference
                }
                d=Math.sqrt(sum)
            }
            const s=similarityFromDistance(d,metric)
            distances[i*nRows+j]=d
            distances[j*nRows+i]=d
            similarities[i*nRows+j]=s
            similarities[j*nRows+i]=s
        }
        similarities[i*nRows+i]=1
    }
    return {distances,similarities}
}

export function agglomerativeMerges(distances,n,linkage="average"){
    if(!n||n<2) return new Float64Array(0)
    // Method: nearest-neighbor chain (NNC) agglomeration for reducible linkages
    // (average, complete, single). Distances are updated in a reused n x n slot
    // matrix; each slot caches its nearest neighbour, and only cache entries that
    // pointed at a merged slot are invalidated. A reciprocal nearest-neighbour
    // pair is merged immediately, avoiding the O(n^3) full active-pair scan.
    const mode=linkage==="complete"?1:linkage==="single"?2:0
    const d=Float64Array.from(distances)
    const alive=new Uint8Array(n).fill(1)
    const actual=new Int32Array(n)
    for(let index=0;index<n;index++) actual[index]=index
    const sizes=new Float64Array(n).fill(1)
    const nn=new Int32Array(n)
    const nnValid=new Uint8Array(n)
    let activeCount=n
    let mergeIndex=0
    const merges=new Float64Array((n-1)*4)
    let stack=[]
    const nearest=slot=>{
        if(nnValid[slot]){
            const cached=nn[slot]
            return alive[cached]?cached:-1
        }
        let best=-1
        let bestDistance=Infinity
        const row=slot*n
        for(let other=0;other<n;other++){
            if(other===slot||!alive[other]) continue
            const value=d[row+other]
            if(best<0||value<bestDistance){
                best=other
                bestDistance=value
            }
        }
        if(best>=0){
            nn[slot]=best
            nnValid[slot]=1
        }
        return best
    }
    while(activeCount>1){
        let start=0
        while(start<n&&!alive[start]) start++
        stack=[start]
        while(activeCount>1){
            const a=stack[stack.length-1]
            const b=nearest(a)
            if(b<0){
                stack.pop()
                if(!stack.length) break
                continue
            }
            if(stack.length>=2&&stack[stack.length-2]===b){
                stack.pop()
                stack.pop()
                const leftActual=actual[b]
                const rightActual=actual[a]
                const height=d[b*n+a]
                const sizeB=sizes[b]
                const sizeA=sizes[a]
                const newSize=sizeB+sizeA
                const newId=n+mergeIndex
                merges[mergeIndex*4]=Math.min(leftActual,rightActual)
                merges[mergeIndex*4+1]=Math.max(leftActual,rightActual)
                merges[mergeIndex*4+2]=height
                merges[mergeIndex*4+3]=newSize
                mergeIndex++
                for(let other=0;other<n;other++){
                    if(other===b||other===a||!alive[other]) continue
                    const dl=d[b*n+other]
                    const dr=d[a*n+other]
                    let value
                    if(mode===1) value=Math.max(dl,dr)
                    else if(mode===2) value=Math.min(dl,dr)
                    else value=(dl*sizeB+dr*sizeA)/newSize
                    d[b*n+other]=value
                    d[other*n+b]=value
                }
                for(let other=0;other<n;other++){
                    if(!alive[other]) continue
                    if(other===b||(nnValid[other]&&(nn[other]===a||nn[other]===b))){
                        nnValid[other]=0
                    }
                }
                alive[a]=0
                actual[b]=newId
                sizes[b]=newSize
                nnValid[b]=0
                activeCount--
                if(!stack.length) break
            }else{
                stack.push(b)
            }
        }
    }
    return merges
}

export function agglomerativeTree(labels,distances,n,linkage="average"){
    if(!n) return null
    const merges=agglomerativeMerges(distances,n,linkage)
    return agglomerativeTreeFromMerges(labels,merges,n)
}

export function agglomerativeTreeFromMerges(labels,merges,n){
    if(!n) return null
    const clusters=new Map()
    for(let index=0;index<n;index++){
        clusters.set(index,{
            id:`L${index}`,
            leaf:true,
            height:0,
            size:1,
            label:labels?.[index]??`item ${index+1}`,
            members:[index],
            originalIndex:index,
            children:null
        })
    }
    for(let index=0;index<n-1;index++){
        const offset=index*4
        const leftId=Math.trunc(merges[offset])
        const rightId=Math.trunc(merges[offset+1])
        const left=clusters.get(leftId)
        const right=clusters.get(rightId)
        if(!left||!right) throw new Error("invalid agglomerative merge output")
        clusters.set(n+index,{
            id:`N${n+index}`,
            leaf:false,
            height:merges[offset+2],
            size:merges[offset+3],
            label:`merge ${left.label}+${right.label}`,
            members:[...left.members,...right.members],
            originalIndex:null,
            children:[left,right]
        })
    }
    return clusters.get(2*n-2)??null
}

export function layoutClusterTree(tree,{width=600,leafGap=18}={}){
    if(!tree) return {leaves:[],nodes:[],links:[],width,height:0,maxHeight:0,heightScale:"rank"}
    const leaves=[]
    const collect=node=>{
        if(!node) return
        if(node.leaf){ leaves.push(node); return }
        for(const child of node.children??[]) collect(child)
    }
    collect(tree)
    const order=new Map(leaves.map((leaf,index)=>[leaf,index]))
    const yOf=new Map()
    let maxHeight=0
    const internalHeights=[]
    const measure=node=>{
        if(!node||node.leaf) return
        maxHeight=Math.max(maxHeight,node.height)
        internalHeights.push(node.height)
        for(const child of node.children??[]) measure(child)
    }
    measure(tree)
    // Method: rank-equalised horizontal axis. Distance distributions from
    // similarity matrices are often strongly skewed (most merges tiny, a few
    // large), which squashes the whole tree at x ~ 0 on a linear height axis.
    // Each distinct merge height instead receives an equal horizontal step,
    // preserving the parent >= child ordering while spreading branches across
    // the full width. Actual heights stay on every node/link.
    const uniqueHeights=[...new Set(internalHeights.filter(value=>Number.isFinite(value)&&value>0))]
        .sort((a,b)=>a-b)
    const rankByHeight=new Map(uniqueHeights.map((height,index)=>[height,index+1]))
    const xOf=node=>{
        if(!node||node.leaf||!(node.height>0)||!uniqueHeights.length) return 0
        const rank=rankByHeight.get(node.height)
        return rank===undefined?0:(rank/uniqueHeights.length)*width
    }
    const assign=node=>{
        if(node.leaf){
            const y=((order.get(node)??0)+0.5)*leafGap
            yOf.set(node,y)
            return y
        }
        const ys=(node.children??[]).map(assign)
        const y=ys.length?ys.reduce((sum,value)=>sum+value,0)/ys.length:0
        yOf.set(node,y)
        return y
    }
    assign(tree)
    const nodes=[]
    const links=[]
    const walk=node=>{
        nodes.push({
            id:node.id,
            x:xOf(node),
            y:yOf.get(node),
            leaf:node.leaf,
            height:node.height,
            size:node.size,
            label:node.label,
            originalIndex:node.originalIndex??null
        })
        if(node.leaf) return
        const px=xOf(node)
        const py=yOf.get(node)
        for(const child of node.children??[]){
            links.push({x1:px,y1:py,x2:xOf(child),y2:yOf.get(child)})
            walk(child)
        }
    }
    walk(tree)
    return {
        leaves:leaves.map((leaf,index)=>({
            id:leaf.id,
            x:0,
            y:(index+0.5)*leafGap,
            label:leaf.label,
            size:leaf.size,
            originalIndex:leaf.originalIndex
        })),
        nodes,
        links,
        width,
        height:Math.max(1,leaves.length)*leafGap,
        maxHeight,
        heightScale:"rank"
    }
}

function jacobiEigenSymmetric(matrix,n){
    if(!n) return {values:new Float64Array(0),vectors:new Float64Array(0)}
    const a=Float64Array.from(matrix)
    const v=new Float64Array(n*n)
    for(let i=0;i<n;i++) v[i*n+i]=1
    const maxSweeps=Math.max(30,8*n)
    for(let sweep=0;sweep<maxSweeps;sweep++){
        let off=0
        for(let p=0;p<n;p++){
            for(let q=p+1;q<n;q++) off+=a[p*n+q]*a[p*n+q]
        }
        if(off<=1e-24) break
        for(let p=0;p<n;p++){
            for(let q=p+1;q<n;q++){
                const apq=a[p*n+q]
                if(Math.abs(apq)<=1e-18) continue
                const theta=0.5*Math.atan2(2*apq,a[q*n+q]-a[p*n+p])
                const c=Math.cos(theta)
                const s=Math.sin(theta)
                for(let k=0;k<n;k++){
                    const akp=a[k*n+p]
                    const akq=a[k*n+q]
                    a[k*n+p]=c*akp-s*akq
                    a[k*n+q]=s*akp+c*akq
                }
                for(let k=0;k<n;k++){
                    const apk=a[p*n+k]
                    const aqk=a[q*n+k]
                    a[p*n+k]=c*apk-s*aqk
                    a[q*n+k]=s*apk+c*aqk
                }
                for(let k=0;k<n;k++){
                    const vkp=v[k*n+p]
                    const vkq=v[k*n+q]
                    v[k*n+p]=c*vkp-s*vkq
                    v[k*n+q]=s*vkp+c*vkq
                }
            }
        }
    }
    const order=Array.from({length:n},(_,index)=>index)
        .sort((i,j)=>a[j*n+j]-a[i*n+i])
    const values=new Float64Array(n)
    const vectors=new Float64Array(n*n)
    for(let component=0;component<n;component++){
        const source=order[component]
        values[component]=a[source*n+source]
        for(let row=0;row<n;row++) vectors[row*n+component]=v[row*n+source]
    }
    return {values,vectors}
}

function lanczosTopEigen(dim,k,multiply){
    if(!dim||!k) return {values:new Float64Array(k),vectors:new Float64Array(k*dim)}
    const steps=Math.min(dim,Math.max(48,8*k))
    const basis=new Float64Array(steps*dim)
    let state=0x12345678
    let normSquared=0
    for(let index=0;index<dim;index++){
        state=(Math.imul(1664525,state)+1013904223)>>>0
        const value=(state+0.5)/4294967296-0.5
        basis[index]=value
        normSquared+=value*value
    }
    const norm=Math.sqrt(normSquared)
    if(norm>0){
        for(let index=0;index<dim;index++) basis[index]/=norm
    }else{
        basis[0]=1
    }
    const diagonal=new Float64Array(steps)
    const offDiagonal=new Float64Array(steps)
    let used=0
    const w=new Float64Array(dim)
    for(let step=0;step<steps;step++){
        multiply(basis.subarray(step*dim,(step+1)*dim),w)
        let alpha=0
        for(let index=0;index<dim;index++){
            alpha+=basis[step*dim+index]*w[index]
        }
        diagonal[step]=alpha
        used=step+1
        for(let index=0;index<dim;index++){
            w[index]-=alpha*basis[step*dim+index]
        }
        for(let pass=0;pass<2;pass++){
            for(let previous=0;previous<=step;previous++){
                let coefficient=0
                for(let index=0;index<dim;index++){
                    coefficient+=basis[previous*dim+index]*w[index]
                }
                for(let index=0;index<dim;index++){
                    w[index]-=coefficient*basis[previous*dim+index]
                }
            }
        }
        let betaSquared=0
        for(let index=0;index<dim;index++) betaSquared+=w[index]*w[index]
        const beta=Math.sqrt(betaSquared)
        if(beta<=1e-12){
            offDiagonal[step]=0
            break
        }
        if(step+1>=steps) break
        offDiagonal[step]=beta
        const inverse=1/beta
        for(let index=0;index<dim;index++){
            basis[(step+1)*dim+index]=w[index]*inverse
        }
    }
    const size=used
    const tridiagonal=new Float64Array(size*size)
    for(let row=0;row<size;row++){
        tridiagonal[row*size+row]=diagonal[row]
        if(row+1<size){
            const value=offDiagonal[row]
            tridiagonal[row*size+row+1]=value
            tridiagonal[(row+1)*size+row]=value
        }
    }
    const eigen=jacobiEigenSymmetric(tridiagonal,size)
    const count=Math.min(k,size)
    const values=new Float64Array(k)
    const vectors=new Float64Array(k*dim)
    for(let component=0;component<count;component++){
        values[component]=eigen.values[component]
        const base=component*dim
        for(let row=0;row<size;row++){
            const coefficient=eigen.vectors[row*size+component]
            for(let index=0;index<dim;index++){
                vectors[base+index]+=coefficient*basis[row*dim+index]
            }
        }
    }
    return {values,vectors}
}

export function pcaDual(data,nSamples,nFeatures,nComponents=2,{standardize=false}={}){
    if(!nSamples||!nFeatures||!data||data.length!==nSamples*nFeatures){
        return {scores:new Float64Array(0),components:new Float64Array(0),
            explained:new Float64Array(0),explainedRatio:new Float64Array(0),
            means:new Float64Array(0),stds:new Float64Array(0),
            nSamples:0,nFeatures:0,nComponents:0}
    }
    const means=new Float64Array(nFeatures)
    for(let i=0;i<nSamples;i++){
        for(let j=0;j<nFeatures;j++) means[j]+=data[i*nFeatures+j]
    }
    for(let j=0;j<nFeatures;j++) means[j]/=nSamples
    const stds=new Float64Array(nFeatures).fill(1)
    if(standardize&&nSamples>1){
        for(let j=0;j<nFeatures;j++){
            let sum=0
            for(let i=0;i<nSamples;i++){
                const d=data[i*nFeatures+j]-means[j]
                sum+=d*d
            }
            stds[j]=Math.sqrt(sum/(nSamples-1))||1
        }
    }
    const x=new Float64Array(nSamples*nFeatures)
    let totalVariance=0
    for(let i=0;i<nSamples;i++){
        for(let j=0;j<nFeatures;j++){
            const value=(data[i*nFeatures+j]-means[j])/stds[j]
            x[i*nFeatures+j]=value
            totalVariance+=value*value
        }
    }
    totalVariance=nSamples>1?totalVariance/(nSamples-1):0
    const maxComponents=Math.max(1,Math.min(Math.trunc(nComponents)||1,nSamples,nFeatures))
    const k=maxComponents
    const scores=new Float64Array(nSamples*k)
    const components=new Float64Array(nFeatures*k)
    const explained=new Float64Array(k)
    if(nSamples<=1||!(totalVariance>0)){
        return {scores,components,explained,
            explainedRatio:new Float64Array(k),means,stds,
            nSamples,nFeatures,nComponents:k,totalVariance}
    }
    // Method: full Jacobi eigendecomposition is exact but O(dim^3); it is kept
    // only for small dimensions (<= 64). Larger problems use Lanczos on the
    // implicit covariance/Gram operator: each matvec only applies X or X^T
    // (O(n * features)), with full reorthogonalization, and only a tiny
    // tridiagonal Jacobi problem is solved. This delivers the leading k
    // components without forming/rotating the n x n covariance/Gram matrix.
    const JACOBI_DIM_LIMIT=PCA_JACOBI_DIM_LIMIT
    if(nFeatures<=nSamples){
        if(nFeatures<=JACOBI_DIM_LIMIT){
            const cov=new Float64Array(nFeatures*nFeatures)
            for(let a=0;a<nFeatures;a++){
                for(let b=a;b<nFeatures;b++){
                    let sum=0
                    for(let i=0;i<nSamples;i++) sum+=x[i*nFeatures+a]*x[i*nFeatures+b]
                    const value=sum/(nSamples-1)
                    cov[a*nFeatures+b]=value
                    cov[b*nFeatures+a]=value
                }
            }
            const eigen=jacobiEigenSymmetric(cov,nFeatures)
            for(let c=0;c<k;c++){
                let maxAbs=0
                let maxIndex=0
                for(let j=0;j<nFeatures;j++){
                    const value=eigen.vectors[j*nFeatures+c]
                    if(Math.abs(value)>maxAbs){ maxAbs=Math.abs(value); maxIndex=j }
                }
                const sign=eigen.vectors[maxIndex*nFeatures+c]<0?-1:1
                explained[c]=Math.max(0,eigen.values[c])
                for(let j=0;j<nFeatures;j++){
                    const loading=sign*eigen.vectors[j*nFeatures+c]
                    components[j*k+c]=loading
                    for(let i=0;i<nSamples;i++){
                        scores[i*k+c]+=x[i*nFeatures+j]*loading
                    }
                }
            }
        }else{
            const scratch=new Float64Array(nSamples)
            const scale=nSamples-1
            const multiply=(vector,out)=>{
                for(let sample=0;sample<nSamples;sample++){
                    const row=sample*nFeatures
                    let sum=0
                    for(let feature=0;feature<nFeatures;feature++){
                        sum+=x[row+feature]*vector[feature]
                    }
                    scratch[sample]=sum
                }
                for(let feature=0;feature<nFeatures;feature++) out[feature]=0
                for(let sample=0;sample<nSamples;sample++){
                    const coefficient=scratch[sample]
                    const row=sample*nFeatures
                    for(let feature=0;feature<nFeatures;feature++){
                        out[feature]+=x[row+feature]*coefficient
                    }
                }
                for(let feature=0;feature<nFeatures;feature++) out[feature]/=scale
            }
            const top=lanczosTopEigen(nFeatures,k,multiply)
            for(let c=0;c<k;c++){
                const base=c*nFeatures
                const lambda=Math.max(0,top.values[c])
                explained[c]=lambda
                let maxAbs=0
                let maxIndex=0
                for(let feature=0;feature<nFeatures;feature++){
                    const value=top.vectors[base+feature]
                    if(Math.abs(value)>maxAbs){ maxAbs=Math.abs(value); maxIndex=feature }
                }
                const sign=top.vectors[base+maxIndex]<0?-1:1
                for(let feature=0;feature<nFeatures;feature++){
                    components[feature*k+c]=sign*top.vectors[base+feature]
                }
                for(let sample=0;sample<nSamples;sample++){
                    const row=sample*nFeatures
                    let sum=0
                    for(let feature=0;feature<nFeatures;feature++){
                        sum+=x[row+feature]*(sign*top.vectors[base+feature])
                    }
                    scores[sample*k+c]=sum
                }
            }
        }
    }else if(nSamples<=JACOBI_DIM_LIMIT){
        const gram=new Float64Array(nSamples*nSamples)
        for(let i=0;i<nSamples;i++){
            for(let j=i;j<nSamples;j++){
                let sum=0
                for(let f=0;f<nFeatures;f++) sum+=x[i*nFeatures+f]*x[j*nFeatures+f]
                const value=sum/(nSamples-1)
                gram[i*nSamples+j]=value
                gram[j*nSamples+i]=value
            }
        }
        const eigen=jacobiEigenSymmetric(gram,nSamples)
        for(let c=0;c<k;c++){
            const lambda=Math.max(0,eigen.values[c])
            explained[c]=lambda
            const mu=lambda*(nSamples-1)
            const sqrtMu=Math.sqrt(Math.max(0,mu))
            let maxAbs=0
            let maxIndex=0
            const loading=new Float64Array(nFeatures)
            if(sqrtMu>1e-15){
                for(let f=0;f<nFeatures;f++){
                    let sum=0
                    for(let i=0;i<nSamples;i++){
                        sum+=x[i*nFeatures+f]*eigen.vectors[i*nSamples+c]
                    }
                    loading[f]=sum/sqrtMu
                }
                for(let f=0;f<nFeatures;f++){
                    if(Math.abs(loading[f])>maxAbs){ maxAbs=Math.abs(loading[f]); maxIndex=f }
                }
            }
            const sign=loading[maxIndex]<0?-1:1
            for(let f=0;f<nFeatures;f++) components[f*k+c]=sign*loading[f]
            for(let i=0;i<nSamples;i++){
                scores[i*k+c]=sign*sqrtMu*eigen.vectors[i*nSamples+c]
            }
        }
    }else{
        const scratch=new Float64Array(nFeatures)
        const scale=nSamples-1
        const multiply=(vector,out)=>{
            for(let feature=0;feature<nFeatures;feature++) scratch[feature]=0
            for(let sample=0;sample<nSamples;sample++){
                const coefficient=vector[sample]
                const row=sample*nFeatures
                for(let feature=0;feature<nFeatures;feature++){
                    scratch[feature]+=x[row+feature]*coefficient
                }
            }
            for(let sample=0;sample<nSamples;sample++){
                const row=sample*nFeatures
                let sum=0
                for(let feature=0;feature<nFeatures;feature++){
                    sum+=x[row+feature]*scratch[feature]
                }
                out[sample]=sum/scale
            }
        }
        const top=lanczosTopEigen(nSamples,k,multiply)
        for(let c=0;c<k;c++){
            const base=c*nSamples
            const lambda=Math.max(0,top.values[c])
            explained[c]=lambda
            const mu=lambda*(nSamples-1)
            const sqrtMu=Math.sqrt(Math.max(0,mu))
            let maxAbs=0
            let maxIndex=0
            const loading=new Float64Array(nFeatures)
            if(sqrtMu>1e-15){
                for(let f=0;f<nFeatures;f++){
                    let sum=0
                    for(let i=0;i<nSamples;i++){
                        sum+=x[i*nFeatures+f]*top.vectors[base+i]
                    }
                    loading[f]=sum/sqrtMu
                }
                for(let f=0;f<nFeatures;f++){
                    if(Math.abs(loading[f])>maxAbs){ maxAbs=Math.abs(loading[f]); maxIndex=f }
                }
            }
            const sign=loading[maxIndex]<0?-1:1
            for(let f=0;f<nFeatures;f++) components[f*k+c]=sign*loading[f]
            for(let i=0;i<nSamples;i++){
                scores[i*k+c]=sign*sqrtMu*top.vectors[base+i]
            }
        }
    }
    const explainedRatio=new Float64Array(k)
    for(let c=0;c<k;c++) explainedRatio[c]=totalVariance>0?explained[c]/totalVariance:0
    return {scores,components,explained,explainedRatio,means,stds,
        nSamples,nFeatures,nComponents:k,totalVariance}
}

export function assembleComparisonResult(
    list,options,rebinned,barycentric,pairwise,pcaEntries,pcaBins,gmm,merges=null,computedRange=null
){
    const range=computedRange??xRange(list)
    const labels=list.map(entry=>entry.label)
    const metric=COMPARISON_METRICS[options.metric]?options.metric:"cosine"
    const linkage=COMPARISON_LINKAGES[options.linkage]?options.linkage:"average"
    const tree=merges
        ?agglomerativeTreeFromMerges(labels,merges,rebinned.nRows)
        :agglomerativeTree(labels,pairwise.distances,rebinned.nRows,linkage)
    const dendrogram=layoutClusterTree(tree,{width:560,leafGap:18})
    return {
        range,binWidth:rebinned.binWidth,minX:rebinned.minX,maxX:rebinned.maxX,series:list,
        nSeries:rebinned.nRows,nBins:rebinned.nBins,centers:rebinned.centers,
        rawRows:rebinned.rawRows,normalized:rebinned.rows,rowSums:rebinned.rowSums,
        rebinned,barycentric,pairwise,metric,linkage,tree,dendrogram,
        pcaEntries,pcaBins,gmm,standardize:Boolean(options.standardize)
    }
}

export function analyzeComparison(series,options={}){
    const list=series??[]
    const range=xRange(list)
    if(!list.length||range.minX===null){
        return {
            range,binWidth:null,minX:null,maxX:null,series:list,
            nSeries:0,nBins:0,centers:new Float64Array(0),
            normalized:new Float64Array(0),rowSums:new Float64Array(0),
            barycentric:null,pairwise:null,tree:null,dendrogram:null,
            pcaEntries:null,pcaBins:null,gmm:null
        }
    }
    const requestedWidth=Number(options.binWidth)
    const binWidth=finite(requestedWidth)&&requestedWidth>0?requestedWidth:range.autoBinWidth
    const minX=finite(options.minX)?options.minX:range.minX
    const maxX=finite(options.maxX)?options.maxX:range.maxX
    if(!(maxX>minX)){
        return {
            range,binWidth,minX,maxX,series:list,
            nSeries:list.length,nBins:0,centers:new Float64Array(0),
            normalized:new Float64Array(0),rowSums:new Float64Array(0),
            barycentric:null,pairwise:null,tree:null,dendrogram:null,
            pcaEntries:null,pcaBins:null,gmm:null
        }
    }
    const rebinned=rebinAndNormalize(list,{minX,maxX,binWidth})
    const {nRows,nBins,rows}=rebinned
    const barycentric=barycentricProjection(rows,nRows,nBins)
    const metric=COMPARISON_METRICS[options.metric]?options.metric:"cosine"
    const pairwise=pairwiseComparison(rows,nRows,nBins,metric)
    const standardize=Boolean(options.standardize)
    const pcaEntries=pcaDual(rows,nRows,nBins,MAX_PCA_COMPONENTS,{standardize})
    const transposed=new Float64Array(nBins*nRows)
    for(let r=0;r<nRows;r++){
        for(let b=0;b<nBins;b++) transposed[b*nRows+r]=rows[r*nBins+b]
    }
    const pcaBins=pcaDual(transposed,nBins,nRows,MAX_PCA_COMPONENTS,{standardize})
    let gmm=null
    if(nRows>=2){
        const points=[]
        const k=pcaEntries.nComponents
        for(let r=0;r<nRows;r++){
            points.push([pcaEntries.scores[r*k]??0,k>1?pcaEntries.scores[r*k+1]??0:0])
        }
        const requested=Math.trunc(Number(options.gmmClusters))
        const maxComponents=Math.max(1,Math.min(6,nRows-1))
        try{
            gmm=fitGmm2d(points,{
                k:requested>=1?Math.min(requested,maxComponents):null,
                maxComponents,
                maxIterations:400,
                tolerance:1e-7,
                seed:finite(options.seed)?Math.trunc(options.seed):42
            })
        }catch{
            gmm=null
        }
    }
    return assembleComparisonResult(
        list,options,rebinned,barycentric,pairwise,pcaEntries,pcaBins,gmm
    )
}
