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
import {rankGroupOrder,groupIndex,groupRepeatIndices,groupRepeatIndices2D,rankDisplayOrder} from "./cascade.js"
import {rankTableRows,sortRankRows,QUALITY_METRICS} from "./rankTable.js"
import {buildCascadeTraces,buildRankStackTraces,cascadeBoxExtent,groupNormalizationScale,rankStackHeightValue,RANK_STACK_HEIGHT,RANK_STACK_Z_STEP,RANK_STACK_FIT_LIFT,RANK_ISOLATE_HEIGHT} from "./cascadeTraces.js"
import {generalGroupFormula} from "./groupFormula.js"
import {prettyNotation} from "../nodes/formulaCollectionHelpers.js"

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
const rank2Level={
    rank:2,
    vectors:[[0,1,0],[0,0,1]],
    groups:[
        {key:"g2",representative:[0,0,0],color:"#ff0000",
            formulas:[
                formula("A",10,[0,1,1],3),
                formula("B",40,[0,2,1],2),
                formula("C",90,[0,1,2],1)
            ]},
        {key:"g1",representative:[1,0,0],formulas:[formula("D",5,[1,0,0],1)]},
        {key:"g3",representative:[2,0,0],formulas:[
            formula("E",20,[2,1,1],2),
            formula("F",30,[2,2,1],1)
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
test("rankDisplayOrder suit la table: sans tri, l'ordre des lignes",()=>{
    /* rankTableRows produit les lignes dans l'ordre de level.groups: le z du
       cube doit alors coïncider avec la liste (groupNumber). */
    const order=rankDisplayOrder(level)
    ok(order.join(",")==="0,1,2",`expected the row order [0,1,2], got [${order}]`)
})
test("rankDisplayOrder applique le tri de colonne choisi",()=>{
    /* tri par nombre de formules croissant → g1 (1), g3 (2), g2 (3): les
       tranches du cube prennent cette nouvelle position, comme la table. */
    const order=rankDisplayOrder(level,{sortKey:"formulaCount",descending:false})
    ok(order.join(",")==="1,2,0",`ascending formulaCount → [1,2,0], got [${order}]`)
    const desc=rankDisplayOrder(level,{sortKey:"formulaCount",descending:true})
    ok(desc.join(",")==="0,2,1",`descending formulaCount → [0,2,1], got [${desc}]`)
})
test("rankDisplayOrder trie sur une colonne de fit avec les vraies valeurs",()=>{
    /* tri « rmse » : deux groupes fittés s'ordonnent par leur métrique, le
       groupe sans fit retombe en fin de tableau — le z du cube suit exactement
       cette liste (même tri que la table, même colonne de valeurs). */
    const fits=new Map([
        ["g2",{model:"wesslau",error:null,parameters:{},rmse:1}],
        ["g3",{model:"wesslau",error:null,parameters:{},rmse:3}]
    ])
    const order=rankDisplayOrder(level,{sortKey:"rmse",fitByGroupKey:fits})
    ok(order.join(",")==="0,2,1",`best rmse first, unfitted last, got [${order}]`)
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
test("groupRepeatIndices2D extrait la grille entiere (i,j) sur les deux generateurs",()=>{
    const pairs=groupRepeatIndices2D(rank2Level,rank2Level.groups[0])
    ok(Array.isArray(pairs),"a rank-2 group must expose a 2D grid")
    ok(pairs.map(pair=>`${pair.i},${pair.j}`).join(" ")==="1,1 2,1 1,2",
        `expected the (i,j) grid 1,1 / 2,1 / 1,2, got ${pairs.map(pair=>`${pair.i},${pair.j}`).join(" ")}`)
})

console.log("rankTable.js — les lignes par rang")
test("rankTableRows expose les quatre colonnes de groupe",()=>{
    const rows=rankTableRows(level)
    ok(rows.length===3,"three groups → three rows")
    const first=rows.find(row=>row.groupNumber===1)
    ok(first.formulaCount===3,"group 1 has 3 formulas")
    ok(first.intensity===140,"10+40+90")
    ok(first.targetCount===6,"3+2+1 targets")
    ok(first.model===null&&first.parameters===null&&first.quality===null,
        "no fit yet -> no fit columns")
})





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
test("buildCascadeTraces suit un ordre de tranches explicite (tri de table)",()=>{
    /* L'utilisateur a trié la table par nombre de formules croissant →
       rankDisplayOrder = [1,2,0] (g1, g3, g2). Le cube doit re-z les groupes
       dans CET ordre, pas celui de la richesse. */
    const order=rankDisplayOrder(level,{sortKey:"formulaCount",descending:false})
    const traces=buildCascadeTraces(level,{rank:1,order})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace&&!trace.id.endsWith("/fit"))
    ok(stems.length===3,`order does not drop groups, got ${stems.length}`)
    /* tranche 1 = g1 (1 formule, intensité 5) → 2 sommets */
    const [t1,t2,t3]=stems
    ok(t1.id==="cascade/rank1/g1"&&t1.wave.dims[0]===2,
        `sorted slice 1 is the lightest group, got ${t1.id} dims ${t1.wave.dims[0]}`)
    const t1ys=Array.from(t1.wave.core.slice(t1.wave.dims[0],t1.wave.dims[0]*2))
    ok(t1ys.join(",")==="0,5",`slice 1 carries g1's intensity, got [${t1ys}]`)
    /* tranche 2 = g3 (2 formules), tranche 3 = g2 (3 formules) */
    ok(t2.id==="cascade/rank1/g2"&&t2.wave.dims[0]===4,"middle slice is the two-formula group")
    ok(t3.id==="cascade/rank1/g3"&&t3.wave.dims[0]===6,"last slice is the richest group")
    /* chaque tranche portée dans la colonne z de ses sommets */
    ok(Array.from(t1.wave.core.slice(t1.wave.dims[0]*2,t1.wave.dims[0]*3)).every(z=>z===1),
        "slice 1 rides z=1")
    ok(Array.from(t2.wave.core.slice(t2.wave.dims[0]*2,t2.wave.dims[0]*3)).every(z=>z===2),
        "slice 2 rides z=2")
    ok(Array.from(t3.wave.core.slice(t3.wave.dims[0]*2,t3.wave.dims[0]*3)).every(z=>z===3),
        "slice 3 rides z=3")
})
test("buildCascadeTraces trace le rideau du fit, densifié 10×, jusqu'au sol",()=>{
    const fitForGroup=group=>group.formulas.length>1?{
        model:"wesslau",
        x:[1,2,3],y:[10,40,90],yPred:[20,50,80]
    }:null
    const traces=buildCascadeTraces(level,{rank:1,fitForGroup})
    const curtains=traces.filter(trace=>trace instanceof SurfaceTrace&&trace.id.endsWith("/fit"))
    ok(curtains.length===2,`expected curtains for the two multi-formula groups, got ${curtains.length}`)
    const [g1,g2]=curtains
    ok(g1.id==="cascade/rank1/g1/fit","first curtain belongs to tranche 1")
    ok(g2.id==="cascade/rank1/g2/fit","second curtain belongs to tranche 2")
    ok(g1.options.directZ===true,"the curtain must be a raw-z vertical sheet, not a height carpet")
    ok(g1.options.color==="#ff0000",`the curtain keeps its group colour, got ${g1.options.color}`)
    ok(g1.options.opacity===0.45,`soft curtain opacity, got ${g1.options.opacity}`)
    /* 3 observed points × density 10 → 21 samples along x, and EVERY sample
       has a floor vertex: the wave is [21, 2, 3], row 0 = the curve, row 1 =
       the floor at intensity 0. */
    const [nx,ny]=g1.wave.dims
    ok(nx===21&&ny===2,`expected [21,2], got [${nx},${ny}]`)

    /* the curve column: x runs dense 1→3, intensity follows the predicted
       values (interpolated from yPred since the fake fit has no model params) */
    const step=g1.wave.core[g1.wave.index(1,0,0)]-g1.wave.core[g1.wave.index(0,0,0)]
    close(step,2/20,1e-12,`dense x step is the observed span / (density×segments), got ${step}`)
    close(g1.wave.core[g1.wave.index(0,0,1)],20,1e-9,"first prediction at x=1")
    close(g1.wave.core[g1.wave.index(20,0,1)],80,1e-9,"last prediction at x=3")
    close(g1.wave.core[g1.wave.index(10,0,1)],50,1e-9,"midpoint prediction at x=2")
    /* the floor column: same x, intensity 0 — the curtain drops to the ground */
    close(g1.wave.core[g1.wave.index(0,1,1)],0,1e-12,"floor starts at intensity 0")
    close(g1.wave.core[g1.wave.index(20,1,1)],0,1e-12,"floor ends at intensity 0")
    ok(g1.wave.core[g1.wave.index(0,1,0)]===g1.wave.core[g1.wave.index(0,0,0)],
        "floor shares the curve's x column")
    /* every vertex (curve AND floor) rides its own tranche in the raw z column */
    for(let i=0;i<nx;i++){
        close(g1.wave.core[g1.wave.index(i,0,2)],1,1e-12,`curve row rides tranche 1 at x step ${i}`)
        close(g1.wave.core[g1.wave.index(i,1,2)],1,1e-12,`floor row rides tranche 1 at x step ${i}`)
    }
    ok(g2.wave.core[g2.wave.index(0,0,2)]===2,"tranche 2 rides z=2")
})
test("buildCascadeTraces normalise chaque groupe et son fit sur son propre maximum",()=>{
    const fitForGroup=group=>group.key==="g2"
        ?{x:[1,2,3],yPred:[20,50,80]}
        :group.key==="g1"?{x:[1,2],yPred:[5,10]}:null
    const traces=buildCascadeTraces(level,{rank:1,normalize:true,fitForGroup})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace&&!trace.id.endsWith("/fit"))
    const curtains=traces.filter(trace=>trace instanceof SurfaceTrace&&trace.id.endsWith("/fit"))
    ok(stems.length===3&&curtains.length===2,"all groups and fits remain present")
    for(const stem of stems){
        if(stem.id==="cascade/rank1/g3") continue
        const nx=stem.wave.dims[0]
        const ys=Array.from(stem.wave.core.slice(nx,nx*2))
        const top=Math.max(...ys)
        close(top,1,1e-9,`${stem.id} peaks at 1 after normalisation, got ${top}`)
    }
    let fitPeak=0
    for(const curtain of curtains){
        const nx=curtain.wave.dims[0]
        let top=0
        for(let i=0;i<nx;i++) top=Math.max(top,curtain.wave.core[curtain.wave.index(i,0,1)])
        ok(top<=1+1e-9,`${curtain.id} stays within the normalised box, got ${top}`)
        fitPeak=Math.max(fitPeak,top)
        if(curtain.id==="cascade/rank1/g1/fit") close(top,80/90,1e-9,"g2 fit stays below its 90 formula peak")
        if(curtain.id==="cascade/rank1/g3/fit") close(top,1,1e-9,"g1 fit defines its group maximum")
    }
    close(fitPeak,1,1e-9,"one fit reaches the normalised ceiling")
    const g1=stems.find(trace=>trace.id==="cascade/rank1/g3")
    const g1nx=g1.wave.dims[0]
    const g1ys=Array.from(g1.wave.core.slice(g1nx,g1nx*2))
    close(Math.max(...g1ys),0.5,1e-9,"g1 is scaled by its fit peak 10, so its stem tops at 0.5")
    close(groupNormalizationScale(level.groups[0],fitForGroup(level.groups[0])),90,1e-9,
        "the exported group scale includes both formulas and sampled fit")
})
test("buildRankStackTraces normalise chaque tige a son propre maximum",()=>{
    const traces=buildRankStackTraces(rank2Level,{rank:2,normalize:true})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace)
    ok(stems.length===3,`all rank-2 groups keep their stems, got ${stems.length}`)
    stems.forEach((stem,index)=>{
        const base=index*RANK_STACK_Z_STEP
        let top=base
        for(let point=0;point<stem.wave.dims[0];point+=2){
            close(stem.wave.core[stem.wave.index(point,0,1)],base,1e-12,
                `${stem.id} stem starts on its band floor`)
            top=Math.max(top,stem.wave.core[stem.wave.index(point+1,0,1)])
        }
        close(top,base+RANK_STACK_HEIGHT,1e-9,
            `${stem.id} stems peak at their own group maximum`)
    })
})
test("generalGroupFormula compose representant et motifs cumulatifs",()=>{
    const written=new Map([["N",{}],["H",{}],["C",{}]].map(([symbol])=>[{symbol},{}]))
    const group={representative:[5,0,4],formulas:[{formula:{written}}]}
    ok(generalGroupFormula({pattern:"CH2",patternTexts:["CH2"]},group,{dimensions:["H","C","N"]})==="N4H5(CH2)i",
        "rank-one group reads as N4H5(CH2)i in the source formula's element order")
    ok(generalGroupFormula({pattern:"O",patternTexts:["CH2","O"]},group,{dimensions:["H","C","N"]})==="N4H5(CH2)i(O)j",
        "cumulative patterns get distinct free indices")
    ok(prettyNotation("N4H5(CH2)i")==="N₄H₅(CH₂)i","the HUD renders counts as subscripts")
})
test("rankStackHeightValue isole un groupe sur toute l'amplitude de l'axe",()=>{
    close(rankStackHeightValue(45,{groupMax:90,z:3,isolated:true}),0.5,1e-12,
        "isolated maps the fraction onto the full height, ignoring the z offset")
    close(rankStackHeightValue(45,{groupMax:90,z:3,normalize:false,globalMax:900,isolated:true}),0.5,1e-12,
        "isolated uses the group's own max, not the global max")
    close(rankStackHeightValue(90,{groupMax:90,z:3,fit:true,isolated:true}),1.02,1e-12,
        "the fit keeps only its tiny lift above the observed carpet")
    close(rankStackHeightValue(45,{groupMax:90,z:3,normalize:true}),0.14+1.2,1e-12,
        "the normal stack mapping is untouched")
})
test("buildRankStackTraces isole le groupe cible a pleine amplitude",()=>{
    const fitSurfaceForGroup=group=>group.key==="g2"?{nx:2,ny:2,core:new Float64Array([
        1,1,2,2, 1,2,1,2, 40,90,20,10
    ])}:null
    const traces=buildRankStackTraces(rank2Level,{rank:2,normalize:false,isolatedKey:"g2",fitSurfaceForGroup})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace)
    ok(stems.length===1,"only the isolated group's stems remain")
    const surfaces=traces.filter(trace=>trace instanceof SurfaceTrace)
    ok(surfaces.length===1&&surfaces[0].id==="stack/rank2/g1/fit",
        "the only surface left is the isolated group's fit")
    const stem=traces.find(trace=>trace.id==="stack/rank2/g1")
    ok(stem,"the isolated group keeps its stack id/tranche")
    close(stem.wave.core[stem.wave.index(0,0,1)],0,1e-12,
        "isolation starts at the cube floor, no stack offset")
    let top=0
    for(let point=0;point<stem.wave.dims[0];point+=2){
        top=Math.max(top,stem.wave.core[stem.wave.index(point+1,0,1)])
    }
    close(top,RANK_ISOLATE_HEIGHT,1e-9,
        "the isolated stems peak at their own group maximum over the full height")
    const fit=traces.find(trace=>trace.id==="stack/rank2/g1/fit")
    ok(fit,"the fit surface follows the isolated group")
    ok(fit.options.height===RANK_ISOLATE_HEIGHT&&fit.options.heightRange[1]===RANK_ISOLATE_HEIGHT,
        "the fit shares the full amplitude")
    close(fit.options.zOffset,RANK_STACK_FIT_LIFT,1e-12,
        "the fit keeps only its lift, no stack offset")
    close(fit.wave.core[fit.wave.index(1,0,2)],1,1e-12,
        "the fit is scaled by the isolated group's maximum")
})
test("buildRankStackTraces trace une tige par mesure dans chaque groupe",()=>{
    const traces=buildRankStackTraces(rank2Level,{rank:2})
    const stems=traces.filter(trace=>trace instanceof Segment3DTrace)
    ok(stems.length===3,`rank 2 stack has one stem trace per group, got ${stems.length}`)
    ok(traces.every(trace=>trace.id.endsWith("/fit")
        ?trace instanceof SurfaceTrace
        :trace instanceof Segment3DTrace),
        "observed traces are stems; only fit surfaces remain as surfaces")
    const first=stems[0]
    ok(first.id==="stack/rank2/g1","the richest group is tranche 1")
    let firstTop=0
    for(let point=0;point<first.wave.dims[0];point+=2){
        close(first.wave.core[first.wave.index(point,0,1)],0,1e-12,
            "the first band starts at y=0")
        firstTop=Math.max(firstTop,first.wave.core[first.wave.index(point+1,0,1)])
    }
    close(firstTop,RANK_STACK_HEIGHT,1e-9,
        "the first band tops out at RANK_STACK_HEIGHT (global scale, max 90/90)")
    const second=stems[1]
    ok(second.id==="stack/rank2/g2","the second group rides tranche 2")
    let secondBase=Infinity
    for(let point=0;point<second.wave.dims[0];point+=2){
        secondBase=Math.min(secondBase,second.wave.core[second.wave.index(point,0,1)])
    }
    close(secondBase,RANK_STACK_Z_STEP,1e-12,
        "each group's stems start on its own offset tranche")
})
test("une tige de rang 2 pose (i,j) au sol et empile l'intensite en hauteur",()=>{
    const traces=buildRankStackTraces(rank2Level,{rank:2})
    const stems=traces.find(trace=>trace instanceof Segment3DTrace&&trace.id==="stack/rank2/g1")
    ok(stems,"the richest group has observed stems")
    ok(stems.wave.dims[0]===6&&stems.wave.dims[1]===1,
        `expected 3 stems (6 points), got ${stems.wave.dims.slice(0,2)}`)
    const at=(point,column)=>stems.wave.core[stems.wave.index(point,0,column)]
    /* rank2Level g2: A(10)->(1,1), B(40)->(2,1), C(90)->(1,2) */
    close(at(0,0),1,1e-12,"x is repeat index i")
    close(at(0,1),0,1e-12,"the stem starts on the band floor")
    close(at(0,2),1,1e-12,"z is repeat index j")
    close(at(1,0),1,1e-12,"the tip keeps the same i")
    close(at(1,2),1,1e-12,"the tip keeps the same j")
    close(at(1,1),10/90*RANK_STACK_HEIGHT,1e-12,
        "the tip is the formula intensity in the stacked scale")
    close(at(3,0),2,1e-12,"B sits at i=2")
    close(at(3,2),1,1e-12,"B sits at j=1")
    close(at(3,1),40/90*RANK_STACK_HEIGHT,1e-12,"B reaches its own intensity")
    close(at(5,0),1,1e-12,"C sits at i=1")
    close(at(5,2),2,1e-12,"C sits at j=2")
    close(at(5,1),RANK_STACK_HEIGHT,1e-12,"C reaches the band top at the global maximum")
    ok(stems.wave.labels[0]==="repeat index i"&&stems.wave.labels[2]==="repeat index j",
        "the two ground axes are named as the two repeated indices")
    ok(stems.options.ramp===true,"rank-2 stems carry the same local ramp as rank 1")
    ok(stems.options.color,"the stems use their group colour")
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
test("rankTableRows expose modèle 2D et paramètres a/b",()=>{
    const fit={model:"flory_schulz_2d",error:null,parameters:{amplitude:2.5,a:0.4,b:0.9},
        sse:1.2,rmse:0.6,r2:0.99,aic:10,aicc:12,bic:11}
    const rows=rankTableRows(level,{fitByGroupKey:new Map([["g2",fit]]),qualityMetric:"r2"})
    const row=rows.find(r=>r.groupNumber===1)
    ok(row.model==="Flory–Schulz 2D",`expected the 2D label, got ${row.model}`)
    ok(row.parameters.a===0.4&&row.parameters.b===0.9,"a/b parameters are carried through")
    close(row.quality,0.99,1e-12,"the quality column is still the chosen metric")
})
test("buildRankStackTraces ajoute la surface du fit 2D au-dessus des tiges",()=>{
    /* grille dense factice: x=i∈[1,4], y=j∈[1,3], z=(i+1)(j+1) */
    const fsNx=4,fsNy=3
    const core=new Float64Array(fsNx*fsNy*3)
    for(let iy=0;iy<fsNy;iy++){
        for(let ix=0;ix<fsNx;ix++){
            core[iy*fsNx+ix]=ix+1
            core[fsNx*fsNy+iy*fsNx+ix]=iy+1
            core[2*fsNx*fsNy+iy*fsNx+ix]=(ix+1)*(iy+1)
        }
    }
    const fitSurfaceForGroup=group=>group.key==="g2"?{nx:fsNx,ny:fsNy,core}:null
    const traces=buildRankStackTraces(rank2Level,{rank:2,fitSurfaceForGroup})
    const surfaces=traces.filter(trace=>trace instanceof SurfaceTrace)
    ok(surfaces.length===1,"only the single fit surface is a surface")
    ok(traces.filter(trace=>trace instanceof Segment3DTrace).length===3,
        "the three observed groups stay stems")
    const fitTrace=traces.find(trace=>trace instanceof SurfaceTrace&&trace.id.endsWith("/fit"))
    ok(fitTrace,"the fitted group carries its model surface")
    ok(fitTrace.id==="stack/rank2/g1/fit","the fit rides the tranche of its group (g2 is tranche 1)")
    ok(fitTrace.wave.dims[0]===fsNx&&fitTrace.wave.dims[1]===fsNy,"the dense grid is preserved")
    close(fitTrace.wave.core[fitTrace.wave.index(0,0,2)],1,1e-12,"fit height at (i=1,j=1)=(1+1)(1+1)")
    close(fitTrace.wave.core[fitTrace.wave.index(3,2,2)],12,1e-12,"fit height at (i=4,j=3)=(4+1)(3+1)")
    ok(fitTrace.wave.core[fitTrace.wave.index(0,0,0)]===1&&fitTrace.wave.core[fitTrace.wave.index(0,0,1)]===1,
        "fit wave columns keep i then j")
    close(fitTrace.options.zOffset,RANK_STACK_FIT_LIFT,1e-12,
        "the fit surface floats just above its stems")
    ok(fitTrace.options.colormap==="viridis","distinct colormap for the model surface")
    ok(fitTrace.options.heightAxis==="y","the fit surface also grows along the vertical Y axis")
})
console.log("")
if(failures.length){
    console.log(`${passed} passed, ${failures.length} failed`)
    process.exit(1)
}
console.log(`${passed} passed, 0 failed`)
