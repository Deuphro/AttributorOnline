/* -------------------------------------------------------------------------
   Smoke test — les modules purs de la refonte se chargent et produisent des
   valeurs, même hors DOM. (Le nœud lui-même tire Plot3DWebGL/Plot2D qui
   chargent THREE/d3 depuis des CDN HTTPS : il ne se charge qu'au navigateur,
   sa validation passe par node --check + stoichimetricAnalysis.test.mjs.)
   ------------------------------------------------------------------------- */
let passes=0
const ok=(value,message)=>{ if(!value) throw new Error(message) }

const {rankTableRows,QUALITY_METRICS,GROUP_COLUMNS}=await import("./rankTable.js")
ok(Array.isArray(QUALITY_METRICS)&&QUALITY_METRICS.length>=7,"quality metric table must list the metrics")
ok(Array.isArray(GROUP_COLUMNS)&&GROUP_COLUMNS.length>=4,"base columns must exist")
const rows=rankTableRows({groups:[{key:"g1"}],rank:1},{fitByGroupKey:new Map(),qualityMetric:"rmse"})
ok(Array.isArray(rows),"rankTableRows must return an array")
ok("flory_schulz_2d" in (await import("./rankTable.js")).MODEL_PARAMETERS,"the 2D model must have a parameter list")
passes++
console.log("  ok   rankTable module: columns, metrics, rows, 2D model")

const {buildCascadeTraces,buildRankStackTraces}=await import("./cascadeTraces.js")
const {rankGroupOrder,groupIndex,groupRepeatIndices}=await import("./cascade.js")
ok(typeof buildCascadeTraces==="function"&&typeof buildRankStackTraces==="function","trace builders must be exported")
const order=rankGroupOrder({groups:[
    {formulas:[1,2,3],representative:0},
    {formulas:[1],representative:1}
]})
ok(order[0]===0,"largest group must come first in the cascade order")
ok(groupIndex(1,order)===2,"the second display slice must be numbered 2")
ok(groupRepeatIndices({vectors:[[0,0,1]],groups:[{representative:[0,0,0]}]},{representative:[0,0,0],formulas:[{stoichiometry:[0,0,1]},{stoichiometry:[0,0,2]}]}),
    "repeat indices should count along the generator")
passes++
console.log("  ok   cascade module: order, slices, repeat indices")

const {fitDistribution2D,sampleSurface2D}=await import("../distributionFit2D.js")
ok(typeof fitDistribution2D==="function"&&typeof sampleSurface2D==="function",
    "the 2D distribution fit module must export its fitter and surface sampler")
const {evaluateDistribution2D}=await import("../distributionFit2DKernel.js")
ok(typeof evaluateDistribution2D==="function","the 2D kernel must export its evaluator")
const sample=sampleSurface2D({parameterVector:Float64Array.from([10,0.5,0.5]),options:{}},{iMin:1,iMax:2,jMin:1,jMax:2,samples:3})
ok(sample.nx===3&&sample.ny===3&&sample.core.length===27,"the dense surface grid must be square and carry x/y/z columns")
passes++
console.log("  ok   distributionFit2D module: fitter, kernel, dense surface grid")

const {VirtualSortTable}=await import("../nodes/VirtualSortTable.js")
ok(typeof VirtualSortTable==="function","VirtualSortTable must be exported")
passes++
console.log("  ok   VirtualSortTable module import")

console.log(`\n${passes} passed, 0 failed`)
