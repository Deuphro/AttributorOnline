/* =====================================================================
   Test — scripts/stoich/cascade.test.mjs

   Exerce la logique PURE du cube de cascade et de la table par rang :
   l'ordre des tranches et les indices de groupe (cascade.js), les lignes
   et le tri de la table (rankTable.js), et la construction des traces
   3D à partir d'un niveau de rang (cascadeTraces.js).

   Aucun DOM ici : Wave/Scatter3DTrace/Segment3DTrace/SurfaceTrace sont
   de simples contenants typés, et ce sont précisément les coordonnées
   qu'ils portent (repeat index, intensité, tranche) qui doivent rester
   vraies — c'est ce que Plot3DWebGL projettera.
   ===================================================================== */
import {Wave,Segment3DTrace,SurfaceTrace} from "../formats.js"
import {rankGroupOrder,groupIndex,groupRepeatIndices} from "./cascade.js"
import {rankTableRows,sortRankRows,QUALITY_METRICS} from "./rankTable.js"
import {buildCascadeTraces,buildRankStackTraces,cascadeBoxExtent} from "./cascadeTraces.js"

let passed=0
const failures=[]
const test=(name,fn)=>{
    try{ fn(); passed++; console.log(`  ok   ${name}`) }
    catch(e){ failures.push(name); console.log(`  FAIL ${name}\n       ${e.message}`) }
}
const ok=(value,msg)=>{ if(!value) throw new Error(msg??"expected a truthy value") }
const close=(a,b,tol=1e-9,msg)=>{ if(!(Math.abs(a-b)<=tol)) throw new Error(`${msg??`${a} vs ${b}`}`) }

/* un niveau de rang factice, avec trois groupes dont un seul est riche */
const formula=(key,intensity,stoich,repeat)=>({
    key,notated:key,stoichiometry:stoich,
    intensity,
    targets:Array.from({length:repeat},()=>({intensity:1})),
    repeatIndex:repeat
})
const level={
    rank:1,
    vectors:[[0,1,0]],
    groups:[
        {key:"g2",representative:[0,0,0],color:"#ff0000",
            formulas:[
                formula("A",10,[0,1,0],3),
                formula("B",40,[0,2,0],2),
                formula("C",90,[0,3,0],1)
            ]},
        {key:"g1",representative:[1,0,0],formulas:[formula("D",5,[1,0,0],1)]},
        {key:"g3",representative:[2,0,0],formulas:[
            formula("E",20,[2,0,0],2),
            formula("F",30,[2,1,0],1)
        ]}
    ]
}

console.log("cascade.js — l'ordre des tranches")
test("rankGroupOrder trie par nombre de formules décroissant, clé au partage",()=>{
    const order=rankGroupOrder(level)
    /* g2 a 3 formules → tranche 1 ; g3 en a 2 → tranche 2 ; g1 en a 1 → 3 */
    const byCount=order.map(index=>level.groups[index].formulas.length)
    ok(byCount.join(",")==="3,2,1",`expected [3,2,1], got [${byCount}]`)
    ok(order[0]===0&&order[1]===2&&order[2]===1,`wrong composition: ${order}`)
})
test("groupIndex donne la tranche 1-based d'un groupe",()=>{
    const order=rankGroupOrder(level)
    ok(groupIndex(0,order)===1,"the richest group is tranche 1")
    ok(groupIndex(1,order)===3,"the smallest group is the last tranche")
    ok(groupIndex(2,order)===2,"the middle group is tranche 2")
})
test("groupRepeatIndices relit le générateur du rang",()=>{
    /* générateur [0,1,0], représentant [0,0,0] → coords 1,2,3 → indices 1,2,3 */
    const xs=groupRepeatIndices(level,level.groups[0])
    ok(Array.isArray(xs)&&xs.join(",")==="1,2,3",`expected "1,2,3", got ${xs?.join(",")}`)
})
test("groupRepeatIndices tombe en null sans générateur exploitable",()=>{
    const bare={representative:[0,0],formulas:[formula("Z",1,[0,0],1)]}
    ok(groupRepeatIndices({},bare)===null,"no vectors → null")
})

