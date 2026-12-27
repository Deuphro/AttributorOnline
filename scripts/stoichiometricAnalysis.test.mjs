import {readFileSync} from "node:fs"
import {fileURLToPath} from "node:url"
import {dirname,join} from "node:path"
import {Wave} from "./formats.js"
import {Element,Formula} from "./chemistry.js"
import {methodBody} from "./sourceBody.mjs"
import {columnLatticeBasis,quotientRepresentative} from "./math/integerLattice.js"
import {groupRepeatIndices2D} from "./stoich/cascade.js"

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
        {mz:181.07,intensity:120,errorPpm:1.5,index:4,sourceWaveId:"wave-a",sourceWaveTitle:"Sample A"},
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
if(stored.targets[0].sourceWaveId!=="wave-a"||stored.targets[0].sourceWaveTitle!=="Sample A"
    ||stored.targets[0].index!==4){
    throw new Error(`target source identity was not preserved: ${JSON.stringify(stored.targets[0])}`)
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
const fitPoints2D=new Function("groupRepeatIndices2D",`return function(level,group){${extractMethod("fitPointsForGroup2D")}}`)(groupRepeatIndices2D)
const secondLevel=recomputeContext.projectionLevels[1]
const fitGrid=fitPoints2D.call(recomputeContext,secondLevel,secondLevel.groups[0])
/* La position absolue de la grille dépend du représentant du quotient (où le
   treillis admet le point); ce qui compte, c'est la GRAMMAIRE: trois cellules,
   une décalée de +CH2=(1,0), une de +O=(0,1) par rapport à la première, et les
   intensités sommées par case. */
if(!fitGrid||fitGrid.xi.length!==3||fitGrid.xj.length!==3||fitGrid.y.length!==3){
    throw new Error(`the rank-two grid was not produced: ${JSON.stringify(fitGrid)}`)
}
const cells=Array.from({length:3},(_,index)=>({i:fitGrid.xi[index],j:fitGrid.xj[index],y:fitGrid.y[index]}))
const base=cells.find(cell=>
    cell.i===Math.min(...cells.map(candidate=>candidate.i))
    &&cell.j===Math.min(...cells.map(candidate=>candidate.j)))
const ch2Cell=cells.find(cell=>cell.i===base.i+1&&cell.j===base.j)
const oxygenCell=cells.find(cell=>cell.i===base.i&&cell.j===base.j+1)
if(!ch2Cell||!oxygenCell){
    throw new Error(`the rank-two grid must be the +CH2/+O lattice neighbours: ${JSON.stringify(fitGrid)}`)
}
if(base.y!==7||ch2Cell.y!==10||oxygenCell.y!==15){
    throw new Error(`the per-cell intensity sums are wrong: ${JSON.stringify(cells)}`)
}
if(!(fitGrid.iMin===Math.min(...fitGrid.xi)&&fitGrid.iMax===Math.max(...fitGrid.xi)
    &&fitGrid.jMin===Math.min(...fitGrid.xj)&&fitGrid.jMax===Math.max(...fitGrid.xj))){
    throw new Error(`the rank-two grid bounds are inconsistent: ${JSON.stringify(fitGrid)}`)
}
if(!(fitGrid.m0>0)||!(fitGrid.massUnit>0)){
    throw new Error(`the rank-two mass conversion is wrong: ${JSON.stringify(fitGrid)}`)
}
console.log("rank-two groups expose their integer (i,j) grid and sums per cell")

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

/* --- SYNCHRO HOVER / ÉPINGLE ENTRE NŒUDS ---------------------------------
   Le noeud publie les groupes survolés/épinglés sur le Channel (hoverSync /
   pinSync) et reçoit ceux des autres noeuds, retrouvés par formulaKey. On
   exécute les corps extraits du fichier sur un contexte mimant le noeud. */
const syncContext={
    /* les groupes du recompute validé plus haut (niveau CH2 puis O) */
    projectionLevels:recomputeContext.projectionLevels,
    _remoteHover:null,
    _publishedHover:null,
    _publishedPins:[],
    parameters:{pinnedGroups:{}},
    publishHover(info){ this._publishedHover=info },
    publishPin(info){ this._publishedPins.push(info) },
    refreshPlotHighlight(){ this._plotted=(this._plotted??0)+1 },
    stampPinInputs(){},
    rankLevel(rank){
        return this.projectionLevels.find(level=>level.rank===rank)??null
    },
    pinnedKeys(rank){
        return Array.isArray(this.parameters.pinnedGroups[rank])
            ?this.parameters.pinnedGroups[rank]
            :[]
    }
}
syncContext.applyHoverSync=new Function(
    `return function(info){${extractMethod("applyHoverSync")}}`
).call(syncContext)
syncContext.applyPinSync=new Function(
    `return function(info){${extractMethod("applyPinSync")}}`
).call(syncContext)
syncContext.groupsForSyncMsg=new Function(
    `return function(info){${extractMethod("groupsForSyncMsg")}}`
)()
syncContext.syncPayloadForGroup=new Function("String",
    `return function(level,group,rank){${extractMethod("syncPayloadForGroup")}}`
)(String)
syncContext._toggleGroupPinned=new Function(
    `return function(rank,key,checked,{sync=true}={}){${extractMethod("_toggleGroupPinned")}}`
)()
syncContext.rankOneLevel=new Function(
    `return function(){${extractMethod("rankOneLevel")}}`
)().bind(syncContext)
for(const [name,params] of [
    ["syncMessagesForPoints","points,meta={}"],
    ["syncMessagesForGroup","level,group,rank"],
    ["publishGroupHover","level,group,rank"],
    ["publishGroupPin","level,group,rank,added"],
    ["publishFolderHover","rankFolder"],
    ["publishFitGroupHover","groupKey"],
    ["setAllPinned","rank,level,checked"]
]){
    syncContext[name]=new Function(
        `return function(${params}){${extractMethod(name)}}`
    )().bind(syncContext)
}

if(typeof syncContext.groupsForSyncMsg!=="function"
    ||typeof syncContext.applyHoverSync!=="function"
    ||typeof syncContext.applyPinSync!=="function"){
    throw new Error("the sync handlers must be extractable from the node source")
}
const syncLevel=syncContext.projectionLevels[0]
const syncGroup=syncLevel.groups[0]
const syncKey=syncGroup.formulas[0]?.key
if(!syncKey){
    throw new Error("the sync test needs a formula key on the first group")
}
/* ÉMISSION : le payload porte les formulaKeys du groupe + rang + groupKey. */
const payload=syncContext.syncPayloadForGroup(syncLevel,syncGroup,1)
if(payload.rank!==1||payload.groupKey!==syncGroup.key
    ||!Array.isArray(payload.formulaKeys)||payload.formulaKeys[0]!==syncKey){
    throw new Error(`the published group payload is malformed: ${JSON.stringify(payload)}`)
}
console.log("the sync payload carries the group identity (keys, rank, groupKey)")
/* RÉCEPTION : un hover distante (par formulaKey) remonte jusqu'au groupe et
   déclenche le rafraîchissement ; null l'efface. */
syncContext.applyHoverSync({formulaKey:syncKey})
if(syncContext._remoteHover?.group!==syncGroup
    ||syncContext._remoteHover?.rank!==1
    ||syncContext._plotted<1){
    throw new Error("a formula-key hover received from another node must highlight its group")
}
syncContext.applyHoverSync(null)
if(syncContext._remoteHover!==null){
    throw new Error("an empty sync hover must clear the remote target")
}
console.log("a received hover resolves by formula key and clears on null")
/* ÉPINGLE REÇUE : pinSync(added) épingles le groupe porteur SANS ré-émettre
   (pas d'aller-retour en boucle sur le Channel). */
const pinsBefore=(syncContext._publishedPins||[]).length
syncContext.applyPinSync({formulaKeys:[syncKey],added:true})
const rankPins=syncContext.pinnedKeys(1)
if(!rankPins.includes(syncGroup.key)){
    throw new Error(`a received pin must lock the carrying group, got ${JSON.stringify(rankPins)}`)
}
if(syncContext._publishedPins.length>pinsBefore){
    throw new Error("a received pin must not be re-published (echo loop)")
}
console.log("a received pin locks its group without echoing back")

/* ÉMISSION PAR SOURCE : un groupe qui couvre plusieurs sources doit produire
   un message distinct par source, chacun portant ses clés de formules et ses
   indices de pics sources — la grammaire que matchingTracePoints sait résoudre. */
const sourceMessages=syncContext.syncMessagesForPoints([
    {key:"A",targets:[
        {index:2,sourceWaveId:"wave-1",sourceWaveTitle:"Sample A"},
        {index:3,sourceWaveTitle:"Sample B"}
    ]},
    {key:"B",targets:[{index:4,sourceWaveId:"wave-1",sourceWaveTitle:"Sample A"}]}
],{rank:2,groupKey:"group-1"})
if(sourceMessages.length!==2){
    throw new Error(`expected one sync message per source, got ${JSON.stringify(sourceMessages)}`)
}
const waveOneMessage=sourceMessages.find(message=>message.sourceWaveId==="wave-1")
const waveTitleMessage=sourceMessages.find(message=>message.sourceWaveTitle==="Sample B")
if(!waveOneMessage||waveOneMessage.sourceWaveTitle!=="Sample A"
    ||waveOneMessage.formulaKeys.join(",")!=="A,B"
    ||waveOneMessage.formulaKey!=="A"
    ||waveOneMessage.sourcePointIndex!==2
    ||waveOneMessage.sourcePointIndices.join(",")!=="2,4"
    ||waveOneMessage.rank!==2||waveOneMessage.groupKey!=="group-1"){
    throw new Error(`source-scoped message is malformed: ${JSON.stringify(waveOneMessage)}`)
}
if(!waveTitleMessage||waveTitleMessage.formulaKeys.join(",")!=="A"
    ||waveTitleMessage.sourcePointIndex!==3||waveTitleMessage.sourceWaveId!==undefined){
    throw new Error(`title-scoped message is malformed: ${JSON.stringify(waveTitleMessage)}`)
}
console.log("a multi-source group publishes one point-level message per source")

/* RÉCEPTION PAR IDENTITÉ SOURCE : le pic source retrouve le groupe porteur même
   sans formule dans le message (spectres bruts), et un id de vague inconnu ne
   doit pas rabattre sur un simple indice homonyme. */
const sourceMatchedFormula=syncGroup.formulas[0]
sourceMatchedFormula.targets=[{index:7,sourceWaveId:"wave-1",sourceWaveTitle:"Sample A"}]
const sourceMatches=syncContext.groupsForSyncMsg({
    sourceWaveId:"wave-1",sourceWaveTitle:"Sample A",sourcePointIndex:7
})
if(!sourceMatches.some(match=>match.group===syncGroup&&match.rank===1)){
    throw new Error(`a source peak identity must resolve back to its stoichiometry group: ${JSON.stringify(sourceMatches.map(match=>match.group.key))}`)
}
if(syncContext.groupsForSyncMsg({
    sourceWaveId:"wave-other",sourceWaveTitle:"Sample A",sourcePointIndex:7
}).length!==0){
    throw new Error("a different source wave id must not match a point index only")
}
console.log("a received source peak resolves its group and rejects wrong wave ids")

/* ÉPINGLE ÉMISE : la coche d'un groupe publie l'identité source du groupe, et
   tout décocher republie le détachement (setAllPinned(false) ne laisse pas les
   autres noeuds épinglés). */
const pinsBeforeGroupEmit=syncContext._publishedPins.length
syncContext.publishGroupPin(syncLevel,syncGroup,1,true)
const publishedGroupPins=syncContext._publishedPins.slice(pinsBeforeGroupEmit)
const groupPinMessage=publishedGroupPins.find(message=>message.sourceWaveId==="wave-1")
if(publishedGroupPins.length<1
    ||!groupPinMessage||groupPinMessage.added!==true
    ||groupPinMessage.sourcePointIndex!==7
    ||!groupPinMessage.formulaKeys.includes(syncKey)){
    throw new Error(`group pin emission is malformed: ${JSON.stringify(publishedGroupPins)}`)
}
syncContext.parameters.pinnedGroups={}
syncContext.setAllPinned(1,syncLevel,true)
if(syncContext.pinnedKeys(1).length!==syncLevel.groups.length){
    throw new Error("setAllPinned(true) must pin every group of the rank")
}
const pinsBeforeUnpin=syncContext._publishedPins.length
syncContext.setAllPinned(1,syncLevel,false)
if(syncContext.pinnedKeys(1).length!==0){
    throw new Error("setAllPinned(false) must clear the rank pins")
}
const unpinnedMessages=syncContext._publishedPins.slice(pinsBeforeUnpin)
if(!unpinnedMessages.length
    ||unpinnedMessages.some(message=>message.added!==false)
    ||new Set(unpinnedMessages.map(message=>message.groupKey)).size!==syncLevel.groups.length
    ||unpinnedMessages.some(message=>!Array.isArray(message.formulaKeys)||!message.formulaKeys.length)){
    throw new Error(`setAllPinned(false) must publish every unpin: ${JSON.stringify(unpinnedMessages)}`)
}
console.log("pins publish source-aware messages and clearing publishes detachments")

/* ISOLATION DES RANGS 2+ : la cible est le groupe survolé du rang, sinon
   l'UNIQUE groupe épinglé ; sans cible unique, pas d'isolation. */
const level2={rank:2,groups:[
    {key:"gA",formulas:[{intensity:90,stoichiometry:[0,1,1]}]},
    {key:"gB",formulas:[{intensity:10,stoichiometry:[0,1,2]}]}
]}
const isolatedBody=methodBody(source,"rankIsolatedGroup")
const rankIsolatedGroup=new Function(`return function(rank){${isolatedBody}}`)()
const isoCtx={
    rankLevel:()=>level2,
    hoverGroupForRank:()=>null,
    singlePinnedGroup:()=>level2.groups[0]
}
if(rankIsolatedGroup.call(isoCtx,1)!==null){
    throw new Error("rank 1 is never isolated: it is the cascade, not a stack")
}
if(rankIsolatedGroup.call(isoCtx,2)!==level2.groups[0]){
    throw new Error("a unique pin must isolate its group")
}
isoCtx.hoverGroupForRank=()=>level2.groups[1]
if(rankIsolatedGroup.call(isoCtx,2)!==level2.groups[1]){
    throw new Error("the hovered group of the rank wins over the pinned one")
}
isoCtx.hoverGroupForRank=()=>({key:"other"})
if(rankIsolatedGroup.call(isoCtx,2)!==level2.groups[0]){
    throw new Error("a hover from another level must not isolate here")
}
isoCtx.hoverGroupForRank=()=>null
isoCtx.singlePinnedGroup=()=>null
if(rankIsolatedGroup.call(isoCtx,2)!==null){
    throw new Error("no unique focus target must leave the normal stack")
}
console.log("a hovered or uniquely pinned group is the isolation target, only for rank 2+")

/* L'unicité de l'épingle : une seule épingle → une cible, sinon aucune. */
const singlePinnedBody=methodBody(source,"singlePinnedGroup")
const singlePinned=new Function(`return function(rank){${singlePinnedBody}}`)()
const pinnedCtx={
    rankLevel:()=>level2,
    pinnedKeys:()=>["gB"]
}
const pinned=singlePinned.call(pinnedCtx,2)
if(!pinned||pinned.key!=="gB"){
    throw new Error(`a unique pin must resolve to its group, got ${JSON.stringify(pinned)}`)
}
pinnedCtx.pinnedKeys=()=>["gA","gB"]
if(singlePinned.call(pinnedCtx,2)!==null){
    throw new Error("two pins are not a single target: isolation must decline")
}
console.log("a single pinned group is the isolation fallback, and only a single one")

/* La synchro ne reconstruit le cube que lorsque la cible change vraiment. */
const syncIsoBody=methodBody(source,"syncRankCubeIsolation")
const syncIso=new Function(`return function(){${syncIsoBody}}`)()
const isoEntries=[
    {rank:1,plot:{},isolatedKey:null},
    {rank:2,plot:{},isolatedKey:null},
    {rank:2,plot:{},isolatedKey:"gA"}
]
const refreshed=[]
const isoSyncCtx={
    rankCubes:isoEntries,
    rankIsolationKey:rank=>rank===2?"gA":null,
    refreshRankCube(entry){
        refreshed.push(entry)
        entry.isolatedKey=isoSyncCtx.rankIsolationKey(entry.rank)
    }
}
syncIso.call(isoSyncCtx)
if(refreshed.length!==1||refreshed[0]!==isoEntries[1]){
    throw new Error(`only the stale rank-2 cube must rebuild, got ${refreshed.length} rebuild(s)`)
}
syncIso.call(isoSyncCtx)
if(refreshed.length!==1){
    throw new Error("an unchanged isolation target must not rebuild the cube again")
}
isoSyncCtx.rankIsolationKey=()=>null
syncIso.call(isoSyncCtx)
if(refreshed.length!==3||isoEntries[1].isolatedKey!==null||isoEntries[2].isolatedKey!==null){
    throw new Error("releasing isolation must rebuild the cubes that were isolated")
}
console.log("the rank cube rebuilds only when the isolation target changes")

/* Le mapping de highlight suit l'isolation : y plein plutôt que bande empilée. */
const highlightBody=methodBody(source,"rankCubeHighlight")
let seenHeightOptions=null
const isolatedHighlight=new Function(
    "groupIndex","groupRepeatIndices","groupRepeatIndices2D",
    "rankStackGlobalMax","groupNormalizationScale","rankStackHeightValue",
    `return function(level,group,rank,color){${highlightBody}}`
)(
    ()=>1,
    ()=>[1],
    ()=>({i:1,j:1}),
    ()=>100,
    ()=>90,
    (value,options)=>{ seenHeightOptions=options; return options.isolated?0.5:0.1 }
)
const highlightCtx={
    rankSortOrder:()=>[0],
    rankCubeView:()=>({normalize:false}),
    rankIsolationKey:rank=>rank===2?"gA":null
}
isolatedHighlight.call(highlightCtx,level2,level2.groups[0],2,"#fff")
if(!seenHeightOptions?.isolated){
    throw new Error("a highlighted group must use the isolated mapping while it is isolated")
}
isolatedHighlight.call(highlightCtx,level2,level2.groups[1],2,"#fff")
if(seenHeightOptions?.isolated){
    throw new Error("a group outside the isolation must not use the isolated mapping")
}
console.log("the highlight mapping follows the isolated group")

/* Le pick ne propose que le groupe isolé, à la même hauteur pleine. */
const pickBody=methodBody(source,"buildCubePickCandidates")
const pickCandidates=new Function(
    "groupRepeatIndices","groupRepeatIndices2D","rankStackGlobalMax",
    "groupNormalizationScale","rankStackHeightValue",
    `return function(rank){${pickBody}}`
)(
    ()=>[1],
    ()=>({i:1,j:1}),
    ()=>100,
    ()=>90,
    (value,options)=>options.isolated?0.5:0.1
)
const pickCtx={
    rankLevel:()=>level2,
    rankSortOrder:()=>[0,1],
    rankCubeView:()=>({normalize:false}),
    rankIsolationKey:rank=>rank===2?"gA":null
}
const announced=pickCandidates.call(pickCtx,2)
if(announced.length!==level2.groups[0].formulas.length
    ||announced.some(candidate=>candidate.group.key!=="gA")
    ||announced[0].y!==0.5){
    throw new Error(`the pick must follow the isolated surface only, got ${JSON.stringify(announced)}`)
}
console.log("cube picking follows the isolated surface and its full-amplitude mapping")

/* Les cercles de surlignage des cubes de rang sont au moins 3x plus petits
   que ceux du nuage (rayon 8 px). */
const radiusMatch=/const RANK_HIGHLIGHT_RADIUS=([0-9.]+)/.exec(source)
if(!radiusMatch){
    throw new Error("RANK_HIGHLIGHT_RADIUS must be declared in the node")
}
const rankHighlightRadius=Number(radiusMatch[1])
if(!(rankHighlightRadius>0&&rankHighlightRadius<=8/3)){
    throw new Error(`the rank highlight radius must be <= 8/3 px (3x smaller), got ${rankHighlightRadius}`)
}
if(!methodBody(source,"ensureRankCube").includes("entry.plot.highlightRadius=RANK_HIGHLIGHT_RADIUS")){
    throw new Error("every rank cube plot must receive the smaller highlight radius")
}
console.log("rank cube highlights are at least 3x smaller than the cloud's")
