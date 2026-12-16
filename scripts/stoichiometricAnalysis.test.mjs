import {readFileSync} from "node:fs"
import {fileURLToPath} from "node:url"
import {dirname,join} from "node:path"
import {Wave} from "./formats.js"
import {Element,Formula} from "./chemistry.js"
import {methodBody} from "./sourceBody.mjs"
import {columnLatticeBasis,quotientRepresentative} from "./math/integerLattice.js"

const here=dirname(fileURLToPath(import.meta.url))
const source=readFileSync(join(here,"nodes/StoichiometricAnalysisNode.js"),"utf8")
const table=Element.load(JSON.parse(readFileSync(join(here,"../data/elements.json"),"utf8")))
const waveForBody=methodBody(source,"waveFor")
const waveFor=new Function("Wave",`return function(points,axes,labels,constants=[0,0,0]){${waveForBody}}`)(Wave)
const addCollectionBody=methodBody(source,"addCollection")
const addCollection=new Function(`return function(name,rawFormulas,points,anchorIndex,source){${addCollectionBody}}`)()
const points=[
    {values:[6,12,6]},
    {values:[2,4,1]},
    {values:[10,8,2]}
]
const wave=waveFor.call({},points,[0,1,2],["C","H","O"])

for(let pointIndex=0;pointIndex<points.length;pointIndex++){
    const actual=[0,1,2].map(axis=>wave.core[wave.index(pointIndex,0,axis)])
    const expected=points[pointIndex].values
    if(actual.join(",")!==expected.join(",")){
        throw new Error(`point ${pointIndex}: expected ${expected}, got ${actual}`)
    }
}

console.log("3 stoichiometric formula vectors preserve their exact 3D coordinates")

const collectionContext={
    inputCollections:[],
    formulaFromEntry:raw=>raw.formula??null
}
addCollection.call(collectionContext,"sample",[{
    formula:{key:"C6H12O6",notation:"C6H12O6"},
    targets:[
        {mz:181.07,intensity:120,errorPpm:1.5,index:4},
        {mz:182.08,intensity:30,errorPpm:null,index:5}
    ]
}],[],0,"input")
const stored=collectionContext.inputCollections[0].records[0]
if(stored.intensity!==150){
    throw new Error(`expected target intensities to sum to 150, got ${stored.intensity}`)
}
if(stored.targets.length!==2||stored.targets[1].errorPpm===0){
    throw new Error("targets or their absent error metadata were not preserved")
}
console.log("formula records preserve extracted target intensities and target metadata")

const extractMethod=name=>methodBody(source,name)
const recomputeContext={
    loadedTable:table,
    parameters:{elements:["H","C","O"],patterns:["CH2","O"]},
    patternCache:new Map(),
    compositionCache:new Map(),
    latticeCache:new Map(),
    patternErrors:[],
    diagnostics:[],
    elements:new Function(`return function(){${extractMethod("elements")}}`)(),
    patterns:new Function(`return function(){${extractMethod("patterns")}}`)(),
    writtenElementCounts:new Function(`return function(formula){${extractMethod("writtenElementCounts")}}`)(),
    compositionOf:new Function(`return function(formula){${extractMethod("compositionOf")}}`)(),
    countElement:new Function(`return function(formula,symbol){${extractMethod("countElement")}}`)(),
    parsePattern:new Function("Formula",`return function(text){${extractMethod("parsePattern")}}`)(Formula),
    recomputeModel:new Function("columnLatticeBasis","quotientRepresentative",
        `return function(){${extractMethod("recomputeModel")}}`
    )(columnLatticeBasis,quotientRepresentative),
    inputCollections:[{
        name:"sample",
        records:["C6H12","C7H14","C6H12O"].map((notation,index)=>({
            formula:Formula.parse(notation,table),
            intensity:(index+1)*10,
            targets:index===0?[{intensity:5},{intensity:2}]:[{intensity:(index+1)*5}]
        }))
    }]
}
recomputeContext.recomputeModel()
const firstLevel=recomputeContext.projectionLevels[0]
if(firstLevel.groups.length!==2||Math.max(...firstLevel.groups.map(group=>group.formulas.length))!==2){
    throw new Error("CH2 level did not group the two formulas differing by CH2")
}
if(firstLevel.groups[0].formulas.length!==2||firstLevel.groups[1].formulas.length!==1){
    throw new Error("groups are not sorted by descending formula count")
}
if(recomputeContext.projectionLevels[1].groups.length!==1||
   recomputeContext.projectionLevels[1].groups[0].formulas.length!==3){
    throw new Error("O level did not merge the formulas after O was added to the cumulative lattice")
}
if(firstLevel.rank!==1||firstLevel.gainedRank!==1||firstLevel.redundant){
    throw new Error(`CH2 level should add one rank and not be redundant, got ${JSON.stringify({
        rank:firstLevel.rank,gainedRank:firstLevel.gainedRank,redundant:firstLevel.redundant
    })}`)
}
if(recomputeContext.projectionLevels[1].gainedRank!==1){
    throw new Error("adding O should raise the cumulative lattice rank by one")
}
console.log("the real recompute method builds nested CH2 then O formula groups")
if(!Array.isArray(firstLevel.groups[0].representative)||
   firstLevel.groups[0].representative.length!==recomputeContext.stoichiometricDimensions.length){
    throw new Error("every quotient class must expose a representative of the stoichiometric dimensions")
}
console.log("quotient levels expose rank, increment and canonical representatives")
const fitPoints=new Function(`return function(level,group){${extractMethod("fitPointsForGroup")}}`)()
const fitData=fitPoints.call(recomputeContext,firstLevel,firstLevel.groups.find(group=>group.formulas.length===2))
if(!fitData||fitData.x.length!==2||fitData.y.join(",")!=="7,10"||fitData.x.join(",")!=="1,2"||
   !(fitData.m0>0)||!(fitData.massUnit>0)){
    throw new Error(`rank-one repeat indices or intensities were extracted incorrectly: ${JSON.stringify(fitData)}`)
}
console.log("rank-one groups expose repeat indices, target intensities and mass conversion")

/* The cubes' per-rank camera choices must survive a saved session and the
   periodic rebuild of the rank panels: without them, reopening a project
   drops the lens/axis the user had set on each rank cube. */
if(!/this\.parameters\.rankViews=\{\}/.test(source)){
    throw new Error("per-rank cube views are not initialised in the constructor")
}
if(!/state\.rankViews&&typeof state\.rankViews==="object"/.test(source)){
    throw new Error("restoreState does not restore the per-rank cube views")
}
console.log("per-rank cube camera views are saved and restored with the session")