console.log("rankTable.js — les lignes par rang")
test("rankTableRows expose les quatre colonnes de groupe",()=>{
    const rows=rankTableRows(level)
    ok(rows.length===3,"three groups → three rows")
    const first=rows.find(row=>row.groupNumber===1)
    ok(first.formulaCount===3,"group 1 has 3 formulas")
    ok(first.intensity===140,"10+40+90")

console.log("cascadeTraces.js — les traces 3D")
test("buildCascadeTraces crée UNE trace de tiges par groupe rang 1, bien étagée",()=>{
    const traces=buildCascadeTraces(level,{rank:1})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace&&!trace.id.endsWith("/fit"))
    const fits=traces.filter(trace=>trace instanceof Segment3DTrace&&trace.id.endsWith("/fit"))
    ok(stems.length===3,`expected 3 stem traces, got ${stems.length}`)
    const [g1,g2,g3]=stems
    ok(g1.wave.dims[0]===6&&g1.id==="cascade/rank1/g1",
        "richest group first, one stem per formula → 6 vertices")
    /* layout Wave [6,1,3]: x à [0,6), y à [6,12), z à [12,18) */
    const nx=g1.wave.dims[0]
    const zs=Array.from(g1.wave.core.slice(nx*2,nx*3))
    ok(zs.every(z=>z===1),`tranche 1 → z=1, got [${zs}]`)
    const xs=Array.from(g1.wave.core.slice(0,nx))
    ok(xs.join(",")==="1,1,2,2,3,3","each repeat index appears twice (base then top)")
    const ys=Array.from(g1.wave.core.slice(nx,nx*2))
    ok(ys.join(",")==="0,10,0,40,0,90","stems run from intensity 0 to their point's intensity")
    const g2Z=Array.from(g2.wave.core.slice(g2.wave.dims[0]*2,g2.wave.dims[0]*3))
    ok(g2Z.every(z=>z===2),"second tranche at z=2")
    ok(fits.length===0,"no fit → no polylines")
})
test("les tiges portent le gradient alpha sans échelle globale (normalisation locale)",()=>{
    const traces=buildCascadeTraces(level,{rank:1})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace&&!trace.id.endsWith("/fit"))
    for(const stem of stems){
        ok(stem.options.ramp===true,
            `stem ${stem.id} must carry a local ramp flag, got ${JSON.stringify(stem.options.ramp)}`)
    }
})
test("buildCascadeTraces trace la polyligne du fit au-dessus de chaque tranche",()=>{
    const fitForGroup=group=>group.formulas.length>1?{
        model:"wesslau",
        x:[1,2,3],y:[10,40,90],yPred:[20,50,80]
    }:null
    const traces=buildCascadeTraces(level,{rank:1,fitForGroup})
    const segments=traces.filter(trace=>trace instanceof Segment3DTrace&&trace.id.endsWith("/fit"))
    ok(segments.length===2,`expected polylines for the two multi-formula groups, got ${segments.length}`)
    const seg=segments[0]
    ok(seg.id==="cascade/rank1/g1/fit","first polyline belongs to tranche 1")
    /* 3 points → 2 segments consécutifs: 4 sommets dans le buffer, chaque
       paire reliant point i → point i+1 (Segment3DTrace lit des couples
       disjoints, donc un point intérieur apparaît deux fois) */
    ok(seg.wave.dims[0]===4,`prediction polyline has ${seg.wave.dims[0]} vertices`)
    const firstZ=seg.wave.core[seg.wave.index(0,0,2)]
    ok(firstZ===1,"the polyline rides its own tranche")
    const u=seg.wave.index(0,0,0)
    const v=seg.wave.index(1,0,0)
    ok(seg.wave.core[u]===1&&seg.wave.core[v]===2,
        `first pair links point 0 to point 1, got ${seg.wave.core[u]}->${seg.wave.core[v]}`)
    const w=seg.wave.index(2,0,0)
    const t=seg.wave.index(3,0,0)
    ok(seg.wave.core[w]===2&&seg.wave.core[t]===3,
        `second pair links point 1 to point 2, got ${seg.wave.core[w]}->${seg.wave.core[t]}`)
    const y0=seg.wave.core[seg.wave.index(0,0,1)]
    const y1=seg.wave.core[seg.wave.index(1,0,1)]
    ok(y0===20&&y1===50,`predicted intensities pair correctly, got ${y0}->${y1}`)
})
test("buildRankStackTraces produit un tapis par groupe pour les rangs supérieurs",()=>{
    const traces=buildRankStackTraces(level,{rank:2})
    const surfaces=traces.filter(trace=>trace instanceof SurfaceTrace)
    ok(surfaces.length===3,`rank 2 stack has one carpet per group, got ${surfaces.length}`)
    const first=surfaces[0]
    ok(first.options.zOffset===0&&first.options.heightRange[1]===90,
        "carpets share a global height scale and start at z=0")
    const second=surfaces[1]
    ok(second.options.zOffset===0.6,"each carpet rides an offset tranche")
    close(second.options.heightRange[0],0,1e-12,"the global min stays zero")
})
test("cascadeBoxExtent garde x/y au cube et étire z selon le nombre de tranches",()=>{
    /* Le niveau de TEST : 3 groupes (zSpan=2) et des repeat indices 1..3
       (xSpan=2) → un pas de tranche doit valoir un pas de colonne, donc un
       pavé cubique : {x:1,y:1,z:1}. */
    const cube=cascadeBoxExtent(level)
    close(cube.x,1,1e-12,"x keeps the full cube width")
    close(cube.y,1,1e-12,"y (intensity) keeps the full cube height")
    close(cube.z,1,1e-12,`z spans 2 steps over x's 2 steps → ratio 1, got ${cube.z}`)
    /* Le niveau ÉTIRÉ : 5 tranches contre deux repeat indices. zSpan=4,
       xSpan=1 → chaque tranche doit prendre 4× la place d'une colonne, et
       c'est L'AXE LE PLUS LONG qui tient le cube (z=1, x=1/4). */
    const stretchedLevel={
        rank:1,
        vectors:[[0,1,0]],
        groups:[
            {key:"g1",representative:[0,0,0],formulas:[
                formula("A",10,[0,1,0],3),formula("B",20,[0,2,0],2)]},
            {key:"g2",representative:[0,0,0],formulas:[formula("C",1,[0,1,0],1)]},
            {key:"g3",representative:[0,0,0],formulas:[formula("D",1,[0,1,0],1)]},
            {key:"g4",representative:[0,0,0],formulas:[formula("E",1,[0,1,0],1)]},
            {key:"g5",representative:[0,0,0],formulas:[formula("F",1,[0,1,0],1)]}
        ]
    }
    const stretched=cascadeBoxExtent(stretchedLevel)
    close(stretched.z,4,1e-12,`5 tranches vs 2 colonnes → e.z=4, got ${stretched.z}`)
    close(stretched.x,1,1e-12,"the repeat-index spacing stays at full cube width")
})

