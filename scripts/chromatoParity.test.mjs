/* ===========================================================================
   PARITÉ CHROMATO : le noyau Rust chromato_map / chromato_islands contre le
   jumeau JS scripts/chromato.js, sortie par sortie, OCTET POUR OCTET.

   Le test couvre :
     - la carte en grille quadratique (loi dm = C·m²) avec seuil explicite ;
     - le repli en grille linéaire (spectre choisi sans couple de masses) ;
     - les refus (entrée vide, tout sous le seuil de bruit) ;
     - les îlots Hoshen–Kopelman sur une carte fabriquée (gros îlot, îlot
       mono-ligne, îlot trop petit) avec et sans le filtre Δm = 0 ;
     - la chaîne complète carte -> îlots sur les scans synthétiques ;
     - le seuil automatique (FAT) sur des intensités en puissances de 10, où
       log10 est exact des deux côtés.
   =========================================================================== */
import test from "node:test"
import assert from "node:assert/strict"
import {chromato_map, chromato_islands} from "../XOP/rust-extension/pkg-node/attribrustor.js"
import {
    CHROMATO_HEADER,
    CHROMATO_STATUS,
    chromatoMapCore,
    chromatoIslandsCore,
    unpackChromatoMap,
    unpackChromatoIslands
} from "./chromato.js"

const bytes=array=>Buffer.from(array.buffer,array.byteOffset,array.byteLength)

const parity=(rustResult,jsResult,label)=>{
    const left=bytes(Float64Array.from(rustResult))
    const right=bytes(Float64Array.from(jsResult))
    if(left.length!==right.length){
        assert.fail(`${label}: longueurs différentes rust=${left.length/8} js=${right.length/8}`)
    }
    if(!left.equals(right)){
        let first=-1
        for(let i=0;i<left.length;i++){
            if(left[i]!==right[i]){ first=i; break }
        }
        const index=Math.floor(first/8)
        assert.fail(`${label}: premier écart au slot ${index} rust=${left.readDoubleLE(index*8)} js=${right.readDoubleLE(index*8)}`)
    }
    return Float64Array.from(jsResult)
}

/* Scans synthétiques : trois pics chromatographiques (m/z 100, 150.5, 200.25)
   dont l'intensité suit une gaussienne en temps, plus un bruit de fond. */
function buildScans({scans=40,massStart=80,massEnd=260,noiseFloor=0.5}={}){
    const mz=[]
    const intensity=[]
    const offsets=[0]
    const axis=[]
    const timeOf=t=>0.1+0.1*t
    for(let scan=0;scan<scans;scan++){
        const t=timeOf(scan)
        const envelope=Math.exp(-Math.pow((t-2.0)/0.4,2))
        for(let m=massStart;m<=massEnd;m+=1){
            mz.push(m)
            let v=noiseFloor+((m*7+scan*13)%11)*0.01
            if(m===100) v+=100*envelope
            if(m===150.5) v+=60*envelope
            if(m===200.25) v+=80*envelope
            intensity.push(v)
        }
        offsets.push(mz.length)
        axis.push(t)
    }
    return {
        mz:Float64Array.from(mz),
        intensity:Float64Array.from(intensity),
        offsets:Float64Array.from(offsets),
        axis:Float64Array.from(axis)
    }
}

test("chromato_map : grille quadratique, seuil explicite",()=>{
    const data=buildScans()
    const payload={...data,noise:5,noiseSigma:0,minMass:0,maxMass:0}
    const flat=parity(
        chromato_map(data.mz,data.intensity,data.offsets,data.axis,5,0,0,0),
        chromatoMapCore(payload),
        "carte quadratique"
    )
    const map=unpackChromatoMap(flat)
    assert.equal(map.status,CHROMATO_STATUS.OK)
    assert.ok(map.nMass>0)
    assert.equal(map.nTime,40)
    assert.equal(map.map.length,map.nMass*map.nTime)
    // the three peaks must have injected intensity somewhere in the map
    let total=0
    for(const v of map.map) total+=v
    assert.ok(total>0)
})

