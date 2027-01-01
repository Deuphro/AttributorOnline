// Chromatography ion maps — pure-JS twin of XOP/rust-extension/src/chromato.rs.
//
// Same contract, same arithmetic, proven byte-for-byte by
// scripts/chromatoParity.test.mjs:
//   - chromatoMapCore(payload) builds the [m/z rows × axis columns] map from
//     multiplexed scans (mz, intensity, offsets, axis + options);
//   - chromatoIslandsCore(payload) runs the Hoshen–Kopelman labelling and the
//     legacy filters (min pixels, min time span, optional single-row drop).
// Both return a FLAT Float64Array with the shared 8-value header; the unpack
// helpers turn that into named typed arrays for the node and the presenter.
// Exported also for workerPool.js's local fallback, so a browser without
// workers runs the very same function the worker runs.

export const CHROMATO_HEADER=8

export const CHROMATO_STATUS={
    OK:0,
    EMPTY:1,
    NO_SIGNAL:2,
    TOO_LARGE:3
}

const MAX_CELLS=8_000_000
const MAX_MASS_ROWS=500_000
const FAT_BIN_WIDTH=0.1
const FAT_MAX_BINS=4096
const DIFFMASS_STEP=10

export function chromatoMassGridCoordinate(mass,minMass,gridMode,gridParam){
    return gridMode===0?(1/minMass-1/mass)/gridParam:(mass-minMass)/gridParam
}

/* Legacy FAT level of one spectrum: the falling edge of the noise mode in
   the log10-intensity histogram. The legacy Igor code differentiates the
   histogram and runs FindPeak /N (negative peak) with a threshold of a
   quarter of the deepest derivative, scanning right to left. Mirrors
   chromato.rs fat_level. */
function fatLevel(values){
    const logs=[]
    for(let i=0;i<values.length;i++){
        const v=values[i]
        if(Number.isFinite(v)&&v>0){
            const l=Math.log10(v)
            if(Number.isFinite(l)) logs.push(l)
        }
    }
    if(!logs.length) return NaN
    let min=logs[0]
    let max=logs[0]
    for(const l of logs){
        if(l<min) min=l
        if(l>max) max=l
    }
    if(!(max>min)) return min
    // The 1e-9 nudge keeps a value sitting on a bin edge on the same side of
    // it in both languages: log10/pow can differ by an ULP, and without the
    // nudge that ULP moved the FAT mode from one bin to another.
    const span=(max-min)/FAT_BIN_WIDTH
    const bins=Math.min(FAT_MAX_BINS,Math.max(1,Math.floor(span+1e-9)+1))
    const hist=new Float64Array(bins)
    for(const l of logs){
        let index=Math.floor((l-min)/FAT_BIN_WIDTH+1e-9)
        if(index<0) index=0
        if(index>=bins) index=bins-1
        hist[index]+=1
    }
    if(bins<2) return min
    const derivative=new Float64Array(bins-1)
    let deepest=Infinity
    let deepestIndex=0
    for(let i=0;i<bins-1;i++){
        const d=hist[i+1]-hist[i]
        derivative[i]=d
        if(d<deepest){
            deepest=d
            deepestIndex=i
        }
    }
    if(!Number.isFinite(deepest)||deepest>=0) return min
    const threshold=deepest/4
    let peakIndex=-1
    for(let i=derivative.length-1;i>=0;i--){
        const d=derivative[i]
        if(d>threshold) continue
        const left=i===0?Infinity:derivative[i-1]
        const right=i===derivative.length-1?Infinity:derivative[i+1]
        if(d<=left&&d<=right){
            peakIndex=i
            break
        }
    }
    if(peakIndex<0) peakIndex=deepestIndex
    return min+peakIndex*FAT_BIN_WIDTH
}

