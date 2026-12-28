import {NodeWithAccordion} from "../core/index.js"
import {Accordion} from "../ui/Accordion.js"
import {Dialog} from "../ui/Dialog.js"
import {Plot3DWebGL} from "../ui/Plot3DWebGL.js"
import {Plot2D} from "../ui/Plot2D.js"
import {Wave,XYTrace,Scatter3DTrace,Segment3DTrace} from "../formats.js"
import {Formula,Stoichiometry,FormulaCollection} from "../chemistry.js"
import {CE,stylize} from "../util.js"
import {traceColor,prettyNotation} from "./formulaCollectionHelpers.js"
import {VirtualTable} from "../ui/VirtualTable.js"
import {rankGroupOrder,groupIndex,groupRepeatIndices,groupRepeatIndices2D,rankDisplayOrder} from "../stoich/cascade.js"
import {buildCascadeTraces,buildRankStackTraces,cascadeBoxExtent,cascadeGroupColor,groupNormalizationScale,rankStackGlobalMax,rankStackHeightValue} from "../stoich/cascadeTraces.js"
import {generalGroupFormula} from "../stoich/groupFormula.js"
import {rankTableRows,QUALITY_METRICS} from "../stoich/rankTable.js"
import {rankColumns,RANK_TABLE_CLASSES,rankRowClass} from "../stoich/rankColumns.js"
import {SOCKET} from "../socketTypes.js"
import {columnLatticeBasis,quotientRepresentative} from "../math/integerLattice.js"
import {fitDistribution} from "../distributionFit.js"
import {fitDistribution2D,sampleSurface2D} from "../distributionFit2D.js"

const AXIS_KEYS=["x","y","z"]
const AXIS_VIEW_ANGLES={
    X:{theta:Math.PI/2,phi:Math.PI/2},
    Y:{theta:0,phi:0.02},
    Z:{theta:0,phi:Math.PI/2}
}

/* Facteur d'opacité des AUTRES groupes d'un cube de rang quand la table en
   focus un (hover de rangée) ou que des épingles le verrouillent : on
   multiplie l'opacité nominale de chaque trace non ciblée par ce facteur —
   appliqué À CHAUD sur les matériaux montés (Plot3DWebGL.setTraceOpacities),
   donc aucun rebuild, et le relief reste discernable sous le dim. */
const RANK_DIM_OPACITY=0.25
/* Les marqueurs de surlignage des cubes de rang sont plus petits que ceux du
   nuage stœchiométrique (rayon 8 px) : dans un cube de tiges/surfaces denses,
   des cercles de 8 px masquent le relief qu'ils désignent. 2.5 px = 3.2×
   plus petit, lisible sans recouvrir les voisins. */
const RANK_HIGHLIGHT_RADIUS=2.5

/* One hue per quotient class, walked by the golden angle so neighbouring class
   numbers are never neighbouring colours. The classes are not ordered in any
   meaningful way — they are residue ids — so a ramp would imply a progression
   that does not exist. */
const GROUP_HUE_STEP=0.6180339887498949
const hslToHex=(hue,saturation,lightness)=>{
    const channel=(p,q,t)=>{
        if(t<0) t+=1
        if(t>1) t-=1
        if(t<1/6) return p+(q-p)*6*t
        if(t<1/2) return q
        if(t<2/3) return p+(q-p)*(2/3-t)*6
        return p
    }
    const q=lightness<0.5?lightness*(1+saturation):lightness+saturation-lightness*saturation
    const p=2*lightness-q
    return "#"+[channel(p,q,hue+1/3),channel(p,q,hue),channel(p,q,hue-1/3)]
        .map(value=>Math.round(Math.max(0,Math.min(1,value))*255).toString(16).padStart(2,"0"))
        .join("")
}
const groupColor=index=>hslToHex((index*GROUP_HUE_STEP)%1,0.62,0.56)

export class StoichiometricAnalysisNode extends NodeWithAccordion{
    static menuTitle="Stoichiometric Analysis"
    static socketTypes={
        inputs:[SOCKET.FORMULA_COLLECTION,SOCKET.FORMULA_COLLECTION],
        outputs:[]
    }
    constructor(title,origin,destinationFlow,position={x:180,y:10}){
        super(title,[[],[]],[],origin,destinationFlow,position)
        this.parameters.elements=["C","H","O","N"]
        this.parameters.projection={
            x:0,y:1,z:2,showCloud:true,showProjections:true,pointSize:3,
            orthographic:false,axis:null,
            colorBy:"collection",showPatternVectors:false,
            collectionColors:{}
        }
        this.parameters.pca={x:0,y:1,z:2}
        this.parameters.fit={byRank:{}}
        /* Per-rank cube camera choices (lens + aligned axis), so the chips on
           each rank cube survive session saves and panel rebuilds. */
        this.parameters.rankViews={}
        /* Groupes ÉPINGLÉS dans les cubes de rang (coche de ligne + tout /
           décocher tout dans la barre de titre du rang) : rang -> liste de
           group.key. Un groupe épinglé reste surligné en permanence dans les
           cubes — c'est le but du verrou — et l'état traverse les sessions. */
        this.parameters.pinnedGroups={}
        this.fitResults=[]
        this.fitRevision=0
        this.fitInProgress=false
        this.selectedFitGroupKey=null
        this.hoveredFitGroupKey=null
        this.hoveredSeriesGroup=null
        this.hoveredSeriesLevel=null
        this.hoveredRankFolder=null
        /* Picking à la souris dans le nuage 3D et les cubes : les candidats en
           coordonnées de DONNÉES (reconstruits à chaque refresh), et les
           disposables des listeners pointermove attachés aux plots. */
        this.cloudPickCandidates=[]
        this._plotHoverDisposables=[]
        this.fitPlot=null
        this.parameterPlot=null

        this.parameters.patterns=["CH2"]
        this.patternErrors=[]
        this.projectionLevels=[]
        this.stoichiometricDimensions=[]
        this.inputCollections=[]
        this.collectionPoints=[]
        this.pointTotal=0
        this.diagnostics=[]
        this.loadedTable=null
        this.formulaCache=new Map()
        this.patternCache=new Map()
        this.compositionCache=new Map()
        this.latticeCache=new Map()
        this.viewPanels={}
        this.plot=null
        this.axisButtons={}
        this._viewApplied=false
        const anchors=this.DOMelt.querySelectorAll(".input.anchor")
        if(anchors[0]){
            anchors[0].innerHTML="<title>Formula collections (multiplexed)</title>"
        }
        if(anchors[1]){
            anchors[1].innerHTML="<title>Formula collection (optional, one)</title>"
        }
        /* SYNCHRO HOVER / ÉPINGLE entre noeuds, routée par le Channel global
           (events.broadcast → globalThis, events.listen → handleXxx). On publie
           les groupes que l'utilisateur survole ou épingle dans les tables /
           cubes, et on reçoit ceux que les autres noeuds survolent (liste de
           formules, spectre, …) — l'identité commune est la formulaKey. */
        this.events.broadcast.hoverSync=this.createHoverSyncEvent.bind(this)
        this.events.broadcast.pinSync=this.createPinSyncEvent.bind(this)
        this.events.listen.hoverSync=this.handleHoverSync.bind(this)
        this.events.listen.pinSync=this.handlePinSync.bind(this)
        /* Le groupe (rang + niveau + groupe) actuellement survolé AILLEURS : il
           se combine aux épingles locales dans refreshPlotHighlight, et un hover
           local le remplace sans conflit. */
        this._remoteHover=null
        /* Le groupe survolé DANS LE NUAGE (source de hover locale pour le nuage,
           distincte de la série des tables) : alimente refreshPlotHighlight au
           même titre que la série, et publie un hoverSync quand colorBy
           identifie un groupe. */
        this._cloudHover=null
        this._cloudHoverKey=null
        /* Le groupe survolé DANS UN CUBE DE RANG (distinct du nuage et de la
           série) : alimente refreshPlotHighlight, la table du rang et publie
           un hoverSync quand colorBy identifie un groupe. */
        this._cubeHover=null
        /* Disposables des listeners pointermove attachés aux cubes de rang. */
        this._cubeHoverDisposables=[]
    }

    async table(){
        if(this.origin?.table){
            this.loadedTable=this.origin.table
            return this.loadedTable
        }
        const loaded=await this.origin?.tableReady
        this.loadedTable=loaded??this.loadedTable??null
        return this.loadedTable
    }

    elements(){
        return Array.isArray(this.parameters.elements)?this.parameters.elements:[]
    }

    availableElements(){
        return (this.loadedTable?.elements??[])
            .map(element=>element.symbol)
            .filter(Boolean)
    }

    setStatus(status){
        this.status=status
        dispatchEvent(this.events.broadcast.nodeStatusChanged.call(this,status))
    }

    /* --- synchro hover / épingle entre noeuds -------------------------- */

    createHoverSyncEvent(info){
        return new CustomEvent("hoverSync",{detail:{msg:info,emitter:this}})
    }

    createPinSyncEvent(info){
        return new CustomEvent("pinSync",{detail:{msg:info,emitter:this}})
    }

    /* Le Channel route chaque événement vers TOUS les noeuds abonnés, y
       compris l'émetteur lui-même — le garde `emitter===this` empêche de se
       ré-appliquer sa propre annonce. */
    handleHoverSync(e){
        if(e.detail.emitter===this) return
        this.applyHoverSync(e.detail.msg)
    }

    handlePinSync(e){
        if(e.detail.emitter===this) return
        this.applyPinSync(e.detail.msg)
    }

    /* L'identité publiée d'un groupe : ses formulaKeys (ce que
       matchingTracePoints sait retrouver dans les noeuds spectraux), plus le
       rang et la clé de groupe pour les retours entre noeuds stoechio. */
    syncPayloadForGroup(level,group,rank){
        return {
            rank,
            groupKey:group?.key??null,
            formulaKeys:(group?.formulas??[])
                .map(formula=>formula?.key)
                .filter(Boolean),
            formulaNotation:String(group?.formulas?.[0]?.formula??group?.formulas?.[0]?.notation??"")||undefined
        }
    }

    /* Le payload du hover d'un groupe fitté (param-map, cartes de modèle) : on
       retrouve le groupe dans le niveau de SON rang. */
    fitGroupPayload(groupKey,rank=1){
        const level=this.rankLevel(rank)
        const group=level?.groups?.find(candidate=>candidate.key===groupKey)
        return group?this.syncPayloadForGroup(level,group,rank):null
    }

    /* Les messages de synchro d'un ensemble de points de formules. La grammaire
       est celle que le reste de l'app sait résoudre (plotPointSync):
       `formulaKey`/`formulaKeys` pour les collections, et l'identité du pic
       source (`sourceWaveId`, `sourceWaveTitle`, `sourcePointIndex`/
       `sourcePointIndices`) pour les graphes spectraux. Un groupe peut couvrir
       plusieurs sources : on émet un message par source, jamais un message qui
       mélange deux identités de vague. */
    syncMessagesForPoints(points,meta={}){
        const buckets=new Map()
        const bucketFor=(sourceWaveId,sourceWaveTitle)=>{
            const key=sourceWaveId?`id:${sourceWaveId}`
                :sourceWaveTitle?`title:${sourceWaveTitle}`:""
            let bucket=buckets.get(key)
            if(!bucket){
                bucket={
                    sourceWaveId:sourceWaveId||undefined,
                    sourceWaveTitle:sourceWaveTitle||undefined,
                    formulaKeys:new Set(),
                    pointIndices:new Set(),
                    notation:undefined
                }
                buckets.set(key,bucket)
            }
            return bucket
        }
        for(const point of points??[]){
            const formulaKey=typeof point?.key==="string"
                ?point.key
                :typeof point?.formula?.key==="string"?point.formula.key:null
            const notation=typeof point?.notation==="string"&&point.notation.length
                ?point.notation
                :point?.formula?String(point.formula):undefined
            const targets=Array.isArray(point?.targets)?point.targets:[]
            let placed=false
            for(const target of targets){
                const sourceWaveId=typeof target?.sourceWaveId==="string"&&target.sourceWaveId.length
                    ?target.sourceWaveId:null
                const sourceWaveTitle=typeof target?.sourceWaveTitle==="string"&&target.sourceWaveTitle.length
                    ?target.sourceWaveTitle
                    :(typeof target?.sourceName==="string"&&target.sourceName.length?target.sourceName:null)
                const pointIndex=Number.isInteger(target?.index)?target.index:null
                if(!sourceWaveId&&!sourceWaveTitle&&pointIndex===null) continue
                placed=true
                const bucket=bucketFor(sourceWaveId,sourceWaveTitle)
                if(typeof formulaKey==="string"&&formulaKey.length) bucket.formulaKeys.add(formulaKey)
                if(pointIndex!==null) bucket.pointIndices.add(pointIndex)
                if(bucket.notation===undefined&&notation) bucket.notation=notation
            }
            if(!placed){
                const bucket=bucketFor(null,null)
                if(typeof formulaKey==="string"&&formulaKey.length) bucket.formulaKeys.add(formulaKey)
                if(bucket.notation===undefined&&notation) bucket.notation=notation
            }
        }
        const messages=[]
        for(const bucket of buckets.values()){
            const formulaKeys=[...bucket.formulaKeys]
            const pointIndices=[...bucket.pointIndices]
            if(!formulaKeys.length&&!pointIndices.length) continue
            const notation=bucket.notation??meta.notation
            messages.push({
                ...(meta.rank!=null?{rank:meta.rank}:{}),
                ...(meta.groupKey!=null?{groupKey:meta.groupKey}:{}),
                formulaKeys,
                ...(formulaKeys.length?{formulaKey:formulaKeys[0]}:{}),
                ...(notation?{formulaNotation:notation}:{}),
                ...(bucket.sourceWaveId?{sourceWaveId:bucket.sourceWaveId}:{}),
                ...(bucket.sourceWaveTitle?{sourceWaveTitle:bucket.sourceWaveTitle}:{}),
                ...(pointIndices.length?{sourcePointIndex:pointIndices[0]}:{}),
                ...(pointIndices.length>1?{sourcePointIndices:pointIndices}:{})
            })
        }
        if(!messages.length&&meta.fallback){
            messages.push(meta.fallback)
        }
        return messages
    }

    syncMessagesForGroup(level,group,rank){
        const fallback=this.syncPayloadForGroup(level,group,rank)
        return this.syncMessagesForPoints(group?.formulas??[],{
            rank,
            groupKey:group?.key??null,
            notation:fallback.formulaNotation,
            fallback
        })
    }

    publishHover(info){
        dispatchEvent(this.events.broadcast.hoverSync(info))
    }

    publishPin(info){
        dispatchEvent(this.events.broadcast.pinSync(info))
    }

    publishGroupHover(level,group,rank){
        if(!group) return
        for(const info of this.syncMessagesForGroup(level,group,rank)) this.publishHover(info)
    }

    publishGroupPin(level,group,rank,added){
        if(!group) return
        for(const info of this.syncMessagesForGroup(level,group,rank)){
            this.publishPin({...info,added:!!added})
        }
    }

    publishFitGroupHover(groupKey,rank=1){
        if(groupKey==null) return
        const level=this.rankLevel(rank)
        const group=level?.groups?.find(candidate=>candidate.key===groupKey)
        if(group) this.publishGroupHover(level,group,rank)
    }

    /* Le survol d'un dossier de rang couvre tous ses groupes (et les mêmes
       formules répétées d'un niveau à l'autre) : un seul message par source,
       regroupant leurs clés et leurs indices de pics. */
    publishFolderHover(rankFolder){
        if(!rankFolder) return
        const points=[]
        const seen=new Set()
        for(const level of rankFolder.levels??[]){
            for(const group of level.groups??[]){
                for(const point of group.formulas??[]){
                    if(seen.has(point)) continue
                    seen.add(point)
                    points.push(point)
                }
            }
        }
        for(const info of this.syncMessagesForPoints(points,{rank:rankFolder.rank})){
            this.publishHover(info)
        }
    }

    /* Réception d'un hover externe : la formulaKey du message est retrouvée
       dans un groupe d'un niveau ; ce groupe devient la cible « distante » du
       surlignage (nuage + cubes + dim), exactement comme un hover local. Un
       message null (le noeud a quitté son point) efface la cible distante. */
    applyHoverSync(info){
        if(!info){
            if(this._remoteHover){
                this._remoteHover=null
                this.refreshPlotHighlight()
            }
            return
        }
        const match=this.groupsForSyncMsg(info)[0]
        if(!match){
            /* un point non rattaché remplace le hover distant précédent */
            if(this._remoteHover){
                this._remoteHover=null
                this.refreshPlotHighlight()
            }
            return
        }
        this._remoteHover={level:match.level,rank:match.rank,group:match.group}
        this.refreshPlotHighlight()
    }

    /* Réception d'une épingle externe : le(s) groupe(s) porteurs des formules
       du message sont épinglés/détachés dans leur rang. On repasse par le
       mutant interne avec `sync:false` : l'état est appliqué et rafraîchi sans
       ré-émettre, sinon le message ferait l'aller-retour en boucle. */
    applyPinSync(info){
        for(const match of this.groupsForSyncMsg(info)){
            this._toggleGroupPinned(match.rank,match.group.key,!!info.added,{sync:false})
        }
    }

    /* Retrouve les groupes porteurs des formules d'un message de synchro. La
       formulaKey est l'identité que le reste de l'app trace (listes de
       formules, XY, peak picking) ; on retombe sur la notation si les clés ne
       correspondent pas, puis sur l'identité du pic source
       (`sourceWaveId`/`sourceWaveTitle` + indice) pour les spectres sans
       formule. Un message peut nommer plusieurs formules (un groupe entier) —
       chaque groupe porteur est renvoyé, une seule fois. */
    groupsForSyncMsg(info){
        const keys=new Set()
        if(typeof info?.formulaKey==="string") keys.add(info.formulaKey)
        if(typeof info?.key==="string") keys.add(info.key)
        for(const key of Array.isArray(info?.formulaKeys)?info.formulaKeys:[]){
            if(typeof key==="string") keys.add(key)
        }
        const notations=new Set()
        for(const name of ["formulaNotation","notation","formula","formulaText"]){
            if(typeof info?.[name]==="string") notations.add(info[name])
        }
        const pointIndices=new Set()
        if(Number.isInteger(info?.sourcePointIndex)) pointIndices.add(info.sourcePointIndex)
        if(Number.isInteger(info?.pointIndex)) pointIndices.add(info.pointIndex)
        for(const index of Array.isArray(info?.sourcePointIndices)?info.sourcePointIndices:[]){
            if(Number.isInteger(index)) pointIndices.add(index)
        }
        const sourceWaveId=typeof info?.sourceWaveId==="string"&&info.sourceWaveId.length
            ?info.sourceWaveId:null
        let sourceWaveTitle=null
        for(const name of ["sourceWaveTitle","sourceName","sourceWave"]){
            if(sourceWaveTitle===null&&typeof info?.[name]==="string"&&info[name].length){
                sourceWaveTitle=info[name]
            }
        }
        const targetMatches=target=>{
            if(!pointIndices.size) return false
            if(!Number.isInteger(target?.index)||!pointIndices.has(target.index)) return false
            const targetWaveId=typeof target?.sourceWaveId==="string"&&target.sourceWaveId.length
                ?target.sourceWaveId:null
            if(sourceWaveId){
                return targetWaveId===sourceWaveId
            }
            const targetWaveTitle=typeof target?.sourceWaveTitle==="string"&&target.sourceWaveTitle.length
                ?target.sourceWaveTitle
                :(typeof target?.sourceName==="string"&&target.sourceName.length
                    ?target.sourceName:null)
            if(sourceWaveTitle) return targetWaveTitle===sourceWaveTitle
            return true
        }
        const matches=[]
        for(const level of this.projectionLevels??[]){
            if(!(level?.rank>=1)) continue
            for(const group of level.groups??[]){
                if(matches.some(match=>match.group===group)) continue
                const hit=(group.formulas??[]).some(formula=>{
                    const formulaKey=formula?.key
                    if(formulaKey!=null&&keys.has(formulaKey)) return true
                    const notation=String(formula?.notation??formula?.notated??formula?.formula??"")
                    if(notation&&notations.has(notation)) return true
                    return pointIndices.size
                        &&(formula?.targets??[]).some(target=>targetMatches(target))
                })
                if(hit) matches.push({level,rank:level.rank,group})
            }
        }
        return matches
    }

    /* La source de hover LOCALE qui gagne pour le surlignage : la série (tables)
       prime, le nuage suit, et en l'absence des deux le groupe reçu d'un autre
       noeud (synchro) prend le relais. Les épingles se combinent séparément. */
    currentHover(){
        if(this.hoveredSeriesGroup) return {group:this.hoveredSeriesGroup,level:this.hoveredSeriesLevel}
        if(this._cloudHover?.group) return this._cloudHover
        if(this._cubeHover?.group) return this._cubeHover
        if(this._remoteHover?.group) return this._remoteHover
        return null
    }

    /* Le groupe survolé d'UN rang donné : la source gagnante n'est celle du rang
       que si son niveau l'annonce — sinon le dim/surlignage d'un cube d'un autre
       rang reste sur les seules épingles. */
    hoverGroupForRank(rank){
        const hover=this.currentHover()
        if(!hover?.group) return null
        const hoverRank=hover.level?.rank??hover.rank
        return hoverRank===rank?hover.group:null
    }

    /* Reconstruit les candidats de hover du nuage (coordonnées de données) à
       chaque refreshPlot : un point par point du nuage, rattaché au groupe de la
       source de couleur quand colorBy désigne un niveau. Un candidat périmé
       (le groupe n'existe plus après recompute) ne doit pas survivre. */
    buildCloudPickCandidates(){
        const axes=AXIS_KEYS.map(key=>this.axisValue(key))
        this.cloudPickCandidates=[]
        if(!axes.some(index=>index>=0)) return
        const colorLevel=this.colorLevel()
        const indexByPoint=colorLevel?new Map():null
        if(colorLevel){
            colorLevel.groups.forEach((group,index)=>{
                for(const point of group.formulas) indexByPoint.set(point,index)
            })
        }
        for(const collection of this.collectionPoints){
            for(const point of collection.points){
                const x=axes[0]>=0?Number(point.values[axes[0]])||0:0
                const y=axes[1]>=0?Number(point.values[axes[1]])||0:0
                const z=axes[2]>=0?Number(point.values[axes[2]])||0:0
                const groupIndex=colorLevel?indexByPoint.get(point):-1
                const group=colorLevel&&groupIndex>=0?colorLevel.groups[groupIndex]:null
                this.cloudPickCandidates.push({x,y,z,point,group,level:colorLevel,rank:colorLevel?.rank??null})
            }
        }
        if(this._cloudHover?.group
            &&!this.cloudPickCandidates.some(candidate=>candidate.group===this._cloudHover.group)){
            this._cloudHover=null
            this._cloudHoverKey=null
        }
    }