test("chromato_map : repli grille linéaire sans couples de masses",()=>{
    const mz=Float64Array.from([120,121,122])
    const intensity=Float64Array.from([50,0.1,40])
    const offsets=Float64Array.from([0,3])
    const axis=Float64Array.from([0.5])
    const payload={mz,intensity,offsets,axis,noise:1,noiseSigma:0,minMass:0,maxMass:0}
    const flat=parity(
        chromato_map(mz,intensity,offsets,axis,1,0,0,0),
        chromatoMapCore(payload),
        "repli linéaire"
    )
    const map=unpackChromatoMap(flat)
    assert.equal(map.status,CHROMATO_STATUS.OK)
    assert.equal(map.gridMode,1)
    assert.equal(map.nMass,3)
})

test("chromato_map : refus (vide et tout sous le seuil)",()=>{
    const payloadEmpty={mz:new Float64Array(0),intensity:new Float64Array(0),offsets:new Float64Array(0),axis:new Float64Array(0),noise:1,noiseSigma:0,minMass:0,maxMass:0}
    const empty=parity(chromato_map(payloadEmpty.mz,payloadEmpty.intensity,payloadEmpty.offsets,payloadEmpty.axis,1,0,0,0),chromatoMapCore(payloadEmpty),"carte vide")
    assert.equal(empty[5],CHROMATO_STATUS.EMPTY)

    const mz=Float64Array.from([100,200])
    const intensity=Float64Array.from([1,2])
    const offsets=Float64Array.from([0,2])
    const axis=Float64Array.from([0.2])
    const payloadQuiet={mz,intensity,offsets,axis,noise:100,noiseSigma:0,minMass:0,maxMass:0}
    const quiet=parity(chromato_map(mz,intensity,offsets,axis,100,0,0,0),chromatoMapCore(payloadQuiet),"tout sous le seuil")
    assert.equal(quiet[5],CHROMATO_STATUS.NO_SIGNAL)
})

/* Carte fabriquée : gros îlot 4 lignes x 5 colonnes (lignes 2..5, cols 3..7),
   îlot mono-ligne (ligne 0, cols 0..9), petit îlot 2x2 (lignes 7..8, cols 1..2). */
function buildIslandFixture(){
    const nMass=10
    const nTime=12
    const map=new Float64Array(nMass*nTime)
    for(let row=2;row<=5;row++){
        for(let col=3;col<=7;col++) map[row*nTime+col]=1
    }
    for(let col=0;col<=9;col++) map[0*nTime+col]=2
    for(let row=7;row<=8;row++){
        for(let col=1;col<=2;col++) map[row*nTime+col]=3
    }
    const massAxis=Float64Array.from({length:nMass},(_,i)=>100+i)
    const timeAxis=Float64Array.from({length:nTime},(_,j)=>0.5+0.1*j)
    return {map,nMass,nTime,massAxis,timeAxis}
}

test("chromato_islands : filtres et statistiques",()=>{
    const fixture=buildIslandFixture()
    const base={...fixture,minPixels:10,minTimePoints:4,dropSingleMass:false}
    const flatFalse=parity(
        chromato_islands(fixture.map,fixture.nMass,fixture.nTime,fixture.massAxis,fixture.timeAxis,10,4,0),
        chromatoIslandsCore(base),
        "îlots sans filtre Δm"
    )
    const without=unpackChromatoIslands(flatFalse)
    // big blob (20 px) + single-row blob (10 px); small 2x2 (4 px) dropped
    assert.equal(without.nIslands,2)
    assert.equal(without.nTotal,3)

    const flatTrue=parity(
        chromato_islands(fixture.map,fixture.nMass,fixture.nTime,fixture.massAxis,fixture.timeAxis,10,4,1),
        chromatoIslandsCore({...base,dropSingleMass:true}),
        "îlots avec filtre Δm"
    )
    const withDrop=unpackChromatoIslands(flatTrue)
    assert.equal(withDrop.nIslands,1)
    assert.equal(withDrop.pixels[0],20)
    assert.equal(withDrop.intensity[0],20)
    assert.equal(withDrop.massMin[0],102)
    assert.equal(withDrop.massMax[0],105)
    assert.equal(withDrop.massCentroid[0],103.5)
    const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-12,`${actual} != ${expected}`)
    near(withDrop.timeMin[0],0.8)
    near(withDrop.timeMax[0],1.2)
    near(withDrop.timeCentroid[0],1.0)
    near(withDrop.sigmaMass[0],Math.sqrt(1.25))
    near(withDrop.sigmaTime[0],Math.sqrt(0.02))
    // labels: 0 everywhere except the kept 4x5 block where value is 1
    let labelled=0
    for(let i=0;i<withDrop.labels.length;i++){
        if(withDrop.labels[i]!==0) labelled++
    }
    assert.equal(labelled,20)
})