function autoNoise(mz,intensity,offsets,nTime,sigma){
    const levels=[]
    for(let scan=0;scan<nTime;scan++){
        const rawStart=Math.trunc(offsets[scan])
        const rawEnd=Math.trunc(offsets[scan+1])
        if(!Number.isFinite(rawStart)||!Number.isFinite(rawEnd)) continue
        if(rawStart<0||rawEnd<=rawStart) continue
        const start=Math.min(rawStart,mz.length,intensity.length)
        const end=Math.min(rawEnd,mz.length,intensity.length)
        if(end<=start) continue
        const slice=intensity.subarray?intensity.subarray(start,end):intensity.slice(start,end)
        const level=fatLevel(slice)
        if(Number.isFinite(level)) levels.push(level)
    }
    if(!levels.length) return NaN
    let usable=levels.filter(l=>l>0)
    if(!usable.length) usable=levels
    const n=usable.length
    let sum=0
    for(const v of usable) sum+=v
    const mean=sum/n
    let acc=0
    for(const v of usable){
        const d=v-mean
        acc+=d*d
    }
    const variance=acc/n
    const exponent=mean+sigma*Math.sqrt(Math.max(0,variance))
    return Math.pow(10,exponent)
}

/* Map construction. Output layout (see chromato.rs):
   header [nMass, nTime, noiseCut, gridParam, minMass, status, gridMode, nSelected]
   then massAxis[nMass], timeAxis[nTime], map[nMass*nTime]. */