    /* Reconstruit les candidats de hover d'un cube de rang : un point par
       formule du groupe, à (x=repeat index, y=intensité, z=tranche d'affichage).
       Un candidat périmé (groupe retiré) ne doit pas survivre. */
    buildCubePickCandidates(rank){
        const level=this.rankLevel(rank)
        if(!level?.groups?.length) return []
        const order=this.rankSortOrder(rank)
        const normalized=this.rankCubeView(rank).normalize===true
        const globalMax=rank>1?rankStackGlobalMax(level):1
        const isolatedKey=rank>1?(this.rankIsolationKey(rank)):null
        const candidates=[]
        for(let p=0;p<level.groups.length;p++){
            const group=level.groups[order[p]]
            const z=p+1
            if(isolatedKey!=null&&group.key!==isolatedKey) continue
            const isolated=isolatedKey!=null
            const xs=groupRepeatIndices(level,group)
            const coords2D=rank>1?groupRepeatIndices2D(level,group):null
            const groupMax=rank>1?groupNormalizationScale(group,null):1
            for(let i=0;i<(group.formulas??[]).length;i++){
                const formula=group.formulas[i]
                const rawIntensity=Number(formula?.intensity)||0
                const stackedHeight=rank>1
                    ?rankStackHeightValue(rawIntensity,{normalize:normalized,groupMax,globalMax,z,isolated})
                    :z
                candidates.push({
                    x:rank>1?(coords2D?.[i]?.i??xs?.[i]??i+1):(xs?.[i]??i),
                    y:rank>1?stackedHeight:rawIntensity,
                    z:rank>1?(coords2D?.[i]?.j??1):z,
                    group,
                    level,
                    rank
                })
            }
        }
        if(this._cubeHover?.group
            &&!candidates.some(candidate=>candidate.group===this._cubeHover.group)){
            this._cubeHover=null
        }
        return candidates
    }

    /* Fait du nuage une source de hover locale ET publie ce hover sur le
       Channel : pointermove projeté sur les candidats en NDC (le plot connaît
       sa caméra), rayon de PICK_RADIUS px, préférence aux points devant la
       caméra. Le groupe trouvé devient _cloudHover (surlignage + cubes) et le
       payload quitte le noeud. Lemme null (point sans groupe, par exemple un
       nuage coloré par collection) publie malgré tout la formulaKey : un autre
       noeud stoechio retrouve le groupe porteur, et un noeud spectral le point.
       Retourne un dispose qui retire les listeners (nettoyé par suicide). */
    attachPlotHoverSync(plot,candidatesGetter){
        if(!plot?.container) return ()=>{}
        const PICK_RADIUS=14
        const target=event=>{
            const rect=plot.container.getBoundingClientRect()
            if(!(rect.width>0&&rect.height>0)) return
            const px=event.clientX-rect.left
            const py=event.clientY-rect.top
            const world=plot.axisWorld()
            let best=null
            let bestDistance=Infinity
            for(const candidate of candidatesGetter()??[]){
                const projected=plot.project(
                    world.x(candidate.x),world.y(candidate.y),world.z(candidate.z)
                )
                if(!projected||projected.behind) continue
                const dx=projected.x-px
                const dy=projected.y-py
                const distance=dx*dx+dy*dy
                if(distance<bestDistance){
                    bestDistance=distance
                    best=candidate
                }
            }
            if(bestDistance>PICK_RADIUS*PICK_RADIUS) best=null
            const hoverKey=best
                ?`${best.group?.key??""}|${best.level?.index??""}|${best.point?.key??""}`
                :null
            const previousKey=this._cloudHoverKey
            if(hoverKey===previousKey) return
            this._cloudHoverKey=hoverKey
            if(best?.group){
                this._cloudHover={group:best.group,level:best.level,rank:best.rank}
                this.publishGroupHover(best.level,best.group,best.rank)
            }else if(best){
                this._cloudHover=null
                for(const info of this.syncMessagesForPoints([best.point],{})){
                    this.publishHover(info)
                }
            }else if(previousKey!==null||this._cloudHover){
                this._cloudHover=null
                this.publishHover(null)
            }
            this.refreshPlotHighlight()
        }
        // sortie du plot : le hover nuage ne doit pas s'éterniser
        const onLeave=()=>{
            if(this._cloudHoverKey===null&&!this._cloudHover) return
            this._cloudHover=null
            this._cloudHoverKey=null
            this.publishHover(null)
            this.refreshPlotHighlight()
        }
        plot.container.addEventListener("pointermove",target,{passive:true})
        plot.container.addEventListener("pointerleave",onLeave)
        return ()=>{
            plot.container?.removeEventListener("pointermove",target)
            plot.container?.removeEventListener("pointerleave",onLeave)
        }
    }

    /* Fait d'un cube de rang une source de hover locale : pointermove projeté
       sur les candidats du cube (tiges de rang 1 / tapis des rangs supérieurs),
       rayon de PICK_RADIUS px. Le groupe trouvé met en évidence la ligne
       correspondante dans la table du rang, publie le hover et rafraîchit le
       surlignage géométrique (nuage + cubes + dim). Retourne un dispose. */
    attachCubeHoverSync(plot,rank){
        if(!plot?.container) return ()=>{}
        const PICK_RADIUS=14
        const target=event=>{
            const rect=plot.container.getBoundingClientRect()
            if(!(rect.width>0&&rect.height>0)) return
            const px=event.clientX-rect.left
            const py=event.clientY-rect.top
            const world=plot.axisWorld()
            let best=null
            let bestDistance=Infinity
            for(const candidate of this.buildCubePickCandidates(rank)??[]){
                const projected=plot.project(
                    world.x(candidate.x),world.y(candidate.y),world.z(candidate.z)
                )
                if(!projected||projected.behind) continue
                const dx=projected.x-px
                const dy=projected.y-py
                const distance=dx*dx+dy*dy
                if(distance<bestDistance){
                    bestDistance=distance
                    best=candidate
                }
            }
            if(bestDistance>PICK_RADIUS*PICK_RADIUS) best=null
            const table=this.rankTables?.get(rank)
            if(best?.group){
                this._cubeHover={group:best.group,level:best.level,rank:best.rank}
                table?.setHoveredRow(best.group.key)
                this.publishGroupHover(best.level,best.group,best.rank)
            }else{
                /* En vue isolée le tapis occupe le cube : ne pas laisser le
                   moindre interstice de pick défaire l'isolation sous le
                   curseur (le groupe reviendrait puis se ré-isolerait en
                   boucle). On ne rend la main qu'à la sortie du conteneur. */
                const isolated=this.rankIsolatedGroup?.(rank)
                const keep=isolated&&this._cubeHover?.group?.key===isolated.key
                if(!keep){
                    this._cubeHover=null
                    table?.clearHoveredRow()
                    this.publishHover(null)
                }
            }
            this.refreshPlotHighlight()
        }
        const onLeave=()=>{
            if(!this._cubeHover) return
            this._cubeHover=null
            this.rankTables?.get(rank)?.clearHoveredRow()
            this.publishHover(null)
            this.refreshPlotHighlight()
        }
        plot.container.addEventListener("pointermove",target,{passive:true})
        plot.container.addEventListener("pointerleave",onLeave)
        return ()=>{
            plot.container?.removeEventListener("pointermove",target)
            plot.container?.removeEventListener("pointerleave",onLeave)
        }
    }

    registered(e){
        super.registered(e)
        const {channel,registrationName,label,caster}=e.detail.msg
        if(caster!==this||this.accordionRight){
            return
        }
        const rightContent=this.origin.main.querySelector(".vertical.right.content")
        this.accordionRight=new Accordion(`${label} — analysis`,this.origin,rightContent)
        this.accordionRight.setSizingMode("content")
        channel.register(`${registrationName}:analysis`,this.accordionRight,`${label} — analysis`)
        this.analysisDialog=new Dialog(`${label} — views`,this.origin,this.origin.midCentralContent)
        this.analysisDialog.owner=this
        const dismisser=this.analysisDialog.DOMelt.dismisser
        if(dismisser){
            dismisser.handleClick=undefined
            dismisser.classList.add("disabled")
            dismisser.setAttribute("aria-disabled","true")
        }
        stylize(this.analysisDialog.DOMelt.window,{
            top:"0px",
            left:"0px",
            width:"100%",
            height:"100%"
        })
        channel.register(`${registrationName}:views`,this.analysisDialog,`${label} — views`)
        this.setupAnalysisDialog(label)
        this.setupRightPanel()
        this.setupUI()
        this.setAnalysisVisible(true)
        this.renderAll()
    }

    setupRightPanel(){
        const content=this.accordionRight.DOMelt.content
        content.replaceChildren()
        stylize(content,{display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:"6px",padding:"4px"})
        this.fitControls=CE("div",{className:"sa-fit-controls"},[])
        this.paramMapHost=CE("div",{className:"sa-param-map-host"},[])
        this.rankTablesHost=CE("div",{className:"sat-tables"},[])
        content.append(this.fitControls,this.paramMapHost,this.rankTablesHost)
        this.renderFitControls()
    }

    placeholderSection(title,text,buttonLabel){
        const box=CE("div",{className:"sa-placeholder"},[])
        stylize(box,{
            display:"grid",
            gap:"5px",
            padding:"5px 6px",
            border:"1px solid rgba(255,255,255,0.14)",
            borderRadius:"4px",
            background:"rgba(255,255,255,0.025)",
            opacity:"0.85"
        })
        const heading=CE("div",{},[title])
        stylize(heading,{fontWeight:"600",fontSize:"0.85em"})
        const note=CE("div",{},[text])
        stylize(note,{fontSize:"0.78em",opacity:"0.65",lineHeight:"1.3"})
        const button=CE("button",{type:"button",disabled:true},[buttonLabel])
        stylize(button,{fontSize:"0.78em",opacity:"0.6"})
        box.append(heading,note,button)
        return box
    }

    setupAnalysisDialog(label){
        const content=this.analysisDialog.DOMelt.content
        stylize(content,{
            display:"grid",
            gridTemplateRows:"minmax(0,1fr)",
            padding:"0",
            overflow:"hidden"
        })
        const scroller=CE("div",{className:"sa-views"},[])
        stylize(scroller,{
            height:"100%",
            overflow:"hidden",
            display:"flex",
            flexDirection:"column",
            gap:"6px",
            padding:"6px",
            boxSizing:"border-box"
        })
        content.appendChild(scroller)
        this.viewPanels.main=this.discreetAccordion(`${label} — stoichiometric cloud`,{
            onUnfold:()=>requestAnimationFrame(()=>this.plot?.handleResize?.())
        })
        this.viewPanels.cubes=this.discreetAccordion("Rank cubes — one per rank",{
            folded:false,
            column:true,
            onUnfold:()=>requestAnimationFrame(()=>{
                for(const entry of this.rankCubes??[]) entry.plot?.handleResize?.()
            })
        })
        scroller.append(this.viewPanels.main.DOMelt.container,this.viewPanels.cubes.DOMelt.container)
        this.rankCubes=[]                 // [{rank,panel,host,plot,built}]
        this.setupMainView()
        this.viewPanels.cubes.DOMelt.content.replaceChildren()
        this.renderRankCubePanels()
    }