test("chaîne complète carte -> îlots, parité",()=>{
    const data=buildScans()
    const mapFlat=parity(
        chromato_map(data.mz,data.intensity,data.offsets,data.axis,5,0,0,0),
        chromatoMapCore({...data,noise:5,noiseSigma:0,minMass:0,maxMass:0}),
        "carte pour îlots"
    )
    const map=unpackChromatoMap(mapFlat)
    const payload={map:map.map,nMass:map.nMass,nTime:map.nTime,massAxis:map.massAxis,timeAxis:map.timeAxis,minPixels:8,minTimePoints:2,dropSingleMass:false}
    const flat=parity(
        chromato_islands(map.map,map.nMass,map.nTime,map.massAxis,map.timeAxis,8,2,0),
        chromatoIslandsCore(payload),
        "îlots de la carte synthétique"
    )
    const islands=unpackChromatoIslands(flat)
    assert.ok(islands.nIslands>0)
    for(let k=0;k<islands.nIslands;k++){
        assert.ok(islands.timeMin[k]<=islands.timeCentroid[k]||islands.timeCentroid[k]<=islands.timeMax[k])
        assert.ok(Number.isFinite(islands.massCentroid[k]))
    }
})

test("chromato_map : grille m/z calée sur les masses brutes du spectre",()=>{
    const scans=3
    const mz=[]
    const intensity=[]
    const offsets=[0]
    const axis=[]
    for(let scan=0;scan<scans;scan++){
        axis.push(0.1*scan)
        for(let m=80;m<=600;m++){
            mz.push(m)
            intensity.push(m===100||m===500?1000:1)
        }
        offsets.push(mz.length)
    }
    const data={
        mz:Float64Array.from(mz),
        intensity:Float64Array.from(intensity),
        offsets:Float64Array.from(offsets),
        axis:Float64Array.from(axis)
    }
    const payload={...data,noise:500,noiseSigma:0,minMass:0,maxMass:0}
    const flat=parity(
        chromato_map(data.mz,data.intensity,data.offsets,data.axis,500,0,0,0),
        chromatoMapCore(payload),
        "grille sur masses brutes"
    )
    const map=unpackChromatoMap(flat)
    assert.equal(map.status,CHROMATO_STATUS.OK)
    assert.equal(map.gridMode,0)
    // Only m/z 100 and 500 survive the cut, but their spacing must still be
    // measured against the full raw spectrum (1 Da step), not the 400 Da gap.
    // The empty indices between the two peaks are not materialised: only the
    // occupied rows plus one bridge row are kept.
    assert.equal(map.nMass,3)
    assert.ok(map.massAxis[1]-map.massAxis[0]<1,`step=${map.massAxis[1]-map.massAxis[0]}`)
    assert.ok(map.massAxis[map.nMass-1]<500.01)
})

test("chromato_map : grille compacte sur un grand jeu de scans",()=>{
    const scans=400
    const massStart=80
    const massEnd=2000
    const perScan=massEnd-massStart+1
    const mz=new Float64Array(scans*perScan)
    const intensity=new Float64Array(mz.length)
    const offsets=new Float64Array(scans+1)
    const axis=new Float64Array(scans)
    let index=0
    for(let scan=0;scan<scans;scan++){
        axis[scan]=0.01*scan
        for(let m=massStart;m<=massEnd;m++){
            mz[index]=m
            intensity[index]=m===100||m===900?1000:10
            index++
        }
        offsets[scan+1]=index
    }
    const data={mz,intensity,offsets,axis}
    const flat=parity(
        chromato_map(mz,intensity,offsets,axis,1,0,0,0),
        chromatoMapCore({...data,noise:1,noiseSigma:0,minMass:0,maxMass:0}),
        "grille compacte"
    )
    const map=unpackChromatoMap(flat)
    // The full integer span of this native-spacing grid would exceed the
    // kernel cell budget; keeping only occupied rows and bridge rows must fit.
    assert.equal(map.status,CHROMATO_STATUS.OK)
    assert.ok(map.nMass<3*perScan,`nMass=${map.nMass}`)
})