export function chromatoMapCore(payload={}){
    const mz=payload.mz??new Float64Array(0)
    const intensity=payload.intensity??new Float64Array(0)
    const offsets=payload.offsets??new Float64Array(0)
    const axis=payload.axis??new Float64Array(0)
    const noise=Number.isFinite(payload.noise)?payload.noise:0
    const noiseSigma=Number.isFinite(payload.noiseSigma)?payload.noiseSigma:0
    const minMass=Number.isFinite(payload.minMass)?payload.minMass:0
    const maxMass=Number.isFinite(payload.maxMass)?payload.maxMass:0

    const nTime=offsets.length>=2?offsets.length-1:0
    const out=[0,0,0,0,0,0,0,0]
    out[1]=nTime
    out[4]=minMass
    if(nTime===0||mz.length===0||intensity.length===0){
        out[5]=CHROMATO_STATUS.EMPTY
        return Float64Array.from(out)
    }

    const sigma=Number.isFinite(noiseSigma)&&noiseSigma>0?noiseSigma:0
    let cut=Number.isFinite(noise)&&noise>0?noise:autoNoise(mz,intensity,offsets,nTime,sigma)
    if(!Number.isFinite(cut)||cut<=0) cut=Number.MIN_VALUE
    out[2]=cut

    const upper=Number.isFinite(maxMass)&&maxMass>0?maxMass:Infinity
    const lower=Number.isFinite(minMass)&&minMass>0?minMass:-Infinity
    const keep=(value,mass)=>Number.isFinite(value)&&value>cut&&Number.isFinite(mass)&&mass>=lower&&mass<=upper

    const counts=new Array(nTime).fill(0)
    const scans=new Array(nTime)
    let minf=Infinity
    let selectedTotal=0
    for(let scan=0;scan<nTime;scan++){
        const rawStart=Math.max(0,Math.trunc(offsets[scan]))
        const rawEnd=Math.max(0,Math.trunc(offsets[scan+1]))
        const end=Math.min(rawEnd,mz.length,intensity.length)
        const start=Math.min(rawStart,end)
        scans[scan]=[start,end]
        let count=0
        for(let i=start;i<end;i++){
            const m=mz[i]
            const v=intensity[i]
            if(keep(v,m)){
                count++
                if(m<minf) minf=m
            }
        }
        counts[scan]=count
        selectedTotal+=count
    }
    out[7]=selectedTotal
    if(selectedTotal===0||!Number.isFinite(minf)){
        out[5]=CHROMATO_STATUS.NO_SIGNAL
        return Float64Array.from(out)
    }
    let chosen=0
    for(let scan=1;scan<nTime;scan++){
        if(counts[scan]>counts[chosen]) chosen=scan
    }

    const [cStart,cEnd]=scans[chosen]
    // Legacy diffmass4Max reads the full raw m/z column of the chosen scan,
    // not only the points above the noise cut: the fitted mass grid must keep
    // the instrument's native m/z spacing or sparse peaks collapse into a
    // coarse (blurred) grid.
    const chosenMasses=[]
    for(let i=cStart;i<cEnd;i++){
        const m=mz[i]
        if(Number.isFinite(m)&&m>0&&m>=lower&&m<=upper) chosenMasses.push(m)
    }
    chosenMasses.sort((a,b)=>a-b)
    const pairs=[]
    for(let i=0;i+1<chosenMasses.length;i++){
        const dm=chosenMasses[i+1]-chosenMasses[i]
        if(dm>0&&Number.isFinite(dm)) pairs.push([chosenMasses[i],dm])
    }
    const bestInBin=[]
    if(pairs.length){
        const first=pairs[0][0]
        let lastKey=null
        for(const [m,dm] of pairs){
            const key=Math.floor((m-first)/DIFFMASS_STEP)
            if(lastKey===null||key!==lastKey){
                bestInBin.push([m,dm])
                lastKey=key
            }else{
                const last=bestInBin[bestInBin.length-1]
                if(dm<last[1]) bestInBin[bestInBin.length-1]=[m,dm]
            }
        }
    }

    let quadC=NaN
    if(bestInBin.length>=2){
        let num=0
        let den=0
        for(const [m,dm] of bestInBin){
            const m2=m*m
            num+=dm*m2
            den+=m2*m2
        }
        if(den>0&&num/den>0&&Number.isFinite(num/den)) quadC=num/den
    }
    let gridMode
    let gridParam
    if(Number.isFinite(quadC)&&quadC>0){
        gridMode=0
        gridParam=quadC
    }else{
        gridMode=1
        gridParam=medianDiff(pairs)
        if(!(Number.isFinite(gridParam)&&gridParam>0)) gridParam=1
    }
    out[3]=gridParam
    out[4]=minf
    out[6]=gridMode

    const indexOf=m=>chromatoMassGridCoordinate(m,minf,gridMode,gridParam)
    const massOf=idx=>{
        if(gridMode===0){
            const denominator=1/minf-gridParam*idx
            return denominator>0?1/denominator:NaN
        }
        return minf+gridParam*idx
    }

    // Legacy ReconstructionMass keeps only the grid rows actually hit plus one
    // empty bridge row after each gap: a native-spacing quadratic grid spans
    // orders of magnitude more empty indices than points.
    const occupied=[]
    for(const [start,end] of scans){
        for(let i=start;i<end;i++){
            if(!keep(intensity[i],mz[i])) continue
            const raw=indexOf(mz[i])
            if(Number.isFinite(raw)&&raw>=0) occupied.push(Math.floor(raw+0.5))
        }
    }
    if(!occupied.length){
        out[5]=CHROMATO_STATUS.NO_SIGNAL
        return Float64Array.from(out)
    }
    occupied.sort((a,b)=>a-b)
    const rows=[]
    for(const k of occupied){
        const previous=rows.length?rows[rows.length-1]:null
        if(previous!==null&&k===previous) continue
        if(previous!==null&&k>previous+1) rows.push(previous+1)
        rows.push(k)
    }
    const nMass=rows.length
    if(nMass>MAX_MASS_ROWS||nMass*nTime>MAX_CELLS){
        out[5]=CHROMATO_STATUS.TOO_LARGE
        return Float64Array.from(out)
    }
    const rowByK=new Map()
    for(let row=0;row<nMass;row++) rowByK.set(rows[row],row)

    const massAxis=new Float64Array(nMass)
    for(let row=0;row<nMass;row++) massAxis[row]=massOf(rows[row])
    const timeAxis=new Float64Array(nTime)
    for(let scan=0;scan<nTime;scan++){
        const a=axis[scan]
        timeAxis[scan]=Number.isFinite(a)?a:scan
    }

    const map=new Float64Array(nMass*nTime)
    for(let scan=0;scan<nTime;scan++){
        const [start,end]=scans[scan]
        for(let i=start;i<end;i++){
            if(!keep(intensity[i],mz[i])) continue
            const raw=indexOf(mz[i])
            if(!Number.isFinite(raw)||raw<0) continue
            const row=rowByK.get(Math.floor(raw+0.5))
            if(row===undefined) continue
            map[row*nTime+scan]+=intensity[i]
        }
    }
    const source=map.slice()
    for(let row=1;row<Math.max(1,nMass-1);row++){
        if(rows[row+1]-rows[row]!==1) continue
        for(let t=0;t<nTime;t++){
            if(source[row*nTime+t]!==0) continue
            const before=source[(row-1)*nTime+t]
            const after=source[(row+1)*nTime+t]
            if(before!==0&&after!==0) map[row*nTime+t]=before>after?before:after
        }
    }

    out[0]=nMass
    out[1]=nTime
    out[5]=CHROMATO_STATUS.OK
    const flat=new Float64Array(CHROMATO_HEADER+nMass+nTime+nMass*nTime)
    flat.set(out,0)
    flat.set(massAxis,CHROMATO_HEADER)
    flat.set(timeAxis,CHROMATO_HEADER+nMass)
    flat.set(map,CHROMATO_HEADER+nMass+nTime)
    return flat
}