console.log("")
if(failures.length){
    console.log(`${passed} passed, ${failures.length} failed`)
    process.exit(1)
}
console.log(`${passed} passed, 0 failed`)

    ok(first.targetCount===6,"3+2+1 targets")
    ok(first.model===null&&first.parameters===null&&first.quality===null,
        "no fit yet → no fit columns")
})
test("rankTableRows ajoute modèle, paramètres et métrique après un fit",()=>{
    const fit={
        model:"flory_schulz",error:null,
        parameters:{amplitude:2.5,a:0.4},
        sse:1.2,rmse:0.6,r2:0.99,aic:10,aicc:12,bic:11
    }
    const byGroup=new Map([["g2",fit]])
    const rows=rankTableRows(level,{fitByGroupKey:byGroup,qualityMetric:"r2"})
    const row=rows.find(r=>r.groupNumber===1)
    ok(row.model==="Flory–Schulz",`expected label, got ${row.model}`)
    ok(row.parameters.a===0.4,"parameters are carried through")
    close(row.quality,0.99,1e-12,"the quality column is the chosen metric")
})
test("compareRows met les groupes sans fit en fin de tableau",()=>{
    const fit={model:"wesslau",error:null,parameters:{},rmse:1}
    const rows=sortRankRows(rankTableRows(level,{fitByGroupKey:new Map([["g2",fit]])}),"rmse")
    ok(rows[0].groupNumber===1,"fitted row first")
    ok(rows[rows.length-1].fit===null,"unfitted rows sink to the bottom")
})
test("sortRankRows trie croissant puis décroissant sur une colonne numérique",()=>{
    const rows=rankTableRows(level)
    const asc=sortRankRows(rows,"formulaCount")
    ok(asc.map(r=>r.formulaCount).join(",")==="1,2,3",`asc: ${asc.map(r=>r.formulaCount)}`)
    const desc=sortRankRows(rows,"formulaCount",true)
    ok(desc.map(r=>r.formulaCount).join(",")==="3,2,1",`desc: ${desc.map(r=>r.formulaCount)}`)
    ok(desc[0].groupNumber===1&&asc[2].groupNumber===1,"the identity of the rows survives")
})