    discreetAccordion(title,{folded=false,onUnfold=null,column=false}={}){
        const container=CE("div",{className:"sa-discreet-panel"},[])
        stylize(container,{
            display:"flex",
            flexDirection:"column",
            minHeight:"0",
            minWidth:"0",
            overflow:"hidden",
            flex:folded?"0 0 auto":"1 1 0",
            border:"1px solid rgba(255,255,255,0.12)",
            borderRadius:"4px",
            background:"rgba(255,255,255,0.025)"
        })
        const head=CE("div",{className:"sa-discreet-head",role:"button"},[])
        head.setAttribute("tabindex","0")
        stylize(head,{
            display:"flex",
            alignItems:"center",
            gap:"6px",
            cursor:"pointer",
            padding:"3px 6px",
            borderRadius:"3px",
            border:"1px solid rgba(255,255,255,0.12)",
            background:"rgba(255,255,255,0.05)",
            fontSize:"0.72em",
            fontWeight:"bold",
            opacity:"0.85",
            userSelect:"none",
            flex:"0 0 auto"
        })
        const caret=CE("span",{},["▾"])
        stylize(caret,{width:"1em",display:"inline-block",textAlign:"center"})
        const label=CE("span",{},[title])
        stylize(label,{flex:"1 1 auto",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"})
        const hint=CE("span",{},["click to fold"])
        stylize(hint,{fontWeight:"normal",opacity:"0.5"})
        head.append(caret,label,hint)
        const content=CE("div",{className:"sa-discreet-content"},[])
        stylize(content,{
            minHeight:"0",
            minWidth:"0",
            flex:"1 1 auto",
            overflow:column?"hidden":"auto",
            ...(column?{display:"flex",flexDirection:"column",gap:"6px",padding:"2px"}:{})
        })
        container.append(head,content)
        let isFolded=!!folded
        /* Le panneau PLIÉ rend la main à son en-tête (flex 0 0 auto) ; le
           panneau DÉPLIÉ se partage l'espace restant (flex 1 1 0) avec les
           autres dépliés — c'est le conteneur flex de l'écran qui tranche, et
           chaque plot se redimensionne par son handleResize observé. */
        let contentDisplay=column?"flex":"block"
        const apply=()=>{
            if(isFolded){
                /* Se souvenir du display du contenu (grid/flex posé par le
                   setup) pour le rendre au dépliage au lieu de l'écraser. Un
                   fold() déjà plié ne doit pas capturer "none" comme retour. */
                if(content.style.display!=="none") contentDisplay=content.style.display||contentDisplay
                content.style.display="none"
                container.style.flex="0 0 auto"
            }else{
                content.style.display=contentDisplay
                container.style.flex="1 1 0"
            }
            caret.textContent=isFolded?"▸":"▾"
            hint.textContent=isFolded?"click to unfold":"click to fold"
            head.setAttribute("aria-expanded",isFolded?"false":"true")
        }
        const toggle=()=>{
            isFolded=!isFolded
            apply()
            if(!isFolded){
                onUnfold?.()
            }
        }
        /* Le pli doit répondre au PREMIER appui, pas au premier clic. Un clic
           sur un en-tête focusable peut être perdu lorsque le navigateur
           déplace la cible entre le mousedown et le mouseup (focus/scroll du
           panneau), ce qui donnait l'impression qu'il fallait cliquer deux
           fois. On bascule donc dès le pointerdown pour la souris, et sur le
           click pour le tactile/le stylet, où le click reste le signal fiable
           après un éventuel défilement. */
        let lastPointerType="mouse"
        head.addEventListener("pointerdown",event=>{
            lastPointerType=event.pointerType||"mouse"
            if(lastPointerType!=="mouse"||event.button!==0){
                return
            }
            toggle()
        })
        head.addEventListener("click",()=>{
            if(lastPointerType==="touch"||lastPointerType==="pen"){
                toggle()
            }
        })
        head.addEventListener("keydown",event=>{
            if(event.key==="Enter"||event.key===" "){
                event.preventDefault()
                toggle()
            }
        })
        apply()
        return {
            DOMelt:{container,head,content,caret,hint},
            toggle,
            fold:()=>{isFolded=true; apply()},
            unfold:()=>{isFolded=false; apply(); onUnfold?.()},
            get folded(){return isFolded},
            suicide:()=>container.remove()
        }
    }

    setupMainView(){
        const content=this.viewPanels.main.DOMelt.content
        content.replaceChildren()
        stylize(content,{
            display:"grid",
            gridTemplateRows:"auto minmax(0,1fr)",
            gap:"4px",
            padding:"4px"
        })
        this.plotSummary=CE("div",{className:"sa-plot-summary"},[])
        stylize(this.plotSummary,{fontSize:"0.85em",opacity:"0.9",lineHeight:"1.3"})
        this.plotHost=CE("div",{className:"sa-plot-host"},[])
        stylize(this.plotHost,{
            position:"relative",
            minHeight:"0",
            height:"auto",
            border:"1px solid rgba(255,255,255,0.14)",
            borderRadius:"4px",
            overflow:"hidden"
        })
        content.append(this.plotSummary,this.plotHost)
        this.plot?.dispose?.()
        this.plot=new Plot3DWebGL([],`${this.title} — 3D`,this.origin,this.plotHost)
        this.plot.axisLabels={x:"—",y:"—",z:"—"}
        /* The camera chips live ON the cube, next to the mini-axis legend
           (drawAxisGuide); the Projections panel keeps the axis assignment
           selects and the scatter options. Wiring the chips as the node's
           orthoButton/axisButtons lets updateViewButtons(), toggleOrtho-
           graphic() and pointAlongAxis() keep working untouched. */
        this.cubeToolbar=this.buildCubeToolbar(this.plot,{
            state:()=>({
                orthographic:!!this.plot?._orthographic,
                axis:this.parameters.projection?.axis??null
            }),
            toggleOrtho:()=>this.toggleOrthographic(),
            alignAxis:axis=>this.pointAlongAxis(axis)
        })
        this.orthoButton=this.cubeToolbar.orthoButton
        this.axisButtons=this.cubeToolbar.axisButtons
        /* The plot owns the shift+double-click lens toggle; the node must
           follow it so the chip labels AND the exported session stay in sync. */
        this.plot.container.addEventListener("dblclick",()=>{
            this.parameters.projection.orthographic=!!this.plot?._orthographic
            this.cubeToolbar?.sync?.()
            this.origin?.saveSessionSoon?.()
        })
        /* Le nuage émet son hover : survoler un point éclaire son groupe partout
           (nuage → cubes → tables) et le publie sur le Channel, comme les tables. */
        this._plotHoverDisposables.push(this.attachPlotHoverSync(this.plot,()=>this.cloudPickCandidates??[]))
        this._viewApplied=false
    }

    /* Compact camera toolbar glued just BELOW the mini-axis legend in the
       top-right of a cube: the Perspective/Orthographic lens plus one
       alignment chip per axis (look along it = the 2D scatter views). Plain
       HTML above the SVG overlay (which eats no pointer events), repositioned
       against the guide's geometry when the container resizes. */
    buildCubeToolbar(plot,{state,toggleOrtho,alignAxis,toggleNormalize}){
        const toolbar=CE("div",{className:"sa-cube-toolbar",role:"toolbar"},[])
        stylize(toolbar,{
            position:"absolute",
            zIndex:"6",
            display:"flex",
            flexDirection:"row",
            alignItems:"center",
            gap:"3px",
            padding:"4px",
            background:"rgba(18,24,30,0.9)",
            border:"1px solid rgba(190,205,216,0.35)",
            borderRadius:"4px",
            pointerEvents:"auto",
            userSelect:"none",
            boxSizing:"border-box"
        })
        /* The plot's orbit controls treat EVERY press inside the container as
           a camera gesture and call setPointerCapture on it — which retargets
           pointerup to the container, and the browser then fires the click on
           the container (their common ancestor) instead of on the chip: a chip
           click did literally nothing. A press that starts on the toolbar
           belongs to the chip, not to the camera: stop it from ever reaching
           the container's gesture layer. Same for dblclick, so double-catching
           a chip does not re-frame or switch the lens behind its back. */
        toolbar.addEventListener("pointerdown",event=>event.stopPropagation())
        toolbar.addEventListener("dblclick",event=>event.stopPropagation())
        const orthoButton=CE("button",{
            type:"button",
            title:"Toggle perspective / orthographic projection"
        },["Perspective"])
        stylize(orthoButton,{fontSize:"0.72em",padding:"2px 5px",minWidth:"5em"})
        orthoButton.addEventListener("click",()=>toggleOrtho?.())
        const axisButtons={}
        for(const axis of Object.keys(AXIS_VIEW_ANGLES)){
            const button=CE("button",{
                type:"button",
                title:`Look along ${axis}; the other two axes become a 2D scatter`
            },[axis])
            stylize(button,{fontSize:"0.72em",padding:"2px 6px",minWidth:"1.9em"})
            button.addEventListener("click",()=>alignAxis?.(axis))
            axisButtons[axis]=button
            toolbar.appendChild(button)
        }
        toolbar.insertBefore(orthoButton,toolbar.firstChild)
        let normalizeButton=null
        if(typeof toggleNormalize==="function"){
            normalizeButton=CE("button",{
                type:"button",
                title:"Normalize each group and its fit to its own maximum"
            },["Raw"])
            stylize(normalizeButton,{fontSize:"0.72em",padding:"2px 5px",minWidth:"4.4em"})
            normalizeButton.addEventListener("click",()=>toggleNormalize())
            toolbar.appendChild(normalizeButton)
        }
        const sync=()=>{
            const view=state?.()??{orthographic:false,axis:null}
            const orthographic=!!view.orthographic
            orthoButton.textContent=orthographic?"Orthographic":"Perspective"
            orthoButton.setAttribute("aria-pressed",String(orthographic))
            stylize(orthoButton,{
                borderColor:orthographic?"rgba(172,255,47,0.8)":"",
                boxShadow:orthographic?"0 0 0 1px rgba(172,255,47,0.35)":"none"
            })
            if(normalizeButton){
                const normalized=!!view.normalize
                const isolated=!!view.isolated
                normalizeButton.textContent=normalized?"Norm.":"Raw"
                normalizeButton.disabled=isolated
                normalizeButton.title=isolated
                    ?"Isolated view always scales the group to its own maximum"
                    :"Normalize each group and its fit to its own maximum"
                normalizeButton.setAttribute("aria-pressed",String(normalized))
                stylize(normalizeButton,{
                    borderColor:normalized?"rgba(172,255,47,0.8)":"",
                    boxShadow:normalized?"0 0 0 1px rgba(172,255,47,0.35)":"none"
                })
            }
            for(const [key,button] of Object.entries(axisButtons)){
                const selected=key.toLowerCase()===view.axis
                button.setAttribute("aria-pressed",String(selected))
                stylize(button,{
                    borderColor:selected?"rgba(172,255,47,0.8)":"",
                    boxShadow:selected?"0 0 0 1px rgba(172,255,47,0.35)":"none"
                })
            }
        }
        plot.container.appendChild(toolbar)
        /* Same geometry as drawAxisGuide(): guide at right:8, box up to 220px
           wide, 72 tall. The chip row embeds just below it. */
        const position=()=>{
            const width=plot.container?.clientWidth??0
            const height=plot.container?.clientHeight??0
            if(!(width>0&&height>0)) return
            const boxWidth=Math.min(220,width-16)
            const toolbarWidth=toolbar.offsetWidth||40
            if(boxWidth>=88&&height>=88){
                /* Just BELOW the mini-axis legend: same top-right region, same
                   left edge as the guide's box (drawAxisGuide draws it at
                   right:8, up to 220px wide, 72 tall). If the row is wider
                   than that box it would overflow the container — anchor it
                   to the right margin instead. */
                const guideLeft=width-boxWidth-8
                const top=8+72+5
                if(toolbarWidth<=boxWidth){
                    toolbar.style.left=`${guideLeft}px`
                    toolbar.style.right="auto"
                }else{
                    toolbar.style.left="auto"
                    toolbar.style.right="8px"
                }
                toolbar.style.top=`${top}px`
            }else{
                toolbar.style.top="8px"
                toolbar.style.left="auto"
                toolbar.style.right="8px"
            }
            plot.requestOverlay?.()
        }
        let observer=null
        if(typeof ResizeObserver!=="undefined"){
            observer=new ResizeObserver(()=>position())
            observer.observe(plot.container)
        }
        position()
        const dispose=()=>{
            observer?.disconnect()
            observer=null
            toolbar.remove()
        }
        return {toolbar,orthoButton,normalizeButton,axisButtons,sync,position,dispose}
    }

    rankCubeView(rank){
        const views=this.parameters.rankViews??(this.parameters.rankViews={})
        const view=views[rank]
        if(!view||typeof view!=="object"||Array.isArray(view)){
            views[rank]={orthographic:false,axis:null,normalize:false}
        }else if(typeof view.normalize!=="boolean"){
            view.normalize=false
        }
        return views[rank]
    }

    toggleRankNormalize(entry){
        if(!entry?.plot) return
        const view=this.rankCubeView(entry.rank)
        view.normalize=view.normalize!==true
        this.refreshRankCube(entry)
        this.refreshPlotHighlight()
        entry.toolbar?.sync?.()
        this.origin?.saveSessionSoon?.()
    }

    toggleRankOrthographic(entry){
        if(!entry?.plot) return
        entry.plot.setCameraType(!entry.plot._orthographic)
        entry.plot.requestFrame?.()
        entry.plot.drawOverlay?.()
        this.rankCubeView(entry.rank).orthographic=!!entry.plot._orthographic
        entry.toolbar?.sync?.()
        this.origin?.saveSessionSoon?.()
    }

    alignRankAxis(entry,axis){
        if(!entry?.plot) return
        const angles=AXIS_VIEW_ANGLES[axis]
        if(!angles) return
        if(!entry.plot._orthographic){
            entry.plot.setCameraType(true)
        }
        entry.plot.controls?.frame(entry.plot.worldBox(),{resetAngles:true,angles})
        entry.plot.requestFrame?.()
        entry.plot.drawOverlay?.()
        const view=this.rankCubeView(entry.rank)
        view.orthographic=true
        view.axis=axis.toLowerCase()
        entry.toolbar?.sync?.()
        this.origin?.saveSessionSoon?.()
    }

    applyRankCubeView(entry){
        if(!entry?.plot) return
        const view=this.parameters.rankViews?.[entry.rank]
        if(!view) return
        if(!!view.orthographic!==!!entry.plot._orthographic){
            entry.plot.setCameraType(!!view.orthographic)
        }
        const axis=String(view.axis??"").toUpperCase()
        const angles=AXIS_VIEW_ANGLES[axis]
        if(angles&&entry.plot.controls){
            entry.plot.controls.frame(entry.plot.worldBox(),{resetAngles:true,angles})
        }
        entry.plot.requestFrame?.()
        entry.plot.drawOverlay?.()
        entry.toolbar?.sync?.()
    }

    /* Rank cubes — a panel per quotient rank, each holding its own Plot3DWebGL
       (the cascade for rank 1, the stacked stems for rank 2+). The panels
       are collapsible independently so several ranks can be inspected at the
       same time; the paint is deferred until the panel is unfolded. */
    renderRankCubePanels(){
        if(!this.viewPanels?.cubes) return
        /* release the WebGL contexts and the cube toolbars before dropping the
           DOM: each entry owns a Plot3DWebGL plus a ResizeObserver watching its
           container, and replaceChildren alone would leak every renderer */
        for(const entry of this.rankCubes??[]) entry.toolbar?.dispose?.()
        for(const entry of this.rankCubes??[]) entry.plot?.dispose?.()
        for(const entry of this.rankCubes??[]) entry.hoverDispose?.()
        const content=this.viewPanels.cubes.DOMelt.content
        content.replaceChildren()
        this.rankCubes=[]
        const levels=this.projectionLevels??[]
        const ranks=[]
        for(const level of levels){
            if(level?.rank>=1&&!ranks.includes(level.rank)) ranks.push(level.rank)
        }
        if(!ranks.length) return
        for(const rank of ranks){
            const entry={rank,panel:null,host:null,plot:null,built:false,folds:rank>1,hoverDispose:null}
            entry.panel=this.discreetAccordion(`Rank ${rank} — ${rank===1?"cascade":"stacked stems"}`,{
                folded:entry.folds,
                column:true,
                onUnfold:()=>{
                    this.ensureRankCube(entry)
                    requestAnimationFrame(()=>entry.plot?.handleResize?.())
                }
            })
            const host=CE("div",{className:"sa-plot-host rank-cube"},[])
            stylize(host,{
                position:"relative",
                minHeight:"0",
                flex:"1 1 auto",
                border:"1px solid rgba(255,255,255,0.14)",
                borderRadius:"4px",
                overflow:"hidden"
            })
            entry.host=host
            entry.panel.DOMelt.content.appendChild(host)
            content.appendChild(entry.panel.DOMelt.container)
            this.rankCubes.push(entry)
        }
        /* le rang 1 est déplié par défaut: on construit son cube tout de suite
           pour que la cascade soit visible sans geste de dépliage préalable */
        for(const entry of this.rankCubes){
            if(!entry.folds) this.ensureRankCube(entry)
        }
    }

    ensureRankCube(entry){
        if(entry.plot) return entry
        entry.plot=new Plot3DWebGL([],`Rank ${entry.rank}`,this.origin,entry.host)
        entry.plot.highlightRadius=RANK_HIGHLIGHT_RADIUS
        entry.plot.axisLabels=entry.rank===1
            ?{x:"repeat index",y:"intensity",z:"group number"}
            :{x:"repeat index i",y:"intensity + group",z:"repeat index j"}
        entry.toolbar=this.buildCubeToolbar(entry.plot,{
            state:()=>{
                const view=this.parameters.rankViews?.[entry.rank]
                return {
                    orthographic:!!entry.plot._orthographic,
                    axis:view?.axis??null,
                    normalize:view?.normalize===true,
                    isolated:entry.rank>1&&this.rankIsolationKey(entry.rank)!=null
                }
            },
            toggleOrtho:()=>this.toggleRankOrthographic(entry),
            alignAxis:axis=>this.alignRankAxis(entry,axis),
            toggleNormalize:()=>this.toggleRankNormalize(entry)
        })
        /* shift+double-click inside the rank cube toggles the lens on the
           plot's side; the node follows it so chips and session stay in sync */
        entry.plot.container.addEventListener("dblclick",()=>{
            this.rankCubeView(entry.rank).orthographic=!!entry.plot._orthographic
            entry.toolbar?.sync?.()
            this.origin?.saveSessionSoon?.()
        })
        entry.built=true
        this.refreshRankCube(entry)
        this.applyRankCubeView(entry)
        /* Picker sur le cube : survoler une tige/tapis met en évidence la
           ligne correspondante dans la table du rang. */
        entry.hoverDispose=this.attachCubeHoverSync(entry.plot,entry.rank)
        return entry
    }

    /* L'ordre des tranches d'un rang CÔTÉ NOEUD : le tri que l'utilisateur a
       posé sur la table (parameters.rankSort, persistant) ou, sans tri,
       l'ordre de richesse historique (rankGroupOrder). LES DEUX VUES PRENNENT
       LE MÊME ORDRE : la table le re-stampe au rebuild grâce au seed `sort`
       de VirtualSortTable, et les cubes passent ce même tableau d'indices à
       buildCascadeTraces/buildRankStackTraces — ainsi un clic sur un titre de
       colonne REMONTE la liste des groupes jusqu'aux cubes. */
    rankSortOrder(rank){
        const level=this.rankLevel(rank)
        if(!level) return []
        const sort=this.parameters.rankSort?.[rank]
        if(!sort?.key) return rankGroupOrder(level)
        /* les lignes de la table et les tranches partagent les MÊMES valeurs
           de colonne : on passe les fits et la métrique courante à l'ordre,
           pour qu'un tri sur Model/Parameters/métrique ne retombe pas sur des
           colonnes vides côté cube */
        const fitByGroupKey=this.fitMapForRank(rank)
        return rankDisplayOrder(level,{
            sortKey:sort.key,
            descending:!!sort.descending,
            fitByGroupKey,
            qualityMetric:(this.qualityFilterConfig?.().metric)??"rmse"
        })
    }

    /* Clic sur un en-tête de la table de rang : on mémorise le tri (persistant)
       et on re-construit les cubes pour que leur z suive la liste. La table
       elle-même a déjà appliqué le tri à ses rangées; on ne touche qu'aux
       traces et aux surlignages. */
    setRankSort(rank,key,descending=false){
        if(!rank||!key) return
        const sorts=this.parameters.rankSort??(this.parameters.rankSort={})
        if(sorts[rank]?.key===key&&!!sorts[rank]?.descending===!!descending) return
        sorts[rank]={key,descending:!!descending}
        this.refreshRankCubes()
        this.refreshRankCubeHighlights(null)
        this.origin?.saveSessionSoon?.()
    }

    refreshRankCube(entry){
        if(!entry.plot) return
        const rank=entry.rank
        const level=this.rankLevel(rank)
        const order=this.rankSortOrder(rank)
        const normalize=this.rankCubeView(rank).normalize===true
        const fitByGroupKey=this.fitMapForRank(rank)
        /* ISOLATION DES RANGS 2+ : un groupe ciblé (survol du rang ou unique
           épingle) est seul affiché, sans offset d'empilement et à pleine
           amplitude d'intensité — la distribution redevient lisible au lieu
           d'être écrasée dans une bande de 0.28. */
        const isolatedGroup=rank>1?this.rankIsolatedGroup(rank):null
        entry.isolatedKey=isolatedGroup?.key??null
        const traces=level
            ?rank===1
                ?buildCascadeTraces(level,{rank:1,order,normalize,fitForGroup:group=>fitByGroupKey.get(group.key)??null})
                :buildRankStackTraces(level,{rank,order,normalize,
                    isolatedKey:entry.isolatedKey,
                    fitSurfaceForGroup:group=>this.fitSurfaceForGroup(rank,level,group)})
            :[]
        /* Le rang 1 vit dans un PAVÉ, pas dans le cube : x et z sont des axes
           d'entiers (repeat index et numéro de groupe), connus du modèle —
           on garde x à pleine taille et on étire z proportionnellement au
           nombre de tranches, pour que chaque tranche ait la même épaisseur
           que chaque colonne. Les rangs supérieurs (surfaces empilées) gardent
           le cube. Posé AVANT setTraces : computeBounds en a besoin. */
        entry.plot.boxExtent=rank===1&&level
            ?cascadeBoxExtent(level)
            :{x:1,y:1,z:1}
        entry.plot.axisLabels=rank===1
            ?{x:"repeat index",y:normalize?"intensity (norm.)":"intensity",z:"group number"}
            :{x:"repeat index i",
                y:entry.isolatedKey
                    ?"intensity (isolated)"
                    :(normalize?"intensity + group (norm.)":"intensity + group"),
                z:"repeat index j"}
        entry.plot.setTraces(traces)
        /* un setTraces recrée les matériaux : ré-applique le dim du focus
           (hover/coche) sur les traces fraîchement montées */
        this.applyRankCubeDim()
        entry.toolbar?.sync?.()
    }

    /* Refresh every rank cube that exists — the model or the fits changed, so
       the cascade polylines and the stacked stems must follow. */
    refreshRankCubes(){
        for(const entry of this.rankCubes??[]) this.refreshRankCube(entry)
    }

    /* FOCUS PAR DIM DANS LES CUBES. Quand la table pointe un groupe (hover de
       rangée) ou que des épingles le verrouillent, TOUTES LES AUTRES tranches
       du cube reculent d'un cran d'opacité — l'attention porte sur les mêmes
       cibles que le surlignage (rankHighlightTargets), donc le hover de rangée
       se combine aux épingles et le hover d'un rang ne touche que ce rang.
       Le multiplicateur s'applique à chaud sur les matériaux montés
       (setTraceOpacities), hors du fingerprint 3D : pas de rebuild au hover.
       Sans focus — ou quand TOUT le rang est ciblé — chaque trace revient à
       son opacité nominale. */
    applyRankCubeDim(){
        for(const entry of this.rankCubes??[]){
            if(!entry.plot) continue
            const rank=entry.rank
            const level=this.rankLevel(rank)
            if(!level?.groups?.length){
                entry.plot.setTraceOpacities({})
                continue
            }
            const hoverForRank=this.hoverGroupForRank(rank)
            const targets=this.rankHighlightTargets(level,rank,hoverForRank)
            if(!targets.length||targets.length>=level.groups.length){
                entry.plot.setTraceOpacities({})
                continue
            }
            const order=this.rankSortOrder(rank)
            const active=new Set(targets.map(group=>group.key))
            const multipliers={}
            for(const group of level.groups){
                if(active.has(group.key)) continue
                const z=groupIndex(level.groups.indexOf(group),order)
                const ids=rank===1
                    ?[`cascade/rank${rank}/g${z}`,`cascade/rank${rank}/g${z}/fit`]
                    :[`stack/rank${rank}/g${z}`,`stack/rank${rank}/g${z}/fit`]
                for(const id of ids) multipliers[id]=RANK_DIM_OPACITY
            }
            entry.plot.setTraceOpacities(multipliers)
        }
    }

    rankLevel(rank){
        return (this.projectionLevels??[]).find(level=>level?.rank===rank)
    }

    setupUI(){
        const content=this.accordion.DOMelt.content
        content.replaceChildren()
        this.accordion.setSizingMode("content")
        stylize(content,{display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:"6px",padding:"4px"})
        this.inputRecap=CE("div",{className:"sa-inputs"},[])
        stylize(this.inputRecap,{
            display:"grid",
            gap:"4px",
            padding:"5px 6px",
            border:"1px solid rgba(255,255,255,0.14)",
            borderRadius:"4px",
            background:"rgba(255,255,255,0.025)",
            fontSize:"0.85em"
        })
        content.appendChild(this.inputRecap)
        this.viewsButton=CE("button",{type:"button",title:"Show or hide the central analysis views"},["Hide analysis views"])
        stylize(this.viewsButton,{width:"100%",padding:"3px 6px",boxSizing:"border-box"})
        this.viewsButton.addEventListener("click",()=>{
            this.setAnalysisVisible(this.analysisDialog?.DOMelt?.window?.style.display==="none")
        })
        content.appendChild(this.viewsButton)
        const patternBox=CE("div",{className:"sa-patterns"},[])
        stylize(patternBox,{
            display:"grid",
            gap:"4px",
            padding:"5px 6px 6px",
            border:"1px solid rgba(255,255,255,0.14)",
            borderRadius:"4px",
            background:"rgba(255,255,255,0.025)"
        })
        const patternCaption=CE("div",{},["Ordered stoichiometric patterns"])
        stylize(patternCaption,{fontSize:"0.8em",opacity:"0.85"})
        const patternAddRow=CE("div",{},[])
        stylize(patternAddRow,{display:"grid",gridTemplateColumns:"minmax(0,1fr) auto",gap:"4px"})
        this.patternInput=CE("input",{
            type:"text",
            placeholder:"CH2, H2, O...",
            title:"Add a stoichiometric pattern; order defines cascade depth"
        },[])
        stylize(this.patternInput,{minWidth:"0",padding:"3px 5px",boxSizing:"border-box"})
        const addPatternButton=CE("button",{type:"button",title:"Add pattern"},["+"])
        const addPattern=()=>{
            if(this.addPattern(this.patternInput.value)){
                this.patternInput.value=""
            }
        }
        this.patternInput.addEventListener("keydown",event=>{
            if(event.key==="Enter"){
                event.preventDefault()
                addPattern()
            }
        })
        addPatternButton.addEventListener("click",addPattern)
        patternAddRow.append(this.patternInput,addPatternButton)
        this.patternRows=CE("div",{className:"sa-pattern-rows"},[])
        stylize(this.patternRows,{display:"grid",gap:"3px"})
        patternBox.append(patternCaption,patternAddRow,this.patternRows)
        content.appendChild(patternBox)
        const elementBox=CE("div",{className:"sa-elements"},[])
        stylize(elementBox,{
            display:"grid",
            gap:"4px",
            padding:"5px 6px 6px",
            border:"1px solid rgba(255,255,255,0.14)",
            borderRadius:"4px",
            background:"rgba(255,255,255,0.025)"
        })
        const caption=CE("div",{},["Elements used as dimensions"])
        stylize(caption,{fontSize:"0.8em",opacity:"0.85"})
        const addRow=CE("div",{},[])
        stylize(addRow,{display:"grid",gridTemplateColumns:"minmax(0,1fr) auto",gap:"4px"})
        this.elementInput=CE("select",{title:"Choose an element to include in the analysis"},[])
        stylize(this.elementInput,{minWidth:"0",padding:"3px 5px",boxSizing:"border-box"})
        const addButton=CE("button",{type:"button",title:"Add selected element"},["+"])
        addButton.addEventListener("click",()=>this.addElement(this.elementInput.value))
        addRow.append(this.elementInput,addButton)
        this.elementRows=CE("div",{className:"sa-element-rows"},[])
        stylize(this.elementRows,{display:"grid",gap:"3px",minHeight:"1px"})
        elementBox.append(caption,addRow,this.elementRows)
        content.appendChild(elementBox)
        this.projectionControls=CE("div",{className:"sa-projections"},[])
        stylize(this.projectionControls,{display:"grid",gap:"4px"})
        content.appendChild(this.projectionControls)
        this.readout=CE("div",{className:"sa-readout"},[])
        stylize(this.readout,{
            whiteSpace:"pre-wrap",
            fontFamily:"monospace",
            fontSize:"0.75em",
            lineHeight:"1.3",
            opacity:"0.8",
            minHeight:"1px"
        })
        content.appendChild(this.readout)
        this.table().then(()=>{
            if(this.elementRows){
                this.recompute()
                this.renderPatterns()
                this.renderElements()
                this.renderProjectionControls()
                this.renderFitControls()
                this.renderRankTables()
                this.renderRankCubePanels()
                this.refreshRankCubes()
            }
        })
    }

    async startResolve(){
        this.setStatus("pending")
        await this.table()
        this.formulaCache.clear()
        this.patternCache.clear()
        this.collectInputs()
        this.recompute()
        this.renderAll()
        this.setStatus(this.inputCollections.length?"resolved":"floating")
        this.origin?.saveSessionSoon?.()
    }

    collectInputs(){
        this.inputCollections=[]
        this.diagnostics=[]
        for(let index=0;index<this.inputs.length;index++){
            this.walkAnchor(this.inputs[index],index)
        }
    }

    walkAnchor(anchor,anchorIndex){
        if(!(anchor instanceof Map)){
            return
        }
        for(const [parent,values] of anchor){
            const source=parent?.title??parent?.events?.registrationName??`input ${anchorIndex+1}`
            for(const value of values??[]){
                this.interpretValue(value,source,anchorIndex)
            }
        }
    }

    interpretValue(value,source,anchorIndex){
        if(value===null||value===undefined){
            return
        }
        if(value instanceof FormulaCollection){
            this.addCollection(value.name??source,value.entries??[],value.points??[],anchorIndex,source)
            return
        }
        if(Array.isArray(value)){
            if(value.length&&(value[0] instanceof FormulaCollection||value[0]?.formulas||value[0]?.entries)){
                for(const item of value){
                    this.interpretValue(item,source,anchorIndex)
                }
                return
            }
            this.addCollection(source,value,[],anchorIndex,source)
            return
        }
        if(value instanceof Formula||value instanceof Stoichiometry){
            this.addCollection(source,[value],[],anchorIndex,source)
            return
        }
        if(typeof value==="string"){
            this.addCollection(source,[value],[],anchorIndex,source)
            return
        }
        if(typeof value==="object"){
            const formulas=value.formulas??value.entries??value.items
            if(Array.isArray(formulas)){
                this.addCollection(value.name??value.title??source,formulas,value.points??[],anchorIndex,source)
                return
            }
            if(value.key!==undefined||value.notation!==undefined||value.formula!==undefined){
                this.addCollection(source,[value],[],anchorIndex,source)
                return
            }
            this.diagnostics.push(`${source}: nothing readable (${value.constructor?.name??typeof value})`)
            return
        }
        this.diagnostics.push(`${source}: nothing readable (${typeof value})`)
    }

    addCollection(name,rawFormulas,points,anchorIndex,source){
        if(anchorIndex===1&&this.inputCollections.some(collection=>collection.anchor===1)){
            this.diagnostics.push(`${source}: optional input keeps only the first collection`)
            return
        }
        const seen=new Set()
        const records=[]
        for(const raw of rawFormulas??[]){
            const formula=this.formulaFromEntry(raw)
            if(!formula||seen.has(formula.key)){
                continue
            }
            seen.add(formula.key)
            const asFinite=value=>value===null||value===undefined||value===""?NaN:Number(value)
            const targets=Array.isArray(raw?.targets)
                ?raw.targets
                :raw?.target?[raw.target]:[]
            const targetIntensity=targets.reduce((total,target)=>
                total+(Number.isFinite(asFinite(target?.intensity))?asFinite(target.intensity):0),0)
            const suppliedIntensity=asFinite(raw?.intensity)
            records.push({
                formula,
                intensity:Number.isFinite(suppliedIntensity)?suppliedIntensity:targetIntensity,
                targets:targets.map(target=>{
                    const targetSource=target?.source&&typeof target.source==="object"?target.source:null
                    const sourcePointIndex=Number.isInteger(target?.index)
                        ?target.index
                        :Number.isInteger(targetSource?.index)?targetSource.index:null
                    const sourceWaveTitle=target?.sourceWaveTitle
                        ??targetSource?.sourceWaveTitle
                        ??targetSource?.sourceName
                        ??targetSource?.title
                        ??target?.sourceName
                    const sourceWaveId=target?.sourceWaveId??targetSource?.sourceWaveId
                    return {
                        mz:asFinite(target?.mz),
                        intensity:asFinite(target?.intensity),
                        errorPpm:asFinite(target?.errorPpm),
                        index:sourcePointIndex,
                        ...(typeof sourceWaveId==="string"?{sourceWaveId}:{}),
                        ...(typeof sourceWaveTitle==="string"?{sourceWaveTitle}:{})
                    }
                })
            })
        }
        this.inputCollections.push({
            name:String(name??"collection"),
            source:String(source??""),
            anchor:anchorIndex,
            records,
            formulas:records.map(record=>record.formula),
            pointCount:Array.isArray(points)?points.length:0
        })
    }

    formulaFromEntry(raw){
        if(raw instanceof Formula||raw instanceof Stoichiometry){
            return raw
        }
        if(typeof raw==="string"){
            return this.parseFormula(raw)
        }
        if(raw&&typeof raw==="object"){
            if(raw.formula instanceof Formula||raw.formula instanceof Stoichiometry){
                return raw.formula
            }
            const text=raw.notation??raw.key??(typeof raw.formula==="string"?raw.formula:null)
            if(text){
                return this.parseFormula(String(text))
            }
        }
        return null
    }

    parseFormula(text){
        if(!this.loadedTable){
            this.diagnostics.push("periodic table not loaded")
            return null
        }
        if(this.formulaCache.has(text)){
            return this.formulaCache.get(text)
        }
        let formula=null
        try{
            formula=Formula.parse(String(text),this.loadedTable)
        }catch(error){
            this.diagnostics.push(`cannot read formula "${text}": ${error?.message??error}`)
        }
        this.formulaCache.set(text,formula)
        return formula
    }

    /* The MODEL half: everything that depends on the inputs and the ordered
       patterns — compositions, the cumulative integer lattices, the quotient
       classes. It deliberately does NOT look at `parameters.elements`: the
       chosen dimensions of the 3D view are a projection of the same
       stoichiometry, not a different one. Keeping the two apart is what makes
       changing an axis cheap instead of rebuilding every lattice. */
    recomputeModel(){
        this.patternErrors=[]
        const patterns=this.patterns().map((text,index)=>({
            text,
            index,
            formula:this.parsePattern(text)
        }))
        const formulaRecords=this.inputCollections.flatMap(collection=>
            collection.records.map(record=>({...record,collection}))
        )
        const usedSymbols=new Set()
        for(const record of formulaRecords){
            for(const symbol of this.compositionOf(record.formula).keys()){
                usedSymbols.add(symbol)
            }
        }
        for(const pattern of patterns){
            if(!pattern.formula||!this.compositionOf(pattern.formula).size){
                this.patternErrors.push(`pattern "${pattern.text}" has no readable stoichiometry`)
                continue
            }
            for(const symbol of this.compositionOf(pattern.formula).keys()){
                usedSymbols.add(symbol)
            }
        }
        this.stoichiometricDimensions=(this.loadedTable?.elements??[])
            .filter(element=>usedSymbols.has(element.symbol))
            .map(element=>element.symbol)
        const dimensionIndex=new Map(this.stoichiometricDimensions.map((symbol,index)=>[symbol,index]))
        const vectorCache=new Map()
        const vectorFor=formula=>{
            const cacheKey=formula?.key??String(formula)
            if(vectorCache.has(cacheKey)){
                return vectorCache.get(cacheKey)
            }
            const vector=new Array(this.stoichiometricDimensions.length).fill(0)
            for(const [symbol,count] of this.compositionOf(formula)){
                const index=dimensionIndex.get(symbol)
                if(index!==undefined){
                    vector[index]=count
                }
            }
            vectorCache.set(cacheKey,vector)
            return vector
        }
        this.collectionPoints=this.inputCollections.map(collection=>({
            ...collection,
            points:collection.records.map(record=>({
                key:record.formula.key,
                notation:String(record.formula),
                formula:record.formula,
                collection,
                intensity:record.intensity,
                targets:record.targets,
                counts:this.compositionOf(record.formula),
                stoichiometry:vectorFor(record.formula)
            }))
        }))
        this.projectionLevels=[]
        this.fitResults=[]
        this.fitRevision++
        this.fitInProgress=false
        this.hoveredSeriesGroup=null
        this.hoveredSeriesLevel=null
        this.hoveredRankFolder=null
        this.hoveredFitGroupKey=null
        this._remoteHover=null
        this._cloudHover=null
        this._cloudHoverKey=null
        const prefix=[]
        const prefixTexts=[]
        let parentGroups=null
        const dimensionSignature=this.stoichiometricDimensions.join(",")
        const latticeCache=this.latticeCache??(this.latticeCache=new Map())
        for(const pattern of patterns){
            if(!pattern.formula||!this.compositionOf(pattern.formula).size){
                continue
            }
            prefix.push(vectorFor(pattern.formula))
            prefixTexts.push(pattern.text)
            if(!this.stoichiometricDimensions.length){
                continue
            }
            const matrix=this.stoichiometricDimensions.map((_,rowIndex)=>
                prefix.map(vector=>vector[rowIndex])
            )
            const cacheKey=`${dimensionSignature}#${prefixTexts.join("|")}`
            let lattice=latticeCache.get(cacheKey)
            if(!lattice){
                lattice=columnLatticeBasis(matrix)
                latticeCache.set(cacheKey,lattice)
            }
            const previousLattice=parentGroups?.lattice??null
            const gainedRank=lattice.rank-(previousLattice?.rank??0)
            const groups=new Map()
            for(const collection of this.collectionPoints){
                for(const point of collection.points){
                    const representative=quotientRepresentative(point.stoichiometry,lattice)
                    const key=representative.join(",")
                    const parentKey=previousLattice
                        ?quotientRepresentative(point.stoichiometry,previousLattice).join(",")
                        :"root"
                    let group=groups.get(key)
                    if(!group){
                        group={key,parentKey,representative,formulas:[],intensity:0,targetCount:0}
                        groups.set(key,group)
                    }
                    group.formulas.push(point)
                    group.intensity+=Number.isFinite(point.intensity)?point.intensity:0
                    group.targetCount+=point.targets.length
                }
            }
            this.projectionLevels.push({
                pattern:pattern.text,
                index:pattern.index,
                lattice,
                rank:lattice.rank,
                quotientIndex:lattice.index,
                freeDimensions:lattice.dimension-lattice.rank,
                gainedRank,
                redundant:gainedRank===0,
                vectors:prefix.map(vector=>[...vector]),
                patternTexts:[...prefixTexts],
                groups:[...groups.values()].sort((left,right)=>
                    right.formulas.length-left.formulas.length||left.key.localeCompare(right.key)
                )
            })
            const previous=this.projectionLevels.length>1
                ?this.projectionLevels[this.projectionLevels.length-2].groups
                :[]
            const parentIndices=new Map(previous.map((group,index)=>[group.key,index+1]))
            for(const group of this.projectionLevels[this.projectionLevels.length-1].groups){
                group.parentNumber=parentIndices.get(group.parentKey)??null
            }
            parentGroups=this.projectionLevels[this.projectionLevels.length-1]
        }
        this.pointTotal=this.collectionPoints.reduce((total,collection)=>total+collection.points.length,0)
    }

    /* The PROJECTION half: the per-element coordinate arrays the 3D view reads.
       Only this runs when the selected elements change. */
    recomputeProjection(){
        const elements=this.elements()
        for(const collection of this.collectionPoints){
            for(const point of collection.points){
                point.values=elements.map(symbol=>point.counts?.get(symbol)||0)
            }
        }
    }

    recompute(){
        this.recomputeModel()
        this.recomputeProjection()
    }

    /* The written stoichiometry of a formula, keyed by element symbol, cached
       by the formula's identity. It is read once per formula per model rebuild
       instead of once per element per point per level. */
    compositionOf(formula){
        if(!formula){
            return new Map()
        }
        const cacheKey=formula.key??String(formula)
        const cache=this.compositionCache??(this.compositionCache=new Map())
        if(cache.has(cacheKey)){
            return cache.get(cacheKey)
        }
        const counts=new Map()
        for(const [element,count] of this.writtenElementCounts(formula)){
            const symbol=element?.symbol
            if(!symbol){
                continue
            }
            counts.set(symbol,(counts.get(symbol)||0)+(Number(count)||0))
        }
        cache.set(cacheKey,counts)
        return counts
    }

    parsePattern(text){
        if(!this.loadedTable){
            return null
        }
        if(this.patternCache.has(text)){
            return this.patternCache.get(text)
        }
        let formula=null
        try{
            formula=Formula.parse(String(text),this.loadedTable)
        }catch{}
        this.patternCache.set(text,formula)
        return formula
    }

    writtenElementCounts(formula){
        const counts=new Map()
        const composition=formula?.written
        if(!(composition instanceof Map)){
            return counts
        }
        for(const [element,byA] of composition){
            let count=0
            if(byA instanceof Map){
                for(const value of byA.values()){
                    count+=Number(value)||0
                }
            }else{
                count=Number(byA)||0
            }
            if(count){
                counts.set(element,count)
            }
        }
        return counts
    }

    countElement(formula,symbol){
        for(const [element,count] of this.writtenElementCounts(formula)){
            if(element.symbol===symbol){
                return count
            }
        }
        return 0
    }

    setAnalysisVisible(visible){
        if(!this.analysisDialog){
            return
        }
        this.analysisDialog.DOMelt.window.style.display=visible?"grid":"none"
        if(this.viewsButton){
            this.viewsButton.textContent=visible?"Hide analysis views":"Open analysis views"
        }
        if(visible){
            this.analysisDialog.DOMelt.window.focus?.()
            requestAnimationFrame(()=>this.plot?.handleResize?.())
        }
    }

    renderAll(){
        if(!this.accordion){
            return
        }
        this.renderInputRecap()
        this.renderPatterns()
        this.renderElements()
        this.renderProjectionControls()
        this.renderReadout()
        this.renderFitControls()
        this.renderRankTables()
        this.renderRankCubePanels()
        this.refreshRankCubes()
        this.refreshPlot()
    }

    renderPatterns(){
        if(!this.patternRows){
            return
        }
        this.patternRows.replaceChildren()
        const patterns=this.patterns()
        if(!patterns.length){
            const empty=CE("div",{},["No patterns: all formulas remain separate."])
            stylize(empty,{fontSize:"0.8em",opacity:"0.65"})
            this.patternRows.appendChild(empty)
            return
        }
        patterns.forEach((pattern,index)=>{
            const row=CE("div",{},[])
            stylize(row,{
                display:"grid",
                gridTemplateColumns:"minmax(0,1fr) auto auto auto",
                alignItems:"center",
                gap:"3px",
                padding:"3px 4px",
                border:"1px solid rgba(255,255,255,0.12)",
                borderRadius:"3px",
                background:"rgba(255,255,255,0.035)"
            })
            const formula=CE("span",{},[`${index+1}. ${pattern}`])
            stylize(formula,{fontFamily:"monospace",fontSize:"0.82em"})
            const up=CE("button",{type:"button",title:"Move pattern up",disabled:index===0},["↑"])
            const down=CE("button",{type:"button",title:"Move pattern down",disabled:index===patterns.length-1},["↓"])
            const remove=CE("button",{type:"button",title:`Remove ${pattern}`},["×"])
            for(const button of [up,down,remove]){
                stylize(button,{padding:"0 4px",lineHeight:"1.2",minWidth:"0"})
            }
            up.addEventListener("click",()=>this.movePattern(index,index-1))
            down.addEventListener("click",()=>this.movePattern(index,index+1))
            remove.addEventListener("click",()=>this.removePattern(index))
            row.append(formula,up,down,remove)
            const parsed=this.parsePattern(pattern)
            if(!parsed||!this.writtenElementCounts(parsed).size){
                row.title=`Pattern ${pattern} has no readable stoichiometry`
                row.style.borderColor="rgba(255,120,100,0.6)"
            }
            this.patternRows.appendChild(row)
        })
    }

    renderProjectionLevels(){
        if(!this.seriesSummary||!this.seriesLevels){
            return
        }
        this.seriesSummary.textContent=this.patterns().length
            ?`${this.pointTotal} formula${this.pointTotal===1?"":"s"} · ${this.stoichiometricDimensions.length} dimension${this.stoichiometricDimensions.length===1?"":"s"} · cumulative integer-lattice quotients`
            :"Add an ordered pattern to build stoichiometric groups."
        this.seriesLevels.replaceChildren()
        const dimensionCaption=this.stoichiometricDimensions.length
            ?`[${this.stoichiometricDimensions.join(", ")}]`
            :"[]"
        /* ONE FOLDER PER RANK. The levels are cumulative, so rank only grows;
           grouping consecutive levels by rank leaves each rank a single
           collapsible block whose header sits right where the previous rank
           ends. Folding rank 1 therefore reveals rank 2 without scrolling
           through rank 1's groups first. Levels that add no rank (redundant
           patterns) fall into the same folder as their parent rank. */
        const rankFolders=[]
        const rankFolderByRank=new Map()
        for(const level of this.projectionLevels){
            let folder=rankFolderByRank.get(level.rank)
            if(!folder){
                folder={
                    rank:level.rank,
                    dimension:level.lattice.dimension,
                    levels:[],
                    groupCount:0
                }
                rankFolderByRank.set(level.rank,folder)
                rankFolders.push(folder)
            }
            folder.levels.push(level)
            folder.groupCount+=level.groups.length
        }
        for(const rankFolder of rankFolders){
            const folder=CE("details",{className:"sa-rank-folder"},[])
            folder.open=true
            /* L'intitulé du rang est l'en-tête du cadre, pas une ligne de plus
               au même niveau que les groupes: le summary occupe toute la
               largeur du haut du cadre, et les niveaux/groupes vivent en
               dessous, avec leur propre retrait. */
            stylize(folder,{
                display:"flex",
                flexDirection:"column",
                gap:"0",
                padding:"0",
                overflow:"hidden",
                border:"1px solid rgba(255,255,255,0.18)",
                borderRadius:"4px",
                background:"rgba(255,255,255,0.035)"
            })
            const free=Math.max(0,rankFolder.dimension-rankFolder.rank)
            const folderSummary=CE("summary",{},[
                `Rank ${rankFolder.rank}/${rankFolder.dimension} · ${rankFolder.groupCount} group${rankFolder.groupCount===1?"":"s"} · ${free} free dimension${free===1?"":"s"} · ${rankFolder.levels.length} pattern${rankFolder.levels.length===1?"":"s"}`
            ])
            stylize(folderSummary,{
                cursor:"pointer",
                fontWeight:"700",
                fontSize:"1.02em",
                letterSpacing:"0.3px",
                padding:"7px 9px",
                margin:"0",
                background:"rgba(255,255,255,0.09)",
                borderBottom:"1px solid rgba(255,255,255,0.18)"
            })
            folderSummary.addEventListener("mouseenter",()=>{
                folderSummary.style.background="rgba(174,242,46,0.16)"
                this.hoveredRankFolder=rankFolder
                this.publishFolderHover(rankFolder)
                this.refreshPlotHighlight()
            })
            folderSummary.addEventListener("mouseleave",()=>{
                folderSummary.style.background="rgba(255,255,255,0.09)"
                if(this.hoveredRankFolder===rankFolder){
                    this.hoveredRankFolder=null
                    this.publishHover(null)
                    this.refreshPlotHighlight()
                }
            })
            folder.appendChild(folderSummary)
            for(const level of rankFolder.levels){
                const section=CE("section",{className:"sa-series-level"},[])
                stylize(section,{display:"grid",gap:"4px",padding:"6px 9px",borderTop:"1px solid rgba(255,255,255,0.14)"})
                const quotient=level.quotientIndex===null
                    ?"infinite quotient"
                    :`index ${this.formatIntensity(level.quotientIndex)}`
                const heading=CE("div",{},[
                    `After ${level.index+1}: ${level.pattern} · ${level.groups.length} group${level.groups.length===1?"":"s"}`,
                    ` · rank ${level.rank}/${level.lattice.dimension} · ${quotient} · +${level.gainedRank} constraint${level.gainedRank===1?"":"s"}`
                ])
                stylize(heading,{
                    fontWeight:"600",
                    opacity:level.redundant?"0.6":"1"
                })
                section.appendChild(heading)
                if(level.redundant){
                    const warning=CE("div",{},[
                        "This pattern adds no new class: it lies in the cumulative lattice."
                    ])
                    stylize(warning,{fontSize:"0.78em",opacity:"0.7",fontStyle:"italic"})
                    section.appendChild(warning)
                }
                if(!level.groups.length){
                    section.appendChild(CE("div",{},["No formulas in this level."]))
                }
                for(const [groupIndex,group] of level.groups.entries()){
                    const details=CE("details",{},[])
                    stylize(details,{padding:"3px 5px",border:"1px solid rgba(255,255,255,0.12)",borderRadius:"3px",background:"rgba(255,255,255,0.025)"})
                    const parent=group.parentNumber?` · from group ${group.parentNumber}`:""
                    const summary=CE("summary",{},[
                        `Group ${groupIndex+1}${parent} · ${group.formulas.length} formula${group.formulas.length===1?"":"s"} · ΣI ${this.formatIntensity(group.intensity)} · ${group.targetCount} targets`
                    ])
                    stylize(summary,{cursor:"pointer"})
                    details.appendChild(summary)
                    const representative=CE("div",{},[`representative ${dimensionCaption} = [${group.representative.join(", ")}]`])
                    stylize(representative,{
                        fontFamily:"monospace",
                        fontSize:"0.78em",
                        opacity:"0.8",
                        padding:"2px 0 0 0"
                    })
                    details.appendChild(representative)
                    const members=CE("div",{},[])
                    stylize(members,{display:"grid",gap:"3px",padding:"5px 0 2px 8px"})
                    for(const point of group.formulas){
                        const formulaRow=CE("div",{},[])
                        stylize(formulaRow,{display:"grid",gridTemplateColumns:"minmax(0,1fr) auto",gap:"6px",alignItems:"baseline"})
                        const label=CE("span",{},[`${point.notation} · ${point.collection.name}`])
                        stylize(label,{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"})
                        const intensity=CE("span",{},[`I ${this.formatIntensity(point.intensity)}`])
                        stylize(intensity,{fontFamily:"monospace",fontSize:"0.78em",whiteSpace:"nowrap"})
                        formulaRow.append(label,intensity)
                        members.appendChild(formulaRow)
                        if(point.targets.length){
                            const targets=CE("details",{},[])
                            const targetSummary=CE("summary",{},[`${point.targets.length} measured target${point.targets.length===1?"":"s"}`])
                            stylize(targetSummary,{cursor:"pointer",fontSize:"0.8em",opacity:"0.75"})
                            const targetRows=point.targets.map(target=>{
                                const mz=Number.isFinite(target.mz)?target.mz.toFixed(5):"—"
                                const targetIntensity=this.formatIntensity(target.intensity)
                                const error=Number.isFinite(target.errorPpm)?` · ${target.errorPpm.toFixed(2)} ppm`:""
                                return CE("div",{},[`m/z ${mz} · I ${targetIntensity}${error}`])
                            })
                            stylize(targets,{paddingLeft:"12px"})
                            targets.append(targetSummary,...targetRows)
                            members.appendChild(targets)
                        }
                    }
                    details.appendChild(members)
                    /* Survol d'un groupe : les points qui lui appartiennent
                       sont entourés d'un halo dans la vue 3D. */
                    details.addEventListener("mouseenter",()=>{
                        this.hoveredSeriesGroup=group
                        this.hoveredSeriesLevel=level
                        this.publishGroupHover(level,group,level.rank)
                        this.refreshPlotHighlight()
                    })
                    details.addEventListener("mouseleave",()=>{
                        if(this.hoveredSeriesGroup===group){
                            this.hoveredSeriesGroup=null
                            this.hoveredSeriesLevel=null
                            this.publishHover(null)
                            this.refreshPlotHighlight()
                        }
                    })
                    if((level?.rank??0)>=1){
                        const fit=this.fitMapForRank(level.rank).get(group.key)??null
                        details.appendChild(this.renderGroupFit(fit))
                    }
                    section.appendChild(details)
                }
                folder.appendChild(section)
            }
            this.seriesLevels.appendChild(folder)
        }
    }

    rankOneLevel(){
        return this.projectionLevels.find(level=>level.rank===1&&level.gainedRank>0)??null
    }

    fitConfig(rank=1){
        const byRank=this.parameters.fit?.byRank??{}
        return byRank[String(rank)]??(rank>1
            /* les rangs supérieurs vivent sur la grille (i,j): le modèle 2D
               est le seul disponible, pas de Poisson limit (le kernel 2D
               n'expose ni alpha ni mu). */
            ?{model:"flory_schulz_2d",distribution:"number",variance:"poisson"}
            :{model:"flory_schulz",poisson_limit:true,N:1e9,distribution:"number",variance:"poisson"})
    }

    saveFitConfig(rank,patch){
        if(!this.parameters.fit||typeof this.parameters.fit!=="object") this.parameters.fit={}
        if(!this.parameters.fit.byRank||typeof this.parameters.fit.byRank!=="object") this.parameters.fit.byRank={}
        this.parameters.fit.byRank[String(rank)]={...this.fitConfig(rank),...patch}
        /* The metrics change scale with the model/distribution: an old bound
           measured on AICc says nothing about a new RMSE, so the numeric
           bounds are dropped (the chosen metric is kept). Removing only the
           fits of the rank being re-configured keeps rank-one results intact
           when the user tunes the rank-two model. */
        const quality=this.qualityFilterConfig()
        this.parameters.fit.quality={...quality,min:null,max:null}
        this.fitResults=this.fitResults.filter(result=>(result.rank??1)!==rank)
        this.fitRevision++
        this.fitInProgress=false
        this.renderFitControls()
        this.refreshRankCubes()
        this.origin?.saveSessionSoon?.()
    }

    /* A [min,max] on the number of measured points (repeat indices) a group
       must have before it is fitted. Defaults to at least one point and no
       upper bound; `null` max means open. */
    pointsFilterConfig(){
        const points=this.parameters.fit?.points
        const source=points&&typeof points==="object"?points:{}
        const parse=value=>value===null||value===undefined||!Number.isFinite(Number(value))
            ?null:Math.max(0,Math.floor(Number(value)))
        let min=parse(source.min)
        let max=parse(source.max)
        if(min===null) min=1
        if(max!==null&&min>max) [min,max]=[max,min]
        return {min,max}
    }

    savePointsFilter(patch){
        const next={...this.pointsFilterConfig(),...patch}
        this.parameters.fit={...(this.parameters.fit??{}),points:next}
        this.origin?.saveSessionSoon?.()
        this.renderFitControls()
    }

    /* The fit-quality metrics the distribution fit already reports. The
       direction is informational (shown in the dropdown); the filter itself
       is a plain [min,max] on the chosen value. */
    qualityMetrics(){
        return [
            {key:"rmse",label:"RMSE",better:"lower"},
            {key:"sse",label:"SSE",better:"lower"},
            {key:"chi2",label:"χ²",better:"lower"},
            {key:"chi2Red",label:"χ²red",better:"lower"},
            {key:"pValue",label:"p-value",better:"higher"},
            {key:"r2",label:"R²",better:"higher"},
            {key:"aic",label:"AIC",better:"lower"},
            {key:"aicc",label:"AICc",better:"lower"},
            {key:"bic",label:"BIC",better:"lower"}
        ]
    }

    qualityFilterConfig(){
        const quality=this.parameters.fit?.quality
        const source=quality&&typeof quality==="object"?quality:{}
        const keys=this.qualityMetrics().map(metric=>metric.key)
        const finite=value=>value!==null&&value!==undefined&&Number.isFinite(Number(value))
        return {
            metric:keys.includes(source.metric)?source.metric:"rmse",
            min:finite(source.min)?Number(source.min):null,
            max:finite(source.max)?Number(source.max):null
        }
    }

    saveQualityFilter(patch,{rebuild=false}={}){
        const next={...this.qualityFilterConfig(),...patch}
        this.parameters.fit={...(this.parameters.fit??{}),quality:next}
        this.origin?.saveSessionSoon?.()
        if(rebuild){
            this.renderFitControls()
        }else{
            this.renderFitPlots()
        }
    }

    qualityValue(result,metric){
        const value=Number(result?.[metric])
        return Number.isFinite(value)?value:null
    }

    applyQualityFilter(results,filter){
        const {metric,min,max}=filter
        if(!Number.isFinite(min)&&!Number.isFinite(max)){
            return results
        }
        return results.filter(result=>{
            const value=this.qualityValue(result,metric)
            if(value===null) return false
            if(Number.isFinite(min)&&value<min) return false
            if(Number.isFinite(max)&&value>max) return false
            return true
        })
    }

    filteredSuccessfulFits(){
        const successful=this.fitResults.filter(result=>!result.error)
        return this.applyQualityFilter(successful,this.qualityFilterConfig())
    }

    qualityStep(span){
        if(!(span>0)) return "any"
        const step=Math.pow(10,Math.floor(Math.log10(span))-2)
        return Number.isFinite(step)&&step>0?String(step):"any"
    }

    /* A dual-thumb range slider (min/max) on the chosen quality metric. Built
       by hand because HTML has no range input with two thumbs; the two native
       ranges are stacked and their transparent tracks share one painted track,
       which is the same construction the XY-plot node uses. */
    qualityFilterBlock(successful){
        const metrics=this.qualityMetrics()
        const filter=this.qualityFilterConfig()
        const metric=metrics.find(item=>item.key===filter.metric)??metrics[0]
        const box=CE("div",{className:"sa-quality-filter"},[])
        stylize(box,{display:"grid",gap:"4px",paddingTop:"5px",borderTop:"1px solid rgba(255,255,255,0.14)"})
        const heading=CE("div",{},["Quality filter"])
        stylize(heading,{fontWeight:"600"})
        const metricRow=CE("div",{},[])
        stylize(metricRow,{display:"grid",gridTemplateColumns:"auto minmax(0,1fr)",gap:"6px",alignItems:"center"})
        const metricSelect=CE("select",{title:"Quality metric used to filter the fitted groups"},[])
        for(const item of metrics){
            metricSelect.appendChild(CE("option",{value:item.key},[
                `${item.label} · ${item.better==="higher"?"higher":"lower"} is better`
            ]))
        }
        metricSelect.value=filter.metric
        metricSelect.addEventListener("change",()=>{
            this.saveQualityFilter({metric:metricSelect.value,min:null,max:null},{rebuild:true})
        })
        metricRow.append(CE("label",{},["Metric"]),metricSelect)
        box.append(heading,metricRow)

        const values=successful
            .map(result=>this.qualityValue(result,filter.metric))
            .filter(value=>value!==null)
        if(values.length<2){
            /* A single (or no) fitted value cannot form a range: drop any stored
               bounds so a lone fit is not hidden by a stale filter. */
            if(values.length===1&&(Number.isFinite(filter.min)||Number.isFinite(filter.max))){
                this.parameters.fit={...(this.parameters.fit??{}),quality:{metric:filter.metric,min:null,max:null}}
            }
            const note=CE("div",{},[
                values.length
                    ?"A single fitted value: no range to filter."
                    :"Run a fit to filter by quality."
            ])
            stylize(note,{opacity:"0.6",fontSize:"0.95em"})
            box.appendChild(note)
            return box
        }

        let loBound=Math.min(...values)
        let hiBound=Math.max(...values)
        if(!(hiBound>loBound)){
            const padding=Math.abs(loBound)*0.1||1
            loBound-=padding
            hiBound+=padding
        }
        const clamp=value=>Math.min(Math.max(value,loBound),hiBound)
        const initMin=Number.isFinite(filter.min)?clamp(filter.min):loBound
        const initMax=Number.isFinite(filter.max)?clamp(filter.max):hiBound
        /* The metric's data range moves as fits are added/removed. Keep stored
           bounds inside the current range so a stale value cannot silently hide
           every group while the slider thumb sits at the edge. */
        const adjusted={}
        if(Number.isFinite(filter.min)&&filter.min!==initMin) adjusted.min=initMin
        if(Number.isFinite(filter.max)&&filter.max!==initMax) adjusted.max=initMax
        if(Object.keys(adjusted).length){
            this.parameters.fit={...(this.parameters.fit??{}),quality:{...filter,...adjusted}}
        }
        const step=this.qualityStep(hiBound-loBound)
        const rangeRow=CE("div",{},[])
        stylize(rangeRow,{display:"grid",gridTemplateColumns:"auto minmax(0,1fr)",gap:"6px",alignItems:"center"})
        const rangeLabel=CE("span",{},["Range"])
        stylize(rangeLabel,{fontSize:"0.85em"})
        const sliders=CE("div",{},[])
        stylize(sliders,{position:"relative",height:"1.6em",minWidth:"0",overflow:"hidden"})
        const track=CE("div",{},[])
        stylize(track,{
            position:"absolute",left:"0",right:"0",top:"50%",height:"4px",
            transform:"translateY(-50%)",borderRadius:"2px",background:"rgba(255,255,255,0.25)"
        })
        const fill=CE("div",{},[])
        stylize(fill,{
            position:"absolute",top:"50%",height:"4px",transform:"translateY(-50%)",
            borderRadius:"2px",background:"#3498db",pointerEvents:"none"
        })
        const lowInput=CE("input",{
            type:"range",min:String(loBound),max:String(hiBound),step,value:String(initMin)
        },[])
        const highInput=CE("input",{
            type:"range",min:String(loBound),max:String(hiBound),step,value:String(initMax)
        },[])
        for(const thumb of [lowInput,highInput]){
            thumb.classList.add("dual")
            stylize(thumb,{position:"absolute",inset:"0",width:"100%",background:"transparent",pointerEvents:"none"})
        }
        const paint=()=>{
            const a=Number(lowInput.value)
            const b=Number(highInput.value)
            const lowPct=((Math.min(a,b)-loBound)/(hiBound-loBound))*100
            const highPct=((Math.max(a,b)-loBound)/(hiBound-loBound))*100
            stylize(fill,{left:`${lowPct}%`,width:`${Math.max(0,highPct-lowPct)}%`})
            lowInput.style.zIndex=a<=b?"3":"2"
            highInput.style.zIndex=a<=b?"2":"3"
        }
        const numbersRow=CE("div",{},[])
        stylize(numbersRow,{
            display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1fr)",
            gap:"4px",minWidth:"0",gridColumn:"1 / -1"
        })
        const lowNumber=CE("input",{
            type:"number",step:"any",value:String(initMin),title:`${metric.label} lower bound`
        },[])
        const highNumber=CE("input",{
            type:"number",step:"any",value:String(initMax),title:`${metric.label} upper bound`
        },[])
        stylize(lowNumber,{width:"100%"})
        stylize(highNumber,{width:"100%"})
        numbersRow.append(lowNumber,highNumber)
        const parseOk=value=>value!==""&&value!=="-"&&Number.isFinite(Number(value))
        const apply=(a,b,from)=>{
            a=Number(a); b=Number(b)
            if(!Number.isFinite(a)||!Number.isFinite(b)) return
            if(a>b) [a,b]=[b,a]
            a=clamp(a); b=clamp(b)
            lowInput.value=String(a)
            highInput.value=String(b)
            if(from!=="numbers"){
                lowNumber.value=String(a)
                highNumber.value=String(b)
            }
            paint()
            this.saveQualityFilter({metric:filter.metric,min:a,max:b})
        }
        const commitNumbers=()=>{
            if(!parseOk(lowNumber.value)||!parseOk(highNumber.value)) return
            apply(lowNumber.value,highNumber.value,"numbers")
            lowNumber.value=String(Number(lowInput.value))
            highNumber.value=String(Number(highInput.value))
            this.renderFitControls()
        }
        lowInput.addEventListener("input",()=>apply(lowInput.value,highInput.value,"sliders"))
        highInput.addEventListener("input",()=>apply(lowInput.value,highInput.value,"sliders"))
        /* On release, rebuild the controls so the fit-group dropdown lists the
           same filtered set as the map (during the drag the map already updates
           live, but rebuilding then would fight the gesture). */
        lowInput.addEventListener("change",()=>this.renderFitControls())
        highInput.addEventListener("change",()=>this.renderFitControls())
        lowNumber.addEventListener("change",commitNumbers)
        highNumber.addEventListener("change",commitNumbers)
        sliders.append(track,fill,lowInput,highInput)
        rangeRow.append(rangeLabel,sliders)
        box.append(rangeRow,numbersRow)
        paint()
        return box
    }

    renderFitControls(){
        if(!this.fitControls) return
        this.fitPlot?.dispose?.()
        this.parameterPlot?.dispose?.()
        this.fitPlot=null
        this.parameterPlot=null
        this.fitControls.replaceChildren()
        stylize(this.fitControls,{
            display:"grid",gap:"5px",padding:"5px 6px",
            border:"1px solid rgba(255,255,255,0.14)",borderRadius:"4px",
            background:"rgba(255,255,255,0.025)",fontSize:"0.82em"
        })
        const heading=CE("div",{},["Model fit"])
        stylize(heading,{fontWeight:"600"})
        const ranks=(this.projectionLevels??[])
            .map(level=>level.rank)
            .filter((rank,index,all)=>rank>=1&&all.indexOf(rank)===index)
            .sort((left,right)=>left-right)
        if(!ranks.length){
            const note=CE("div",{},["Add ordered patterns to build a rank series to fit."])
            stylize(note,{opacity:"0.65",lineHeight:"1.3"})
            this.fitControls.append(heading,note)
            return
        }
        const storedRank=Number(this.parameters.fit?.selectedRank)
        const rank=ranks.includes(storedRank)?storedRank:1
        const level=this.rankLevel(rank)
        const config=this.fitConfig(rank)
        const successfulFits=this.fitResultsForRank(rank).filter(result=>!result.error)
        const groupPointCounts=level.groups.map(group=>{
            const data=rank===1
                ?this.fitPointsForGroup(level,group)
                :level.vectors?.length>1?this.fitPointsForGroup2D(level,group):null
            return data?.x?.length??data?.xi?.length??0
        })
        const maxGroupPoints=groupPointCounts.length?Math.max(...groupPointCounts):0
        const field=(labelText,control)=>{
            const row=CE("div",{},[])
            stylize(row,{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,1.2fr)",gap:"6px",alignItems:"center"})
            row.append(CE("label",{},[labelText]),control)
            return row
        }
        const rankSelect=CE("select",{title:"Rank whose groups are fitted"},[])
        for(const candidate of ranks){
            rankSelect.appendChild(CE("option",{value:String(candidate)},
                [candidate===1?"1 · discrete curve":`${candidate} · (i,j) grid`]))
        }
        rankSelect.value=String(rank)
        rankSelect.addEventListener("change",()=>{
            this.parameters.fit={...(this.parameters.fit??{}),selectedRank:Number(rankSelect.value)}
            this.origin?.saveSessionSoon?.()
            this.renderFitControls()
        })
        const model=CE("select",{},[])
        const models=rank===1
            ?[["wesslau","Weßlau"],["flory_schulz","Flory–Schulz"],["schulz_zimm","Schulz–Zimm"]]
            :[["flory_schulz_2d","Flory–Schulz 2D"],["wesslau_2d","Weßlau 2D"],
                ["bivariate_normal_2d","Bivariate normal 2D"]]
        for(const [value,label] of models){
            model.appendChild(CE("option",{value},[label]))
        }
        model.value=config.model
        model.addEventListener("change",()=>this.saveFitConfig(rank,{model:model.value}))
        this.fitControls.append(heading,field("Rank",rankSelect),field("Distribution",model))
        if(config.model==="wesslau"){
            this.fitControls.appendChild(this.checkboxRow("Poisson limit",config.poisson_limit!==false,checked=>
                this.saveFitConfig(rank,{poisson_limit:checked})
            ))
            if(config.poisson_limit===false){
                const trials=CE("input",{type:"number",min:"1",step:"any"},[])
                trials.value=String(config.N??1e9)
                trials.addEventListener("change",()=>this.saveFitConfig(rank,{N:Math.max(1,Number(trials.value)||1e9)}))
                this.fitControls.appendChild(field("N trials",trials))
            }
        }else if(config.model==="flory_schulz"){
            const distribution=CE("select",{},[])
            distribution.append(CE("option",{value:"number"},["Number fraction"]),CE("option",{value:"mass"},["Mass fraction"]))
            distribution.value=config.distribution??"number"
            distribution.addEventListener("change",()=>this.saveFitConfig(rank,{distribution:distribution.value}))
            this.fitControls.appendChild(field("Flory form",distribution))
        }
        const variance=CE("select",{title:"Observation variance used to weight the fit and report χ²"},[])
        variance.append(
            CE("option",{value:"poisson"},["Poisson (σ²=ŷ)"]),
            CE("option",{value:"neyman"},["Neyman (σ²=y)"]),
            CE("option",{value:"unit"},["Unit (unweighted)"])
        )
        variance.value=config.variance??"poisson"
        variance.addEventListener("change",()=>this.saveFitConfig(rank,{variance:variance.value}))
        this.fitControls.appendChild(field("Noise model",variance))
        const note=CE("div",{},rank===1
            ?`X is the repeat index; mass unit is derived from ${level.pattern}.`
            :`The grid spans repeats along ${level.patternTexts.join(", ")}; intensities are summed per (i,j) cell.`)
        stylize(note,{opacity:"0.6",fontSize:"0.92em"})
        this.fitControls.appendChild(note)
        const pointsFilter=this.pointsFilterConfig()
        const fitButton=CE("button",{type:"button",disabled:this.fitInProgress},
            [this.fitInProgress?"Fitting…":`Fit rank-${rank} groups`])
        stylize(fitButton,{padding:"3px 6px"})
        fitButton.addEventListener("click",()=>this.fitRank(rank))
        const pointInput=(placeholder,value,title)=>CE("input",{
            type:"number",min:"0",step:"1",value:value===null?"":String(value),placeholder,title
        },[])
        const pointsMin=pointInput("min",pointsFilter.min,"Minimum measured points in a group")
        const defaultMax=Math.max(maxGroupPoints,pointsFilter.min??1)
        const pointsMaxValue=pointsFilter.max===null?defaultMax:Math.min(pointsFilter.max,defaultMax)
        const pointsMax=pointInput("max",pointsMaxValue,"Maximum measured points in a group")
        stylize(pointsMin,{width:"3.6em"})
        stylize(pointsMax,{width:"3.6em"})
        const parsePointBound=value=>value===""||value==="-"||!Number.isFinite(Number(value))
            ?null:Math.max(0,Math.floor(Number(value)))
        const commitPoints=()=>this.savePointsFilter({
            min:parsePointBound(pointsMin.value),
            max:parsePointBound(pointsMax.value)
        })
        pointsMin.addEventListener("change",commitPoints)
        pointsMax.addEventListener("change",commitPoints)
        const pointsLabel=CE("span",{},["Points"])
        stylize(pointsLabel,{fontSize:"0.85em",opacity:"0.8"})
        const pointsDash=CE("span",{},["–"])
        const pointsRow=CE("div",{},[pointsLabel,pointsMin,pointsDash,pointsMax])
        stylize(pointsRow,{display:"flex",gap:"4px",alignItems:"center",minWidth:"0"})
        const fitRow=CE("div",{},[fitButton,pointsRow])
        stylize(fitRow,{display:"flex",gap:"8px",alignItems:"center",flexWrap:"wrap"})
        this.fitControls.appendChild(fitRow)
        this.fitControls.appendChild(this.qualityFilterBlock(successfulFits))
        this.renderParameterMap()
        this.renderRankTables()
    }

    /* ② le param map d'inspection vit dans le widget droit, au-dessus des
       tables. C'est le Plot2D X/Y sélectionnables + toggles log; hover
       prévisualise le groupe, clic l'épingle. */
    renderParameterMap(){
        if(!this.paramMapHost) return
        this.parameterPlot?.dispose?.()
        this.parameterPlot=null
        this.paramMapHost.replaceChildren()
        stylize(this.paramMapHost,{
            display:"grid",gap:"5px",padding:"5px 6px",
            border:"1px solid rgba(255,255,255,0.14)",borderRadius:"4px",
            background:"rgba(255,255,255,0.025)",fontSize:"0.82em"
        })
        const parameterHeading=CE("div",{},["Group parameter map"])
        stylize(parameterHeading,{fontWeight:"600"})
        this.paramMapHost.appendChild(parameterHeading)
        const axesRow=CE("div",{},[])
        stylize(axesRow,{display:"grid",gridTemplateColumns:"auto minmax(0,1fr) auto auto minmax(0,1fr) auto",gap:"4px",alignItems:"center"})
        this.parameterXSelect=this.parameterAxisSelect("x")
        this.parameterYSelect=this.parameterAxisSelect("y")
        axesRow.append(
            CE("label",{},["X"]),this.parameterXSelect,this.parameterScaleToggle("x"),
            CE("label",{},["Y"]),this.parameterYSelect,this.parameterScaleToggle("y")
        )
        this.paramMapHost.appendChild(axesRow)
        this.parameterChartHost=CE("div",{className:"sa-parameter-chart"},[])
        stylize(this.parameterChartHost,{width:"100%",height:"190px",minWidth:"0",borderTop:"1px solid rgba(255,255,255,0.08)"})
        this.paramMapHost.appendChild(this.parameterChartHost)
        this.fitViewStatus=CE("div",{},[])
        stylize(this.fitViewStatus,{fontSize:"0.76em",opacity:"0.7",minHeight:"1.2em"})
        this.paramMapHost.appendChild(this.fitViewStatus)
        this.renderFitPlots()
    }

    /* ③ la table de groupes par rang, tout en bas du widget droit. UN dossier
       pliable par rang (comme le dialog le faisait pour les séries), contenant
       une VirtualSortTable: colonnes de base (numéro, nombre de formules,
       intensité cumulée, nombre de cibles) puis, une fois un fit réussi, le
       modèle, ses paramètres (qui dépendent du modèle) et la métrique de
       qualité choisie dans le bloc de filtre qualité — rebuilder ici la vue
       fait suivre la colonne à la métrique. La fenêtre de lignes est
       virtualisée (~10), chaque en-tête de colonne trie. */
    renderRankTables(){
        if(!this.rankTablesHost) return
        for(const table of this.rankTables?.values()??[]) table?.dispose?.()
        this.rankTablesHost.replaceChildren()
        stylize(this.rankTablesHost,{display:"grid",gap:"5px",alignContent:"start"})
        const metric=this.qualityFilterConfig().metric
        const metricDef=QUALITY_METRICS.find(entry=>entry.key===metric)??QUALITY_METRICS[0]
        const hasFits=this.fitResults.some(result=>!result.error)
        const ranks=[]
        for(const level of this.projectionLevels??[]){
            if(level?.rank>=1&&!ranks.includes(level.rank)) ranks.push(level.rank)
        }
        this.rankTables=new Map()
        this.rankPinAllInputs=new Map()
        if(!ranks.length){
            const empty=CE("div",{},["Add ordered patterns to build rank groups."])
            stylize(empty,{fontSize:"0.8em",opacity:"0.6",padding:"4px 6px"})
            this.rankTablesHost.appendChild(empty)
            return
        }
        for(const rank of ranks){
            const level=this.rankLevel(rank)
            if(!level?.groups?.length) continue
            const fitByGroupKey=this.fitMapForRank(rank)
            const columns=rankColumns({
                hasFits:hasFits&&fitByGroupKey.size,
                metricDef,
                qualityMetric:metricDef.key
            })
            const details=CE("details",{className:"sat-rank"},[])
            details.open=rank===1
            const summary=CE("summary",{className:"sat-rank-head"},[])
            const caret=CE("span",{className:"caret"},["▾"])
            const name=CE("span",{className:"sat-rank-name"},[`Rank ${rank}`])
            const count=CE("span",{className:"sat-rank-count"},[
                `${level.groups.length} group${level.groups.length===1?"":"s"}`
            ])
            summary.append(caret,name,count)
            /* LA COCHE « TOUT / DÉCOCHER TOUT » DE LA BARRE DE TITRE. Le summary
               d'un <details> est le titre du rang : c'est ici que vit le
               basculement global, à côté du caret, du nom et du compte. Un
               label (pas un input nu) agrandit la cible de clic, et
               stopPropagation fait que cocher n'ouvre pas le <details>. */
            const pinAll=CE("label",{className:"sat-pin-all",title:"Épingler / détacher tous les groupes de ce rang dans les cubes"})
            const pinAllInput=CE("input",{type:"checkbox",className:"sat-pin-all-box"})
            pinAllInput.addEventListener("click",event=>event.stopPropagation())
            pinAllInput.addEventListener("change",()=>this.setAllPinned(rank,level,pinAllInput.checked))
            pinAll.appendChild(pinAllInput)
            summary.append(pinAll)
            this.rankPinAllInputs.set(rank,pinAllInput)
            this.stampPinAllInput(pinAllInput,rank)
            details.appendChild(summary)
            const body=CE("div",{className:"sat-rank-body"},[])
            details.appendChild(body)
            const rows=rankTableRows(level,{fitByGroupKey,qualityMetric:metricDef.key})
            /* LE TRI STOCKÉ DU RANG. Le rebuild de cette table tomberait sinon
               sur le tri par défaut (groupNumber) pour retrouver l'ordre dans
               lequel elle apparaît — on re-stampe le tri mémorisé pour que la
               liste ET les cubes suivent l'utilisateur. Si la colonne triée
               n'existe plus (métrique changée), on efface l'entrée : la table
               retombe sur son tri par défaut et les cubes sur rankGroupOrder,
               les deux vues restant d'accord. */
            const storedSort=this.parameters.rankSort?.[rank]
            const storedSortValid=!!storedSort?.key
                &&columns.some(column=>column.key===storedSort.key)
            if(!storedSortValid&&this.parameters.rankSort){
                delete this.parameters.rankSort[rank]
            }
            const table=new VirtualTable({
                rowHeight:30,
                columns,
                rows,
                sort:storedSortValid?storedSort:null,
                classes:RANK_TABLE_CLASSES,
                rowClass:rankRowClass,
                rowKey:row=>row?.group?.key,
                rowData:row=>({groupKey:row?.group?.key??""}),
                tieBreak:(left,right)=>left.groupNumber-right.groupNumber,
                maxVisibleRows:10,
                onSort:(key,descending)=>this.setRankSort(rank,key,descending),
                onHover:row=>{
                    if(!row?.group) return
                    this.hoveredSeriesGroup=row.group
                    this.hoveredSeriesLevel=level
                    this.publishGroupHover(level,row.group,rank)
                    this.refreshPlotHighlight()
                },
                onLeave:()=>{
                    if(!this.hoveredSeriesGroup) return
                    this.hoveredSeriesGroup=null
                    this.hoveredSeriesLevel=null
                    this.publishHover(null)
                    this.refreshPlotHighlight()
                },
                /* LA COCHE DU VERROU D'UN GROUPE : pingler = il reste surligné
                   dans les cubes même sans survol. `isChecked` est relu à chaque
                   recyclage de rangée, donc les coches suivent les tris et les
                   reconstructions. */
                selection:{
                    isChecked:row=>this.isGroupPinned(rank,row?.group?.key),
                    onToggle:(row,checked)=>this.setGroupPinned(rank,row?.group?.key,checked),
                    checkedClass:"pinned",
                    headerTitle:"Pin the group from its row to keep it highlighted in the cubes",
                    itemTitle:"Keep this group highlighted in the 3D cubes"
                }
            })
            body.appendChild(table.element)
            this.rankTablesHost.appendChild(details)
            this.rankTables.set(rank,table)
        }
    }

    fitGroupSelect(){
        const select=CE("select",{className:"sa-fit-group-select"},[])
        const available=this.fitResults.filter(result=>!result.error)
        const rank=this.selectedFitRank()
        const successful=this.filteredSuccessfulFits()
            .filter(result=>(result.rank??1)===rank)
        if(!successful.length){
            select.appendChild(CE("option",{value:""},[
                this.fitInProgress
                    ?"Fitting groups…"
                    :available.length
                        ?"No fit passes the quality filter"
                        :"Run a fit to inspect groups"
            ]))
            select.disabled=true
        }else{
            successful.forEach(result=>select.appendChild(CE("option",{value:this.fitKeyOf(result)},[
                `Rank ${result.rank??1} · Group ${result.groupIndex} · ${result.model}`
            ])))
            const selected=successful
                .find(result=>this.fitKeyOf(result)===this.selectedFitGroupKey)??successful[0]
            this.selectedFitGroupKey=this.fitKeyOf(selected)
            select.value=this.fitKeyOf(selected)
            select.addEventListener("change",()=>{
                this.selectedFitGroupKey=select.value
                this.hoveredFitGroupKey=null
                this.renderFitPlots()
                this.refreshPlotHighlight()
            })
        }
        stylize(select,{minWidth:"0",padding:"2px 4px"})
        return select
    }

    parameterNamesForModel(model){
        const parameters=model==="wesslau"?["alpha","mu","amplitude"]
            :model==="flory_schulz_2d"?["a","b","amplitude"]
                :model==="wesslau_2d"?["alphaI","muI","alphaJ","muJ","rho","amplitude"]
                    :model==="bivariate_normal_2d"?["muI","sigmaI","muJ","sigmaJ","rho","amplitude"]
                        :model==="flory_schulz"?["a","amplitude"]
                            :["z","Mn","amplitude"]
        return [...parameters,...this.qualityParameterNames()]
    }

    /* Fit-quality values usable as parameter-map axes. Stored at the top level
       of a fit result (not under `parameters`). Every output of the fit — raw
       statistics AND information criteria — is available so the map can plot
       any one against any other. */
    qualityParameterNames(){
        return ["chi2","chi2Red","pValue","r2","rmse","sse","aic","aicc","bic","iterations","dropped"]
    }

    parameterLabel(name){
        const labels={r2:"R²",chi2:"χ²",chi2Red:"χ²red",pValue:"p-value",
            rmse:"RMSE",sse:"SSE",aic:"AIC",aicc:"AICc",bic:"BIC",
            iterations:"Iterations",dropped:"Dropped points"}
        return labels[name]??name
    }

    /* La couleur d'un groupe dans les vues de fit = la couleur de sa tranche
       dans le cube de SON rang. Comme les rangs n'ont ni les mêmes groupes ni
       le même ordre d'affichage des tranches, la map est indexée par la clé
       composite `rank|groupKey` et reconstruite pour chaque rang fitté. */
    groupSliceMap(){
        const slices=new Map()
        for(const result of this.fitResults){
            if(result?.error) continue
            const rank=result.rank??1
            const level=this.rankLevel(rank)
            if(!level?.groups?.length) continue
            const order=rankGroupOrder(level)
            for(let p=0;p<order.length;p++){
                const group=level.groups[order[p]]
                if(group?.key) slices.set(`${rank}|${group.key}`,{group,z:p+1,rank})
            }
        }
        return slices
    }

    groupSliceColor(result){
        const entry=this.groupSliceMap().get(this.fitKeyOf(result))
        return cascadeGroupColor(entry?.group??result,entry?.z??result?.groupIndex??1)
    }

    parameterValue(result,name){
        const value=this.qualityParameterNames().includes(name)
            ?result?.[name]
            :result?.parameters?.[name]
        if(value===null||value===undefined) return null
        const number=Number(value)
        return Number.isFinite(number)?number:null
    }

    qualitySummary(result){
        const r2=this.parameterValue(result,"r2")
        const chi2=this.parameterValue(result,"chi2Red")
        const pValue=this.parameterValue(result,"pValue")
        const pText=pValue===null?"n/a":(pValue<1e-4?pValue.toExponential(2):pValue.toFixed(4))
        return `R² ${r2===null?"n/a":r2.toFixed(4)} · χ²red ${chi2===null?"n/a":this.formatIntensity(chi2)} · p ${pText}`
    }

    parameterAxisSelect(axis){
        const select=CE("select",{},[])
        const rank=this.selectedFitRank()
        const config=this.fitConfig(rank)
        const names=this.parameterNamesForModel(config.model)
        const qualityNames=this.qualityParameterNames()
        /* Des <optgroup> pour séparer ce qui décrit la COURBE (les paramètres
           du modèle, qui changent avec le modèle choisi) de ce qui décrit son
           QUALITÉ (les statistiques de sortie du fit, comparables d'un modèle à
           l'autre). Le map peut tracer n'importe quel élément contre n'importe
           quel autre: un paramètre vs un autre, une stat vs une stat, etc. */
        const addGroup=(label,items)=>{
            if(!items.length) return
            const group=CE("optgroup",{label},[])
            items.forEach(name=>group.appendChild(CE("option",{value:name},[this.parameterLabel(name)])))
            select.appendChild(group)
        }
        addGroup("Curve parameters",names.filter(name=>!qualityNames.includes(name)))
        addGroup("Goodness of fit",["chi2","chi2Red","pValue","r2","rmse","sse"])
        addGroup("Information criteria",["aic","aicc","bic"])
        addGroup("Runtime",["iterations","dropped"])
        const fallback=axis==="x"?(config.parameterX??names[0]):(config.parameterY??names[1]??names[0])
        select.value=names.includes(fallback)?fallback:names[0]
        select.addEventListener("change",()=>this.setParameterAxis(axis,select.value))
        stylize(select,{minWidth:"0",padding:"2px 4px"})
        return select
    }

    /* Les axes et échelles de la param-map sont stockés dans la config du rang
       AFFICHÉ (selectedFitRank) — la même config que renderFitPlots lit pour
       choisir les noms de courbes. Sans ça, régler l'axe du rang 2 muterait la
       config du rang 1. */
    setParameterAxis(axis,value){
        const key=axis==="x"?"parameterX":"parameterY"
        const rank=this.selectedFitRank()
        if(!this.parameters.fit?.byRank){
            this.parameters.fit={...(this.parameters.fit??{}),byRank:{}}
        }
        this.parameters.fit.byRank[String(rank)]={...this.fitConfig(rank),[key]:value}
        this.origin?.saveSessionSoon?.()
        this.renderFitPlots()
    }

    setParameterScale(axis,log){
        const key=axis==="x"?"parameterXLog":"parameterYLog"
        const rank=this.selectedFitRank()
        if(!this.parameters.fit?.byRank){
            this.parameters.fit={...(this.parameters.fit??{}),byRank:{}}
        }
        this.parameters.fit.byRank[String(rank)]={...this.fitConfig(rank),[key]:!!log}
        this.origin?.saveSessionSoon?.()
        this.renderFitPlots()
    }

    parameterScaleToggle(axis){
        const key=axis==="x"?"parameterXLog":"parameterYLog"
        const checked=this.fitConfig(this.selectedFitRank())[key]===true
        const input=CE("input",{type:"checkbox",checked,title:`Logarithmic ${axis.toUpperCase()} axis`},[])
        input.addEventListener("change",()=>this.setParameterScale(axis,input.checked))
        const text=CE("span",{},["log"])
        stylize(text,{fontSize:"0.8em",opacity:"0.8"})
        const wrap=CE("label",{},[input,text])
        stylize(wrap,{display:"inline-flex",gap:"2px",alignItems:"center",cursor:"pointer"})
        return wrap
    }

    fitPointsForGroup(level,group){
        const generator=level.vectors[0]
        const axis=generator.findIndex(value=>value!==0)
        if(axis<0) return null
        const coefficients=group.formulas.map(point=>
            (point.stoichiometry[axis]-group.representative[axis])/generator[axis]
        )
        if(coefficients.some(value=>!Number.isSafeInteger(Math.round(value))||Math.abs(value-Math.round(value))>1e-8)) return null
        const firstIndex=coefficients.reduce((minimum,value)=>Math.min(minimum,Math.round(value)),Infinity)
        const pattern=this.parsePattern(level.patternTexts[0])
        const massUnit=Math.abs(Number(pattern?.mass))
        const basePoint=group.formulas[coefficients.findIndex(value=>Math.round(value)===firstIndex)]
        const baseMass=Number(basePoint?.formula?.mass)
        if(!(massUnit>0)||!Number.isFinite(baseMass)) return null
        const m0=Math.max(1e-6,baseMass-massUnit)
        const intensityByIndex=new Map()
        group.formulas.forEach((point,index)=>{
            const x=Math.round(coefficients[index])-firstIndex+1
            for(const target of point.targets){
                if(Number.isFinite(target.intensity)&&target.intensity>=0){
                    intensityByIndex.set(x,(intensityByIndex.get(x)??0)+target.intensity)
                }
            }
        })
        const points=[...intensityByIndex].map(([x,y])=>({x,y}))
        points.sort((left,right)=>left.x-right.x)
        return {x:Float64Array.from(points,point=>point.x),y:Float64Array.from(points,point=>point.y),m0,massUnit}
    }

    /* La grille (i,j) d'un groupe de rang ≥ 2 : chaque formule se décompose sur
       la base génératrice du niveau (level.vectors). On résout l'identité
       `diff = i·u + j·v` sur une paire d'axes où u,v sont indépendants; si la
       décomposition n'est pas entière (treillis non primitif), le groupe n'a
       pas de grille exploitable et on renvoie null. */
    fitPointsForGroup2D(level,group){
        const pairs=groupRepeatIndices2D(level,group)
        if(!pairs) return null
        const pattern=this.parsePattern(level.patternTexts[0])
        const massUnit=Math.abs(Number(pattern?.mass))
        const basePoint=group.formulas[0]
        const baseMass=Number(basePoint?.formula?.mass)
        if(!(massUnit>0)||!Number.isFinite(baseMass)) return null
        const m0=Math.max(1e-6,baseMass-2*massUnit)
        const intensityByIndex=new Map()
        group.formulas.forEach((point,index)=>{
            const {i,j}=pairs[index]
            const key=`${i},${j}`
            const bin=intensityByIndex.get(key)??{i,j,value:0}
            for(const target of point.targets){
                if(Number.isFinite(target.intensity)&&target.intensity>=0){
                    bin.value+=target.intensity
                }
            }
            intensityByIndex.set(key,bin)
        })
        const bins=[...intensityByIndex.values()]
        if(bins.length<3) return null
        return {
            xi:Float64Array.from(bins,bin=>bin.i),
            xj:Float64Array.from(bins,bin=>bin.j),
            y:Float64Array.from(bins,bin=>bin.value),
            m0,massUnit,
            iMin:Math.min(...bins.map(bin=>bin.i)),iMax:Math.max(...bins.map(bin=>bin.i)),
            jMin:Math.min(...bins.map(bin=>bin.j)),jMax:Math.max(...bins.map(bin=>bin.j))
        }
    }

    /* Les résultats d'un rang (les anciens résultats 1D n'ont pas de champ
       `rank`: `result.rank ?? 1` les range au rang 1). */
    fitResultsForRank(rank){
        return this.fitResults.filter(result=>(result.rank??1)===rank)
    }

    fitMapForRank(rank){
        return new Map(this.fitResultsForRank(rank).map(result=>[result.groupKey,result]))
    }

    /* Les clés de sélection/hover sont COMPOSITES `rank|groupKey`: le même
       string de représentant peut exister au rang 1 et au rang 2, et la
       sélection du param-map doit rester sans ambiguïté. */
    fitKeyOf(result){
        return `${result.rank??1}|${result.groupKey}`
    }

    fitResultForKey(key){
        if(key==null) return null
        return this.fitResults.find(result=>this.fitKeyOf(result)===key)??null
    }

    /* Le rang affiché dans le panneau de fit (config, param-map, sélecteur de
       groupes) : stocké dans l'état de session, retombe proprement sur le rang
       1 quand il a disparu des niveaux. */
    selectedFitRank(){
        const rank=Number(this.parameters.fit?.selectedRank)
        const ranks=new Set((this.projectionLevels??[]).map(level=>level.rank))
        return ranks.has(rank)?rank:1
    }

    /* La grille dense du modèle 2D, échantillonnée sur le domaine observé —
       la surface que buildRankStackTraces lit pour la nappe du fit. */
    fitSurfaceForGroup(rank,level,group){
        const result=this.fitMapForRank(rank).get(group.key)
        if(!result||result.error) return null
        const {xi,xj}=result
        if(!xi?.length||!xj?.length) return null
        return sampleSurface2D(result,{
            iMin:Math.min(...xi),iMax:Math.max(...xi),
            jMin:Math.min(...xj),jMax:Math.max(...xj),
            samples:20
        })
    }

    async fitRank(rank){
        const level=this.rankLevel(rank)
        if(!level||this.fitInProgress) return
        const revision=++this.fitRevision
        const config={...this.fitConfig(rank)}
        const pointsFilter=this.pointsFilterConfig()
        this.fitInProgress=true
        this.renderFitControls()
        const results=(await Promise.all(level.groups.map(async(group,index)=>{
            const data=rank===1
                ?this.fitPointsForGroup(level,group)
                :level.vectors?.length>1?this.fitPointsForGroup2D(level,group):null
            const count=data?.x?.length??data?.xi?.length??0
            if(pointsFilter.min!==null&&count<pointsFilter.min) return null
            if(pointsFilter.max!==null&&count>pointsFilter.max) return null
            const minimum=rank===1?2:3
            if(!data||count<minimum){
                return {rank,pattern:level.pattern,groupKey:group.key,groupIndex:index+1,
                    error:rank===1
                        ?"At least two targets are required in this group."
                        :"At least three grid points are required for the 2D fit."}
            }
            try{
                const fitted=rank===1
                    ?await fitDistribution(data.x,data.y,{
                        model:config.model,m0:data.m0,massUnit:data.massUnit,
                        xIsIndex:true,
                        poisson_limit:config.poisson_limit,N:config.N,
                        distribution:config.distribution,
                        variance:config.variance??"poisson"
                    })
                    :await fitDistribution2D(data.xi,data.xj,data.y,{
                        model:config.model,m0:data.m0,massUnit:data.massUnit,
                        distribution:config.distribution,
                        variance:config.variance??"poisson"
                    })
                return {rank,pattern:level.pattern,groupKey:group.key,groupIndex:index+1,...data,...fitted}
            }catch(error){
                return {rank,pattern:level.pattern,groupKey:group.key,groupIndex:index+1,
                    error:error?.message??String(error)}
            }
        }))).filter(Boolean)
        if(revision!==this.fitRevision) return
        this.fitResults=[...this.fitResults.filter(result=>(result.rank??1)!==rank),...results]
        this.fitInProgress=false
        this.renderFitControls()
        this.refreshRankCubes()
        this.origin?.saveSessionSoon?.()
    }

    async fitRankOne(){
        return this.fitRank(1)
    }

    makeXYTrace(id,title,pairs,labels,options={}){
        const wave=Wave.fromPairs(pairs,{},labels)
        return new XYTrace({id,title,wave,options})
    }

    setFitPlotLabels(plot,xLabel,yLabel){
        plot.parameters.axis.bottom.autoLabel=false
        plot.parameters.axis.bottom.label=xLabel
        plot.parameters.axis.left.autoLabel=false
        plot.parameters.axis.left.label=yLabel
    }

    renderFitPlots(){
        if(!this.parameterChartHost) return
        const rank=this.selectedFitRank()
        const allSuccessful=this.fitResults
            .filter(result=>!result.error&&(result.rank??1)===rank)
        const successful=this.applyQualityFilter(allSuccessful,this.qualityFilterConfig())
        const selectedKey=this.hoveredFitGroupKey??this.selectedFitGroupKey??this.fitKeyOf(successful[0]??{})
        const selected=successful.find(result=>this.fitKeyOf(result)===selectedKey)??successful[0]??null
        this.selectedFitGroupKey=selected?this.fitKeyOf(selected):null
        if(!this.parameterPlot){
            this.parameterPlot=new Plot2D([],"Fitted group parameters",this.origin,this.parameterChartHost)
        }
        const config=this.fitConfig(rank)
        const names=this.parameterNamesForModel(config.model)
        const xName=names.includes(config.parameterX)?config.parameterX:names[0]
        const yName=names.includes(config.parameterY)?config.parameterY:(names[1]??names[0])
        const xLabel=this.parameterLabel(xName)
        const yLabel=this.parameterLabel(yName)
        const mapResults=successful.filter(result=>
            this.parameterValue(result,xName)!==null&&this.parameterValue(result,yName)!==null
        )
        const parameterPairs=mapResults.map(result=>[
            this.parameterValue(result,xName),this.parameterValue(result,yName)
        ])
        this.setFitPlotLabels(this.parameterPlot,xLabel,yLabel)
        const parameterConfig=config
        this.parameterPlot.parameters.axis.bottom.scale=parameterConfig.parameterXLog===true?"log":"linear"
        this.parameterPlot.parameters.axis.left.scale=parameterConfig.parameterYLog===true?"log":"linear"
        const sliceByKey=this.groupSliceMap()
        const activeKey=this.hoveredFitGroupKey??(selected?this.fitKeyOf(selected):null)??null
        const pointColor=result=>{
            const key=this.fitKeyOf(result)
            return (key===this.hoveredFitGroupKey||key===activeKey)
                ?"#ffb454"
                /* La couleur d'un point = la couleur de la TRANCHE du groupe dans
                   le cube de SON rang (même palette dorée, même ordre d'affichage
                   des tranches). Le point actif (survolé ou épinglé) passe en
                   accent — le même langage que le surlignage des cubes et des
                   listes — pour qu'on voie au coup d'œil quel groupe est sous le
                   curseur. */
                :this.groupSliceColor(result)
        }
        /* Les points sont petits (3 px) et fins, remplis de la couleur de leur
           groupe et détourés d'un liseré sombre pour qu'ils restent un nuage
           lisible même quand beaucoup de groupes coexistent. Le point actif
           grossit et gagne un halo accent — la même grammaire que le reste du
           nœud. */
        this.parameterPlot.setTraces(parameterPairs.length?[this.makeXYTrace(
            "fit-parameter-map",`${yLabel} vs ${xLabel}`,parameterPairs,[xLabel,yLabel],{
                mode:"points",color:"#ffb454",line:{size:1},marker:{shape:"circle",size:3},
                pointColor:index=>pointColor(mapResults[index]),
                pointSize:index=>this.fitKeyOf(mapResults[index])===activeKey?5:3,
                pointStroke:index=>this.fitKeyOf(mapResults[index])===activeKey
                    ?"rgba(255,180,84,0.7)":"rgba(8,12,18,0.55)",
                onPointHover:({pointIndex})=>{
                    const result=mapResults[pointIndex]
                    if(!result) return
                    const key=this.fitKeyOf(result)
                    if(this.hoveredFitGroupKey!==key){
                        /* redessine la map: le point survolé passe en accent et
                           le précédent reprend la couleur de son groupe */
                        this.hoveredFitGroupKey=key
                        this.renderFitPlots()
                    }
                    this.fitViewStatus.textContent=`Previewing rank ${rank} group ${result.groupIndex} · ${xLabel} ${this.formatIntensity(this.parameterValue(result,xName))} · ${yLabel} ${this.formatIntensity(this.parameterValue(result,yName))} · ${this.qualitySummary(result)}`
                    this.publishFitGroupHover(result.groupKey,rank)
                    this.refreshPlotHighlight()
                },
                onPointLeave:()=>{
                    this.hoveredFitGroupKey=null
                    this.publishHover(null)
                    this.renderFitPlots()
                    this.refreshPlotHighlight()
                },
                onPointClick:({pointIndex})=>{
                    const result=mapResults[pointIndex]
                    if(!result) return
                    this.selectedFitGroupKey=this.fitKeyOf(result)
                    this.hoveredFitGroupKey=null
                    const select=this.fitControls.querySelector(".sa-fit-group-select")
                    if(select) select.value=this.selectedFitGroupKey
                    this.fitViewStatus.textContent=`Selected rank ${rank} group ${result.groupIndex}`
                    this.renderFitPlots()
                    this.refreshPlotHighlight()
                },
                pointColor:index=>pointColor(mapResults[index])
            }
        )]:[])
        this.parameterPlot.drawGraph()
        if(!selected){
            this.fitViewStatus.textContent=allSuccessful.length&&!successful.length
                ?"No fitted group passes the quality filter."
                :this.fitResults.length
                    ?"No group has enough valid targets to draw a fit."
                    :"Run a fit to populate the group curve and parameter map."
        }else if(!this.hoveredFitGroupKey){
            this.fitViewStatus.textContent=`Showing rank ${rank} group ${selected.groupIndex} · hover a parameter point to preview; click to pin.`
        }
        this.refreshPlotHighlight()
    }

    renderSelectedFitPlot(result){
        if(!this.fitPlot||!result||result.error) return
        const groupColor=this.groupSliceColor(result)
        const key=this.fitKeyOf(result)
        const rank=result.rank??1
        if(rank>=2&&Array.isArray(result.yPred)){
            /* Fit 2D : le panneau ne trace qu'en XY — on oppose la MESURE à la
               PRÉDICTION (diagonale y=x en référence), la vue la plus honnête
               d'une grille (i,j) que le panneau courbe ne peut pas étaler. */
            const predicted=Array.from(result.yPred,(prediction,index)=>[prediction,result.y[index]])
            const diagonal=Array.from(result.yPred,prediction=>[prediction,prediction])
            this.fitPlot.setTraces([
                this.makeXYTrace(`fit-measured-${key}`,`Rank ${rank} group ${result.groupIndex} measured vs predicted`,predicted,
                    ["Predicted intensity","Measured intensity"],{mode:"points",color:groupColor,line:{size:1},marker:{shape:"circle",size:5}}),
                this.makeXYTrace(`fit-diagonal-${key}`,"Ideal y=x",diagonal,
                    ["Predicted intensity","Measured intensity"],{mode:"lines-between-points",color:"#ffb454",line:{size:2}})
            ])
            this.setFitPlotLabels(this.fitPlot,"Predicted intensity","Measured intensity")
        }else{
            const measured=Array.from(result.x,(x,index)=>[x,result.y[index]])
            const fitted=Array.from(result.x,(x,index)=>[x,result.yPred[index]])
            this.fitPlot.setTraces([
                this.makeXYTrace(`fit-measured-${key}`,`Rank ${rank} group ${result.groupIndex} measured`,measured,
                    ["Repeat index k","Intensity"],{mode:"points",color:groupColor,line:{size:1},marker:{shape:"circle",size:5}}),
                this.makeXYTrace(`fit-model-${key}`,`${result.model} fit`,fitted,
                    ["Repeat index k","Intensity"],{mode:"lines-between-points",color:"#ffb454",line:{size:2}})
            ])
            this.setFitPlotLabels(this.fitPlot,"Repeat index k","Intensity")
        }
        this.fitPlot.drawGraph()
    }

    renderGroupFit(result){
        const box=CE("div",{className:"sa-group-fit"},[])
        stylize(box,{display:"grid",gap:"3px",padding:"5px 0 2px 8px",borderTop:"1px solid rgba(255,255,255,0.1)"})
        if(!result){
            const message=CE("div",{},["No fit run for this group."])
            stylize(message,{fontSize:"0.78em",opacity:"0.6"})
            box.appendChild(message)
            return box
        }
        if(result.error){
            const message=CE("div",{},[`Fit unavailable: ${result.error}`])
            stylize(message,{fontSize:"0.78em",color:"#ffb4a8"})
            box.appendChild(message)
            return box
        }
        const select=CE("button",{type:"button"},["Show fit in right panel"])
        stylize(select,{fontSize:"0.76em",padding:"2px 5px",justifySelf:"start"})
        select.addEventListener("click",()=>{
            this.selectedFitGroupKey=this.fitKeyOf(result)
            this.hoveredFitGroupKey=null
            const groupSelect=this.fitControls?.querySelector(".sa-fit-group-select")
            if(groupSelect) groupSelect.value=this.selectedFitGroupKey
            this.fitViewStatus.textContent=`Selected rank ${result.rank??1} group ${result.groupIndex}`
            this.renderSelectedFitPlot(result)
            this.refreshPlotHighlight()
        })
        box.appendChild(select)
        const pValue=this.parameterValue(result,"pValue")
        const pText=pValue===null?"n/a":(pValue<1e-4?pValue.toExponential(2):pValue.toFixed(4))
        const metrics=CE("div",{},[
            `RMSE ${this.formatIntensity(result.rmse)} · R² ${result.r2===null?"n/a":result.r2.toFixed(4)} · χ²red ${result.chi2Red===null?"n/a":this.formatIntensity(result.chi2Red)} · p ${pText}`
        ])
        stylize(metrics,{fontSize:"0.76em",opacity:"0.75"})
        box.appendChild(metrics)
        return box
    }

    renderModelsView(){
        if(!this.modelsSummary||!this.modelsList) return
        const byRank={}
        for(const result of this.fitResults){
            const rank=result.rank??1
            byRank[rank]=(byRank[rank]??0)+(result.error?0:1)
        }
        const summary=Object.entries(byRank)
            .sort(([a],[b])=>Number(a)-Number(b))
            .map(([rank,count])=>`rank ${rank}: ${count}`)
            .join(" · ")
        this.modelsSummary.textContent=this.fitResults.length
            ?`${summary} fitted group fits`
            :"No model fitted yet. Choose a distribution in the right panel and run the fit."
        this.modelsList.replaceChildren()
        for(const result of this.fitResults){
            const card=CE("section",{},[])
            stylize(card,{display:"grid",gap:"3px",padding:"5px 6px",borderTop:"1px solid rgba(255,255,255,0.14)"})
            const title=CE("div",{},[`Rank ${result.rank??1} · ${result.pattern} · Group ${result.groupIndex}`])
            stylize(title,{fontWeight:"600"})
            card.appendChild(title)
            if(result.error){
                card.appendChild(CE("div",{},[result.error]))
            }else{
                const params=Object.entries(result.parameters).map(([name,value])=>`${name}=${this.formatIntensity(value)}`).join(" · ")
                card.appendChild(CE("div",{},[`${result.model} · ${params}`]))
                const pValue=this.parameterValue(result,"pValue")
                const pText=pValue===null?"n/a":(pValue<1e-4?pValue.toExponential(2):pValue.toFixed(4))
                const n=result.x?.length??result.xi?.length??0
                card.appendChild(CE("div",{},[
                    `n=${n} · RMSE ${this.formatIntensity(result.rmse)} · R² ${result.r2===null?"n/a":result.r2.toFixed(4)} · χ²red ${result.chi2Red===null?"n/a":this.formatIntensity(result.chi2Red)} · p ${pText} · AICc ${Number.isFinite(result.aicc)?this.formatIntensity(result.aicc):"n/a"}`
                ]))
            }
            card.addEventListener("mouseenter",()=>{
                this.hoveredFitGroupKey=this.fitKeyOf(result)
                this.publishFitGroupHover(result.groupKey,result.rank??1)
                this.refreshPlotHighlight()
                card.style.background="rgba(255,255,255,0.04)"
            })
            card.addEventListener("mouseleave",()=>{
                if(this.hoveredFitGroupKey===this.fitKeyOf(result)){
                    this.hoveredFitGroupKey=null
                    this.publishHover(null)
                    this.refreshPlotHighlight()
                }
                card.style.background=""
            })
            this.modelsList.appendChild(card)
        }
    }

    formatIntensity(value){
        return Number.isFinite(value)?new Intl.NumberFormat(undefined,{maximumSignificantDigits:5}).format(value):"0"
    }

    patterns(){
        return Array.isArray(this.parameters.patterns)?this.parameters.patterns:[]
    }

    addPattern(value){
        const pattern=String(value??"").trim()
        if(!pattern||this.patterns().includes(pattern)){
            return false
        }
        this.setPatterns([...this.patterns(),pattern])
        return true
    }

    removePattern(index){
        if(index<0||index>=this.patterns().length){
            return
        }
        const patterns=this.patterns().slice()
        patterns.splice(index,1)
        this.setPatterns(patterns)
    }

    movePattern(from,to){
        const patterns=this.patterns().slice()
        if(from<0||from>=patterns.length||to<0||to>=patterns.length){
            return
        }
        const [pattern]=patterns.splice(from,1)
        patterns.splice(to,0,pattern)
        this.setPatterns(patterns)
    }

    setPatterns(patterns){
        this.parameters.patterns=patterns
        this.patternCache.clear()
        this.recompute()
        this.renderAll()
        this.origin?.saveSessionSoon?.()
    }

    /* Point-cloud colour of a collection: the user override when one was
       picked in the Inputs panel, otherwise the palette colour. */
    collectionColor(index){
        const overrides=this.parameters.projection?.collectionColors
        const value=overrides&&typeof overrides==="object"?overrides[index]:null
        return /^#[0-9a-f]{6}$/i.test(String(value??""))?value:traceColor(index)
    }

    setCollectionColor(index,value){
        if(!this.parameters.projection) this.parameters.projection={}
        const overrides={...(this.parameters.projection.collectionColors??{})}
        overrides[index]=value
        this.parameters.projection.collectionColors=overrides
        this.origin?.saveSessionSoon?.()
        this.refreshPlot()
        this.refreshPlotHighlight()
    }

    renderInputRecap(){
        if(!this.inputRecap){
            return
        }
        this.inputRecap.replaceChildren()
        const title=CE("div",{},["Inputs"])
        stylize(title,{fontWeight:"600",opacity:"0.9"})
        this.inputRecap.appendChild(title)
        if(!this.inputCollections.length){
            const empty=CE("div",{},["Nothing connected yet."])
            stylize(empty,{opacity:"0.65"})
            this.inputRecap.appendChild(empty)
            return
        }
        this.inputCollections.forEach((collection,index)=>{
            const row=CE("div",{},[])
            stylize(row,{
                display:"grid",
                gridTemplateColumns:"minmax(0,1fr) auto auto",
                gap:"6px",
                alignItems:"center",
                padding:"3px 0",
                borderTop:"1px solid rgba(255,255,255,0.08)"
            })
            const left=CE("div",{},[])
            const name=CE("div",{},[`${index+1}. ${collection.name}`])
            stylize(name,{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"})
            const source=CE("div",{},[
                `${collection.source}${collection.anchor===1?" · optional input":""}`
            ])
            stylize(source,{fontSize:"0.85em",opacity:"0.6",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"})
            left.append(name,source)
            const colorInput=CE("input",{
                type:"color",value:this.collectionColor(index),title:"Colour of this cloud (also tints its glow)"
            },[])
            stylize(colorInput,{
                width:"24px",height:"20px",padding:"0",border:"1px solid rgba(255,255,255,0.25)",
                borderRadius:"3px",background:"transparent",cursor:"pointer"
            })
            colorInput.addEventListener("input",()=>this.setCollectionColor(index,colorInput.value))
            const right=CE("div",{},[
                `${collection.formulas.length} formula${collection.formulas.length===1?"":"s"}`
            ])
            stylize(right,{fontFamily:"monospace",fontSize:"0.78em",opacity:"0.8",whiteSpace:"nowrap"})
            row.append(left,colorInput,right)
            this.inputRecap.appendChild(row)
        })
        const summary=CE("div",{},[
            `${this.pointTotal} formula${this.pointTotal===1?"":"s"} · ${this.elements().length} element${this.elements().length===1?"":"s"}`
        ])
        stylize(summary,{fontSize:"0.8em",opacity:"0.65",paddingTop:"3px"})
        this.inputRecap.appendChild(summary)
    }

    renderElements(){
        if(!this.elementRows||!this.elementInput){
            return
        }
        const selected=this.elements()
        const available=this.availableElements()
        this.elementInput.replaceChildren()
        this.elementInput.appendChild(CE("option",{value:""},[
            available.length?"Choose element...":"Loading elements..."
        ]))
        for(const symbol of available){
            if(!selected.includes(symbol)){
                this.elementInput.appendChild(CE("option",{value:symbol},[symbol]))
            }
        }
        this.elementInput.disabled=!available.some(symbol=>!selected.includes(symbol))
        this.elementRows.replaceChildren()
        if(!selected.length){
            const empty=CE("div",{},["No elements selected."])
            stylize(empty,{opacity:"0.6",fontSize:"0.85em",padding:"3px 0"})
            this.elementRows.appendChild(empty)
            return
        }
        selected.forEach((symbol,index)=>{
            const row=CE("div",{className:"sa-element-row"},[])
            stylize(row,{
                display:"flex",
                justifyContent:"space-between",
                alignItems:"center",
                padding:"3px 4px",
                border:"1px solid rgba(255,255,255,0.12)",
                borderRadius:"3px",
                background:"rgba(255,255,255,0.035)"
            })
            const text=CE("span",{},[`${symbol} · ${this.elementName(symbol)}`])
            stylize(text,{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"})
            const remove=CE("button",{type:"button",title:`Remove ${symbol}`},["×"])
            stylize(remove,{padding:"0",lineHeight:"1.1",minWidth:"0"})
            remove.addEventListener("click",event=>{
                event.stopPropagation()
                this.removeElement(index)
            })
            row.append(text,remove)
            this.elementRows.appendChild(row)
        })
    }

    elementName(symbol){
        return this.loadedTable?.elements?.find(element=>element.symbol===symbol)?.name??symbol
    }

    renderProjectionControls(){
        if(!this.projectionControls){
            return
        }
        this.projectionControls.replaceChildren()
        stylize(this.projectionControls,{
            display:"grid",
            gap:"5px",
            padding:"5px 6px",
            border:"1px solid rgba(255,255,255,0.14)",
            borderRadius:"4px",
            background:"rgba(255,255,255,0.025)"
        })
        const title=CE("div",{},["Projections"])
        stylize(title,{fontWeight:"600",fontSize:"0.85em"})
        this.projectionControls.appendChild(title)
        /* The lens (perspective/orthographic) and the per-axis alignment chips
           now live ON the cube, next to the mini-axis legend — see
           buildCubeToolbar. This panel keeps axis assignment and scatter
           options only. */
        this.cubeToolbar?.sync?.()
        this.updateViewButtons()
        const elements=this.elements()
        if(!elements.length){
            const empty=CE("div",{},["Add an element to choose axes."])
            stylize(empty,{fontSize:"0.8em",opacity:"0.6"})
            this.projectionControls.appendChild(empty)
            return
        }
        const axisGrid=CE("div",{},[])
        stylize(axisGrid,{display:"grid",gridTemplateColumns:"auto minmax(0,1fr)",gap:"3px 6px",alignItems:"center"})
        for(const key of AXIS_KEYS){
            const label=CE("label",{},[`${key.toUpperCase()} axis`])
            stylize(label,{fontSize:"0.8em",opacity:"0.8"})
            const select=CE("select",{},[])
            stylize(select,{minWidth:"0",padding:"2px 4px"})
            const none=CE("option",{value:"-1"},["(none)"])
            select.appendChild(none)
            elements.forEach((symbol,index)=>{
                select.appendChild(CE("option",{value:String(index)},[`${index+1}. ${symbol}`]))
            })
            const value=this.axisValue(key)
            select.value=String(value)
            select.addEventListener("change",()=>{
                this.parameters.projection[key]=Number(select.value)
                this.refreshPlot()
                this.origin?.saveSessionSoon?.()
            })
            axisGrid.append(label,select)
        }
        this.projectionControls.appendChild(axisGrid)
        const checks=CE("div",{},[])
        stylize(checks,{display:"grid",gap:"3px",fontSize:"0.8em"})
        checks.appendChild(this.checkboxRow(
            "Show formula cloud",
            this.parameters.projection.showCloud!==false,
            checked=>{
                this.parameters.projection.showCloud=checked
                this.refreshPlot()
                this.origin?.saveSessionSoon?.()
            }
        ))
        checks.appendChild(this.checkboxRow(
            "Show XY / XZ / YZ projections",
            this.parameters.projection.showProjections!==false,
            checked=>{
                this.parameters.projection.showProjections=checked
                this.refreshPlot()
                this.origin?.saveSessionSoon?.()
            }
        ))
        const sizeRow=CE("div",{},[])
        stylize(sizeRow,{display:"grid",gridTemplateColumns:"1fr auto",gap:"6px",alignItems:"center"})
        const sizeLabel=CE("label",{},["Point size"])
        const sizeInput=CE("input",{type:"number",min:"1",max:"12",step:"1"},[])
        stylize(sizeInput,{width:"4em",padding:"1px 3px"})
        sizeInput.value=String(this.pointSize())
        sizeInput.addEventListener("change",()=>{
            const value=Number(sizeInput.value)
            this.parameters.projection.pointSize=Number.isFinite(value)?Math.max(1,Math.min(12,value)):3
            sizeInput.value=String(this.pointSize())
            this.refreshPlot()
            this.origin?.saveSessionSoon?.()
        })
        sizeRow.append(sizeLabel,sizeInput)
        checks.appendChild(sizeRow)
        const colourRow=CE("div",{},[])
        stylize(colourRow,{display:"grid",gridTemplateColumns:"1fr minmax(0,1.4fr)",gap:"6px",alignItems:"center"})
        const colourLabel=CE("label",{},["Colour by"])
        const colourSelect=CE("select",{},[])
        stylize(colourSelect,{minWidth:"0",padding:"2px 4px"})
        colourSelect.appendChild(CE("option",{value:"collection"},["Formula collection"]))
        for(const level of this.projectionLevels){
            colourSelect.appendChild(CE("option",{value:String(level.index)},[
                `Level ${level.index+1} · ${level.pattern} (${level.groups.length})`
            ]))
        }
        const colourValue=this.colorLevel()?String(this.colorLevel().index):"collection"
        colourSelect.value=colourValue
        colourSelect.addEventListener("change",()=>{
            this.parameters.projection.colorBy=colourSelect.value==="collection"
                ?"collection"
                :Number(colourSelect.value)
            this.refreshPlot()
            this.origin?.saveSessionSoon?.()
        })
        colourRow.append(colourLabel,colourSelect)
        checks.appendChild(colourRow)
        if(this.projectionLevels.length){
            checks.appendChild(this.checkboxRow(
                "Show pattern vectors",
                this.parameters.projection.showPatternVectors===true,
                checked=>{
                    this.parameters.projection.showPatternVectors=checked
                    this.refreshPlot()
                    this.origin?.saveSessionSoon?.()
                }
            ))
        }
        this.projectionControls.appendChild(checks)
    }

    toggleOrthographic(){
        if(!this.plot){
            return
        }
        this.plot.setCameraType(!this.plot._orthographic)
        this.plot.requestFrame?.()
        this.plot.drawOverlay?.()
        this.parameters.projection.orthographic=!!this.plot._orthographic
        this.updateViewButtons()
        this.origin?.saveSessionSoon?.()
    }

    pointAlongAxis(axis){
        const angles=AXIS_VIEW_ANGLES[axis]
        if(!this.plot||!angles){
            return
        }
        if(!this.plot._orthographic){
            this.plot.setCameraType(true)
        }
        this.plot.controls?.frame(this.plot.worldBox(),{resetAngles:true,angles})
        this.plot.requestFrame?.()
        this.plot.drawOverlay?.()
        this.parameters.projection.orthographic=true
        this.parameters.projection.axis=axis.toLowerCase()
        this.updateViewButtons()
        this.origin?.saveSessionSoon?.()
    }

    updateViewButtons(){
        if(this.orthoButton){
            const orthographic=!!this.plot?._orthographic
            this.orthoButton.textContent=orthographic?"Orthographic":"Perspective"
            this.orthoButton.setAttribute("aria-pressed",String(orthographic))
            stylize(this.orthoButton,{
                borderColor:orthographic?"rgba(172,255,47,0.8)":"",
                boxShadow:orthographic?"0 0 0 1px rgba(172,255,47,0.35)":"none"
            })
        }
        const active=this.parameters.projection?.axis??null
        for(const [axis,button] of Object.entries(this.axisButtons??{})){
            const selected=axis.toLowerCase()===active
            button.setAttribute("aria-pressed",String(selected))
            stylize(button,{
                borderColor:selected?"rgba(172,255,47,0.8)":"",
                boxShadow:selected?"0 0 0 1px rgba(172,255,47,0.35)":"none"
            })
        }
    }

    applyRestoredView(){
        if(this._viewApplied||!this.plot){
            return
        }
        this._viewApplied=true
        const orthographic=this.parameters.projection?.orthographic===true
        if(orthographic!==!!this.plot._orthographic){
            this.plot.setCameraType(orthographic)
        }
        const axis=String(this.parameters.projection?.axis??"").toUpperCase()
        const angles=AXIS_VIEW_ANGLES[axis]
        if(angles&&this.plot.controls){
            this.plot.controls.frame(this.plot.worldBox(),{resetAngles:true,angles})
            this.plot.requestFrame?.()
            this.plot.drawOverlay?.()
        }
        this.updateViewButtons()
    }

    checkboxRow(label,checked,onChange){
        const row=CE("label",{},[])
        stylize(row,{display:"flex",gap:"5px",alignItems:"center",cursor:"pointer"})
        const input=CE("input",{type:"checkbox"},[])
        input.checked=checked
        input.addEventListener("change",()=>onChange(input.checked))
        row.append(input,CE("span",{},[label]))
        return row
    }

    renderReadout(){
        if(!this.readout){
            return
        }
        const lines=[]
        if(!this.loadedTable){
            lines.push("periodic table not loaded")
        }
        lines.push(...this.patternErrors)
        lines.push(...this.diagnostics.slice(0,20))
        if(this.diagnostics.length>20){
            lines.push(`… ${this.diagnostics.length-20} more diagnostic(s)`)
        }
        this.readout.textContent=lines.join("\n")
    }

    axisValue(key){
        const count=this.elements().length
        const value=this.parameters.projection?.[key]
        if(value===-1){
            return -1
        }
        if(Number.isInteger(value)&&value>=0&&value<count){
            return value
        }
        const defaults={x:0,y:1,z:2}
        const fallback=defaults[key]??0
        return fallback<count?fallback:-1
    }

    pointSize(){
        const value=Number(this.parameters.projection?.pointSize)
        return Number.isFinite(value)?Math.max(1,Math.min(12,value)):3
    }

    /* The exact data-space position the 3D cloud gives this point, so a halo
       lands on the right dot whatever axes are currently selected. Points on a
       suppressed axis use the same 0 constant as the main cloud. */
    highlightCoordinatesFor(point){
        const axes=AXIS_KEYS.map(key=>this.axisValue(key))
        const coordinate=axis=>axis<0?0:Number(point?.values?.[axis])||0
        return {x:coordinate(axes[0]),y:coordinate(axes[1]),z:coordinate(axes[2])}
    }

    /* Map a stoichiometry-space vector/point (order of stoichiometricDimensions)
       to the element order the 3D cloud uses. */
    highlightValuesFromStoichiometry(values){
        const dimensionIndex=new Map(this.stoichiometricDimensions.map((symbol,index)=>[symbol,index]))
        return this.elements().map(symbol=>{
            const index=dimensionIndex.get(symbol)
            return index===undefined?0:Number(values?.[index])||0
        })
    }

    /* A rank-one group is representative + k * generator: two extreme points
       along that direction are enough to draw the ray. */
    rankOneHighlightLine(level,group,color){
        if(!level||!group) return null
        const basis=level.lattice?.basis
        if(!Array.isArray(basis)||!basis.length) return null
        const generator=basis.map(row=>Number(row?.[0])||0)
        const coordinateAxis=generator.findIndex(value=>value!==0)
        if(coordinateAxis<0) return null
        const representative=group.representative
        if(!Array.isArray(representative)) return null
        const coefficients=group.formulas.map(point=>
            (point.stoichiometry[coordinateAxis]-representative[coordinateAxis])/generator[coordinateAxis]
        ).filter(value=>Number.isFinite(value))
        if(coefficients.length<2) return null
        const low=Math.min(...coefficients)
        const high=Math.max(...coefficients)
        if(!(high>low)) return null
        const valuesAt=t=>this.highlightValuesFromStoichiometry(
            representative.map((value,index)=>(Number(value)||0)+(Number(generator[index])||0)*t)
        )
        return {
            a:this.highlightCoordinatesFor({values:valuesAt(low)}),
            b:this.highlightCoordinatesFor({values:valuesAt(high)}),
            color
        }
    }

    /* A rank-two group is representative + a*v1 + b*v2: project every member
       onto the two lattice directions and return the bounding parallelogram in
       data coordinates. */
    rankTwoHighlightPlane(level,group,color){
        if(!level||!group) return null
        const basis=level.lattice?.basis
        if(!Array.isArray(basis)||!basis.length||basis[0].length<2) return null
        const v1=basis.map(row=>Number(row?.[0])||0)
        const v2=basis.map(row=>Number(row?.[1])||0)
        const representative=group.representative
        if(!Array.isArray(representative)) return null
        const dot=(a,b)=>a.reduce((sum,value,index)=>sum+value*(Number(b[index])||0),0)
        const g11=dot(v1,v1)
        const g22=dot(v2,v2)
        const g12=dot(v1,v2)
        const determinant=g11*g22-g12*g12
        if(!(Math.abs(determinant)>1e-12)) return null
        const extents=group.formulas
            .map(point=>({x:point.stoichiometry,y:representative}))
            .map(({x,y})=>{
                const diff=x.map((value,index)=>(Number(value)||0)-(Number(y[index])||0))
                const rhs1=dot(diff,v1)
                const rhs2=dot(diff,v2)
                return {
                    a:(rhs1*g22-rhs2*g12)/determinant,
                    b:(g11*rhs2-g12*rhs1)/determinant
                }
            })
            .filter(coordinate=>Number.isFinite(coordinate.a)&&Number.isFinite(coordinate.b))
        if(extents.length<2) return null
        const aMin=Math.min(...extents.map(coordinate=>coordinate.a))
        const aMax=Math.max(...extents.map(coordinate=>coordinate.a))
        const bMin=Math.min(...extents.map(coordinate=>coordinate.b))
        const bMax=Math.max(...extents.map(coordinate=>coordinate.b))
        if(!(aMax>aMin)||!(bMax>bMin)) return null
        const valuesAt=(a,b)=>this.highlightValuesFromStoichiometry(
            representative.map((value,index)=>
                (Number(value)||0)+(Number(v1[index])||0)*a+(Number(v2[index])||0)*b
            )
        )
        return {
            points:[
                [aMin,bMin],[aMax,bMin],[aMax,bMax],[aMin,bMax]
            ].map(([a,b])=>this.highlightCoordinatesFor({values:valuesAt(a,b)})),
            color
        }
    }

    /* Geometry materialising a group in the 3D view: a ray for rank one, a
       plane for rank two, nothing beyond. */
    rankHighlightGeometry(level,group,color){
        if(!level||!group) return {lines:[],planes:[]}
        const rank=level.lattice?.rank??level.rank
        if(rank===1){
            const line=this.rankOneHighlightLine(level,group,color)
            return {lines:line?[line]:[],planes:[]}
        }
        if(rank===2){
            const plane=this.rankTwoHighlightPlane(level,group,color)
            return {lines:[],planes:plane?[plane]:[]}
        }
        return {lines:[],planes:[]}
    }

    /* Colour a formula the way the scatter cloud colours it: by group when the
       colour is driven by a projection level, otherwise by collection. */
    highlightColorLookup(){
        const colorLevel=this.colorLevel()
        const indexByPoint=new Map()
        if(colorLevel){
            colorLevel.groups.forEach((group,index)=>{
                for(const point of group.formulas) indexByPoint.set(point,index)
            })
            return point=>groupColor(indexByPoint.get(point)??0)
        }
        this.collectionPoints.forEach((collection,index)=>{
            for(const point of collection.points) indexByPoint.set(point,index)
        })
        return point=>this.collectionColor(indexByPoint.get(point)??0)
    }

    highlightColorFor(group,lookup){
        const point=group?.formulas?.[0]
        return point?lookup(point):null
    }

    /* --- pinning ------------------------------------------------------- */
    /* Verrouiller un groupe = il reste surligné (points + géométrie de rang)
       dans les cubes même sans survol, via la coche de sa rangée ou la coche
       « tout » de la barre de titre du rang. L'état est un objet rang -> liste
       de group.key (clés stables), donc il sérialise et survit aux recompute. */
    pinnedKeys(rank){
        const list=this.parameters.pinnedGroups?.[rank]
        return Array.isArray(list)?list:[]
    }

    isGroupPinned(rank,key){
        return key!=null&&this.pinnedKeys(rank).includes(key)
    }

    setGroupPinned(rank,key,checked){
        this._toggleGroupPinned(rank,key,checked,{sync:true})
    }

    /* Le mutant interne : `sync:true` (geste utilisateur) publie l'épingle sur
       le Channel ; `sync:false` (réception d'un pinSync externe) applique l'état
       sans ré-émettre, pour ne pas faire écho. */
    _toggleGroupPinned(rank,key,checked,{sync=true}={}){
        if(key==null) return
        const list=this.pinnedKeys(rank).filter(candidate=>candidate!==key)
        if(checked) list.push(key)
        this.parameters.pinnedGroups[rank]=list
        this.stampPinInputs()
        if(sync){
            const level=this.rankLevel(rank)
            const group=level?.groups?.find(candidate=>candidate.key===key)
            if(group) this.publishGroupPin(level,group,rank,checked)
        }
        this.refreshPlotHighlight()
    }

    /* Tout cocher / tout décocher dans la barre de titre du rang : l'état est
       remplacé par toutes les clés du rang, ou vidé. Chaque groupe coche est
       publié — un autre noeud peut alors verrouiller les mêmes formules. */
    setAllPinned(rank,level,checked){
        const keys=(level?.groups??[]).map(group=>group.key)
        const removed=this.pinnedKeys(rank).filter(key=>!checked||!keys.includes(key))
        this.parameters.pinnedGroups[rank]=checked?keys:[]
        this.stampPinInputs()
        if(level){
            if(checked){
                for(const group of level.groups??[]) this.publishGroupPin(level,group,rank,true)
            }else{
                for(const key of removed){
                    const group=level.groups?.find(candidate=>candidate.key===key)
                    if(group) this.publishGroupPin(level,group,rank,false)
                }
            }
        }
        this.refreshPlotHighlight()
    }

    /* Re-estampille les coches « tout » de chaque barre de titre : cochée
       quand TOUT le rang est épinglé, indéterminée quand une partie l'est. */
    stampPinInputs(){
        for(const [rank,input] of this.rankPinAllInputs??[]){
            if(input) this.stampPinAllInput(input,rank)
        }
    }

    stampPinAllInput(input,rank){
        if(!input) return
        const keys=this.pinnedKeys(rank)
        const count=this.rankLevel(rank)?.groups?.length??0
        input.checked=count>0&&keys.length===count
        input.indeterminate=keys.length>0&&keys.length<count
    }

    /* Le groupe survolé d'un rang se combine aux épingles d'un cube : la
       cible du surlignage est l'union, hover dédupliqué s'il est déjà épinglé. */
    rankHighlightTargets(level,rank,hoveredGroup,hoverLevel=null){
        if(!level?.groups?.length) return []
        const targets=this.pinnedKeys(rank)
            .map(key=>level.groups.find(group=>group.key===key))
            .filter(Boolean)
        const hoverRank=hoverLevel?.rank??this.hoveredSeriesLevel?.rank??null
        const hoverBelongs=(hoverRank===null||hoverRank===rank)
            &&level.groups.some(group=>group.key===hoveredGroup?.key)
        if(hoveredGroup?.key&&hoverBelongs
            &&!targets.some(group=>group.key===hoveredGroup.key)){
            targets.push(hoveredGroup)
        }
        return targets
    }

    /* Rank 1: x=repeat index, y=intensity, z=tranche. Rank 2+: x=i, y=j,
       z=intensity plus the group's stack offset, matching the surface
       mapping in buildRankStackTraces. The tranche comes from the SAME
       order the traces use (rankSortOrder), so a re-sorted table re-z's
       the highlight at the same time the cube re-z's. */
    rankCubeHighlight(level,group,rank,color){
        const order=this.rankSortOrder(rank)
        const z=groupIndex(level.groups.indexOf(group),order)
        const normalized=this.rankCubeView(rank).normalize===true
        if(rank>1){
            const isolated=this.rankIsolationKey(rank)===group.key
            const coords2D=groupRepeatIndices2D(level,group)
            const xs=groupRepeatIndices(level,group)
            const groupMax=groupNormalizationScale(group,null)
            const globalMax=rankStackGlobalMax(level)
            const points=(group.formulas??[]).map((formula,index)=>{
                const intensity=Number(formula.intensity)||0
                return {
                    x:coords2D?.[index]?.i??xs?.[index]??index+1,
                    y:rankStackHeightValue(intensity,{normalize:normalized,groupMax,globalMax,z,isolated}),
                    z:coords2D?.[index]?.j??1,
                    color
                }
            })
            return {points,lines:[],planes:[]}
        }
        const xs=groupRepeatIndices(level,group)
        const fit=this.fitMapForRank(rank).get(group.key)??null
        const validFit=fit&&!fit.error&&fit.x?.length>1&&fit.yPred?.length===fit.x.length
            ?fit
            :null
        const scale=normalized?groupNormalizationScale(group,validFit):1
        const points=(group.formulas??[]).map((formula,index)=>({
            x:xs?xs[index]:index,
            y:(Number(formula.intensity)||0)/scale,
            z,
            color
        }))
        const lines=[]
        if(validFit){
            for(let i=0;i+1<validFit.x.length;i++){
                lines.push({
                    a:{x:validFit.x[i],y:validFit.yPred[i]/scale,z,color},
                    b:{x:validFit.x[i+1],y:validFit.yPred[i+1]/scale,z,color}
                })
            }
        }
        return {points,lines,planes:[]}
    }

    /* ISOLATION DES RANGS 2+ : le groupe survolé du rang, sinon l'UNIQUE
       groupe épinglé ; sans cible unique, la pile normale reste affichée.
       L'isolation est un MODE du cube de stack (pas un cube séparé) : le
       groupe ciblé est seul tracé, sans offset d'empilement et à pleine
       amplitude d'intensité, donc sa distribution redevient lisible au lieu
       d'être écrasée dans une bande de RANK_STACK_HEIGHT. */
    rankIsolatedGroup(rank){
        if(!(rank>1)) return null
        const level=this.rankLevel(rank)
        if(!level?.groups?.length) return null
        const hover=this.hoverGroupForRank(rank)
        if(hover&&level.groups.includes(hover)) return hover
        return this.singlePinnedGroup(rank)
    }

    rankIsolationKey(rank){
        return this.rankIsolatedGroup(rank)?.key??null
    }

    singlePinnedGroup(rank){
        const keys=this.pinnedKeys(rank)
        if(keys.length!==1) return null
        return this.rankLevel(rank)?.groups?.find(group=>group.key===keys[0])??null
    }

    /* À chaque changement de cible d'isolation, on reconstruit les traces du
       cube : height/heightRange/zOffset entrent dans le fingerprint 3D, donc
       la bascule pile↔isolé ré-upload proprement les buffers. Le cube garde
       ses angles ; seules ses bornes changent, et axisWorld étend le groupe
       isolé à tout le cube — pas de clic « Focus » nécessaire. */
    syncRankCubeIsolation(){
        for(const entry of this.rankCubes??[]){
            if(!entry.plot||!(entry.rank>1)) continue
            const key=this.rankIsolationKey(entry.rank)
            if((entry.isolatedKey??null)===key) continue
            this.refreshRankCube(entry)
        }
    }

    /* One colour source drives every cube: the groups of a rank that are
       PINNED stay highlighted wherever they live, and the group being hovered
       is brought forward IN ADDITION — the lock must survive the hover. The
       cubes are different projections of one cloud, so a selection must read
       identically in all of them. */
    refreshRankCubeHighlights(group,hoverLevel=null){
        this.syncRankCubeIsolation()
        const colorFor=this.highlightColorLookup()
        for(const entry of this.rankCubes??[]){
            if(!entry.plot) continue
            const level=this.rankLevel(entry.rank)
            const isolated=entry.rank>1?this.rankIsolatedGroup(entry.rank):null
            const targets=isolated
                ?[isolated]
                :this.rankHighlightTargets(level,entry.rank,group,hoverLevel)
            if(!targets.length){
                entry.plot.setHighlight([],[],[])
                entry.plot.setHud([])
                continue
            }
            const ordered=group&&targets.includes(group)
                ?[group,...targets.filter(target=>target!==group)]
                :targets
            const order=this.rankSortOrder(entry.rank)
            entry.plot.setHud(ordered.map(target=>{
                const formula=generalGroupFormula(level,target,{dimensions:this.stoichiometricDimensions})
                if(!formula) return ""
                const z=groupIndex(level.groups.indexOf(target),order)
                return `G${z}: ${prettyNotation(formula)}`
            }))
            const points=[]
            const lines=[]
            const planes=[]
            for(const target of targets){
                const color=this.highlightColorFor(target,colorFor)
                if(!color) continue
                const highlight=this.rankCubeHighlight(level,target,entry.rank,color)
                points.push(...highlight.points)
                lines.push(...highlight.lines)
                planes.push(...highlight.planes)
            }
            entry.plot.setHighlight(points,lines,planes)
        }
    }

    /* One place decides what is drawn: a whole rank folder hovered in the
       series wins (all its beams, no circles), then a single group hovered in
       the series, then the fitted group currently shown or hovered in the
       parameter map. PINNED groups are always drawn in the cloud too — the
       lock is exactly that: visible without any pointer over it. */
    refreshPlotHighlight(){
        const colorFor=this.highlightColorLookup()
        const pinnedPoints=[]
        const pinnedLines=[]
        const pinnedPlanes=[]
        for(const level of this.projectionLevels??[]){
            const rank=level?.rank
            if(!(rank>=1)) continue
            for(const key of this.pinnedKeys(rank)){
                const target=level.groups.find(group=>group.key===key)
                if(!target) continue
                const color=this.highlightColorFor(target,colorFor)
                if(!color) continue
                for(const point of target.formulas??[]){
                    pinnedPoints.push({...this.highlightCoordinatesFor(point),color})
                }
                const geometry=this.rankHighlightGeometry(level,target,color)
                pinnedLines.push(...geometry.lines)
                pinnedPlanes.push(...geometry.planes)
            }
        }
        if(this.hoveredRankFolder){
            const lines=[...pinnedLines]
            const planes=[...pinnedPlanes]
            for(const level of this.hoveredRankFolder.levels){
                for(const group of level.groups){
                    const geometry=this.rankHighlightGeometry(level,group,this.highlightColorFor(group,colorFor))
                    lines.push(...geometry.lines)
                    planes.push(...geometry.planes)
                }
            }
            this.plot?.setHighlight(pinnedPoints,lines,planes)
            this.refreshRankCubeHighlights(null)
            this.applyRankCubeDim()
            return
        }
        let group=this.hoveredSeriesGroup??this._cloudHover?.group??this._cubeHover?.group??null
        let level=this.hoveredSeriesLevel??this._cloudHover?.level??this._cubeHover?.level??null
        /* hovered = une cible de surlignage éphémère est active (série, nuage,
           cube ou groupe reçu d'un autre noeud) : les épingles, elles,
           restent dessinées sans condition. */
        const hovered=Boolean(this.hoveredSeriesGroup||this._cloudHover?.group
            ||this._cubeHover?.group||this.hoveredFitGroupKey||this._remoteHover?.group)
        /* Le hover local de la param-map passe avant la synchro distante ;
           le groupe reçu d'un autre noeud passe devant une simple sélection. */
        if(!group&&this.hoveredFitGroupKey){
            const result=this.fitResultForKey(this.hoveredFitGroupKey)
            const rankLevel=result?this.rankLevel(result.rank??1):null
            group=rankLevel?.groups?.find(candidate=>candidate.key===result.groupKey)??null
            level=rankLevel
        }
        if(!group&&this._remoteHover?.group){
            group=this._remoteHover.group
            level=this._remoteHover.level
        }
        if(!group&&this.selectedFitGroupKey){
            const result=this.fitResultForKey(this.selectedFitGroupKey)
            const rankLevel=result?this.rankLevel(result.rank??1):null
            group=rankLevel?.groups?.find(candidate=>candidate.key===result.groupKey)??null
            level=rankLevel
        }
        const color=group?this.highlightColorFor(group,colorFor):null
        const points=[...pinnedPoints]
        if(hovered&&group){
            for(const point of group?.formulas??[]){
                points.push({...this.highlightCoordinatesFor(point),color})
            }
        }
        const geometry=hovered&&group
            ?this.rankHighlightGeometry(level,group,color)
            :{lines:[],planes:[]}
        this.plot?.setHighlight(points,[...pinnedLines,...geometry.lines],[...pinnedPlanes,...geometry.planes])
        this.refreshRankCubeHighlights(hovered?group:null,level)
        /* le dim suit le même signal que le surlignage : hover de rangée et
           épingles → les autres tranches des cubes reculent */
        this.applyRankCubeDim()
    }

    waveFor(points,axes,labels,constants=[0,0,0]){
        const wave=new Wave(points.length,1,3)
        wave.labels=Wave.normalizeLabels(labels,["x","y","z"])
        const core=wave.core
        points.forEach((point,index)=>{
            const values=point.values
            for(let axis=0;axis<3;axis++){
                const sourceIndex=axes[axis]
                core[wave.index(index,0,axis)]=sourceIndex>=0
                    ?Number(values[sourceIndex])||0
                    :Number(constants[axis])||0
            }
        })
        return wave
    }

    colorLevel(){
        const colorBy=this.parameters.projection?.colorBy
        if(colorBy==="collection"||colorBy===undefined||colorBy===null){
            return null
        }
        const levelIndex=Number(colorBy)
        if(!Number.isFinite(levelIndex)){
            return null
        }
        return this.projectionLevels.find(level=>level.index===levelIndex)??null
    }

    /* The 3D view of a cumulative lattice: the generator of every pattern up to
       the chosen level, anchored at the origin of the elemental space. These are
       the directions the quotient ignores, so drawing them beside the classes
       says exactly what the projection is collapsing. */
    patternVectorTraces(level,axes,labels){
        if(!level){
            return []
        }
        const elements=this.elements()
        const dimensionIndex=new Map(this.stoichiometricDimensions.map((symbol,index)=>[symbol,index]))
        const origin=elements.map(()=>0)
        const traces=[]
        level.vectors.forEach((vector,patternIndex)=>{
            const values=elements.map(symbol=>{
                const index=dimensionIndex.get(symbol)
                return index===undefined?0:Number(vector[index])||0
            })
            if(!values.some(value=>value!==0)){
                return
            }
            traces.push(new Segment3DTrace({
                id:`sa-pattern-${level.index}-${patternIndex}`,
                title:`${level.patternTexts[patternIndex]} — pattern vector`,
                wave:this.waveFor([{values:origin},{values}],axes,labels),
                options:{color:traceColor(patternIndex),opacity:0.9}
            }))
        })
        return traces
    }

    refreshPlot(){
        if(!this.plot){
            return
        }
        const elements=this.elements()
        const axes=AXIS_KEYS.map(key=>this.axisValue(key))
        const labels=axes.map(index=>index>=0?elements[index]:"—")
        this.plot.axisLabels={x:labels[0],y:labels[1],z:labels[2]}
        if(!axes.some(index=>index>=0)){
            this.plot.setTraces([])
            this.plot.clearHighlight()
            this.cloudPickCandidates=[]
            this._cloudHover=null
            this._cloudHoverKey=null
            this.applyRestoredView()
            if(this.plotSummary){
                this.plotSummary.textContent=`${this.pointTotal} formula${this.pointTotal===1?"":"s"} · no axis selected`
            }
            return
        }
        const colorLevel=this.colorLevel()
        const groupIndex=colorLevel?new Map():null
        if(colorLevel){
            colorLevel.groups.forEach((group,index)=>{
                for(const point of group.formulas){
                    groupIndex.set(point,index)
                }
            })
        }
        const mins=[Infinity,Infinity,Infinity]
        for(const collection of this.collectionPoints){
            for(const point of collection.points){
                axes.forEach((axis,index)=>{
                    if(axis>=0){
                        mins[index]=Math.min(mins[index],Number(point.values[axis])||0)
                    }
                })
            }
        }
        for(let index=0;index<3;index++){
            if(!Number.isFinite(mins[index])){
                mins[index]=0
            }
        }
        const traces=[]
        const pointSize=this.pointSize()
        this.collectionPoints.forEach((collection,index)=>{
            if(!collection.points.length){
                return
            }
            const color=this.collectionColor(index)
            const pointColors=groupIndex
                ?collection.points.map(point=>groupColor(groupIndex.get(point)??0))
                :null
            const cloudOptions={size:pointSize,color,opacity:0.92}
            if(pointColors){
                cloudOptions.pointColors=pointColors
            }
            if(this.parameters.projection.showCloud!==false){
                traces.push(new Scatter3DTrace({
                    id:`sa-cloud-${index}`,
                    title:collection.name,
                    wave:this.waveFor(collection.points,axes,labels),
                    options:{...cloudOptions}
                }))
            }
            if(this.parameters.projection.showProjections!==false){
                const planes=[
                    {name:"XY",waveAxes:[axes[0],axes[1],-1],constants:[0,0,mins[2]]},
                    {name:"XZ",waveAxes:[axes[0],-1,axes[2]],constants:[0,mins[1],0]},
                    {name:"YZ",waveAxes:[-1,axes[1],axes[2]],constants:[mins[0],0,0]}
                ]
                for(const plane of planes){
                    traces.push(new Scatter3DTrace({
                        id:`sa-${plane.name}-${index}`,
                        title:`${collection.name} — ${plane.name}`,
                        wave:this.waveFor(collection.points,plane.waveAxes,labels,plane.constants),
                        options:{...cloudOptions,size:Math.max(1,pointSize-1),opacity:0.35}
                    }))
                }
            }
        })
        if(this.parameters.projection.showPatternVectors===true){
            const vectorLevel=colorLevel??this.projectionLevels[this.projectionLevels.length-1]??null
            traces.push(...this.patternVectorTraces(vectorLevel,axes,labels))
            for(let index=0;index<3;index++){
                mins[index]=Math.min(mins[index],0)
            }
        }
        this.plot.setTraces(traces)
        this.applyRestoredView()
        if(this.plotSummary){
            const used=AXIS_KEYS
                .map((key,index)=>axes[index]>=0?`${key.toUpperCase()}=${elements[axes[index]]}`:null)
                .filter(Boolean)
                .join(" · ")
            const parts=[`${this.pointTotal} formula${this.pointTotal===1?"":"s"}`]
            if(used){
                parts.push(used)
            }
            if(colorLevel){
                parts.push(`coloured by level ${colorLevel.index+1} (${colorLevel.pattern}) · ${colorLevel.groups.length} class${colorLevel.groups.length===1?"":"es"}`)
            }
            if(this.parameters.projection.showPatternVectors===true&&this.projectionLevels.length){
                parts.push("pattern vectors shown")
            }
            if(elements.length>3){
                parts.push("other elements held out of the 3D view")
            }
            if(!traces.length){
                parts.push("no formula to plot")
            }
            this.plotSummary.textContent=parts.join(" · ")
        }
        this.buildCloudPickCandidates()
        this.refreshPlotHighlight()
    }

    addElement(raw){
        const symbol=String(raw??"").trim()
        if(!this.availableElements().includes(symbol)){
            return false
        }
        const list=this.elements()
        if(list.includes(symbol)){
            return false
        }
        this.setElements([...list,symbol])
        return true
    }

    removeElement(index){
        const list=this.elements()
        if(index<0||index>=list.length){
            return
        }
        list.splice(index,1)
        this.setElements(list)
    }

    setElements(list){
        const previous=this.elements()
        const axisElements=AXIS_KEYS.map(key=>{
            const index=this.parameters.projection[key]
            return Number.isInteger(index)?previous[index]??null:null
        })
        this.parameters.elements=list
        AXIS_KEYS.forEach((key,axis)=>{
            const selected=axisElements[axis]
            if(selected!==null){
                this.parameters.projection[key]=list.indexOf(selected)
            }
        })
        this.recomputeProjection()
        this.renderProjectionUI()
        this.origin?.saveSessionSoon?.()
    }

    /* A change of the selected elements touches the axes and the plotted
       coordinates only. The quotient classes — and their DOM — are a property
       of the patterns and the inputs, so they are left alone. */
    renderProjectionUI(){
        if(!this.accordion){
            return
        }
        this.renderElements()
        this.renderProjectionControls()
        this.renderReadout()
        this.refreshPlot()
    }

    syncUI(){
        if(!this.accordion){
            return
        }
        this.renderAll()
    }

    summarizeState(){
        /* The element set and the count of pinned groups per rank. The
           lattice itself stays out: it is the payload, not a summary. */
        const pinned=this.parameters?.pinnedGroups??{}
        const pinnedTotal=Object.values(pinned).reduce((sum,keys)=>sum+(Array.isArray(keys)?keys.length:0),0)
        return {
            params:{
                elements:Array.isArray(this.parameters?.elements)?this.parameters.elements:null,
                patterns:Array.isArray(this.parameters?.patterns)?this.parameters.patterns:null,
                fit:Object.keys(this.parameters?.fit?.byRank??{}).map(Number).filter(Number.isInteger)??null
            },
            result:{
                pinnedGroups:pinnedTotal
            }
        }
    }

    serializeState(){
        const pinnedGroups={}
        for(const [rank,keys] of Object.entries(this.parameters.pinnedGroups??{})){
            const index=Number(rank)
            if(Number.isInteger(index)&&index>=1&&Array.isArray(keys)){
                pinnedGroups[index]=keys.filter(key=>typeof key==="string"&&key.length)
            }
        }
        return {
            elements:[...this.elements()],
            patterns:[...this.patterns()],
            projection:{
                ...this.parameters.projection,
                orthographic:this.plot?._orthographic??this.parameters.projection.orthographic===true
            },
            pca:{...this.parameters.pca},
            fit:{...this.parameters.fit},
            pinnedGroups,
            /* tri de rang par rang {rank -> {key, descending}} : l'ordre des
               tranches des cubes vit dans la session comme les caméras */
            rankSort:{...this.parameters.rankSort}
        }
    }

    restoreState(state){
        if(!state){
            return
        }
        if(Array.isArray(state.elements)){
            const available=this.availableElements()
            this.parameters.elements=state.elements
                .map(symbol=>String(symbol))
                .filter(symbol=>!available.length||available.includes(symbol))
        }
        if(Array.isArray(state.patterns)){
            this.parameters.patterns=state.patterns.map(pattern=>String(pattern))
            this.patternCache.clear()
        }
        if(state.projection&&typeof state.projection==="object"){
            this.parameters.projection={...this.parameters.projection,...state.projection}
        }
        if(state.pca&&typeof state.pca==="object"){
            this.parameters.pca={...this.parameters.pca,...state.pca}
        }
        if(state.fit&&typeof state.fit==="object"){
            this.parameters.fit={...this.parameters.fit,...state.fit}
        }
        if(state.pinnedGroups&&typeof state.pinnedGroups==="object"){
            this.parameters.pinnedGroups={}
            for(const [rank,keys] of Object.entries(state.pinnedGroups)){
                if(!Array.isArray(keys)) continue
                const index=Number(rank)
                if(Number.isInteger(index)&&index>=1){
                    this.parameters.pinnedGroups[index]=keys
                        .filter(key=>typeof key==="string"&&key.length)
                }
            }
        }
        if(state.rankViews&&typeof state.rankViews==="object"){
            this.parameters.rankViews={}
            for(const [rank,view] of Object.entries(state.rankViews)){
                if(view&&typeof view==="object"&&!Array.isArray(view)){
                    const index=Number(rank)
                    if(Number.isInteger(index)&&index>=1){
                        this.parameters.rankViews[index]={
                            orthographic:!!view.orthographic,
                            axis:typeof view.axis==="string"?view.axis.toLowerCase():null
                        }
                    }
                }
            }
        }
        if(state.rankSort&&typeof state.rankSort==="object"){
            this.parameters.rankSort={}
            for(const [rank,sort] of Object.entries(state.rankSort)){
                if(!sort||typeof sort!=="object"||Array.isArray(sort)) continue
                const index=Number(rank)
                if(!Number.isInteger(index)||index<1) continue
                const key=typeof sort.key==="string"?sort.key:""
                if(!key) continue
                this.parameters.rankSort[index]={key,descending:!!sort.descending}
            }
        }
        this._viewApplied=false
        this.recompute()
        this.syncUI()
    }

    suicide(options={}){
        for(const dispose of this._plotHoverDisposables??[]) dispose?.()
        this._plotHoverDisposables=[]
        this.cubeToolbar?.dispose?.()
        this.cubeToolbar=null
        this.plot?.dispose?.()
        this.plot=null
        for(const entry of this.rankCubes??[]) entry.toolbar?.dispose?.()
        for(const entry of this.rankCubes??[]) entry.plot?.dispose?.()
        for(const entry of this.rankCubes??[]) entry.hoverDispose?.()
        this.rankCubes=[]
        for(const table of this.rankTables?.values()??[]) table?.dispose?.()
        this.rankTables=null
        this.parameterPlot?.dispose?.()
        this.parameterPlot=null
        this.fitPlot?.dispose?.()
        this.fitPlot=null
        for(const panel of Object.values(this.viewPanels)){
            panel?.suicide?.()
        }
        this.viewPanels={}
        this.analysisDialog?.suicide?.()
        this.analysisDialog=null
        this.accordionRight?.suicide?.()
        this.accordionRight=null
        super.suicide(options)
    }
}