function medianDiff(pairs){
    const diffs=[]
    for(const [,d] of pairs){
        if(Number.isFinite(d)&&d>0) diffs.push(d)
    }
    if(!diffs.length) return NaN
    diffs.sort((a,b)=>a-b)
    const n=diffs.length
    return n%2===1?diffs[(n-1)/2]:0.5*(diffs[n/2-1]+diffs[n/2])
}

export function unpackChromatoMap(flat){
    if(!flat||flat.length<CHROMATO_HEADER){
        return {nMass:0,nTime:0,noiseCut:NaN,gridParam:NaN,minMass:NaN,status:CHROMATO_STATUS.EMPTY,gridMode:1,nSelected:0,massAxis:new Float64Array(0),timeAxis:new Float64Array(0),map:new Float64Array(0)}
    }
    const nMass=Math.trunc(flat[0])
    const nTime=Math.trunc(flat[1])
    const expected=CHROMATO_HEADER+nMass+nTime+nMass*nTime
    if(flat.length<expected){
        return {nMass:0,nTime:0,noiseCut:flat[2],gridParam:flat[3],minMass:flat[4],status:CHROMATO_STATUS.TOO_LARGE,gridMode:flat[6],nSelected:flat[7],massAxis:new Float64Array(0),timeAxis:new Float64Array(0),map:new Float64Array(0)}
    }
    let offset=CHROMATO_HEADER
    const massAxis=flat.slice(offset,offset+nMass); offset+=nMass
    const timeAxis=flat.slice(offset,offset+nTime); offset+=nTime
    const map=flat.slice(offset,offset+nMass*nTime)
    return {
        nMass,
        nTime,
        noiseCut:flat[2],
        gridParam:flat[3],
        minMass:flat[4],
        status:flat[5],
        gridMode:flat[6],
        nSelected:flat[7],
        massAxis,
        timeAxis,
        map
    }
}

/* Hoshen–Kopelman islands, 4-connected. Output layout (see chromato.rs):
   header [nIslands, nTotal, nMass, nTime, minPixels, minTimePoints, dropSingleMass, 0]
   then 11 columns of length nIslands:
     pixels, intensity, massMin, massMax, massCentroid, sigmaMass,
     timeMin, timeMax, timeCentroid, sigmaTime, timeAtMax
   then labels[nMass*nTime] (kept island index + 1, 0 otherwise). */