test("chromato_map : seuil automatique FAT sur pic isolé",()=>{
    const scans=20
    const massStart=80
    const massEnd=260
    const mz=new Float64Array(scans*(massEnd-massStart+1))
    const intensity=new Float64Array(mz.length)
    const offsets=new Float64Array(scans+1)
    const axis=new Float64Array(scans)
    let index=0
    for(let scan=0;scan<scans;scan++){
        const t=0.1+0.1*scan
        const envelope=Math.exp(-Math.pow((t-1.0)/0.25,2))
        axis[scan]=t
        for(let m=massStart;m<=massEnd;m++){
            mz[index]=m
            let v=0.5+((m*7+scan*13)%11)*0.01
            if(m===100) v+=100*envelope
            intensity[index]=v
            index++
        }
        offsets[scan+1]=index
    }
    const payload={mz,intensity,offsets,axis,noise:0,noiseSigma:2,minMass:0,maxMass:0}
    const rust=unpackChromatoMap(Float64Array.from(chromato_map(mz,intensity,offsets,axis,0,2,0,0)))
    const js=unpackChromatoMap(chromatoMapCore(payload))
    assert.equal(rust.status,CHROMATO_STATUS.OK)
    assert.equal(js.status,CHROMATO_STATUS.OK)
    // Legacy FindPeak /N follows the falling edge of the noise histogram, not
    // the isolated signal spike: the automatic cut must stay near the noise.
    assert.ok(js.noiseCut>0.4&&js.noiseCut<2,`cut=${js.noiseCut}`)
    assert.ok(Math.abs(rust.noiseCut-js.noiseCut)<1e-9*Math.max(1,rust.noiseCut))
    assert.equal(rust.gridMode,js.gridMode)
    assert.equal(rust.nMass,js.nMass)
    assert.ok(bytes(rust.massAxis).equals(bytes(js.massAxis)))
    assert.ok(bytes(rust.timeAxis).equals(bytes(js.timeAxis)))
    assert.ok(bytes(rust.map).equals(bytes(js.map)))
})

test("chromato_map : seuil automatique FAT (puissances de 10)",()=>{
    const scans=6
    const perScan=10
    const mz=new Float64Array(scans*perScan)
    const intensity=new Float64Array(scans*perScan)
    const offsets=new Float64Array(scans+1)
    const axis=new Float64Array(scans)
    for(let scan=0;scan<scans;scan++){
        axis[scan]=0.1*scan
        for(let k=0;k<perScan;k++){
            const i=scan*perScan+k
            mz[i]=100+k
            // geometric ladder: log10 exact in both languages
            intensity[i]=Math.pow(10,0.1*k)
        }
        offsets[scan+1]=(scan+1)*perScan
    }
    const payload={mz,intensity,offsets,axis,noise:0,noiseSigma:2,minMass:0,maxMass:0}
    const rust=unpackChromatoMap(Float64Array.from(chromato_map(mz,intensity,offsets,axis,0,2,0,0)))
    const js=unpackChromatoMap(chromatoMapCore(payload))
    // The cut itself comes out of a transcendental (10^x): its last bits may
    // differ, so it is compared with a tolerance while the MAP it produced must
    // be byte-identical.
    assert.equal(rust.status,CHROMATO_STATUS.OK)
    assert.equal(js.status,CHROMATO_STATUS.OK)
    assert.ok(Math.abs(rust.noiseCut-js.noiseCut)<1e-9*Math.max(1,rust.noiseCut))
    assert.equal(rust.gridMode,js.gridMode)
    assert.equal(rust.nMass,js.nMass)
    assert.ok(bytes(rust.massAxis).equals(bytes(js.massAxis)))
    assert.ok(bytes(rust.timeAxis).equals(bytes(js.timeAxis)))
    assert.ok(bytes(rust.map).equals(bytes(js.map)))
})