export function chromatoIslandsCore(payload={}){
    const map=payload.map??new Float64Array(0)
    const nMass=Math.trunc(payload.nMass??0)
    const nTime=Math.trunc(payload.nTime??0)
    const massAxis=payload.massAxis??new Float64Array(0)
    const timeAxis=payload.timeAxis??new Float64Array(0)
    const minPixels=Number.isFinite(payload.minPixels)?payload.minPixels:0
    const minTimePoints=Number.isFinite(payload.minTimePoints)?payload.minTimePoints:0
    const dropSingleMass=payload.dropSingleMass===true||Number(payload.dropSingleMass)>0?1:0

    const cells=nMass*nTime
    const out=[0,0,nMass,nTime,minPixels,minTimePoints,dropSingleMass,0]
    if(cells===0||map.length<cells||massAxis.length<nMass||timeAxis.length<nTime){
        return Float64Array.from(out)
    }

    const labels=new Uint32Array(cells).fill(0xFFFFFFFF)
    const parent=[]
    let nextLabel=0
    const find=start=>{
        let root=start
        while(parent[root]!==root) root=parent[root]
        let k=start
        while(parent[k]!==root){
            const next=parent[k]
            parent[k]=root
            k=next
        }
        return root
    }
    for(let row=0;row<nMass;row++){
        for(let col=0;col<nTime;col++){
            const value=map[row*nTime+col]
            if(!(value!==0)) continue
            const left=col>0?labels[row*nTime+col-1]:0xFFFFFFFF
            const above=row>0?labels[(row-1)*nTime+col]:0xFFFFFFFF
            let label
            if(left===0xFFFFFFFF&&above===0xFFFFFFFF){
                label=nextLabel
                parent.push(label)
                nextLabel++
            }else if(left!==0xFFFFFFFF&&above===0xFFFFFFFF){
                label=find(left)
            }else if(left===0xFFFFFFFF&&above!==0xFFFFFFFF){
                label=find(above)
            }else{
                const rl=find(left)
                const ra=find(above)
                if(rl!==ra) parent[rl]=ra
                label=find(ra)
            }
            labels[row*nTime+col]=label
        }
    }

    const rootToId=new Map()
    const islands=[]
    const perCell=new Uint32Array(cells).fill(0xFFFFFFFF)
    for(let row=0;row<nMass;row++){
        const mass=massAxis[row]
        for(let col=0;col<nTime;col++){
            const l=labels[row*nTime+col]
            if(l===0xFFFFFFFF) continue
            const root=find(l)
            let id=rootToId.get(root)
            if(id===undefined){
                id=islands.length
                rootToId.set(root,id)
                islands.push({
                    pixels:0,intensity:0,sumIM:0,sumIT:0,sumIM2:0,sumIT2:0,
                    minRow:row,maxRow:row,minCol:col,maxCol:col,
                    maxIntensity:-Infinity,atMaxCol:col
                })
            }
            perCell[row*nTime+col]=id
            const value=map[row*nTime+col]
            const time=timeAxis[col]
            const island=islands[id]
            island.pixels+=1
            island.intensity+=value
            island.sumIM+=value*mass
            island.sumIT+=value*time
            island.sumIM2+=value*mass*mass
            island.sumIT2+=value*time*time
            if(row<island.minRow) island.minRow=row
            if(row>island.maxRow) island.maxRow=row
            if(col<island.minCol) island.minCol=col
            if(col>island.maxCol) island.maxCol=col
            if(value>island.maxIntensity){
                island.maxIntensity=value
                island.atMaxCol=col
            }
        }
    }

    const nTotal=islands.length
    const kept=[]
    for(let index=0;index<nTotal;index++){
        const island=islands[index]
        if(island.pixels<minPixels) continue
        if(dropSingleMass>0&&island.maxRow===island.minRow) continue
        if(island.maxCol-island.minCol<minTimePoints) continue
        kept.push(index)
    }
    const nKept=kept.length
    out[0]=nKept
    out[1]=nTotal

    const COLUMNS=11
    const columns=Array.from({length:COLUMNS},()=>new Float64Array(nKept))
    const idRemap=new Uint32Array(nTotal)
    const header=CHROMATO_HEADER
    const tailSize=COLUMNS*nKept+cells
    const flat=new Float64Array(header+tailSize)
    flat.set(out,0)
    for(let slot=0;slot<nKept;slot++){
        const index=kept[slot]
        idRemap[index]=slot+1
        const island=islands[index]
        const weight=island.intensity!==0?island.intensity:1
        const massCentroid=island.sumIM/weight
        const timeCentroid=island.sumIT/weight
        const varMass=Math.max(0,island.sumIM2/weight-massCentroid*massCentroid)
        const varTime=Math.max(0,island.sumIT2/weight-timeCentroid*timeCentroid)
        columns[0][slot]=island.pixels
        columns[1][slot]=island.intensity
        columns[2][slot]=massAxis[island.minRow]
        columns[3][slot]=massAxis[island.maxRow]
        columns[4][slot]=massCentroid
        columns[5][slot]=Math.sqrt(varMass)
        columns[6][slot]=timeAxis[island.minCol]
        columns[7][slot]=timeAxis[island.maxCol]
        columns[8][slot]=timeCentroid
        columns[9][slot]=Math.sqrt(varTime)
        columns[10][slot]=timeAxis[island.atMaxCol]
    }
    let offset=header
    for(const column of columns){
        flat.set(column,offset)
        offset+=nKept
    }
    const keptLabels=new Float64Array(cells)
    for(let cell=0;cell<cells;cell++){
        const id=perCell[cell]
        if(id===0xFFFFFFFF) continue
        const remapped=idRemap[id]
        if(remapped>0) keptLabels[cell]=remapped
    }
    flat.set(keptLabels,offset)
    return flat
}

export const CHROMATO_ISLAND_COLUMNS=[
    "pixels","intensity","massMin","massMax","massCentroid","sigmaMass",
    "timeMin","timeMax","timeCentroid","sigmaTime","timeAtMax"
]

export function unpackChromatoIslands(flat){
    const empty=columns=>({
        nIslands:0,nTotal:0,nMass:0,nTime:0,minPixels:0,minTimePoints:0,dropSingleMass:false,
        labels:new Float64Array(0),
        ...Object.fromEntries(columns.map(name=>[name,new Float64Array(0)]))
    })
    if(!flat||flat.length<CHROMATO_HEADER) return empty(CHROMATO_ISLAND_COLUMNS)
    const nIslands=Math.trunc(flat[0])
    const nTotal=Math.trunc(flat[1])
    const nMass=Math.trunc(flat[2])
    const nTime=Math.trunc(flat[3])
    const minPixels=flat[4]
    const minTimePoints=flat[5]
    const dropSingleMass=flat[6]>0
    const cells=nMass*nTime
    const expected=CHROMATO_HEADER+CHROMATO_ISLAND_COLUMNS.length*nIslands+cells
    if(flat.length<expected) return empty(CHROMATO_ISLAND_COLUMNS)
    const result={
        nIslands,nTotal,nMass,nTime,minPixels,minTimePoints,dropSingleMass,
        labels:flat.slice(CHROMATO_HEADER+CHROMATO_ISLAND_COLUMNS.length*nIslands,expected)
    }
    let offset=CHROMATO_HEADER
    for(const name of CHROMATO_ISLAND_COLUMNS){
        result[name]=flat.slice(offset,offset+nIslands)
        offset+=nIslands
    }
    return result
}
