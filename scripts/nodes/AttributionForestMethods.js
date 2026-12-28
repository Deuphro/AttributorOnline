import {CE,stylize} from "../util.js"
import * as d3 from "../../resources/vendor/d3.module.js"
import {Accordion} from "../ui/Accordion.js"
import {Dialog} from "../ui/Dialog.js"
import {Plot2DWebGL} from "../ui/Plot2DWebGL.js"
import {Wave,XYTrace} from "../formats.js"
import {Formula,FormulaCollection,positiveMassConjugate} from "../chemistry.js"
import {computePool} from "../workerPool.js"
import {buildPlan,attributeSpectrum,SortedPoints,stateToFormula,propagateForest,proposalsByPoint} from "../attribution.js"
import {computeFunnelMask,elementsInProposals} from "../funnelMask.js"
import {fitGmm2d,gaussianEllipse} from "../emGmm.js"
import {isotopologueEnvelope} from "../isotopeMatch.js"
import {forestStandards,forestComponents,componentLine,growForest,suggestWeightCut,forestGraph,forestRoot,forestCompositionDiff,forestDiffIsEmpty,forestDiffNotation,forestFindBrick,forestMergeGraphs,layoutForests,finalizeAnimatedLayout,applyGridLayout,createAnimatedLayoutWorker,advanceLayoutWorker,stopLayoutWorker,linkableBrick,DEFAULT_LINK_TOLERANCE,FOREST_LAYOUT_DEFAULTS} from "../forest.js"
import {windowFor,scaleToggle,segmentToggle} from "../utils/index.js"
import {prettyNotation} from "./formulaCollectionHelpers.js"
import {VirtualTable} from "../ui/VirtualTable.js"

/* LE COMPTEUR DES `datalist`, et il ne sert qu'à DONNER UN NOM À CHAQUE NŒUD.
   Un `id` HTML est global au document: deux panneaux d'attribution ouverts côte
   à côte ne peuvent pas partager celui de leur liste de briques, sinon le
   navigateur rattacherait les deux champs au même `datalist` — celui du premier
   nœud — et les propositions de l'un s'afficheraient dans l'autre. Un simple
   compteur suffit; il n'a pas besoin d'être stable, seulement unique. */
let forestBrickListSerial=0

export class AttributionForestMethods{
    forestState(index=this.forestInputIndex??0){
        const key=Number.isInteger(index)?index:0
        this.forestInputStates??=new Map()
        if(!this.forestInputStates.has(key)){
            this.forestInputStates.set(key,{
                selected:new Set(),activeRank:null,treeState:new Map(),
                duplicates:[],duplicateSerial:-1,merges:new Map(),
                cut:0,weights:[],suggestion:null,cutAutomatic:false
            })
        }
        return this.forestInputStates.get(key)
    }
    get forestSelected(){return this.forestState().selected}
    set forestSelected(value){this.forestState().selected=value}
    get forestActiveRank(){return this.forestState().activeRank}
    set forestActiveRank(value){this.forestState().activeRank=value}
    get forestTreeState(){return this.forestState().treeState}
    set forestTreeState(value){this.forestState().treeState=value}
    get forestDuplicates(){return this.forestState().duplicates}
    set forestDuplicates(value){this.forestState().duplicates=value}
    get forestDuplicateSerial(){return this.forestState().duplicateSerial}
    set forestDuplicateSerial(value){this.forestState().duplicateSerial=value}
    get forestMerges(){return this.forestState().merges}
    set forestMerges(value){this.forestState().merges=value}
    get forestCut(){return this.forestState().cut}
    set forestCut(value){this.forestState().cut=value}
    get forestWeights(){return this.forestState().weights}
    set forestWeights(value){this.forestState().weights=value}
    get forestSuggestion(){return this.forestState().suggestion}
    set forestSuggestion(value){this.forestState().suggestion=value}
    get forestCutAutomatic(){return this.forestState().cutAutomatic}
    set forestCutAutomatic(value){this.forestState().cutAutomatic=value}

    /* LE MERGE, ET C'EST UNE OPÉRATION PUREMENT JS.
       « Grow network » (le noyau) ne sait pas qu'on a fusionné: le graphe
       mergé vit dans `forestMerges` (clé = rank du plus grand arbre) et se
       substitue à ses sources dans `buildForestGraphs`, le layout, la
       propagation et la liste. Recliquer « Grow network » régénère l'état
       brut: rien du merge n'est persisté côté noyau, et c'est voulu. */
    forestMergedGraphs(baseGraphs,state=this.forestState()){
        const merges=state.merges
        if(!(merges?.size)||!Array.isArray(baseGraphs)) return baseGraphs
        const byRank=new Map(baseGraphs.map(g=>[g.rank,g]))
        /* L'ENTRÉE EST LA PROVENANCE, ET NON LA CLÉ DE LA MAP.

           La map est indexée par le rang du plus grand arbre, donc deux fusions
           en chaîne écrivent la MÊME clé: la seconde remplaçait la première, et
           l'historique des arbres absorbés disparaissait avec. On ne cherche donc
           plus « la fusion de ce rang », mais « la fusion à laquelle ce rang
           appartient » — ce qui tient même quand les clés se recouvrent. */
        const absorbing=new Map()
        for(const merged of merges.values()){
            for(const rank of merged?.mergedFrom??[]){
                if(!absorbing.has(rank)) absorbing.set(rank,merged)
            }
        }
        const consumed=new Set()
        const out=[]
        for(const graph of baseGraphs){
            if(consumed.has(graph.rank)) continue
            const merged=absorbing.get(graph.rank)
            if(merged&&merged.mergedFrom?.every(rank=>byRank.has(rank))){
                for(const rank of merged.mergedFrom) consumed.add(rank)
                out.push(merged)
            }else{
                out.push(graph)
            }
        }
        return out
    }
    /* LES BRIQUES DE LIAISON, DANS L'ORDRE OÙ LA PROPAGATION LES INDEXE.

       `link.standard` n'est pas un identifiant de brique: c'est un RANG dans la
       liste des références, et `propagateForest` lit `references[link.standard]`
       où `references` est filtrée par `linkableBrick` (voir
       `attributeTree`). C'est donc CETTE liste — et elle seule — qui donne la
       signification d'un rang. Toute écriture de `link.standard` passe par ici.

    LE FILTRE EST `linkableBrick`: seules les masses strictement positives
    sont transmises au crible, dont les écarts sont croissants. Les saisies
    négatives sont déjà conjuguées par le lecteur de formules partagé. */
    forestLinkBricks(){
        return((this.forestLinkPlan?.items??[]).filter(linkableBrick))
    }
    /* FUSIONNE LES ARBRES DESSINÉS, DU PLUS GRAND AU PLUS PETIT.
       Chaque maillon relie deux racines successives par leur différence
       stoichiométrique. Si le diff ne correspond à aucune brique du plan de
       liaison, la brique est AJOUTÉE (groupes forêt + plan rafraîchis), puis
       la propagation déroule depuis la grande racine avec la mécanique
       existante (`attributeTree` → `propagateForest`). Rend null si tout va
       bien, sinon un message d'erreur pour le readout. */
    async mergeSelectedForests(){
        const inputIndex=this.forestInputIndex??0
        const state=this.forestState(inputIndex)
        const batch=this.forestGraphs?.[inputIndex]
        if(!batch?.graphs?.length) return "no network yet — press Grow network"
        if(!this.loadedTable) await this.table()
        if(!this.loadedTable) return "no periodic table yet"
        const drawn=batch.graphs
            .filter(g=>state.selected.has(g.rank))
            .sort((a,b)=>(b.size??b.vertices.length)-(a.size??a.vertices.length))
        if(drawn.length<2) return "select at least two trees to merge"
        /* UNE COPIE NE SE FUSIONNE PAS: elle n'a pas de composant dans le
           noyau, donc le merge ne retrouverait pas sa provenance et
           disparaîtrait silencieusement à la reconstruction. */
        if(drawn.some(graph=>graph.duplicateOf!=null))
            return "a blue copy cannot be merged: compare it, or duplicate after merging"
        const attributions=[]
        for(const graph of drawn){
            const attribution=await this.attributeTree(graph)
            if(!attribution) return `tree #${graph.rank} has no attribution yet`
            const rootRow=attribution.rows.find(row=>row.index===graph.rootIndex)
            if(!rootRow?.formula) return `tree #${graph.rank} has no root formula yet`
            attributions.push({graph,rootFormula:rootRow.formula})
        }
        const links=[]
        for(let i=0;i<attributions.length-1;i++){
            /* LE SENS EST DÉCIDÉ PAR LA MASSE, ET PAR L'INDICE DU SOMMET.

               `propagateForest` applique la brique DE `u` VERS `v`
               (`mergeComposition(…, isU?1:-1)`), donc la brique doit être, très
               exactement, `v − u`. Les deux se valent en masse, et l'ordre des
               deux racines était jusqu'ici déduit de la TAILLE de l'arbre — un
               arbre de 200 pics peut avoir la racine la plus légère. La brique
               était alors la différence dans un sens, et appliquée dans
               l'autre: le lien produisait une formule qui n'était ni l'un ni
               l'autre.

               C'est aussi ce qui rend le poids honnête: il se calcule sur
               l'écart signé `m(v) − m(u)`, comparé à une masse de référence
               elle-même signée. Avec une brique en magnitudes et un écart en
               valeur absolue, les deux erreurs se compensaient parfois et se
               cumulaient d'autres fois — 60 Da d'écart sur une substitution,
               mesuré. */
            const pair=[attributions[i],attributions[i+1]]
                .sort((a,b)=>a.graph.rootIndex-b.graph.rootIndex)
            const low=pair[0]
            const high=pair[1]
            const rawDiff=forestCompositionDiff(
                high.rootFormula.composition,low.rootFormula.composition)
            let diffMass=0
            for(const [element,byA] of rawDiff)
                for(const [A,count] of byA) diffMass+=element.isotope(A).mass*count
            const conjugated=diffMass<0
            const diff=positiveMassConjugate(rawDiff)
            const lowRoot=low.graph.vertices.find(v=>v.index===low.graph.rootIndex)
            const highRoot=high.graph.vertices.find(v=>v.index===high.graph.rootIndex)
            if(forestDiffIsEmpty(diff)){
                links.push({u:low.graph.rootIndex,v:high.graph.rootIndex,
                    weight:0,standard:-1,label:"="})
                continue
            }
            const items=()=>((this.forestLinkPlan?.items??[]).filter(linkableBrick))
            let standard=forestFindBrick(items(),diff)
            let label=null
            if(standard<0){
                /* LA BRIQUE EST LA DIFFÉRENCE SIGNÉE, et non la somme de ses
                   MAGNITUDES. Les magnitudes perdaient deux choses: les signes,
                   donc l'affichage devenait l'inverse de la différence; et la
                   masse, donc le poids du lien sortait faux. `-C-H+N-O` devenait
                   `CHNO`, pesant 43 Da, alors que la différence réelle pesait
                   −15: l'écart valait 58 Da de pure erreur de modèle. */
                const notation=forestDiffNotation(diff)
                const current=this.readGroups(this.parameters.forestGroups,"combining")
                this.parameters.forestGroups=[...current,{group:notation,min:0,max:1,ratio:1}]
                this.refreshForestPlan()
                standard=forestFindBrick(items(),diff)
                if(standard<0){
                    return `cannot link #${low.graph.rank} to #${high.graph.rank}: `
                        +`${notation} matches nothing, even added`
                }
                label=items()[standard]?.notation??notation
            }else{
                label=items()[standard]?.notation??null
            }
            const refMass=(this.forestPlan?.masses??[])[standard]??0
            /* Le crible ne voit que l'écart POSITIF et une référence positive. */
            const gap=Math.abs((highRoot?.mass??0)-(lowRoot?.mass??0))
            const weight=Number.isFinite(refMass)?Math.abs(gap-refMass):0
            const u=conjugated?high.graph.rootIndex:low.graph.rootIndex
            const v=conjugated?low.graph.rootIndex:high.graph.rootIndex
            links.push({u,v,weight,standard,label})
        }
        const merged=forestMergeGraphs(drawn,links)
        if(!merged) return "merge produced nothing"
        state.merges.set(merged.rank,merged)
        state.selected.clear()
        state.selected.add(merged.rank)
        state.activeRank=merged.rank
        this.forestAttributions?.byGraph?.delete(merged)
        for(const {graph} of attributions){
            this.forestAttributions?.byGraph?.delete(graph)
        }
        this.forestLayoutOf=null
        this.renderForest()
        await this.publishForestCollections()
        return null
    }
    buildForestGraphs(){
        /* LE REBÂTIMENT EST MÉMOÏSÉ SUR LES COMPOSANTS ET SUR LA VUE.
           Les composants disent quels arbres existent; la vue — merges, forme
           de la racine, copies — dit ce qu'on en fait. Un merge ou une racine
           déplacée change la signature: on reconstruit une fois, et les
           identités neuves périmpent naturellement le cache d'attribution. */
        const source=this.forestComponents??[]
        const signature=JSON.stringify(source.map((_,index)=>
            this.forestViewSignature(this.forestState(index))))
        if(this.forestGraphsOf===source
            &&this.forestGraphsSignature===signature
            &&Array.isArray(this.forestGraphs)) return this.forestGraphs
        this.forestGraphsOf=source
        this.forestGraphsSignature=signature
        this.forestAttributions=null
        this.forestGraphs=[]
        for(let batchIndex=0;batchIndex<source.length;batchIndex++){
            const batch=source[batchIndex]
            if(!batch) continue
            const state=this.forestState(batchIndex)
            /* `points.order` est le tri: `points.x[order[i]]` est la i-ème masse
               par ordre croissant, et c'est ce rang que le noyau numérote. */
            const points=batch.points
            const masses=points?Array.from(points.order.map(index=>points.x[index])):[]
            const intensities=points?Array.from(points.order.map(index=>points.y[index])):[]
            const graphs=this.forestMergedGraphs(
                forestGraph(batch.components??[],{masses,intensities}),state)
            for(const graph of graphs) this.applyForestTreeState(graph,state)
            this.forestGraphs.push({
                title:batch.title??"attribution",
                sourceWaveId:batch.sourceWaveId,
                points,
                graphs
            })
        }
        /* LES COPIES VIVENT À CÔTÉ DE LEUR SOURCE, dans le même lot: une copie
           n'a pas de points propres, elle réutilise le tri de l'arbre d'origine
           et doit donc être dessinée par le même lot. */
        for(let batchIndex=0;batchIndex<this.forestGraphs.length;batchIndex++){
            const state=this.forestState(batchIndex)
            const batch=this.forestGraphs[batchIndex]
            for(const definition of state.duplicates){
                const sourceGraph=batch.graphs.find(graph=>graph.rank===definition.sourceRank)
                if(!sourceGraph) continue
                const copy=this.cloneForestGraph(sourceGraph,definition)
                this.applyForestTreeState(copy,state)
                batch.graphs.push(copy)
            }
        }
        return this.forestGraphs
    }
    /* LA SIGNATURE DE VUE. Elle couvre ce qui change la FORME du réseau:
       les merges et les copies. La racine choisie et la formule imposée n'y
       sont PAS: elles se posent directement sur le graphe vivant, et les faire
       entrer ici forcerait une reconstruction — donc une nouvelle identité de
       lot — à chaque clic sur un sommet, ce qui relancerait l'animation de
       mise en page. La sélection ne change aucun graphe et n'y est pas non
       plus. */
    forestViewSignature(state=this.forestState()){
        const merges=[...state.merges.values()]
            .map(graph=>`${graph.rank}:${(graph.mergedFrom??[]).join(",")}`)
            .sort()
            .join("|")
        const duplicates=state.duplicates
            .map(definition=>`${definition.rank}:${definition.sourceRank}:${definition.colour}`)
            .join("|")
        return `${merges}::${duplicates}`
    }
    /* APPLIQUER L'ÉTAT D'UN ARBRE. La racine et la formule imposée survivent
       aux reconstructions parce qu'elles vivent dans `forestTreeState`, clé =
       rang; on les repose sur le graphe neuf au moment où il naît. */
    applyForestTreeState(graph,state=this.forestState()){
        if(!graph) return graph
        const treeState=state.treeState.get(graph.rank)
        if(!treeState) return graph
        if(Number.isInteger(treeState.rootIndex)
            &&(graph.vertices??[]).some(vertex=>vertex.index===treeState.rootIndex)){
            graph.rootIndex=treeState.rootIndex
            for(const vertex of graph.vertices) vertex.isRoot=vertex.index===treeState.rootIndex
        }
        if(treeState.rootFormulaOverride?.formula) graph.rootFormulaOverride=treeState.rootFormulaOverride
        return graph
    }
    /* UNE COPIE EST UN CLONE PROFOND DE LA GÉOMÉTRIE, PAS DU CALCUL.
       Les sommets et les liens sont recopiés pour que bouger la racine de la
       copie ne touche pas l'original; la formule imposée de la source est
       effacée, la copie repart de sa propre racine. */
    cloneForestGraph(source,definition){
        const clone={
            ...source,
            rank:definition.rank,
            duplicateOf:definition.sourceRank,
            colour:definition.colour,
            rootFormulaOverride:null,
            vertices:(source.vertices??[]).map(vertex=>({...vertex})),
            links:(source.links??[]).map(link=>({...link}))
        }
        if(source.mergedFrom) clone.mergedFrom=[...source.mergedFrom]
        return clone
    }
    forestGraphByRank(rank){
        return this.activeForestBatch()?.graphs?.find(graph=>graph.rank===rank)??null
    }
    activeForestBatch(){return this.forestGraphs?.[this.forestInputIndex??0]??null}
    forestRootVertex(graph){
        return (graph?.vertices??[]).find(vertex=>vertex.index===graph.rootIndex)??null
    }
    setForestRootIndex(graph,vertexIndex){
        if(!graph||!Number.isInteger(vertexIndex)) return null
        const vertex=graph.vertices?.find(candidate=>candidate.index===vertexIndex)
        if(!vertex) return null
        if(graph.rootIndex===vertexIndex) return vertex
        graph.rootIndex=vertexIndex
        for(const candidate of graph.vertices)
            candidate.isRoot=candidate.index===vertexIndex
        this.forestTreeState??=new Map()
        const treeState=this.forestTreeState.get(graph.rank)??{}
        treeState.rootIndex=vertexIndex
        treeState.rootFormulaOverride=null
        this.forestTreeState.set(graph.rank,treeState)
        graph.rootFormulaOverride=null
        const batchComp=this.forestComponents?.[this.forestInputIndex??0]
        const component=batchComp?.components?.find(item=>item.rank===graph.rank)
        if(component){
            component.root=vertexIndex
            component.rootMass=vertex.mass
        }
        this.forestAttributions?.byGraph?.delete(graph)
        return vertex
    }
    forestRootReading(graph){
        if(!graph) return null
        const override=graph.rootFormulaOverride
        if(override?.formula) return {
            index:graph.rootIndex,
            formula:override.formula,
            notation:override.notation??prettyNotation(override.formula),
            errorPpm:override.errorPpm
        }
        const rows=this.forestAttributions?.byGraph?.get(graph)?.rows??[]
        return rows.find(row=>row.index===graph.rootIndex)??null
    }
    activeForestGraph(){
        if(!Number.isInteger(this.forestActiveRank)) return null
        return this.forestGraphByRank(this.forestActiveRank)
    }
    forestGraphBatch(graph){
        for(const batch of this.forestGraphs??[]){
            if(batch.graphs?.includes(graph)) return batch
        }
        return null
    }
    /* PUBLIER LE SOMMET CLIQUÉ AU RESTE DE L'APPLI.
       Le point du réseau vient d'un pic de la vague d'entrée: `vertex.index`
       est son rang TRIÉ, et `points.order` rend l'indice d'origine. On émet la
       même forme que `FormulaCollectionNode` — masse, indice source, clé de
       formule quand l'attribution est connue — pour que le Probe, les tracés
       et le calculateur de masse voient le même point. */
    broadcastForestPoint(graph,vertex){
        if(!graph||!vertex) return
        const batch=this.forestGraphBatch(graph)
        const order=batch?.points?.order
        const original=order?order[vertex.index]:vertex.index
        const sourcePointIndex=Number.isInteger(original)?original:vertex.index
        const rows=this.forestAttributions?.byGraph?.get(graph)?.rows??[]
        const row=rows.find(candidate=>candidate.index===vertex.index)??null
        const mass=Number.isFinite(vertex.mass)?vertex.mass:null
        const title=batch?.title??(graph.duplicateOf!=null
            ?`copy of #${graph.duplicateOf}`
            :`tree #${graph.rank}`)
        const msg={
            type:"POINT_SELECTED",
            pointId:`${batch?.title??"forest"}:${vertex.index}`,
            pointIndex:vertex.index,
            sourcePointIndex,
            sourceWaveId:batch?.sourceWaveId,
            sourceWaveTitle:batch?.title,
            traceTitle:title,
            x:mass,
            y:vertex.intensity,
            mass,
            isMass:mass!==null,
            ...(row?.formula?.key?{formulaKey:row.formula.key}:{}),
            ...(row?.formula?{formulaNotation:prettyNotation(row.formula)}:{})
        }
        globalThis.dispatchEvent(new CustomEvent("POINT_SELECTED",{
            detail:{msg,emitter:this}
        }))
        const event=this.events?.broadcast?.pointSelectedSync?.(msg)
        if(event) dispatchEvent(event)
    }
    /* L'ATTRIBUTION D'UN ARBRE, ET ELLE EST PARESSEUSE.
       La racine est sondée avec le plan de GAUCHE — `attributeSpectrum` sur
       ±0,5 Da, exactement comme le Probe — puis `propagateForest` déroule les
       formules le long des liens avec les compositions du plan de DROITE
       (`forestLinkPlan`, même ordre que `link.standard`).
       Le cache est clé sur l'identité des deux plans plus les réglages de
       lecture: changer un groupe invalide, changer la sélection ne touche à
       rien. La table partagée du plan voyage avec les formules — jamais une
       copie, sinon la session porterait un tableau périodique par formule. */
    async attributeTree(graph){
        if(!graph||!Number.isInteger(graph.rootIndex)) return null
        if(!this.loadedTable) await this.table()
        if(!this.loadedTable) return null
        const plan=this.buildPlan()
        const linkPlan=this.forestLinkPlan
        const ppm=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):10
        const bestMatches=Math.max(1,Math.trunc(Number(this.parameters.bestMatches))||3)
        /* CLÉ DE CONTENU, PAS D'IDENTITÉ — ET UN CACHE PAR ARBRE.

           `buildPlan()` RECONSTRUIT `this.plan` à chaque appel, donc la
           comparaison d'identité précédente ne pouvait jamais être vraie: le
           crible repartait de zéro à chaque visite, et un seul emplacement
           ne servait qu'au dernier arbre visité. Ce sont les RÉGLAGES qui
           décident du résultat — groupes, ratios, charges, plan de liaison,
           fenêtre, profondeur, table — donc c'est eux qu'on compare, dans un
           `Map` indexé par graphe: changer la sélection ne recalcule RIEN,
           changer un groupe recalcule TOUT, une fois. */
        const key={
            combining:JSON.stringify(this.parameters.combining??null),
            ionising:JSON.stringify(this.parameters.ionising??null),
            ratio:Number(this.parameters.ratio),
            chargeMin:Number(this.parameters.chargeMin),
            chargeMax:Number(this.parameters.chargeMax),
            linkPlan,ppm,bestMatches,table:this.loadedTable
        }
        const cached=this.forestAttributions
        const same=cached&&cached.key
            &&cached.key.combining===key.combining
            &&cached.key.ionising===key.ionising
            &&cached.key.ratio===key.ratio
            &&cached.key.chargeMin===key.chargeMin
            &&cached.key.chargeMax===key.chargeMax
            &&cached.key.linkPlan===key.linkPlan
            &&cached.key.ppm===key.ppm
            &&cached.key.bestMatches===key.bestMatches
            &&cached.key.table===key.table
        if(!same) this.forestAttributions={key,byGraph:new Map()}
        const byGraph=this.forestAttributions.byGraph
        if(byGraph.has(graph)) return byGraph.get(graph)
        const rootVertex=graph.vertices.find(vertex=>vertex.index===graph.rootIndex)
        if(!rootVertex||!Number.isFinite(rootVertex.mass)) return null
        /* LA FORMULE IMPOSÉE COURT-CIRCUITE LA SONDE. C'est elle, et pas la
           meilleure lecture, que `propagateForest` déroule; sans elle on garde
           exactement le comportement du Probe: meilleure lecture à ±0,5 Da. */
        let rootFormula=graph.rootFormulaOverride?.formula??null
        if(!rootFormula){
            let probed
            try{
                probed=attributeSpectrum(plan,windowFor(rootVertex.mass),{
                    limit:Infinity,ppm,bestMatches
                })
            }catch{
                return null
            }
            const centre=(probed.entries??[])
                .filter(entry=>entry.target?.index===1)
                .sort((a,b)=>Math.abs(a.errorPpm)-Math.abs(b.errorPpm))
            if(!centre.length) return null
            rootFormula=centre[0].formula
            if(!rootFormula) return null
        }
        const references=(linkPlan?.items??[])
            .filter(linkableBrick)
            .map(item=>({composition:item.composition??null}))
        const result=propagateForest(graph,rootFormula,references,{
            table:this.loadedTable
        })
        if(!result) return null
        byGraph.set(graph,result)
        return result
    }


/* LA MISE EN PLACE, CALCULÉE UNE FOIS PAR RÉSEAU.

   Elle vient de `forest.js` et ne dépend que du graphe: elle n'est donc PAS
   dans le rendu. Un moteur de force recalculé à chaque image donnerait deux
   réseaux différents pour un même « Grow network », et la comparaison d'un
   run à l'autre — le seul usage de ce graphique — deviendrait impossible.

AFFICHE SEULEMENT LES ARBRES SÉLECTIONNÉS, côte à côte en force-directed.
    Supporte deux modes: statique (layoutForests complet) ou animé (worker).
    AUCUN `await` ICI, ET C'EST VOLONTAIRE: en mode animé la fonction retourne
    une PROMESSE de layout (initialisation des sessions dans le worker), en
    mode statique elle retourne le layout — les deux passent par `await` chez
    son seul appelant (`renderForestPlot`), et le corps reste synchrone. */
forestOverviewLayout({animate=false}={}){
        const box=this.forestPlotBox
        if(!box) return null
        const batch=this.activeForestBatch()
        if(!batch?.graphs?.length) return null
        const width=Math.max(240,Math.round(box.clientWidth||600))
        const height=Math.max(160,Math.round(box.clientHeight||this.forestPlotHeight||260))
        /* FILTRER LES GRAPHES SÉLECTIONNÉS. */
        const selectedGraphs=batch.graphs.filter(g=>this.forestSelected.has(g.rank))
        if(!selectedGraphs.length) return null
        /* CLÉ DE CACHE: batch + rangs sélectionnés + taille boîte + mode animé.
           `filter` crée un tableau NEUF à chaque appel, donc comparer des
           tableaux par `===` manque toujours — la clé retient le batch (stable
           tant que « Grow network » n'a pas retournée) et la signature des
           rangs, pas le tableau filtré. */
        const ranks=selectedGraphs.map(g=>g.rank).join(",")
        /* Les réglages FR font partie de la clé: changer `FOREST_LAYOUT_DEFAULTS`
           sans invalider redessinerait l'ancien layout figé. */
        const tune=this.forestTune??FOREST_LAYOUT_DEFAULTS
        const tuneKey=[tune.iterations,tune.ideal,tune.repulsion,tune.restBase,tune.restSpan,tune.gravity,tune.tempStart,tune.tempEnd,tune.fac,tune.viscosity,tune.springExponent,tune.massForce,tune.defectForce,tune.errorForce,tune.depthForce].join(",")
        const cacheKey={batch,width,height,ranks,animate,tune:tuneKey}
        const cached=this.forestLayoutOf
        if(cached&&cached.key.batch===cacheKey.batch
            &&cached.key.ranks===cacheKey.ranks
            &&cached.key.width===cacheKey.width
            &&cached.key.height===cacheKey.height
            &&cached.key.animate===cacheKey.animate
            &&cached.key.tune===cacheKey.tune){
            /* LE PENDING COMPTE AUSSI: le mode animé attend le worker, et un
               second rendu pendant cette attente doit RÉCLAMER ce MÊME layout
               en cours, pas ouvrir une seconde paire de sessions par arbre. */
            return cached.layout??cached.pending??null
        }
        /* LES ÉTATS DE L'ANCIEN LAYOUT, ET ILS DOIVENT ÊTRE LIBÉRÉS: chacun
           non réutilisé porte une session dans le worker. `stopLayoutWorker`
           répond à la promesse éventuellement en vol avant de supprimer la
           session — jamais de promesse abandonnée. */
        const previous=cached?.layout?.animatedStates
        const release=(reused)=>{
            if(!Array.isArray(previous)) return
            for(const state of previous){
                if(reused&&reused.has(state)) continue
                stopLayoutWorker(state)
            }
        }
        if(animate){
            /* MODE ANIMÉ WORKER: chaque graphe reçoit sa SESSION dans le
               worker; les états existants sont réutilisés par rang. */
            const previousByRank=new Map()
            if(Array.isArray(previous)
                &&cached?.key?.batch===batch
                &&cached?.key?.tune===tuneKey){
                for(const state of previous){
                    if(state?.graph&&Number.isInteger(state.graph.rank)) previousByRank.set(state.graph.rank,state)
                }
            }
            /* LE CACHE EST POSÉ AVANT TOUTE ATTENTE: `init` est asynchrone, et
               deux rendus qui se chevauchent doivent lire la MÊME entrée. */
            const entry={key:cacheKey,layout:null,pending:null}
            this.forestLayoutOf=entry
            entry.pending=Promise.all(selectedGraphs.map(graph=>
                previousByRank.get(graph.rank)??createAnimatedLayoutWorker(graph,tune)
            )).then(animatedStates=>{
                /* LE CACHE A PU CHANGER PENDANT L'ATTENTE: ce layout n'est plus
                   demandé — on rend les sessions qu'on vient d'ouvrir, sans
                   toucher à celles réutilisées (l'entrée suivante en hérite). */
                if(this.forestLayoutOf!==entry){
                    const inherited=new Set(Array.isArray(previous)?previous:[])
                    for(const state of animatedStates) if(!inherited.has(state)) stopLayoutWorker(state)
                    return null
                }
                release(new Set(animatedStates))
                /* Finalise chaque état initial et applique la grille pour le premier rendu. */
                const placed=animatedStates.map(s=>finalizeAnimatedLayout({positions:s.positions,ideal:s.params?.ideal??tune.ideal,count:s.graph.vertices.length,graph:s.graph}))
                const gridded=applyGridLayout(placed,{width,height})
                const layout={
                    width,height,
                    groups:gridded.groups,
                    animatedStates,
                    animating:true,
                    totalIterations:tune.iterations
                }
                entry.layout=layout
                return layout
            })
            /* UN REJET NE DOIT PAS EMMPOISONNER LE CACHE: la prochaine
               tentative doit repartir de zéro, pas réclamer le même mort. */
            entry.pending.catch(()=>{
                if(this.forestLayoutOf===entry) this.forestLayoutOf=null
            })
            return entry.pending
        }
        /* MODE STATIQUE (par défaut): layoutForests complet. */
        release(null)
        const layout=layoutForests(selectedGraphs,{width,height})
        this.forestLayoutOf={key:cacheKey,layout}
        return layout
    }

    /* AVANCE L'ANIMATION D'UNE FRAME et met à jour le plot.
BOUCLE CONTINUE: pas de fin — le graphe respire tant qu'il est affiché.
        `advanceLayoutWorker` peut marquer `done` (convergence), on l'ignore: on
        continue d'avancer, le momentum fait osciller autour de l'équilibre. */
    async advanceForestAnimation(){
        const cached=this.forestLayoutOf
        if(!cached||!cached.layout?.animatedStates) return true
        const layout=cached.layout
        layout.animating=true
        /* 2 pas par frame: 1 pas à 60fps ondule à peine — le temps qu'on le
           voie il faut 10 s. 2 pas = vivant sans téléporter. Au-delà, le
           cubique dépasse le repos et ça pompe. */
        const stepsPerFrame=2
        const finished=[]
        for(let i=0;i<layout.animatedStates.length;i++){
            const state=layout.animatedStates[i]
            /* LA SESSION DÉTIENT `iteration` ET DONC LA TEMPÉRATURE: la remise
               à zéro au plafond (« le graphe respire ») appartient au worker,
               à chaque `resume`. Ici on ne fait que relancer — c'est
               `state.done=false` qui autorise l'avancée suivante. */
            state.done=false
            await advanceLayoutWorker(state, stepsPerFrame)
            finished.push(finalizeAnimatedLayout({positions:state.positions, ideal:state.params?.ideal??FOREST_LAYOUT_DEFAULTS.ideal, count:state.graph.vertices.length, graph:state.graph}))
        }
        /* `placed` RESTE du même type: `applyGridLayout` ne lit que des entrées
           `{graph,positions,minX,minY,w,h}` — jamais des groupes grillés. */
        const placed=finished
        const gridded=applyGridLayout(placed,{width:layout.width,height:layout.height})
        layout.groups=gridded.groups
        /* DESSINE SANS RECRÉER: `renderForestPlot` invaliderait `forestLayoutOf`
           et repartirait du cercle — ici on peint le layout qu'on vient
           d'avancer. */
        this.drawForestLayout(layout)
        return false
    }

    /* LE DESSIN, ET IL NE FAIT QUE LIRE DES POSITIONS.

       LES SOMMETS SONT GROUPÉS PAR TRANCHE D'ERREUR — huit traces, pas un
       anneau par sommet. Une trace par sommet donnerait dix mille entrées de
       légende et dix mille nœuds; huit traces donnent huit teintes, et c'est
       exactement ce que l'œil sait comparer. LEUR COULEUR EST L'ERREUR DE LA
       FORMULE (`forestErrorColor`); les liens, eux, portent la NATURE de la
       différence — un briques, une couleur — et leur propre légende. */
    /* LES COULEURS DES SOMMETS, ET C'EST L'ERREUR QUI LES PEINT.

       Huit tranches, pas un anneau par sommet isolé: teinte continue du bleu
       ciel (erreur nulle) au rouge vif (erreur de fenêtre ou pire), par
       interpolation HSL — le chemin RGB traverserait le gris, le HSL passe
       par des brisées lisibles. L'échelle est UNIQUE: la fenêtre ppm, ou le
       pire écart du lot à défaut de fenêtre, exactement la même que celle de
       l'histogramme du récapitulatif. */
    static FOREST_COLOR_STEPS=8

    /* LA HAUTEUR D'UNE LIGNE DE LA LISTE, ET ELLE EST FIXE.
       `VirtualRowList` calcule la fenêtre visible par `index × hauteur`: une
       ligne qui respire selon la longueur de la formule décalerait toutes les
       suivantes et la liste mentirait sur sa position. Une seule ligne tient
       donc dans 26 px, texte tronqué par ellipse. */
    static FOREST_ROW_HEIGHT=26

    /* LE BLEU D'UNE COPIE D'ARBRE. Il ne vient pas de la rampe d'erreur, qui
       appartient aux anneaux: c'est l'identité de la COPIE, pas une mesure. */
    static FOREST_DUPLICATE_COLOUR="#78b4ff"

    /* L'ARRONDI DES AFFICHAGES ppm: deux décimales, sans zéro mort. */
    formatPPM(value){
        const number=Number(value)
        if(!Number.isFinite(number)) return "—"
        return String(Math.round(number*100)/100)
    }

    /* UNE COULEUR, ET ELLE EST CONTINUE (t ∈ [0,1] → hex).

       hue 213° (le bleu ciel `#78b4ff` de la palette) → 360° (rouge),
       clarté 74% → 57%, saturation pleine: t=0 retombe sur la palette du
       programme, t=1 sur le rouge d'alerte `.badge.req`. */
    static forestErrorColor(t){
        const clamped=Math.min(1,Math.max(0,Number(t)||0))
        const hue=213+clamped*(360-213)
        const lightness=74-clamped*(74-57)
        const h=((hue%360)+360)%360
        const chroma=1-Math.abs(lightness/50-1)
        const x=chroma*(1-Math.abs((h/60)%2-1))
        const m=lightness/100-chroma/2
        let r=0,g=0,b=0
        if(h<60){r=chroma;g=x}
        else if(h<120){r=x;g=chroma}
        else if(h<180){g=chroma;b=x}
        else if(h<240){g=x;b=chroma}
        else if(h<300){r=x;b=chroma}
        else{r=chroma;b=x}
        const hex=value=>Math.round(Math.min(1,Math.max(0,value))*255)
            .toString(16).padStart(2,"0")
        return `#${hex(r+m)}${hex(g+m)}${hex(b+m)}`
    }

    /* LA PALETTE DES BRIQUES, et elle est celle du programme.

       Le bleu `#78b4ff` des listes ionisantes ouvre la série, puis le vert de
       l'accent, puis l'orange et le rouge d'alerte que la feuille de style
       declare pour `.badge.warn` et `.badge.req`. Une palette inventée ici
       ferait un graphique qui ne ressemble à rien du reste de l'application. */
    static FOREST_FORMULA_COLOURS=["#78b4ff","#aef22e","#ffb02e","#ff6363","#c58cff"]

    /* LE SEGMENT COLORÉ PAR ERREUR A BESOIN D'UN ppm, ET LE LIEN N'EN PORTE
       QU'UN EN DA.

       `link.weight` est l'écart ABSOLU entre la différence de deux pics et la
       masse de la brique attendue (forest.js:548) — il n'a pas de sens tout
       seul: 5 mDa sont un lien excellent sur un pic de 40 et un lien affreux
       sur un pic de 2000. Le ramener en ppm exige donc un dénominateur, et le
       seul qui ait du sens est l'ION PARENT — celui dont le pic est le plus
       léger des deux, `link.u`. C'est la convention de la formule
       forestière : une perte se juge sur la masse qui l'a subie, pas sur celle
       qu'elle a perdue. Renvoyer l'écart sur le poids DU TERRITOIRE et non
       sur sa propre masse donnerait à un lien de 0.3 % le même nombre qu'un
       lien de 30 %, parce que tous deux pèsent 0.003 Da.

       Le dénominateur est donc la MASSE MESURÉE du parent, pas sa masse
       théorique : la formule du sommet n'est pas encore attribuée au moment où
       le graphe est dessiné, et une attribution absente ne doit pas faire
       disparaître l'erreur. `null` — pas `0`, pas `NaN` — quand le parent est
       introuvable ou de masse nulle, parce que `null` se teste et que `0` se
       multiplie. */
    forestLinkErrorPpm(graph,link){
        const table=this.forestPpmByGraph(graph)
        if(!table) return null
        const key=link
        /* LE CACHE EST FAIT SUR L'IDENTITÉ DU LIEN, pas sur son poids: deux
           liens distincts peuvent porter le même écart, et les confondre
           donnerait à l'un la couleur de l'autre. Une clé `${u}:${v}`
           suffirait — les deux sens d'un même couple donnent le même parent,
           donc le même ppm — mais l'objet lui-même est gratuit et exact. */
        if(table.has(key)) return table.get(key)
        const ppm=this.forestLinkErrorPpmUncached(graph,link)
        table.set(key,ppm)
        return ppm
    }

    /* LE VRAI CALCUL, et il ne s'exécute qu'une fois par lien.

       Il était linéaire en `vertices` pour trouver la masse du parent: called
       deux fois par lien et par frame (une pour l'échelle, une pour le tracé),
       c'était un scan de la liste des sommets à chaque fois. Sur un arbre de
       3000 pics et 3000 liens, ça voulait dire quelques millions de
       comparaisons PAR FRAME — et c'est exactement ce qui rendait l'animation
       du mode « error » visiblement plus lente que celle du mode « nature »,
       alors que les deux dessinent exactement le même nombre de segments.

       Un graphe est IMMUABLE une fois rendu : ses sommets et ses liens ne
       changent plus, seuls leurs positions bougent. Le ppm, qui ne dépend
       que des masses et des poids, ne peut donc pas changer pendant
       l'animation — le mettre en cache n'est pas une approximation, c'est un
       constat. La `WeakMap` le prouve : le cache disparaît avec le graphe
       sans qu'aucune invalidation soit nécessaire, donc aucune invalidation
       ne peut être oubliée.

       LE MODE « NATURE » N'APPELLE PAS CE CODE et n'a donc jamais payé ce
       scan : la lenteur était propre à « error », pas au colorcode en tant
       que tel. */
    forestLinkErrorPpmUncached(graph,link){
        /* LE PARENT EST CELUI DES DEUX DONT LE NUMÉRO EST LE PLUS PETIT: les
           pics sont rangés par masse croissante, donc le parent est l'ion dont
           la perte est mesurée. Prendre `u` seul serait correct pour tout
           graphe construit par le noyau — le tri de `candidates` garantit
           `u<v` — mais cette garantie n'est pas visible depuis ici, et elle ne
           doit pas l'être: le jour où un graphe arrive réordonné, `u<v` ne
           tient plus et le ppm bascule silencieusement sur la mauvaise masse. */
        const parentIndex=Math.min(Number(link?.u),Number(link?.v))
        const parent=(graph?.vertices??[]).find(v=>v.index===parentIndex)
        const reference=Number(parent?.mass)
        if(!Number.isFinite(reference)||reference<=0) return null
        const weight=Number(link?.weight)
        if(!Number.isFinite(weight)) return null
        return weight/reference*1e6
    }

    /* LE CACHE, UNE TABLE PAR GRAPHE, CRÉÉE À LA DEMANDE.

       `null` si le graphe n'a pas de liens: rien à calculer, et surtout rien à
       stocker — une `WeakMap` qui grossit sur des graphes vides est une fuite
       déguisée. */
    forestPpmByGraph(graph){
        if(!graph?.links?.length) return null
        this._forestPpmCache??=new WeakMap()
        let table=this._forestPpmCache.get(graph)
        if(!table){
            table=new Map()
            this._forestPpmCache.set(graph,table)
        }
        return table
    }

    /* L'ÉCHELLE DE COULEUR DES SEGMENTS, et elle est FIGÉE À CHAQUE DESSIN.

       Fenêtre ppm si l'utilisateur en a donné une, sinon le pire lien du
       lot — le même repli que celui des anneaux, mais appliqué à la bonne
       grandeur. Elle est mémorisée parce que le survol d'un segment doit
       retrouver EXACTEMENT la teinte qui lui a été peinte : recalculer
       l'échelle au survol, sur un sous-ensemble de liens, donnerait un swatch
       qui ne correspond plus au segment qu'il annonce. Un calcul identique
       fait deux fois dans deux contextes différents finit toujours par
       diverger — c'est la règle, pas un risque. */
    forestLinkErrorScale(groups){
        const window=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):null
        if(window!==null) return window
        let scale=0
        for(const {graph} of groups??[]) scale=Math.max(scale,this.forestWorstLinkPpm(graph))
        return scale>0?scale:null
    }

    /* LE PIRE LIEN D'UN GRAPHE, CALCULÉ UNE SEULE FOIS.

       L'échelle demande le maximum des ppm de tous les liens affichés, et la
       frame d'animation la redemande à chaque tick: sans mémoïsation, c'était
       un parcours complet de tous les liens du lot, soixante fois par
       seconde, pour ABOUTIR AU MÊME RÉSULTAT — le pire lien d'un graphe ne
       change pas parce qu'un sommet a bougé de trois pixels.

       On mémorise donc par graphe, comme le ppm lui-même, et le maximum final
       ne porte plus que sur le NOMBRE D'ARBRES visibles: de O(sommets) par
       frame à O(arbres). Le repli à 0 distingue « pas un lien » de « un graphe
       dont aucun lien n'a de ppm », cas que la fenêtre ppm de l'utilisateur
       rattrape de toute façon. */
    forestWorstLinkPpm(graph){
        if(!graph?.links?.length) return 0
        this._forestWorstCache??=new WeakMap()
        const known=this._forestWorstCache.get(graph)
        if(known!==undefined) return known
        let worst=0
        for(const link of graph.links){
            const ppm=this.forestLinkErrorPpm(graph,link)
            if(Number.isFinite(ppm)&&ppm>worst) worst=ppm
        }
        this._forestWorstCache.set(graph,worst)
        return worst
    }

    /* LE COLORCODE DES SEGMENTS, ET IL EST RÉGLABLE.

       `nature` par défaut, parce que c'est ce que le réseau montre
       habituellement : quelle brique relie ces deux pics. Mais un graphe dont
       les segments sont tous de la même famille n'est pas encore un graphe
       d'attribution, c'est une liste — l'erreur du lien est précisément ce qui
       distingue une déduction d'une coïncidence, et elle était déjà calculée
       et déjà affichée au survol, jamais PEINTE. Le basculement se fait par le
       sélecteur posé dans la légende, pas par un paramètre caché : c'est une
       question de lecture, donc elle appartient à la lecture. */
    setForestSegmentColour(mode){
        const next=mode==="error"?"error":"nature"
        if(next===this.forestSegmentColour) return
        this.forestSegmentColour=next
        /* LE DESSIN, PAS LA DONNÉE: ni le graphe ni les formules n'ont bougé,
           seul le découpage des segments en tas change. On redessine donc le
           layout courant — un simple `drawForestLayout`, pas un
           `renderForestPlot`, qui repartirait sur le cache animé et ferait
           clignoter l'arbre pour un simple changement de couleur. */
        this.drawForestLayout(this.forestLayout)
    }

    /* `await`, CAR LE MODE ANIMÉ PASSE PAR LE WORKER: `forestOverviewLayout`
       retourne alors une PROMESSE de layout. Sans cet appel asynchrone on
       dessinerait la promesse elle-même (`layout.groups` inexistant). */
    async renderForestPlot(){
        const plot=this.forestPlot
        if(!plot) return
        /* RÉUTILISE LE CACHE: invalider ici repartirait du cercle à chaque
           frame — `forestOverviewLayout` recrée seulement si batch, sélection
           ou taille ont changé. */
        const layout=await this.forestOverviewLayout({animate:true})
        if(!layout){
            this.stopForestAnimation()
            plot.traces=[]
            this.forestVertexLabels=null
            this.drawForestLegend([],null)
            plot.drawGraph?.()
            return
        }
        this.drawForestLayout(layout)
        /* DÉMARRE LA BOUCLE si le layout vient d'être créé en mode animé:
           sans cet appel le cercle initial est dessiné une fois et ne bouge
           jamais. */
        if(layout.animating) this.startForestAnimation()
    }

    /* LE DESSIN PUR, SANS CACHE NI RECRÉATION.
       `renderForestPlot` (ensure) et `advanceForestAnimation` (tick) peignent
       le même layout: le tick ne doit jamais repasser par l'ensure, sinon il
       jette les états animés et repart du cercle. */
    drawForestLayout(layout){
        const plot=this.forestPlot
        if(!plot||!layout){
            this.drawForestLegend([],null)
            plot?.graphSVG?.select(".forest-root-links").selectAll("*").remove()
            return
        }
        const batch=this.activeForestBatch()
        if(!batch?.graphs?.length) return
        this.forestLayout=layout
        /* LA POSITION DE CHAQUE SOMMET, DANS UN INDEX UNIQUE. Le noyau numérote
           les pics par rang dans l'ordre trié, et la mise en page ne connaît que
           des positions: c'est le seul endroit où les deux mondes se rencontrent,
           donc c'est le seul endroit où une confusion serait possible. */
        const place=new Map()
        for(const group of layout.groups){
            for(const point of group.points) place.set(`${group.rank}:${point.index}`,point)
        }
        const at=(rank,index)=>place.get(`${rank}:${index}`)
        const allGroups=batch.graphs.map((graph,index)=>({graph,rank:graph.rank??index}))
        /* FILTRER PAR SÉLECTION: une case décochée n'existe pas dans la vue.
           Le repli « tout afficher si rien n'est coché » a été retiré: il
           laissait un dernier arbre fantôme en points blancs quand la dernière
           case se décochait. */
        const groups=allGroups.filter(g=>this.forestSelected.has(g.rank))
        const traces=[]

        /* UNE TRACE DE SEGMENTS, et elle tient tous les liens qu'on lui donne
           dans UN SEUL buffer (calque GL: un LineSegments partagé, pas un
           chemin par lien). `xs/ys` sont déjà des tableaux plats —
           pas de `Float64Array.from(pairs)` qui alloue 2× par trace et par
           frame. */
        const segmentTrace=(id,title,colour,opacity,xs,ys,size)=>{
            if(!xs.length) return
            traces.push(new XYTrace({
                id,title,mode:"segments",layer:"gl",
                options:{mode:"segments",layer:"gl",color:colour,opacity,
                    line:{size}},
                wave:Wave.fromCoordinates(Float64Array.from(xs),Float64Array.from(ys),{},["x","y"])
            }))
        }

        /* COMMENT UN SEGMENT EST PEINT, ET LE CHOIX EST À L'UTILISATEUR.

           `nature` — la BRICQUE (`link.label`), indexée par `link.standard` : une
           même brique porte la même couleur d'un arbre à l'autre, et c'est ce
           qu'on veut quand on cherche « où est passé le deutérium ».

           `error` — l'ÉCART DE MASSE du lien, en ppm. Les deux se lisent sur la
           même image mais ne répondent pas à la même question : la nature dit
           ce que le lien PERD, l'erreur dit s'il est CRÉDIBLE. Forcer l'un
           obligerait à sacrifier l'autre, alors que les deux tiennent dans la
           même boucle — d'où le sélecteur, dans la légende.

           L'ÉCHELLE EST LA SIENNE et elle ne se partage pas avec celle des
           anneaux : une erreur de lien et une erreur de formule ne sont pas la
           même grandeur, et les Aligner sur une rampe unique donnerait deux
           jiomètres différents la même teinte. Fenêtre ppm si l'utilisateur en
           a donné une, sinon le pire lien du lot — exactement le repli des
           anneaux, appliqué à la bonne grandeur. */
        const palette=this.constructor.FOREST_FORMULA_COLOURS
        const byError=this.forestSegmentColour==="error"
        /* Les huit tranches, comme pour les anneaux — même fabrique de couleur,
           donc les deuxrampe se lisent de la même façon. */
        const segSteps=this.constructor.FOREST_COLOR_STEPS
        /* L'ÉCHELLE EST FIGÉE ICI et réutilisée telle quelle au survol. */
        const segScale=this.forestLinkErrorScale(groups)
        this.forestSegmentScale=segScale
        const natureSlots=new Map()   // clé → rang d'apparition (repli)
        const natureBuckets=new Map() // clé → {label,colour,xs,ys,count}
        for(const {graph,rank} of groups){
            for(const link of graph.links??[]){
                const from=at(rank,link.u)
                const to=at(rank,link.v)
                if(!from||!to) continue
                /* La clé du tas, et elle change de SENS avec le mode: `s3` est la brique
                   n°3 en mode nature, c'est la tranche 3 en mode erreur. Deux
                   espaces de noms disjoints (`s`/`l` d'un côté, `x`/`x-none` de
                   l'autre) pour que le cache de la frame ne puisse pas servir
                   un segment à la mauvaise couleur juste parce que les deux
                   modes se partagent la Map. */
                let key=null
                let step=-1
                const ppm=byError?this.forestLinkErrorPpm(graph,link):null
                const scaled=byError&&ppm!==null&&segScale>0
                if(byError){
                    if(!scaled){
                        key="x-none"
                    }else{
                        step=Math.floor(Math.abs(ppm)/segScale*segSteps)
                        if(step<0) step=0
                        if(step>=segSteps) step=segSteps-1
                        key=`x${step}`
                    }
                }else if(Number.isInteger(link.standard)){
                    key=`s${link.standard}`
                }else{
                    key=`l${link.label??"?"}`
                }
                let bucket=natureBuckets.get(key)
                if(!bucket){
                    /* LE LIBELLÉ ET LA TEINTE NE SONT FABRIQUÉS QU'ICI, et c'est
                       le seul endroit où c'est nécessaire: ils décrivent la
                       TRANCHE, pas le lien. Les recomposer pour chacun des
                       milliers de liens de la frame — deux `formatPPM`, une
                       interpolation, un `forestErrorColor` — revenait à
                       fabriquer huit chaînes des milliers de fois pour n'en
                       garder que huit. C'est le mode « error » qui le paie,
                       puisque « nature » n'a qu'une étiquette à fabriquer par
                       brique. */
                    const slot=natureSlots.size
                    natureSlots.set(key,slot)
                    let label=null
                    let colour=null
                    if(byError){
                        if(step<0){
                            label="link (no ppm scale)"
                            /* LE GRIS, ET IL DIT « JE NE SAIS PAS ». Le bleu de
                               la rampe signifierait « erreur nulle », ce qui est
                               une affirmation: on ne l'a pas. */
                            colour="#8a94a6"
                        }else{
                            label=`${this.formatPPM(step/segSteps*segScale)}–${this.formatPPM((step+1)/segSteps*segScale)} ppm`
                            colour=this.constructor.forestErrorColor((step+0.5)/segSteps)
                        }
                    }else{
                        label=link.label??(Number.isInteger(link.standard)?`#${link.standard}`:"link")
                        colour=Number.isInteger(link.standard)
                            ?palette[link.standard%palette.length]
                            :palette[slot%palette.length]
                    }
                    bucket={label,colour,xs:[],ys:[],count:0}
                    natureBuckets.set(key,bucket)
                }
                bucket.xs.push(from.x,to.x)
                bucket.ys.push(from.y,to.y)
                bucket.count++
            }
        }
        for(const [key,bucket] of natureBuckets){
            segmentTrace(
                `${this.title}:forest:nature:${key}`,
                `${bucket.label} ×${bucket.count}`,
                bucket.colour,0.85,bucket.xs,bucket.ys,1)
        }

        /* LE SEGMENT ÉDITÉ, REPASSÉ PAR-DESSUS EN BLANC.

           Il est déjà dans son tas de couleur, comme les autres — donc sans
           cette trace, l'utilisateur ne verrait pas lequel il vient de
           sélectionner, et la carte qu'il vient d'ouvrir semblerait désigner
           un lien au hasard. Elle est tracée APRÈS les natures, donc peinte au
           dessus, et son titre porte la brique: elle apparaît dans le
           sélecteur de traces comme « ce que je suis en train d'éditer ». */
        const edit=this.forestSegmentEdit
        if(edit){
            const from=at(edit.rank,edit.link.u)
            const to=at(edit.rank,edit.link.v)
            if(from&&to){
                segmentTrace(
                    `${this.title}:forest:edit`,
                    `editing ${edit.link.label??`#${edit.link.standard}`}`,
                    "#ffffff",1,[from.x,to.x],[from.y,to.y],3)
            }
        }

        /* LES SOMMETS: DES ANNEAUX CREUX, COLORES PAR LEUR ERREUR.

           Le disque blanc ne laissait aucune place à l'erreur; un anneau
           (`ring`) laisse voir la nappe dessous, et sa teinte va du bleu ciel
           au rouge — la MÊME échelle que l'histogramme du récapitulatif. Les
           formules viennent de `attributeTree` (mémoïsées par graphe): sans
           résultat, l'anneau reste gris, ce qui dit vrai — rien n'est encore
           lu pour cet arbre. `forestRowIndex` indexe une fois par résultat:
           une frame d'animation ne rebâtit pas de Map O(n). */
        const ppmWindow=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):null
        const STEPS=this.constructor.FOREST_COLOR_STEPS
        let errorScale=ppmWindow
        if(errorScale===null){
            for(const {graph} of groups){
                const worst=this.forestAttributions?.byGraph?.get(graph)?.worstAbsPpm
                if(Number.isFinite(worst)&&worst>0) errorScale=Math.max(errorScale??0,worst)
            }
        }
        const unselX=[],unselY=[]
        const dupX=[],dupY=[]
        const rootByStepX=Array.from({length:STEPS},()=>[])
        const rootByStepY=Array.from({length:STEPS},()=>[])
        const rootNeutralX=[],rootNeutralY=[]
        const neutralX=[],neutralY=[]
        const errorX=Array.from({length:STEPS},()=>[])
        const errorY=Array.from({length:STEPS},()=>[])
        const vertexLabels=[]  // {x,y,text,rank} pour étiquettes de formule
        let colored=0
        for(const {graph,rank} of groups){
            const isTreeSelected=this.forestSelected.has(rank)
            const rows=this.forestAttributions?.byGraph?.get(graph)?.rows??null
            const attrByIndex=rows?this.forestRowIndex(rows):null
            for(const vertex of graph.vertices??[]){
                const point=at(rank,vertex.index)
                if(!point) continue
                if(graph.colour){
                    dupX.push(point.x); dupY.push(point.y)
                    continue
                }
                if(isTreeSelected){
                    const row=attrByIndex?attrByIndex.get(vertex.index):null
                    const err=row&&Number.isFinite(row.errorPpm)
                        ?Math.abs(row.errorPpm):null
                    let step=-1
                    if(err!==null&&errorScale>0){
                        step=Math.floor(err/errorScale*STEPS)
                        if(step<0) step=0
                        if(step>=STEPS) step=STEPS-1
                    }
                    //le glow de racine rejoint la tranche d'erreur de SON sommet:
                    //le halo reprend la teinte de l'anneau posé au même endroit
                    if(vertex.isRoot){
                        if(step<0){ rootNeutralX.push(point.x); rootNeutralY.push(point.y) }
                        else{ rootByStepX[step].push(point.x); rootByStepY[step].push(point.y) }
                    }
                    if(step<0){
                        neutralX.push(point.x); neutralY.push(point.y)
                    }else{
                        errorX[step].push(point.x)
                        errorY[step].push(point.y)
                        colored++
                    }
                }else{
                    unselX.push(point.x); unselY.push(point.y)
                }
            }
        }
        if(unselX.length){
            traces.push(new XYTrace({
                id:`${this.title}:forest:peaks:unselected`,
                title:"measured peaks (unselected)",
                mode:"points",layer:"gl",
                options:{mode:"points",layer:"gl",color:"#dfe6ee",line:{size:1},
                    marker:{shape:"circle",size:3}},
                wave:Wave.fromCoordinates(Float64Array.from(unselX),Float64Array.from(unselY),{},["x","y"])
            }))
        }
        /* LES ANNEAUX DES COPIES, EN BLEU: la couleur dit « copie », pas une
           erreur. Le halo de racine et l'échelle ppm ne s'y appliquent pas —
           une copie n'a pas encore de lecture qui lui soit propre. */
        if(dupX.length){
            traces.push(new XYTrace({
                id:`${this.title}:forest:peaks:copies`,
                title:"duplicated trees",
                mode:"points",layer:"gl",
                options:{mode:"points",layer:"gl",
                    color:AttributionForestMethods.FOREST_DUPLICATE_COLOUR,opacity:0.9,
                    line:{size:1},marker:{shape:"ring",size:6}},
                wave:Wave.fromCoordinates(Float64Array.from(dupX),Float64Array.from(dupY),{},["x","y"])
            }))
        }
        /* LE HALO DE RACINE, COLORÉ PAR L'ERREUR DU POINT QU'IL MARQUE. Chaque
           racine rejoint la tranche d'erreur de son propre sommet, donc le halo
           reprend la teinte de l'anneau posé au même endroit — informatif, pas
           décoratif. Peint AVANT les anneaux (ordre d'upload) pour rester
           derrière eux; opacité volontairement plus basse que les anneaux. */
        for(let step=0;step<STEPS;step++){
            if(!rootByStepX[step].length) continue
            const low=step/STEPS
            const high=(step+1)/STEPS
            traces.push(new XYTrace({
                id:`${this.title}:forest:rootglow:${step}`,
                title:`selected roots (${this.formatPPM(low*errorScale)}–${this.formatPPM(high*errorScale)} ppm error)`,
                mode:"points",layer:"gl",
                options:{mode:"points",layer:"gl",
                    color:this.constructor.forestErrorColor((low+high)/2),
                    opacity:0.4,line:{size:1},marker:{shape:"glow",size:6}},
                wave:Wave.fromCoordinates(Float64Array.from(rootByStepX[step]),Float64Array.from(rootByStepY[step]),{},["x","y"])
            }))
        }
        if(rootNeutralX.length){
            traces.push(new XYTrace({
                id:`${this.title}:forest:rootglow:neutral`,
                title:"selected roots (no reading yet)",
                mode:"points",layer:"gl",
                options:{mode:"points",layer:"gl",color:"#dfe6ee",opacity:0.4,
                    line:{size:1},marker:{shape:"glow",size:6}},
                wave:Wave.fromCoordinates(Float64Array.from(rootNeutralX),Float64Array.from(rootNeutralY),{},["x","y"])
            }))
        }
        /* LES ANNEAUX: gris (rien de lu pour l'arbre) puis les huit teintes
           d'erreur, de la plus petite à la plus grande. */
        if(neutralX.length){
            traces.push(new XYTrace({
                id:`${this.title}:forest:vertex:neutral`,
                title:"vertices (no reading yet)",
                mode:"points",layer:"gl",
                options:{mode:"points",layer:"gl",color:"#dfe6ee",opacity:0.5,
                    line:{size:1},marker:{shape:"ring",size:5}},
                wave:Wave.fromCoordinates(Float64Array.from(neutralX),Float64Array.from(neutralY),{},["x","y"])
            }))
        }
        for(let step=0;step<STEPS;step++){
            if(!errorX[step].length) continue
            const low=step/STEPS
            const high=(step+1)/STEPS
            traces.push(new XYTrace({
                id:`${this.title}:forest:error:${step}`,
                title:`${this.formatPPM(low*errorScale)}–${this.formatPPM(high*errorScale)} ppm error`,
                mode:"points",layer:"gl",
                options:{mode:"points",layer:"gl",
                    color:this.constructor.forestErrorColor((low+high)/2),
                    opacity:1,line:{size:1},marker:{shape:"ring",size:5}},
                wave:Wave.fromCoordinates(Float64Array.from(errorX[step]),Float64Array.from(errorY[step]),{},["x","y"])
            }))
        }

        /* `traces`, ET NON `data`: `resolveRenderTraces()` et `dataBounds()` lisent
           `this.traces` quand il y en a, et ne retombent sur `this.data` qu'en
           dernier recours. Écrire dans `data` laissait donc `traces` vide — rien
           n'était dessiné et les bornes restaient nulles, sans une seule erreur:
           un cadre muet. C'est le défaut le plus coûteux, il ne se signale pas. */
        plot.traces=traces
        /* LA LÉGENDE SUIT LA FRAME: natures de segment + échelle d'erreur.
           Elle ne reconstruit du DOM qu'à SIGNATURE changée — les frames
           d'animation, qui se répètent, ne paient rien. */
        this.drawForestLegend([...natureBuckets.values()],
            colored>0?errorScale:null,segScale)
        /* FORMULES DES RACINES PRÈS DE CHAQUE SOMMET RACINE. */
        this.hookForestLabelZoom(plot)
        this.drawForestCellTitles(groups,layout,plot)
        /* LIENS POINTILLÉS ENTRE RACINES, avec l'écart et la brique proche. */
        this.drawForestRootLinks(groups,layout,plot)
        plot.drawGraph?.()
        /* CONFIGURER L'INTERACTION SOURIS (une seule fois). */
        if(!this.forestInteractionHooked){
            this.setupForestInteraction(plot)
            this.forestInteractionHooked=true
        }
    }

    /* Ferme la carte d'édition, et redessine pour retirer la mise en valeur. */
    closeForestSegmentEditor(){
        if(!this.forestSegmentEdit) return
        this.forestSegmentEdit=null
        if(this.forestSegmentEditHost){
            this.forestSegmentEditHost.style.display="none"
            this.forestSegmentEditHost.replaceChildren()
        }
        this.drawForestLayout(this.forestLayout)
    }

    /* Ouvre la carte d'édition sur UN SEGMENT, et le met en valeur.
       `graph` est le graphe d'où vient le lien, `rank` son rang dans le
       réseau — les deux parce qu'un lien ne se désigne ni par son `u`/`v` (qui
       ne sont uniques que dans leur arbre) ni par son `standard` (qui est un
       rang de brique, partagé par tous les arbres). */
    openForestSegmentEditor(graph,rank,link){
        if(!graph||!link) return
        /* UNE COPIE NE SE DÉCOUPE PAS: le noyau ne connaît pas son rang
           négatif, donc les deux moitiés n'auraient pas de composant d'où
           revenir. */
        if(graph.duplicateOf!=null){
            if(this.forestReadout)
                this.forestReadout.textContent="a blue copy cannot be split; split the original first"
            return
        }
        this.forestSegmentEdit={graph,rank,link}
        this.renderForestSegmentEditor()
        this.drawForestLayout(this.forestLayout)
    }

    /* LA CARTE D'ÉDITION, et elle est entièrement reconstruite à chaque
       ouverture. Un champ `input` qui survit à deux segments porterait la
       valeur du précédent — donc c'est un `replaceChildren`, pas une mise à
       jour. */
    renderForestSegmentEditor(){
        const host=this.forestSegmentEditHost
        const edit=this.forestSegmentEdit
        if(!host||!edit) return
        const {link,graph,rank}=edit
        host.replaceChildren()

        const title=CE("div",{},[
            `Segment ${link.u} ↔ ${link.v} — tree #${rank}`
        ])
        stylize(title,{fontWeight:"bold"})
        host.appendChild(title)

        /* CE QUI EST ÉCRIT ICI EST L'INDEX DE LA BRIQUE, pas un texte: le champ
           est pré-rempli avec la NOTATION, parce que c'est ce que l'utilisateur
           connaît, et c'est ce qu'il retapera. Le rang vient d'un `title` et
           jamais d'une valeur affichée — un champ qui affiche « 3 » pour une
           brique ne veut rien dire pour personne. */
        const bricks=this.forestLinkBricks()
        const current=bricks[link.standard]
        const row=CE("div",{},[])
        stylize(row,{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"})
        const input=CE("input",{},[])
        input.type="text"
        input.value=current?.notation??link.label??""
        input.placeholder="CH2, NH, O, 13C..."
        input.size=Math.max(12,Math.min(28,(input.value?.length??0)+8))
        stylize(input,{flex:"1 1 160px",minWidth:"0",
            background:"rgba(255,255,255,0.08)",color:"inherit",
            border:"1px solid rgba(255,255,255,0.25)",borderRadius:"3px",
            padding:"3px 5px",fontFamily:"monospace",fontSize:"1em"})
        /* La liste des briques EXISTANTES, en proposition — et non en
           contrainte: l'utilisateur peut taper une formule absente du plan,
           auquel cas elle est ajoutée (comme au bouton « Merge »). Un
           `datalist` ne bloque rien et donne les termes du vocabulaire de la
           maison.

           L'IDENTIFIANT EST PROPRE À CE NŒUD. Deux nœuds d'attribution
           ouverts côte à côte partageraient sinon le même `id`, et le second
           `datalist` — le premier trouvé par le document — s'afficherait pour
           les deux champs: les propositions d'un arbre apneaient celles de
           l'autre. Un compteur suffit, il n'a pas besoin d'être stable. */
        const listId=this.forestBrickListId
        const datalist=CE("datalist",{id:listId},[])
        for(const brick of bricks){
            if(!brick.notation) continue
            datalist.appendChild(CE("option",{value:brick.notation},[]))
        }
        input.setAttribute("list",listId)
        row.append(input,datalist)

        const hint=CE("div",{},[
            current
                ?`now: ${current.notation} — rank ${link.standard}`
                :`now: ${link.label??"(none)"} — not a reference of the plan`,
            `error ${Number(link.weight??0).toFixed(4)} Da on ${link.u}↔${link.v}`
        ])
        stylize(hint,{opacity:"0.75",fontSize:"0.95em"})

        const status=CE("div",{},[])
        stylize(status,{opacity:"0.85",fontSize:"0.95em"})

        const button=(text,handler)=>{
            const b=CE("button",{},[text])
            b.type="button"
            stylize(b,{background:"rgba(255,255,255,0.12)",color:"inherit",
                border:"1px solid rgba(255,255,255,0.25)",borderRadius:"3px",
                padding:"2px 8px",fontFamily:"inherit",fontSize:"1em",cursor:"pointer"})
            b.addEventListener("click",handler)
            return b
        }
        const apply=async ()=>{
            const message=await this.applyForestSegmentBrick(input.value)
            status.textContent=message
        }
        const sever=async ()=>{
            const message=await this.severForestSegment()
            status.textContent=message
        }
        row.append(
            button("Apply",apply),
            button("Sever",sever),
            button("Close",()=>this.closeForestSegmentEditor()))

        /* Entrée applique, Échap referme: ce sont les deux gestes qu'on attend
           d'un champ unique, et ils évitent d'aller chercher la souris. */
        input.addEventListener("keydown",async (event)=>{
            if(event.key==="Enter"){ event.preventDefault(); await apply() }
            else if(event.key==="Escape"){ event.preventDefault(); this.closeForestSegmentEditor() }
        })

        host.append(row,hint,status)
        host.style.display="flex"
        input.focus()
        input.select()
    }

    /* CHANGE LA BRIQUE D'UN SEGMENT, ET RECALCULE LA PROPAGATION.

       Le geste est « la liaison que la machine a trouvé ne veut pas dire ce que
       je crois » — donc l'utilisateur écrit la brique qu'il avait en tête, et
       tout ce qui en dépend est refait. Rend un texte d'état pour la carte.

       TROIS ÉTAPES, ET LEUR ORDRE EST IMPOSÉ PAR LE CACHE:

       1. la nouvelle brique doit EXISTER dans le plan de liaison, parce que
          `link.standard` est un rang dans cette liste et que la propagation lit
          `references[rank]`. Si elle n'y est pas, elle y est ajoutée — même
          règle et même code que « Merge », et c'est nécessaire: interdire la
          formule absente reviendrait à interdire la correction même pour
          laquelle ce bouton existe;
       2. `link.standard` et `link.label` sont réécrits, et le POIDS aussi —
          l'erreur d'un lien est l'écart entre la différence de m/z mesurée et la
          masse de la brique. Changer de brique sans changer le poids laisserait
          un lien dont la longueur au repos et dont l'erreur affichée
          décrivent la brique précédente;
       3. le cache d'attribution est purgé PUIS les collections republiées,
          comme le fait le clic sur un sommet. Le cache est indexé par graphe et
          par réglages; c'est la suppression de l'entrée qui force le calcul,
          pas le redessin. */
    async applyForestSegmentBrick(text){
        const edit=this.forestSegmentEdit
        if(!edit) return "no segment selected"
        const {link,graph,rank}=edit
        const wanted=String(text??"").trim()
        if(!wanted) return "type a formula first"

        let bricks=this.forestLinkBricks()
        let standard=bricks.findIndex(brick=>brick.notation===wanted)
        if(standard<0){
            /* La formule est-elle au moins LISIBLE? On la laisse passer par le
               même chemin que le bouton « Merge »: `forestGroupList` la passe
               au constructeur de plan, qui sait dire « isotope inconnu » au
               lieu qu'on écrive un second lecteur de formule ici. */
            const current=this.forestGroupList()
            if(current.some(entry=>String(entry.group??"").trim()===wanted))
                return `« ${wanted} » is in the plan but produced no reference mass — check its isotopes`
            this.commitForestGroups([...current,{group:wanted}])
            bricks=this.forestLinkBricks()
            standard=bricks.findIndex(brick=>brick.notation===wanted)
            if(standard<0)
                return `« ${wanted} » could not be read as a linking group`
        }
        if(standard===link.standard) return "unchanged"

        link.standard=standard
        link.label=bricks[standard]?.notation??wanted
        /* LE POIDS REFAIT SUR LA MASSE DE LA NOUVELLE BRIQUE. Les masses du
           plan sont divisées par la charge (voir `forestStandards`), donc
           c'est cette liste-là qu'il faut lire, pas les masses brutes: sinon un
           spectre 2+ verrait son erreur multipliée par deux. */
        const referenceMass=(this.forestPlan?.masses??[])[standard]
        if(Number.isFinite(referenceMass)){
            const from=graph.vertices.find(v=>v.index===link.u)
            const to=graph.vertices.find(v=>v.index===link.v)
            const gap=Math.abs((to?.mass??0)-(from?.mass??0))
            link.weight=Math.abs(gap-referenceMass)
        }
        /* L'erreur du GROUPE change avec le lien: la somme des poids de ses
           arêtes est lue et affichée dans la liste. Elle est cumulée dans
           `component.weight` à la croissance de l'arbre, donc elle est
           périmée dès que le lien change. */
        for(const batchComp of this.forestComponents??[]){
            const comp=batchComp.components?.find(c=>c.rank===rank)
            if(comp){
                comp.links=comp.links??[]
                const found=comp.links.find(l=>l.u===link.u&&l.v===link.v)
                if(found){
                    found.standard=link.standard
                    found.label=link.label
                    found.weight=link.weight
                }
                comp.weight=(comp.links??[]).reduce((total,l)=>total+(Number(l.weight)||0),0)
            }
        }

        this.forestAttributions?.byGraph?.delete(graph)
        /* Le plan a pu changer — une brique vient d'être ajoutée — donc la clé
           de contenu de l'attribution est périmée pour TOUS les arbres, pas
           seulement pour celui-ci. `publishForestCollections` la compare et
           purge de lui-même; on ne fait que ne pas laisser une entrée
           stale dans le `Map` de ce graphe. */
        this.forestLayoutOf=null
        this.renderForestSegmentEditor()
        await this.publishForestCollections()
        this.renderForestList()
        this.renderForestOverview()
        return `link ${link.u}↔${link.v} now on ${link.label} — ${Number(link.weight??0).toFixed(4)} Da`
    }

    /* LA COUPURE D'UN SEGMENT, VOLATILE COMME LE MERGE.
       Retire le lien du graphe affiché, partage les sommets en deux côtés
       par parcours des liens restants, donne à chaque moitié sa racine
       (l'ancienne quand elle y est, sinon `forestRoot`), remplace le graphe
       et son composant par les deux moitiés, purge les caches et repeint.
       Un nouveau « Grow network » régénère tout et efface la coupure. */
    async severForestSegment(){
        const edit=this.forestSegmentEdit
        if(!edit) return "no segment selected"
        const {link,graph,rank}=edit
        if(!graph||!link) return "no segment selected"
        /* LES `u/v` SONT DES INDICES DE PICS (ordre trié), PAS DES RANGS :
           la comparaison se fait sur l'identité, jamais sur < ou > qui
           supposerait un ordre de parcours. */
        const cutIndex=(graph.links??[]).findIndex(item=>
            item===link
            ||(item.u===link.u&&item.v===link.v)
            ||(item.u===link.v&&item.v===link.u))
        if(cutIndex<0) return `segment ${link.u}↔${link.v} is already gone`
        const rest=(graph.links??[]).filter((_,index)=>index!==cutIndex)
        const neighbours=new Map()
        for(const item of rest){
            if(!neighbours.has(item.u)) neighbours.set(item.u,[])
            if(!neighbours.has(item.v)) neighbours.set(item.v,[])
            neighbours.get(item.u).push(item.v)
            if(item.v!==item.u) neighbours.get(item.v).push(item.u)
        }
        const sideOf=(start)=>{
            const seen=new Set([start])
            const queue=[start]
            for(let head=0;head<queue.length;head++){
                for(const next of neighbours.get(queue[head])??[]){
                    if(seen.has(next)) continue
                    seen.add(next)
                    queue.push(next)
                }
            }
            return seen
        }
        const sideU=sideOf(link.u)
        if(sideU.has(link.v)) return `segment ${link.u}↔${link.v} is not a bridge`
        const byIndex=new Map((graph.vertices??[]).map(vertex=>[vertex.index,vertex]))
        const verticesA=[]
        const verticesB=[]
        for(const vertex of graph.vertices??[]){
            (sideU.has(vertex.index)?verticesA:verticesB).push(vertex)
        }
        if(!verticesA.length||!verticesB.length) return "empty side — nothing severed"
        const linksA=rest.filter(item=>sideU.has(item.u)&&sideU.has(item.v))
        const linksB=rest.filter(item=>!sideU.has(item.u)&&!sideU.has(item.v))
        /* GARDE-FOU : un arbre à N sommets a N-1 liens ; les deux moitiés
           doivent totaliser N sommets et N-1 liens restants, sinon le graphe
           affiché n'était pas un arbre (cycle, doublon) et la coupure
           mentirait sur les tailles. */
        const totalVertices=verticesA.length+verticesB.length
        const totalLinks=linksA.length+linksB.length
        const expectedVertices=graph.vertices?.length??totalVertices
        const expectedLinks=(graph.links?.length??totalLinks+1)-1
        if(totalVertices!==expectedVertices||totalLinks!==expectedLinks){
            return `sever refused: ${expectedVertices} peaks / ${expectedLinks+1} links don't split cleanly`
        }
        const rootOf=(vertices,keepIndex)=>{
            if(Number.isInteger(keepIndex)&&byIndex.has(keepIndex)) return keepIndex
            const chosen=forestRoot({vertices})
            return Number.isInteger(chosen?.index)?chosen.index:vertices[0]?.index??null
        }
        const rootA=rootOf(verticesA,sideU.has(graph.rootIndex)?graph.rootIndex:null)
        const rootB=rootOf(verticesB,!sideU.has(graph.rootIndex)?graph.rootIndex:null)
        const batch=this.activeForestBatch()
        let batchIndex=(this.forestGraphs??[]).indexOf(batch)
        if(batchIndex<0) batchIndex=0
        const compRanks=(this.forestComponents?.[batchIndex]?.components??[]).map(item=>item.rank??0)
        const ranks=[...(batch?.graphs??[]).map(item=>item.rank??0),...compRanks]
        const freshRank=Math.max(rank,...ranks,-1)+1
        const weightOf=(links)=>links.reduce((n,item)=>n+(Number(item.weight)||0),0)
        const piece=(vertices,links,pieceRank,rootIndex)=>({
            rank:pieceRank,
            size:vertices.length,
            vertices:[...vertices].sort((a,b)=>a.mass-b.mass),
            links,
            rootIndex,
            rootReason:`severed from tree #${rank}`,
            rootCandidates:vertices.length,
            meanMass:vertices.length
                ?vertices.reduce((n,vertex)=>n+(Number(vertex.mass)||0),0)/vertices.length
                :0,
            span:vertices.length?vertices[vertices.length-1].mass-vertices[0].mass:0,
            weight:weightOf(links),
            totalIntensity:vertices.reduce((n,vertex)=>n+(Number(vertex.intensity)||0),0),
        })
        const severedA=piece(verticesA,linksA,rank,rootA)
        const severedB=piece(verticesB,linksB,freshRank,rootB)
        /* LE REBÂTIMENT RELIT LES COMPOSANTS (`forestGraph` + `forestRoot`):
           on ne touche pas aux graphes affichés, on remplace le composant
           par ses deux moitiés et on force la reconstruction. */
        const components=this.forestComponents?.[batchIndex]?.components
        if(Array.isArray(components)){
            const massOf=(index)=>byIndex.get(index)?.mass??0
            const toComponent=(severed)=>({
                rank:severed.rank,
                root:severed.rootIndex,
                rootMass:massOf(severed.rootIndex),
                peakMass:severed.vertices.reduce(
                    (best,vertex)=>((vertex.intensity??0)>(best.intensity??-Infinity)?vertex:best),
                    severed.vertices[0])?.mass??0,
                size:severed.size,
                maxIntensity:severed.vertices.reduce(
                    (n,vertex)=>Math.max(n,Number(vertex.intensity)||0),0),
                weight:severed.weight,
                links:severed.links.map(item=>({
                    u:item.u,v:item.v,weight:item.weight,
                    standard:item.standard,label:item.label??null,
                })),
            })
            const freshComponents=[...components]
            const atComponent=components.findIndex(item=>item?.rank===rank)
            const made=[toComponent(severedA),toComponent(severedB)]
            if(atComponent>=0) freshComponents.splice(atComponent,1,...made)
            else freshComponents.push(...made)
            /* ON REMPLACE LE TABLEAU EXTERNE AUSSI: `buildForestGraphs` est
               mémoïsé sur son identité (`forestGraphsOf===source`). */
            const freshBatches=[...(this.forestComponents??[])]
            freshBatches[batchIndex]={
                ...this.forestComponents[batchIndex],components:freshComponents}
            this.forestComponents=freshBatches
        }
        /* L'ANCIENNE ENTRÉE N'EXISTE PLUS: on purge par RANG, pas par identité
           d'objet — `buildForestGraphs` va recréer des objets graphes neufs. */
        if(this.forestAttributions?.byGraph){
            for(const [keyGraph] of [...this.forestAttributions.byGraph]){
                if(keyGraph?.rank===rank) this.forestAttributions.byGraph.delete(keyGraph)
            }
        }
        this.forestLayoutOf=null
        this.forestSelected.add(rank)
        this.forestSelected.add(freshRank)
        this.forestSegmentEdit=null
        if(this.forestSegmentEditHost){
            this.forestSegmentEditHost.style.display="none"
            this.forestSegmentEditHost.replaceChildren()
        }
        this.renderForest()
        const massOf=(index)=>byIndex.get(index)?.mass??0
        return `severed tree #${rank} at ${link.u}↔${link.v} — now #${rank} (${verticesA.length}) and #${freshRank} (${verticesB.length})`
    }

    /* CONFIGURE LES GESTIONNAIRES DE SOURIS POUR LE HOVER ET LE CLIC. */
    setupForestInteraction(plot){
        const svg=plot.graphSVG
        if(!svg) return
        const svgNode=svg.node()
        if(!svgNode) return

        /* HALO DE SURVOL: un anneau blanc posé par-dessus le sommet le plus
           proche, dans un calque SVG au-dessus du WebGL. Il ne capte pas la
           souris (`pointer-events:none`) et reste dans le clip de la graphzone
           pour ne pas déborder quand on zoome. */
        const anchor=typeof svg.select==="function"?svg.select(".anchor"):null
        let hoverHalo=null
        if(anchor){
            let haloLayer=anchor.select(".forest-hover-halo")
            if(haloLayer.empty()) haloLayer=anchor.append("g")
                .attr("class","forest-hover-halo")
                .attr("clip-path","url(#forest-graphzone-clip)")
            hoverHalo=haloLayer.select("circle")
            if(hoverHalo.empty()) hoverHalo=haloLayer.append("circle")
            hoverHalo
                .attr("r",6)
                .attr("fill","none")
                .attr("stroke","#ffffff")
                .attr("stroke-width",1.5)
                .style("pointer-events","none")
                .style("display","none")
        }
        const setHalo=(point)=>{
            if(!hoverHalo) return
            if(!point){
                hoverHalo.style("display","none")
                return
            }
            try{
                const {xScale,yScale}=plot.plotScales()
                hoverHalo
                    .attr("cx",xScale(point.x))
                    .attr("cy",yScale(point.y))
                    .style("display",null)
            }catch{
                hoverHalo.style("display","none")
            }
        }

        /* Conversion écran → données (data coordinates) via les échelles du plot.

           `ux`/`uy` sont les VALEURS DE DONNÉE PAR PIXEL, mesurées sur place: une
           seule inversion de plus, à dix pixels du pointeur. Les seuils de
           pointage sont en pixels — ce que l'utilisateur vise — et les distances
           sont en données, ce que le graphique stocke; sans ce facteur les deux
           ne se comparent pas, et le geste dépendrait du zoom. */
        const screenToData=(clientX,clientY)=>{
            const pt=plot.pointerInGraphzone(clientX,clientY)
            if(!pt) return null
            const {xScale,yScale}=plot.plotScales()
            const SPAN=10
            const x=xScale.invert(pt.x)
            const y=yScale.invert(pt.y)
            const ux=Math.abs(xScale.invert(pt.x+SPAN)-x)/SPAN
            const uy=Math.abs(yScale.invert(pt.y+SPAN)-y)/SPAN
            return {x,y,ux:ux>0?ux:1e-9,uy:uy>0?uy:1e-9}
        }

        /* Trouver le sommet le plus proche, À HUIT PIXELS.

           La distance est convertie en pixels AVANT d'être comparée au seuil:
           `dx/ux` et `dy/uy` sont des pixels, donc le seuil est le même au zoom 1
           et au zoom 40 — et les deux axes n'ont pas à partager une échelle. */
        const findNearestVertex=(dataX,dataY,ux,uy,layout)=>{
            let best=null
            let bestDist=Infinity
            for(const group of layout.groups){
                for(const point of group.points){
                    const dx=(point.x-dataX)/ux
                    const dy=(point.y-dataY)/uy
                    const dist=dx*dx+dy*dy
                    if(dist<bestDist){
                        bestDist=dist
                        best={point,group}
                    }
                }
            }
            if(bestDist>64) return null
            return best
        }

        /* Trouver le segment le plus proche, À SIX PIXELS.

           Mêmes unités que ci-dessus: la projection du pointeur sur le segment
           est faite dans un repère où un pixel vaut une unité sur les DEUX
           axes. Sinon un lien à l'horizontale aurait un seuil différent d'un
           lien à la verticale, et l'un des deux serait impossible à attraper. */
        const findNearestSegment=(dataX,dataY,ux,uy,groups,at)=>{
            let best=null
            let bestDist=Infinity
            for(const {graph,rank} of groups){
                for(const link of graph.links??[]){
                    const from=at(rank,link.u)
                    const to=at(rank,link.v)
                if(!from||!to) continue
                /* une copie garde SA couleur: ses liens ne se mêlent pas aux
                   briques de l'original, sinon on ne verrait plus qu'elle est
                   une copie. */
                if(graph.colour){
                    const key=`dup${graph.rank}`
                    let bucket=natureBuckets.get(key)
                    if(!bucket){
                        bucket={
                            label:`copy of #${graph.duplicateOf??graph.rank}`,
                            colour:graph.colour,xs:[],ys:[],count:0
                        }
                        natureBuckets.set(key,bucket)
                    }
                    bucket.xs.push(from.x,to.x)
                    bucket.ys.push(from.y,to.y)
                    bucket.count++
                    continue
                }
                    /* Distance point-segment. */
                    const x1=(from.x-dataX)/ux
                    const y1=(from.y-dataY)/uy
                    const x2=(to.x-dataX)/ux
                    const y2=(to.y-dataY)/uy
                    const dx=x2-x1,dy=y2-y1
                    const len2=dx*dx+dy*dy
                    let t=0
                    if(len2>0) t=Math.max(0,Math.min(1,(-x1*dx-y1*dy)/len2))
                    const px=x1+t*dx
                    const py=y1+t*dy
                    const dist=px*px+py*py
                    if(dist<bestDist){
                        bestDist=dist
                        best={link,from,to,graph,rank,t}
                    }
                }
            }
            if(bestDist>36) return null
            return best
        }

        /* Mettre à jour les panneaux d'info. */
        const updateHover=(clientX,clientY)=>{
            const data=screenToData(clientX,clientY)
            if(!data){
                this.forestVertexInfoHost.style.display="none"
                this.forestSegmentInfoHost.style.display="none"
                setHalo(null)
                this.onGraphHoverChange?.(null)
                return
            }

            const batch=this.activeForestBatch()
            if(!batch) return
            const allGroups=batch.graphs.map((graph,index)=>({graph,rank:graph.rank??index}))
            const hasSelection=this.forestSelected.size>0
            const groups=hasSelection
                ?allGroups.filter(g=>this.forestSelected.has(g.rank))
                :allGroups

            const place=new Map()
            for(const group of this.forestLayout?.groups??[]){
                for(const point of group.points) place.set(`${group.rank}:${point.index}`,point)
            }
            const at=(rank,index)=>place.get(`${rank}:${index}`)

            /* Sommet le plus proche. */
            const vertexHit=findNearestVertex(data.x,data.y,data.ux,data.uy,this.forestLayout)
            if(vertexHit){
                const {point,group}=vertexHit
                setHalo(point)
                const graph=batch.graphs.find(g=>g.rank===group.rank)
                if(graph){
                    /* Deux indices pour un même sommet: `point.index` est son
                       rang TRIÉ dans le réseau, mais le récepteur compare
                       contre les indices de la vague d'origine. On convertit
                       via `points.order` (même règle que broadcastForestPoint). */
                    const order=batch.points?.order
                    const original=order?order[point.index]:point.index
                    this.onGraphHoverChange?.({
                        traceId:`forest:${graph.rank}`,
                        tracePoint:point.index,
                        sourcePointIndex:Number.isInteger(original)?original:point.index,
                        x:data.x,
                        y:data.y,
                        sourceWaveId:batch.sourceWaveId,
                        sourceWaveTitle:batch.title??'attribution',
                    })
                    const vertex=graph.vertices.find(v=>v.index===point.index)
                    const rows=this.forestAttributions?.byGraph?.get(graph)?.rows??null
                    const row=rows?rows.find(r=>r.index===point.index):null
                    if(row&&row.formula){
                        this.forestVertexInfoHost.style.display="flex"
                        this.forestVertexInfoHost.replaceChildren()
                        const lines=[
                            `Vertex ${point.index}`,
                            `Mass: ${point.mass.toFixed(4)} Da`,
                            `Formula: ${row.notation??row.formula.toString()}`,
                            `Error: ${row.errorPpm!==undefined?row.errorPpm.toFixed(1)+" ppm":"—"}`,
                            `Intensity: ${vertex?.intensity??0}`
                        ]
                        for(const line of lines){
                            const div=CE("div",{},[line])
                            stylize(div,{lineHeight:"1.3"})
                            this.forestVertexInfoHost.appendChild(div)
                        }
                    }else{
                        this.forestVertexInfoHost.style.display="none"
                    }
                }
            }else{
                this.forestVertexInfoHost.style.display="none"
                setHalo(null)
            }

            /* Segment le plus proche. */
            const segmentHit=findNearestSegment(data.x,data.y,data.ux,data.uy,groups,at)
            if(segmentHit){
                const {link,graph,rank}=segmentHit
                const palette=this.constructor.FOREST_FORMULA_COLOURS
                /* LE SWATCH SUIT LE MODE, sinon il mentirait: en mode "error"
                   le segment est bleu et le swatch orange. */
                const ppm=this.forestLinkErrorPpm(graph,link)
                /* `forestErrorColor` borne son argument, donc un swatch bleu
                   pour un ppm illisible est un mensonge de moins qu'un
                   swatch qui suivrait une échelle recalculée ailleurs. On
                   garde la teinte d'attente explicite quand le ppm n'existe
                   pas, et on ne la fait passer pour aucune des huit. */
                const scale=this.forestSegmentScale
                const colour=this.forestSegmentColour==="error"
                    ?(ppm!==null&&Number.isFinite(scale)&&scale>0
                        ?this.constructor.forestErrorColor(ppm/scale)
                        :"#8a94a6")
                    :(Number.isInteger(link.standard)
                        ?palette[link.standard%palette.length]
                        :palette[0])
                this.forestSegmentInfoHost.style.display="flex"
                this.forestSegmentInfoHost.replaceChildren()
                const lines=[
                    `Segment: ${link.label??`#${link.standard}`}`,
                    `Nature: ${link.label??`standard ${link.standard}`}`,
                    `Error: ${link.weight.toFixed(4)} Da`
                        +(Number.isFinite(ppm)?` (${ppm.toFixed(1)} ppm)`:""),
                    `Vertices: ${link.u} ↔ ${link.v}`
                ]
                for(const line of lines){
                    const div=CE("div",{},[line])
                    stylize(div,{lineHeight:"1.3"})
                    this.forestSegmentInfoHost.appendChild(div)
                }
                /* Swatch de couleur. */
                const swatch=CE("div",{},[])
                stylize(swatch,{width:"12px",height:"12px",borderRadius:"2px",
                    background:colour,marginTop:"4px",
                    boxShadow:"0 0 0 1px rgba(255,255,255,0.3)"})
                this.forestSegmentInfoHost.appendChild(swatch)
            }else{
                this.forestSegmentInfoHost.style.display="none"
            }
        }

        svgNode.addEventListener("mousemove",(e)=>updateHover(e.clientX,e.clientY))
        svgNode.addEventListener("mouseleave",()=>{
            this.forestVertexInfoHost.style.display="none"
            this.forestSegmentInfoHost.style.display="none"
            setHalo(null)
            this.onGraphHoverChange?.(null)
        })

        /* LE CLIC: UN SOMMET, SINON UN SEGMENT.

           L'ordre n'est pas un détail d'implémentation, c'est le geste. Un clic
           à moins de huit pixels d'un sommet est un clic sur ce sommet — donc il
           change la racine, et la carte de segment se referme. Tout le reste,
           c'est-à-dire là où AUCUN sommet n'est sélectionnable, tombe sur le
           segment le plus proche à six pixels et ouvre son édition. C'est ce qui
           rend les deux gestes compatibles sans mode particulier: le sommet
           reste prioritaire parce qu'il est petit et précis, le segment prend le
           reste parce qu'il est long et qu'un clic à côté de lui vise
           rarement autre chose. */
        svgNode.addEventListener("click",async (e)=>{
            const data=screenToData(e.clientX,e.clientY)
            if(!data) return
            const batch=this.activeForestBatch()
            if(!batch) return
            const allGroups=batch.graphs.map((graph,index)=>({graph,rank:graph.rank??index}))
            const groups=allGroups.filter(g=>this.forestSelected.has(g.rank))
            const place=new Map()
            for(const group of this.forestLayout?.groups??[]){
                for(const point of group.points) place.set(`${group.rank}:${point.index}`,point)
            }
            const at=(rank,index)=>place.get(`${rank}:${index}`)

            const vertexHit=findNearestVertex(data.x,data.y,data.ux,data.uy,this.forestLayout)
            if(!vertexHit){
                /* PAS DE SOMMET: LE SEGMENT PREND LA MAIN. */
                const segmentHit=findNearestSegment(data.x,data.y,data.ux,data.uy,groups,at)
                if(!segmentHit){ this.closeForestSegmentEditor(); return }
                const {link,graph,rank}=segmentHit
                /* Re-cliquer sur le segment déjà sélectionné referme la carte:
                   le clic sert alors à désélectionner, comme partout ailleurs. */
                const same=this.forestSegmentEdit
                    &&this.forestSegmentEdit.link===link
                if(same){ this.closeForestSegmentEditor(); return }
                this.openForestSegmentEditor(graph,rank,link)
                return
            }
            /* Un sommet cache le segment: changer de racine et d'édition de
               brique dans le même geste serait un contresens. */
            this.closeForestSegmentEditor()

            const {point,group}=vertexHit
            const graph=batch.graphs.find(g=>g.rank===group.rank)
            if(!graph) return
            const vertex=this.setForestRootIndex(graph,point.index)
            if(!vertex) return

            /* LE CLIC SÉLECTIONNE SON ARBRE, ET C'EST LE CORRECTIF: sans ça,
               `publishForestCollections` ne publiait que les arbres
               sélectionnés — un clic sur un sommet d'un arbre NON
               sélectionné changeait bien `rootIndex`, invalidait le cache,
               puis `publish` sortait tôt (`!forestSelected.size` ou rang
               absent) sans jamais recalculer. Le cache restait vide, donc
               `drawForestCellTitles` ne trouvait aucune ligne (`if(!rows)
               continue`) et l'étiquette ne bougeait jamais. Sélectionner
               l'arbre cliqué garantit que le crible tourne pour lui, et
               `renderForestOverview` repeint ensuite anneaux + étiquettes
               via `drawForestLayout` → `drawForestCellTitles`. La liste est
               repeinte aussi, car elle affiche désormais la masse racine. */
            this.forestSelected.add(graph.rank)
            this.forestActiveRank=graph.rank
            this.syncForestRootFormulaField?.()
            this.onForestTreeSelected?.(graph.rank)
            /* PAS DE `renderForest`: il reconstruirait le lot, changerait son
               identité et relancerait l'animation. On republie l'arbre tel
               quel; seule l'attribution de CE graphe est périmée. */
            try{
                await this.publishForestCollections()
            }catch{}
            /* LA FORMULE DU SOMMET VIENT DU CRIBLE DE SON ARBRE, pas de la
               seule publication: celle-ci ne parcourt que le premier lot. On
               s'assure donc que l'arbre cliqué est attribué avant de publier
               masse + formule aux autres nœuds. Une attribution qui échoue ne
               doit pas emporter la masse avec elle: sans formule, le point
               reste publiable. */
            try{
                await this.attributeTree?.(graph)
            }catch{}
            this.broadcastForestPoint?.(graph,vertex)
            this.renderForestList()
            this.renderForestOverview()
        })
    }

    /* DESSINE LES FORMULES DES RACINES PRÈS DE CHAQUE SOMMET RACINE (SVG).
       Les étiquettes portent leurs coordonnées DATA (datum) et sont projetées
       en pixels via `plotScales()`, puis repositionnées à chaque zoom via
       `hookForestLabelZoom` qui enveloppe `plot.drawGraph()`. */
    repositionForestCellTitles(plot){
        if(!plot?.graphSVG) return
        let scales=null
        try{ scales=plot.plotScales() }catch{ return }
        if(!scales) return
        const {xScale,yScale}=scales
        const zone=plot.graphzone??{width:Infinity,height:Infinity}
        /* Le clip suit la taille de zone (resize) même sans reconstruction. */
        try{
            plot.graphSVG.select("defs").select("#forest-graphzone-clip")
                .attr("x",0).attr("y",0)
                .attr("width",zone.width).attr("height",zone.height)
        }catch{}
        plot.graphSVG.select(".anchor").selectAll(".forest-root-labels text").each(function(d){
            const el=this
            if(!d||!Number.isFinite(d.x)||!Number.isFinite(d.y)) return
            const px=xScale(d.x)
            const py=yScale(d.y)
            if(!Number.isFinite(px)||!Number.isFinite(py)||px<0||py<0||px>zone.width||py>zone.height){
                el.style.display="none"
                return
            }
            el.style.display=""
            el.setAttribute("x",px)
            el.setAttribute("y",py-18)
        })
    }
    /* Le zoom/pan/resize repeint le graphe via `plot.drawGraph()` sans repasser
       par `drawForestLayout`: sans crochet les étiquettes garderaient leurs
       pixels d'origine. On enveloppe une seule fois pour les repositionner. */
    hookForestLabelZoom(plot){
        if(!plot||plot._forestLabelsHooked) return
        const owner=this
        const original=plot.drawGraph.bind(plot)
        plot.drawGraph=function(...args){
            const result=original(...args)
            try{ owner.repositionForestCellTitles(plot) }catch{}
            try{ owner.repositionForestRootLinks(plot) }catch{}
            return result
        }
        plot._forestLabelsHooked=true
    }
    /* Le zoom/pan repositionne aussi les liens entre racines : les `x/y`
       stockées sont des données, les échelles ont bougé. */
    repositionForestRootLinks(plot){
        const layer=plot.graphSVG?.select(".forest-root-links")
        if(!layer||layer.empty()) return
        let xScale=null
        let yScale=null
        try{ ({xScale,yScale}=plot.plotScales()) }catch{}
        if(!xScale||!yScale) return
        layer.selectAll("line")
            .attr("x1",link=>xScale(link.low.point.x))
            .attr("y1",link=>yScale(link.low.point.y))
            .attr("x2",link=>xScale(link.high.point.x))
            .attr("y2",link=>yScale(link.high.point.y))
        layer.selectAll("text")
            .attr("x",link=>(xScale(link.low.point.x)+xScale(link.high.point.x))/2)
            .attr("y",link=>(yScale(link.low.point.y)+yScale(link.high.point.y))/2-4)
    }
    drawForestCellTitles(groups,layout,plot){
        const svg=plot?.graphSVG
        if(!svg) return
        const anchor=svg.select(".anchor")
        if(!anchor) return
        /* Clip labels to graphzone so they don't show outside when panning/zooming. */
        let defs=svg.select("defs")
        if(defs.empty()) defs=svg.append("defs")
        let clip=defs.select("#forest-graphzone-clip")
        if(clip.empty()){
            clip=defs.append("clipPath").attr("id","forest-graphzone-clip")
                .append("rect")
        }
        const gz=plot.graphzone
        clip.attr("x",0).attr("y",0).attr("width",gz.width).attr("height",gz.height)
        let labelLayer=anchor.select(".forest-root-labels")
        if(labelLayer.empty()) labelLayer=anchor.append("g").attr("class","forest-root-labels").attr("clip-path","url(#forest-graphzone-clip)")
        labelLayer.selectAll("*").remove()

        for(const {graph,rank} of groups){
            const rows=this.forestAttributions?.byGraph?.get(graph)?.rows??null
            if(!rows) continue
            const rootVertex=graph.vertices.find(v=>v.isRoot)
            if(!rootVertex) continue
            const rootRow=rows.find(r=>r.index===rootVertex.index)
            if(!rootRow||!rootRow.formula) continue
            const point=layout.groups.find(g=>g.rank===rank)?.points.find(p=>p.index===rootVertex.index)
            if(!point) continue
            const notation=prettyNotation(rootRow.formula)
            const error=rootRow.errorPpm!==undefined?` (${rootRow.errorPpm.toFixed(1)} ppm)`:""
            const text=`${notation}${error}`
            /* PROJETÉ, PAS BRUT: `point` est en DATA, le calque en PIXELS.
               Le datum garde le DATA pour `repositionForestCellTitles`. */
            let px=point.x
            let py=point.y-18
            try{
                const {xScale,yScale}=plot.plotScales()
                px=xScale(point.x)
                py=yScale(point.y)-18
            }catch{}
            labelLayer.append("text")
                .datum({x:point.x,y:point.y})
                .attr("x",px)
                .attr("y",py)
                .attr("text-anchor","middle")
                .attr("font-size","12px")
                .attr("font-weight","600")
                .attr("fill","#ffffff")
                .attr("stroke","rgba(0,0,0,0.8)")
                .attr("stroke-width","3px")
                .attr("paint-order","stroke fill")
                .attr("pointer-events","none")
                .text(text)
        }
    }

    /* L'INDEX (index de sommet → row de formule), MÉMOÏSÉ SUR LE RÉSULTAT.

       `propagateForest` est déjà mémoïsé par `attributeTree`; son index l'est
       donc aussi, via le WeakMap ci-dessous. Rebâtir un O(n) à chaque frame
       en plein rAF serait exactement le travail que la frame ne peut pas se
       payer. */
    forestRowIndex(rows){
        this.forestRowIndexCache??=new WeakMap()
        let index=this.forestRowIndexCache.get(rows)
        if(!index){
            index=new Map(rows.map(row=>[row.index,row]))
            this.forestRowIndexCache.set(rows,index)
        }
        return index
    }

    /* LES LIENS ENTRE RACINES, EN POINTILLÉS SVG PAR-DESSUS LE GL.
       Chaînage par masse mesurée comme le merge : chaque lien porte la
       différence de compositions attribuées, l'écart mesuré en Da, et
       l'erreur mesuré-vs-théorique en Da et ppm. */
    forestRootLinks(groups,layout){
        /* LA POSITION VIENT DU LAYOUT, PAS DU GRAPHE : `graph.vertices` n'a
           ni x ni y — d'où le NaN sur les attributs SVG. */
        const placed=new Map()
        for(const cell of layout?.groups??[]){
            for(const point of cell.points??[]) placed.set(`${cell.rank}:${point.index}`,point)
        }
        const roots=[]
        for(const {graph,rank} of groups??[]){
            const vertex=[...(graph.vertices??[])].find(item=>item.index===graph.rootIndex)
            if(!vertex) continue
            const point=placed.get(`${rank}:${vertex.index}`)
            if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)) continue
            const rows=this.forestAttributions?.byGraph?.get(graph)?.rows??null
            const row=rows?this.forestRowIndex(rows).get(vertex.index):null
            roots.push({rank,mass:vertex.mass,formula:row?.formula??null,point})
        }
        roots.sort((a,b)=>a.mass-b.mass)
        const links=[]
        for(let i=1;i<roots.length;i++){
            const low=roots[i-1]
            const high=roots[i]
            const gap=high.mass-low.mass
            /* LA MASSE THÉORIQUE DE LA DIFFÉRENCE ATTRIBUÉE : somme signée
               des masses isotopiques — pas une brique du plan. */
            let notation=null
            let theoryMass=null
            if(low.formula&&high.formula){
                const raw=forestCompositionDiff(high.formula.composition,low.formula.composition)
                if(raw&&!forestDiffIsEmpty(raw)){
                    notation=forestDiffNotation(raw)
                    let sum=0
                    let known=true
                    for(const [element,byA] of raw){
                        for(const [A,n] of byA){
                            const mass=element?.isotope?.(A)?.mass??NaN
                            if(!Number.isFinite(mass)){ known=false; break }
                            sum+=mass*n
                        }
                        if(!known) break
                    }
                    if(known) theoryMass=sum
                }
            }
            /* L'ERREUR MESURÉ-VS-THÉORIQUE : écart des racines moins masse
               de la diff. Le ppm se lit contre la masse théorique. */
            const errorDa=theoryMass!==null?gap-theoryMass:null
            const errorPpm=errorDa!==null&&theoryMass>0
                ?errorDa/theoryMass*1e6
                :null
            links.push({low,high,gap,notation,theoryMass,errorDa,errorPpm})
        }
        return links
    }
    drawForestRootLinks(groups,layout,plot){
        const anchor=plot.graphSVG?.select(".anchor")
        if(!anchor||anchor.empty()) return
        let layer=anchor.select(".forest-root-links")
        if(layer.empty()){
            layer=anchor.append("g")
                .attr("class","forest-root-links")
                .attr("clip-path","url(#forest-graphzone-clip)")
        }
        const links=this.forestRootLinks(groups,layout)
        /* PROJETÉ, PAS BRUT : les points sont en DATA, le calque en PIXELS. */
        let xScale=null
        let yScale=null
        try{ ({xScale,yScale}=plot.plotScales()) }catch{}
        const X=(point)=>xScale?xScale(point.x):point.x
        const Y=(point)=>yScale?yScale(point.y):point.y
        layer.selectAll("line").data(links).join(
            enter=>enter.append("line")
                .attr("stroke","rgba(255,255,255,0.9)")
                .attr("stroke-width",1.5)
                .attr("stroke-dasharray","6 4"),
            update=>update,
            exit=>exit.remove())
        layer.selectAll("line")
            .attr("x1",link=>X(link.low.point))
            .attr("y1",link=>Y(link.low.point))
            .attr("x2",link=>X(link.high.point))
            .attr("y2",link=>Y(link.high.point))
        layer.selectAll("text").data(links).join(
            enter=>enter.append("text")
                .attr("fill","#ffffff")
                .attr("font-size","12px")
                .attr("font-weight","bold")
                .attr("text-anchor","middle")
                .attr("stroke","rgba(0,0,0,0.85)")
                .attr("stroke-width",3)
                .attr("paint-order","stroke"),
            update=>update,
            exit=>exit.remove())
        layer.selectAll("text")
            .attr("x",link=>(X(link.low.point)+X(link.high.point))/2)
            .attr("y",link=>(Y(link.low.point)+Y(link.high.point))/2-4)
            .text(link=>{
                const parts=[]
                if(link.notation) parts.push(link.notation)
                parts.push(`mes ${link.gap>=0?"+":""}${link.gap.toFixed(4)} Da`)
                if(link.theoryMass!==null) parts.push(`th ${link.theoryMass.toFixed(4)}`)
                if(link.errorDa!==null) parts.push(
                    `err ${link.errorDa>=0?"+":""}${link.errorDa.toFixed(4)} (${Number.isFinite(link.errorPpm)?link.errorPpm.toFixed(1)+" ppm":"?"})`)
                else parts.push("unattributed root")
                return parts.join(" · ")
            })
    }

    /* LA LÉGENDE DU GRAPHE, POSÉE DANS SON COIN (host: `.an-forest-legend`
       monté par `setupForestOverview`).

       Deux blocs: les NATURES de segment — un swatch par briques, avec son
       compte — et l'ÉCHELLE d'erreur des anneaux, le dégradé borné par le ppm
       de la fenêtre. La signature (nature:couleur:compte + échelle) décide si
       le DOM est retouché: à frame égale, rien ne bouge. */
    drawForestLegend(natures,errorScale,segmentScale){
        const host=this.forestLegendHost
        if(!host) return
        const ramp=Number.isFinite(errorScale)&&errorScale>0
        /* UNE RAMPE DEUXIÈME, ET ELLE N'EST PAS LA MÊME. Les anneaux gardent
           l'échelle de leurs erreurs de formule; quand les segments sont
           colorés par erreur, ils ont besoin de la LEUR, sous une étiquette
           qui le dit — sinon deux dégradés blues-rouges côte à côte, dont
           personne ne sait lequel est lequel. */
        const segmentRamp=this.forestSegmentColour==="error"
            &&Number.isFinite(segmentScale)&&segmentScale>0
        const signature=natures.map(n=>`${n.label}:${n.colour}:${n.count}`).join("|")
            +(ramp?`#ramp:${errorScale}`:"")
            +(segmentRamp?`#sramp:${segmentScale}`:"")
            +(this.forestSegmentColour?`#mode:${this.forestSegmentColour}`:"")
        if(host.dataset.signature===signature) return
        host.dataset.signature=signature
        host.replaceChildren()
        const row=()=>{
            const line=CE("div",{},[])
            stylize(line,{display:"flex",alignItems:"center",gap:"5px",
                whiteSpace:"nowrap",fontSize:"0.7em",opacity:"0.92"})
            return line
        }

        /* LE SÉLECTEUR DE COLORCODE, EN TÊTE DE LÉGENDE, ET IL EST TOUJOURS
           LA. Même quand la légende n'a rien à afficher — un plot vide reste
           un plot, et un contrôle qui disparaît avec ses données oblige à
           deviner s'il est encore disponible. Deux boutons radio de vrais,
           pour être atteignables au clavier et annoncés tels; le seul défaut
           du div cliquable imitant un bouton est de n'être ni l'un ni l'autre.
           `stopPropagation` parce que cette légende est posée sur le plot :
           sans lui, un clic de réglage serait aussi un clic de sélection de
           sommet et changerait la racine du graphe. */
        const modes=row()
        modes.style.gap="4px"
        modes.style.marginBottom="2px"
        modes.appendChild(CE("span",{},["segments:"]))
        for(const [value,label] of [["nature","nature"],["error","error"]]){
            const active=this.forestSegmentColour===value
            const option=CE("label",{},[])
            stylize(option,{display:"flex",alignItems:"center",gap:"3px",
                cursor:"pointer",opacity:active?"1":"0.62",
                fontWeight:active?"600":"400"})
            const input=CE("input",{},[])
            input.type="radio"
            input.name=`${this.title}:forest:segment-colour`
            input.checked=active
            stylize(input,{margin:"0",width:"auto",height:"auto",accentColor:"#78b4ff"})
            input.addEventListener("click",(e)=>e.stopPropagation())
            input.addEventListener("change",()=>this.setForestSegmentColour(value))
            option.appendChild(input)
            option.appendChild(CE("span",{},[label]))
            modes.appendChild(option)
        }
        host.appendChild(modes)

        const empty=!natures.length&&!ramp&&!segmentRamp
        if(empty){
            host.style.display="flex"
            return
        }
        host.style.display="flex"
        for(const nature of natures){
            const line=row()
            const swatch=CE("div",{},[])
            stylize(swatch,{width:"9px",height:"9px",borderRadius:"2px",
                flex:"0 0 auto",background:nature.colour,
                boxShadow:"0 0 0 1px rgba(0,0,0,0.35)"})
            line.appendChild(swatch)
            line.appendChild(CE("span",{},[`${nature.label} ×${nature.count}`]))
            host.appendChild(line)
        }
        if(ramp){
            const line=row()
            const bar=CE("div",{},[])
            const stops=[0,0.5,1]
                .map(t=>this.constructor.forestErrorColor(t)).join(", ")
            stylize(bar,{width:"44px",height:"7px",borderRadius:"3px",
                flex:"0 0 auto",background:`linear-gradient(90deg, ${stops})`,
                boxShadow:"0 0 0 1px rgba(0,0,0,0.35)"})
            line.appendChild(bar)
            line.appendChild(CE("span",{},[
                `error 0–${this.formatPPM(errorScale)} ppm`
            ]))
            host.appendChild(line)
        }
        if(segmentRamp){
            const line=row()
            const bar=CE("div",{},[])
            const stops=[0,0.5,1]
                .map(t=>this.constructor.forestErrorColor(t)).join(", ")
            stylize(bar,{width:"44px",height:"7px",borderRadius:"3px",
                flex:"0 0 auto",background:`linear-gradient(90deg, ${stops})`,
                boxShadow:"0 0 0 1px rgba(0,0,0,0.35)"})
            line.appendChild(bar)
            line.appendChild(CE("span",{},[
                `segment 0–${this.formatPPM(segmentScale)} ppm`
            ]))
            host.appendChild(line)
        }
    }

    /* LA FENÊTRE EST DANS LE PANNEAU CENTRAL, ET PAS AU-DESSUS DES LISTES.

       Le réseau est une LECTURE: on le regarde pour comparer, on ne le règle
       pas. Une lecture encastrée en tête du panneau de réglages pousse ceux-ci
       hors d'écran — il faut défiler pour passer de la forme aux paramètres, et
       l'on finit par oublier les deux. Dans le panneau central elle a la place
       d'une fenêtre, c'est-à-dire autant qu'on en veut, et elle se range avec
       les grilles des autres graphes plutôt que de disputer la colonne. */
    setupForestGraphDialog(channel,registrationName,label){
        this.forestDialog=new Dialog(
            `${label} network`,this.origin,this.origin.midCentralContent)
        this.forestDialog.owner=this
        /* COMME NodeWithAccordionGraph, ET POUR LA MÊME RAISON: une fenêtre de
           graphe fermable n'a aucun moyen de se rouvrir, faute d'un bouton qui
           la réouvre. La dismisser est donc grisée et inerte plutôt que
           masquée — un contrôle qui disparaît entre deux panneaux est plus
           dur à apprendre qu'un contrôle visiblement inapplicable. */
        const dismisser=this.forestDialog.DOMelt.dismisser
        delete dismisser.handleClick
        dismisser.classList.add("disabled")
        dismisser.setAttribute("aria-disabled","true")
        stylize(this.forestDialog.DOMelt.window,{
            top:"0px",
            left:"0px",
            width:"100%",
            height:"100%"
        })
        channel.register(
            `${registrationName}:graph`,this.forestDialog,`${label} network`)
        /* LA FENÊTRE EST PLEINE DÈS SA CRÉATION. Sans cet appel elle
           s'ouvrirait vide jusqu'au premier resolve — et un nœud sans entrée ne
           résout jamais, donc elle resterait vide indéfiniment. */
        this.setupForestOverview()
    }

    /* L'ORDRE DANS CETTE MÉTHODE EST LA MÉTHODE.

       Plot2D ne s'observe pas: il mesure sa boîte une seule fois, à la
       construction, et ne la remesure jamais. Tout ce qui prend de la place —
       le cadre, la légende, le récapitulatif — est donc monté AVANT la ligne qui
       crée le plot, sinon il mesure un cadre encore vide et se retrouve à moitié
       rempli, sans jamais le signaler. */
    setupForestOverview(){
        if(!this.forestDialog) return
        const content=this.forestDialog.DOMelt.content
        /* PAS DE GARDE SUR `this.forestPlot`, ET C'EST DÉLIBÉRÉ.

           `replaceChildren()` vide la fenêtre, donc au second montage le DOM est
           vierge alors que `this.forestPlot` existe encore — une garde « déjà
           construit » court-circuiterait, laissant une fenêtre SANS graphique
           qui paraît pourtant configurée. C'est le pire genre de défaut: rien
           ne signale l'absence, il faut le remarquer.

           Le Plot2DWebGL de l'appel précédent est d'abord LIBÉRÉ: il tient un
           contexte WebGL, et le remplacer sans le disposer en ferait fuiter un
           par reconstruction de panneau. */
        content.replaceChildren()
        this.forestPlot?.dispose?.()
        stylize(content,{
            display:"grid",
            /* DEUX RANGÉES, ET NON TROIS: le graphe, puis le récap. Il y en avait trois —
           le graphe, le titre « Attribution », et le récap à 15 % — et le titre
           ayant disparu, le récap est tombé dans la rangée `auto` du milieu
           pendant que celle du bas, les 15 %, restait vide: une bande morte sous
           le panneau, et un histogramme qui se retrouvait hors de la place qui
           était la sienne.

           `auto` ET NON UN POURCENTAGE. Le récap est plus haut quand il y a
           trois entrées que quand il y en a une, et une part fixe le tronquait
           au point de perdre l'histogramme lui-même — le bas d'un bloc à
           défilement, c'est-à-dire ce qu'on était venu regarder. En `auto` il
           prend ce qu'il lui faut, et c'est le graphe qui rend le reste: le
           graphe est la seule chose qui se passe bien d'être étiré. */
            "grid-template-rows":"minmax(0,1fr) auto",
            "grid-template-columns":"minmax(0,1fr)",
            height:"100%",
            minHeight:"0",
            minWidth:"0",
            padding:"4px",
            gap:"4px",
            overflow:"hidden"
        })
        this.forestPlotBox=CE("div",{className:"an-forest-plot"},[])
        stylize(this.forestPlotBox,{
            /* L'ANCRAGE DE LA LÉGENDE (absolue): sans `relative` elle
               flotterait sur la fenêtre entière. */
            position:"relative",
            /* PAS DE HAUTEUR EN px: la fenêtre a la sienne et se redimensionne.
               Un cadre de 260px figé laisserait une bande morte en dessous, puis
               une seconde bande dès qu'on élargit la fenêtre.
               width: 100% permet au grid item de remplir la cellule au lieu de
               se caler sur son contenu (ce qui crée une dépendance circulaire
               avec le Plot2D qui fait width: 100%).
               minWidth: 0 permet au grid item de rétrécir en dessous de sa
               taille de contenu (sinon min-content empêche le shrink). */
            width:"100%",
            minWidth:"0",
            /* PAS DE `min-height` FIXE: dans une rangée `minmax(0,1fr)`, une
               hauteur minimale de l'élément le fait DÉBORDER de sa piste quand
               la fenêtre rétrécit — le graphe descendait alors sur le récap et
               couvrait l'histogramme. `overflow:hidden` borne en plus le canvas
               WebGL à sa boîte, quoi qu'il arrive. */
            minHeight:"0",
            overflow:"hidden",
            flex:"1 1 auto",
            background:"rgba(255,255,255,0.04)",
            border:"1px solid rgba(255,255,255,0.15)",borderRadius:"3px"
        })
        /* FORWARD RESIZE OBSERVER: le plot doit être notifié quand sa boîte change de taille.

           LE RÉCAP EST DESSINÉ À UNE LARGEUR FIXE, ET CETTE LARGEUR EST LUE UNE
           SEULE FOIS par `renderForestRecap`. Un SVG étiré par `width:100%`
           s'étirerait visuellement mais ses repères — l'axe des ppm, la courbe
           cumulée — resteraient à leur place d'origine: la forme mentirait sur
           ses propres échelles. Il faut donc redessiner, et c'est ce forwarding
           qui le déclenche: le récap est dans la MÊME colonne que le graphe, donc
           ils se redimensionnent ensemble. */
        this.forestPlotBox.handleResize=()=>{
            this.forestPlot?.handleResize?.()
            /* Le récap est reconstruit pour la LARGEUR, jamais pour la hauteur.
               Une variation de hauteur vient du contenu du récap lui-même (un
               texte plus long, une ligne de funnel en plus): la reconstruire
               relancerait les plots et rendrait la variation de hauteur qu'on
               vient de subir. Seule une largeur différente change réellement les
               échelles de l'histogramme. */
            const width=(this.forestPlotBox?.clientWidth
                ||this.forestRecapHost?.clientWidth
                ||this.forestBruteHost?.clientWidth||0)
            if(!width) return
            if(width===this.forestRecapWidth) return
            this.forestRecapWidth=width
            this.renderForestRecap()
            this.applyRecapFolded?.()
        }
        /* LE GRAPHE AUSSI SE REPLIE. Le panneau sert aux deux lectures — le
           réseau d'arbres et les rapports isotopiques — et quand on travaille
           sur le funnel, la hauteur du graphe est de la place perdue. Une barre
           de titre discrète, du même dessin que celle du récap, suffit. */
        this.forestPlotPanel=CE("div",{className:"an-forest-panel"},[])
        stylize(this.forestPlotPanel,{
            display:"flex",flexDirection:"column",
            minHeight:"0",minWidth:"0",height:"100%",overflow:"hidden"
        })
        const forestHead=CE("div",{className:"an-forest-head",role:"button"},[])
        forestHead.setAttribute("tabindex","0")
        stylize(forestHead,{
            display:"flex",alignItems:"center",gap:"6px",cursor:"pointer",
            padding:"3px 6px",borderRadius:"4px",
            border:"1px solid rgba(255,255,255,0.12)",
            background:"rgba(255,255,255,0.05)",
            fontSize:"0.72em",fontWeight:"bold",opacity:"0.85",
            userSelect:"none",flex:"0 0 auto"
        })
        const forestCaret=CE("span",{},["▾"])
        stylize(forestCaret,{width:"1em",display:"inline-block",textAlign:"center"})
        const forestTitle=CE("span",{},["Forest graph"])
        stylize(forestTitle,{flex:"1 1 auto"})
        this.forestInputSelect=CE("select",{
            className:"an-forest-input-select",
            title:"Choose the input spectrum shown in the forest panel"
        },[])
        stylize(this.forestInputSelect,{
            maxWidth:"45%",minWidth:"90px",height:"1.7em",
            fontSize:"0.95em",padding:"0 3px",color:"inherit",
            background:"rgba(255,255,255,0.08)",
            border:"1px solid rgba(255,255,255,0.2)",borderRadius:"3px"
        })
        this.forestInputSelect.addEventListener("click",event=>event.stopPropagation())
        this.forestInputSelect.addEventListener("keydown",event=>event.stopPropagation())
        this.forestInputSelect.addEventListener("change",()=>{
            this.forestInputIndex=Number(this.forestInputSelect.value)||0
            this.forestLayoutOf=null
            this.forestSegmentEdit=null
            this.renderForest()
        })
        const forestHint=CE("span",{},["click to fold"])
        stylize(forestHint,{fontWeight:"normal",opacity:"0.5"})
        forestHead.append(forestCaret,forestTitle,this.forestInputSelect,forestHint)
        this.forestPlotPanel.append(forestHead,this.forestPlotBox)
        content.appendChild(this.forestPlotPanel)

        /* LE RÉCAPITULATIF DE LA FORCE BRUTE, SOUS LE GRAPHE — DANS UN PANNEAU
           REPLIABLE.

           Il a GRANDI: l'histogramme des erreurs ppm et la re-inspection. Laissé
           en rangée `auto` sans plafond, il prenait toute la hauteur du panneau
           et écrasait le graphe d'arbres — celui qu'on est justement venu voir.

           Il vit donc dans un panneau à hauteur plafonnée, avec son propre
           défilement, et une barre de titre discrète qui le replie d'un clic.
           La rangée du graphe garde un minimum, et le récap ne peut plus lui
           disputer l'écran.

           LE RECAP ISOTOPIQUE N'EST PLUS ICI: il vit dans son propre nœud
           (IsotopicMaskNode). Ce panneau ne garde que la lecture de la force
           brute. */
        this.forestBrutePanel=CE("div",{className:"an-recap-panel an-brute-panel"},[])
        stylize(this.forestBrutePanel,{
            display:"flex",flexDirection:"column",
            minHeight:"0",minWidth:"0",overflow:"hidden"
        })
        const bruteHead=CE("div",{className:"an-recap-head",role:"button"},[])
        bruteHead.setAttribute("tabindex","0")
        stylize(bruteHead,{
            display:"flex",alignItems:"center",gap:"6px",cursor:"pointer",
            padding:"3px 6px",borderRadius:"4px",
            border:"1px solid rgba(255,255,255,0.12)",
            background:"rgba(255,255,255,0.05)",
            fontSize:"0.72em",fontWeight:"bold",opacity:"0.85",
            userSelect:"none",flex:"0 0 auto"
        })
        const bruteCaret=CE("span",{},["▾"])
        stylize(bruteCaret,{width:"1em",display:"inline-block",textAlign:"center"})
        const bruteTitle=CE("span",{},["Brute force recap"])
        stylize(bruteTitle,{flex:"1 1 auto"})
        const bruteHint=CE("span",{},["click to fold"])
        stylize(bruteHint,{fontWeight:"normal",opacity:"0.5"})
        bruteHead.append(bruteCaret,bruteTitle,bruteHint)
        this.forestBruteHost=CE("div",{className:"an-recap"},[])
        stylize(this.forestBruteHost,{display:"flex",flexDirection:"column",gap:"8px",
            minHeight:"0",minWidth:"0",flex:"1 1 auto",overflow:"auto",
            padding:"5px 7px",borderRadius:"4px",fontSize:"1em",
            border:"1px solid rgba(255,255,255,0.12)",
            background:"rgba(255,255,255,0.03)"})
        this.forestBruteRows=CE("div",{},[])
        stylize(this.forestBruteRows,{display:"flex",flexDirection:"column",gap:"8px",
            minHeight:"0",minWidth:"0",flex:"0 0 auto"})
        this.bruteRecapInspectionMount=CE("div",{className:"an-brute-inspection"},[])
        stylize(this.bruteRecapInspectionMount,{
            display:"flex",flexDirection:"column",gap:"2px",
            flex:"0 0 auto",minWidth:"0"
        })
        this.forestBruteHost.append(this.forestBruteRows,this.bruteRecapInspectionMount)
        this.forestBrutePanel.append(bruteHead,this.forestBruteHost)
        this.forestRecapStack=CE("div",{className:"an-recap-stack"},[])
        stylize(this.forestRecapStack,{
            display:"flex",flexDirection:"column",gap:"4px",
            minHeight:"0",minWidth:"0",overflow:"hidden",flex:"0 0 auto"
        })
        this.forestBrutePanel.style.flex="1 1 0"
        this.forestRecapStack.append(this.forestBrutePanel)
        content.appendChild(this.forestRecapStack)
        const applyRecapFolded=()=>{
            const bruteFolded=!!this.forestBruteFolded
            /* LA HAUTEUR EST LUE SUR LA FENÊTRE, pas sur l'écran: `46vh` peut
               dépasser un dialogue court et écraser le graphe. On donne ~60 %
               au récap, en laissant toujours de la place à la rangée du graphe
               pour qu'elle ne tombe pas à zéro. */
            const usable=content.clientHeight||600
            const panelHeight=Math.max(160,
                Math.min(Math.round(usable*0.6),usable-90))
            this.forestBruteHost.style.display=bruteFolded?"none":"flex"
            bruteCaret.textContent=bruteFolded?"▸":"▾"
            bruteHint.textContent=bruteFolded?"click to unfold":"click to fold"
            bruteHead.setAttribute("aria-expanded",bruteFolded?"false":"true")
            this.forestBrutePanel.style.flex=bruteFolded?"0 0 auto":"1 1 0"
            if(this.forestPlotFolded){
                this.forestRecapStack.style.height="100%"
            }else{
                this.forestRecapStack.style.height=bruteFolded
                    ?"auto":`${panelHeight}px`
            }
            this.forestRecapStack.style.maxHeight="none"
        }
        this.applyRecapFolded=applyRecapFolded
        const toggleBrute=()=>{
            this.forestBruteFolded=!this.forestBruteFolded
            applyRecapFolded()
            if(!this.forestBruteFolded){
                requestAnimationFrame(()=>this.renderForestRecap?.())
            }
        }

        /* LA GRILLE CHANGE DE FORME QUAND LE GRAPHE SE REPLIE. Replier le
           graphe en laissant sa rangée `1fr` intacte ne rendrait pas un pixel au
           récap: le vide resterait en haut. On inverse donc la répartition —
           l'en-tête en `auto`, le récap en `1fr` — pour que la place rendue
           aille réellement au contenu qu'on regarde. */
        const applyForestFolded=()=>{
            const folded=!!this.forestPlotFolded
            this.forestPlotBox.style.display=folded?"none":"block"
            this.forestPlotPanel.style.height=folded?"auto":"100%"
            content.style.gridTemplateRows=folded
                ?"auto minmax(0,1fr)"
                :"minmax(0,1fr) auto"
            forestCaret.textContent=folded?"▸":"▾"
            forestHint.textContent=folded?"click to unfold":"click to fold"
            forestHead.setAttribute("aria-expanded",folded?"false":"true")
            this.applyRecapFolded?.()
            if(!folded){
                /* LE GRAPHE A ÉTÉ MESURÉ À ZÉRO pendant le repli: on relance sa
                   taille et le récap (qui lit la même largeur) une fois la place
                   rendue, plutôt que de peindre dans une boîte encore fermée. */
                requestAnimationFrame(()=>{
                    this.forestPlot?.handleResize?.()
                    this.forestPlot?.drawGraph?.()
                })
            }
        }
        this.applyForestFolded=applyForestFolded
        const toggleForest=()=>{
            this.forestPlotFolded=!this.forestPlotFolded
            applyForestFolded()
        }
        forestHead.addEventListener("click",toggleForest)
        forestHead.addEventListener("keydown",event=>{
            if(event.key==="Enter"||event.key===" "){
                event.preventDefault()
                toggleForest()
            }
        })
        applyForestFolded()

        bruteHead.addEventListener("click",toggleBrute)
        bruteHead.addEventListener("keydown",event=>{
            if(event.key==="Enter"||event.key===" "){
                event.preventDefault()
                toggleBrute()
            }
        })
        applyRecapFolded()

        /* LE PLOT, EN DERNIER: tout ce qui occupe de la place est déjà en place,
           donc la boîte qu'il mesure est exactement celle qu'il dessinera. */
        this.forestPlot=new Plot2DWebGL([],
            `${this.title} network`,this.origin,this.forestPlotBox)
        /* L'OPACITÉ GLOBALE DU CALQUE GL EST DE 0.7 — pensée pour un nuage de
           pics où les couches s'accumulent. La forêt veut du plein opacité,
           c'est ce que le SVG donnait. Les opacités PAR TRACE (les anneaux
           gris, le halo des racines, l'opacité des segments) voyagent dans la
           couleur du sommet (voir buildTraceDescriptors) et ne sont donc pas
           touchées ici. */
        this.forestPlot.glRenderOptions.opacity=1
        this.forestPlot.glLayer?.setOpacity?.(1)
        this.forestPlot.parameters.axis.left.autoLabel=false
        this.forestPlot.parameters.axis.bottom.autoLabel=false
        this.forestPlot.parameters.axis.left.label=""
        this.forestPlot.parameters.axis.bottom.label=""
        /* LE POINTAGE EST INACTIF SUR CE PLOT: le graphe est animé, donc un
           point blanc suivrait la souris sans rien nommer de stable, et une
           étiquette posée au clic demanderait un recalcul à chaque frame. Pan,
           zoom et double-clic restent — ce sont des gestes, pas des états. */
        this.forestPlot.pickEnabled=false
        /* LA LÉGENDE, ANCRÉE DANS LA BOÎTE DU PLOT: absolue, donc elle ne
           déplace rien — le plot a déjà mesuré sa boîte à la construction. */
        this.forestLegendHost=CE("div",{},[])
        /* `pointerEvents:"auto"`, EXCEPTION À LA RÈGLE DU COIN. Les deux autres
           panneaux du coin sont purement affichés et n'interceptent rien —
           ici la légende porte le sélecteur de colorcode, donc elle CAPTE le
           pointeur. Le prix est un rectangle de quelques dizaines de pixels
           devant le coin haut-gauche du graphique; acceptable, parce que ce
           coin ne portait déjà rien d'autre et parce qu'un contrôle visible
           qu'on ne peut pas cliquer serait pire. */
        stylize(this.forestLegendHost,{
            position:"absolute",top:"4px",left:"6px",zIndex:"1",
            pointerEvents:"auto",display:"flex",flexDirection:"column",gap:"2px",
            color:"inherit",textShadow:"0 1px 2px rgba(0,0,0,0.75)",
            maxWidth:"60%"
        })
        this.forestPlotBox.appendChild(this.forestLegendHost)

        /* PANNEAU INFO SOMMET (formule sous la souris). */
        this.forestVertexInfoHost=CE("div",{},[])
        stylize(this.forestVertexInfoHost,{
            position:"absolute",bottom:"4px",left:"6px",zIndex:"1",
            pointerEvents:"none",display:"none",flexDirection:"column",gap:"2px",
            color:"inherit",textShadow:"0 1px 2px rgba(0,0,0,0.75)",
            background:"rgba(0,0,0,0.6)",padding:"6px 8px",borderRadius:"3px",
            fontSize:"0.7em",maxWidth:"200px",fontFamily:"monospace"
        })
        this.forestPlotBox.appendChild(this.forestVertexInfoHost)

        /* PANNEAU INFO SEGMENT (nature, erreur sous la souris). */
        this.forestSegmentInfoHost=CE("div",{},[])
        stylize(this.forestSegmentInfoHost,{
            position:"absolute",bottom:"4px",right:"6px",zIndex:"1",
            pointerEvents:"none",display:"none",flexDirection:"column",gap:"2px",
            color:"inherit",textShadow:"0 1px 2px rgba(0,0,0,0.75)",
            background:"rgba(0,0,0,0.6)",padding:"6px 8px",borderRadius:"3px",
            fontSize:"0.7em",maxWidth:"200px",fontFamily:"monospace"
        })
        this.forestPlotBox.appendChild(this.forestSegmentInfoHost)

        /* LA CARTE D'ÉDITION DU SEGMENT, et elle est l'unique carte qui CAPTE
           le pointeur: les deux autres ont `pointerEvents:"none"` et ne font
           qu'afficher. Celle-ci reçoit la frappe, donc elle doit être
           interactive — et pour cette raison elle vit au-dessus, sur toute la
           largeur, en bas: un pavé qui suit le segment serait cliquable en
           permanence et masquerait le graphique en permanence. */
        this.forestSegmentEditHost=CE("div",{},[])
        stylize(this.forestSegmentEditHost,{
            position:"absolute",bottom:"0",left:"0",right:"0",zIndex:"2",
            display:"none",flexDirection:"column",gap:"4px",
            background:"rgba(0,0,0,0.82)",padding:"6px 8px",
            borderTop:"1px solid rgba(255,255,255,0.18)",
            fontSize:"0.75em",fontFamily:"monospace",color:"inherit"
        })
        this.forestPlotBox.appendChild(this.forestSegmentEditHost)
        /* L'identifiant du `datalist` est alloué UNE fois par nœud: la carte est
           reconstruite à chaque ouverture, et un compteur consulté à chaque
           rendu laisserait derrière lui un identifiant par ouverture. */
        this.forestBrickListId=`forest-bricks-${++forestBrickListSerial}`
        this.forestSegmentEdit=null

        /* FORCER UN RESIZE APRÈS CRÉATION: le conteneur peut ne pas avoir sa taille
           finale au moment où le constructeur appelle drawGraph(). Un rAF assure
           que le layout est fait avant de mesurer. */
        requestAnimationFrame(()=>this.forestPlot?.handleResize?.())

        /* ET IL EST REPEINT TOUT DE SUITE, pas au prochain resolve: la fenêtre
           vient d'être recréée et montrerait un cadre vide à qui l'ouvrirait
           alors que les données existent déjà. */
        this.renderForestOverview()
    }




/* LA DISTRIBUTION DES ERREURS, ET LES CHIFFRES SONT TOUJOURS LUS.

       Rien n'est recompté: `pointCount` est celui du noyau, les erreurs
       viennent des entrées déjà publiées. Ce qui CHANGE est la lecture: au
       lieu de « combien ont matché » — un chiffre ambigu, une formule
       présente peut être fausse — on montre COMMENT les erreurs se
       répartissent: pour chaque cible sa MEILLEURE attribution (|ppm|), puis
       la médiane et les proportions sous la fenêtre, la demi-fenêtre et le
       dixième de la fenêtre — les trois seuils que l'œil retient déjà en
       lisant la liste. */
    /* LE RÉCAPITULATIF DE L'ATTRIBUTION EN FORCE BRUTE, une ligne par ENTRÉE.

       `batchIndex` était un rang de LOT D'ARBRES, et il servait à lire
       `this.attributions[batchIndex]` — c'est-à-dire un résultat de crible. Ce
       sont deux collections sans rapport: l'une compte les réseaux construits,
       l'autre les spectres entrés. Les index coïncent par hasard tant qu'il n'y
       a qu'un de chaque, et au-delà la ligne titled« entrée 2 » affiche
       l'histogramme d'erreurs d'un AUTRE spectre — un récap faux, ce qui est la
       seule chose qu'un récap ne doit jamais être. Ou bien il n'affiche rien du
       tout, quand la force brute n'a pas tourné: le panneau forest se lit
       justement avant le crible, donc c'est le cas le plus fréquent.

       On indexe donc les RÉSULTATS, pas les réseaux, et la ligne porte le titre
       de la vague qui les a produits. */
    forestRecap(inputIndex){
        const attribution=(this.attributions??[])[inputIndex]
        if(!attribution) return null
        const entries=attribution.entries??[]
        const targets=attribution.pointCount??0
        const window=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):null
        const mask=this.funnelMaskFor?.(inputIndex)??null
        const marriages=mask?.marriageByPoint??null
        /* LA MEILLEURE ERREUR PAR CIBLE, et quand un mariage est connu c'est
           CELUI-LÀ qui compte: après un swap de réinspection, l'histogramme doit
           suivre le mariage effectif, pas la meilleure lecture en masse. Absent,
           le défaut du crible reprend — la meilleure erreur de la cible. */
        const best=new Map()
        for(const entry of entries){
            if(!Number.isFinite(entry.errorPpm)) continue
            const index=entry.target?.index
            if(index===undefined||index===null) continue
            if(marriages?.has(index)&&marriages.get(index)!==entry.key) continue
            const absolute=Math.abs(entry.errorPpm)
            const previous=best.get(index)
            if(previous===undefined||absolute<previous) best.set(index,absolute)
        }
        const errors=[...best.values()].sort((a,b)=>a-b)
        const attributed=errors.length
        const median=attributed
            ?(attributed%2
                ?errors[(attributed-1)>>1]
                :(errors[attributed/2-1]+errors[attributed/2])/2)
            :null
        /* L'AXE EST LA FENÊTRE elle-même: au-delà, le noyau a filtré et il n'y
           a rien à montrer. Sans fenêtre, le pire écart du lot fait office
           d'axe — la forme reste vraie, seul le repère manque. */
        const domain=(window??(attributed?errors[attributed-1]:0))||1
        const BINS=16
        const counts=new Array(BINS).fill(0)
        for(const error of errors){
            let step=Math.floor(error/domain*BINS)
            if(!Number.isFinite(step)||step<0) step=0
            if(step>=BINS) step=BINS-1
            counts[step]++
        }
        /* LES PARTS SONT SUR LES CIBLES, PAS SUR LES ATTRIBUÉES: une cible
           sans formule compte dans le dénominateur, sinon le pourcentage
           mentirait en faveur du programme. */
        const share=(threshold)=>{
            if(targets<=0) return null
            let under=0
            for(const error of errors) if(error<=threshold) under++
            return under/targets
        }
        const bestDeltaKey=new Map()
        for(const point of mask?.points??[]){
            if(typeof point.bestKey==="string") bestDeltaKey.set(point.index,point.bestKey)
        }
        const previewBest=new Map()
        if(bestDeltaKey.size){
            for(const entry of entries){
                const index=entry.target?.index
                if(index===undefined||index===null) continue
                const wanted=bestDeltaKey.get(index)
                if(wanted===undefined||entry.key!==wanted) continue
                if(!Number.isFinite(entry.errorPpm)) continue
                const absolute=Math.abs(entry.errorPpm)
                const previous=previewBest.get(index)
                if(previous===undefined||absolute<previous)
                    previewBest.set(index,absolute)
            }
        }
        const previewErrors=[]
        let previewChanged=0
        const seenTarget=new Set()
        for(const [index,error] of best){
            seenTarget.add(index)
            const preview=previewBest.has(index)?previewBest.get(index):error
            if(preview!==error) previewChanged++
            previewErrors.push(preview)
        }
        for(const [index,error] of previewBest){
            if(seenTarget.has(index)) continue
            previewChanged++
            previewErrors.push(error)
        }
        previewErrors.sort((a,b)=>a-b)
        const previewCounts=new Array(BINS).fill(0)
        for(const error of previewErrors){
            let step=Math.floor(error/domain*BINS)
            if(!Number.isFinite(step)||step<0) step=0
            if(step>=BINS) step=BINS-1
            previewCounts[step]++
        }
        const previewMedian=previewErrors.length
            ?(previewErrors.length%2
                ?previewErrors[(previewErrors.length-1)>>1]
                :(previewErrors[previewErrors.length/2-1]
                    +previewErrors[previewErrors.length/2])/2)
            :null
        return {
            /* LE TITRE VIENT DE LA VAGUE, parce que le résultat lui-même ne le
               porte pas: deux spectres du même dossier ne se distinguent que par
               lui. `collectInputWaves` est le MÊME lecteur que le resolve —
               réappeler une autre liste donnerait des noms qui ne correspondent
               pas à l'ordre des résultats, ce qui serait pire que « Entrée N ».
               Un plan vide ou une entrée cassée renvoient une liste plus courte:
               on retombe alors sur le numéro, et la ligne reste truthful. */
             title:this.forestInputTitle(inputIndex),
             inputIndex,
             targets,attributed,counts,domain,window,median,
            /* CES TROIS NOMBRES SONT CE QUI MANQUE LE PLUS. Un histogramme dit
               « les erreurs sont basses » sans dire « sur combien de pics » — et
               une attribution qui couvre trois pics sur mille n'est pas une
               attribution, quelle que soit la finesse de son histogramme. */
            readings:entries.length,
            keptMatches:attribution.keptMatches??null,
            unexplained:Math.max(0,targets-errors.length),
            truncated:!!attribution.truncated,
             under:window===null?null:share(window),
             half:window===null?null:share(window/2),
             tenth:window===null?null:share(window/10),
             previewCounts,
             previewChanged,
             previewMedian,
             previewAvailable:bestDeltaKey.size>0
        }
    }

    /* LE TITRE D'UNE ENTRÉE, résolu une fois par rendu. */
    forestInputTitle(index){
        if(this.forestInputTitlesOf!==this.attributions){
            this.forestInputTitlesOf=this.attributions
            let titles=[]
            try{ titles=(this.collectInputWaves?.().waves??[]).map(wave=>wave.metadata?.sourceName??wave.metadata?.sourceWave??wave.metadata?.title??"") }
            catch{ titles=[] }
            this.forestInputTitles=titles
        }
        const title=this.forestInputTitles?.[index]
        return title?`${title} · input ${index+1}`:`input ${index+1}`
    }


/* LE RÉCAPITULATIF, ET IL EST UN HISTOGRAMME PAR ENTRÉE.

       Une ligne par spectre passé au crible: le titre, ce qui a été trouvé, puis
       la distribution des MEILLEURES erreurs en seize tranches — teintées par la
       MÊME échelle que les anneaux du graphe, repères à 1/10 et 1/2 de la
       fenêtre — puis les chiffres.

       ET LES CHIFFRES PASSENT DEVANT LA FORME. « 1 842 pics, 96 attribués » se
       lit en une seconde et décide s'il faut regarder l'histogramme; la forme,
       elle, ne dit rien tant qu'on ne sait pas sur combien de pics elle porte.
       L'histogramme était déjà bon — c'est ce qui faisait le récap, et non ce
       qui le rendait muet.

       LE VRAI ÉTAT VIDE, ENFIN DIT. Sans résultat de crible, le panneau forest
       affiche « run the brute force to fill this in » au lieu de « — resolve
       first », qui était une consigne déguisée en tiret cadratin: rien n'indiquait
       QUE faire pour le remplir. */
    renderForestRecap(){
        const host=this.forestRecapHost
        const bruteHost=this.forestBruteRows??this.forestBruteHost
        if(!host&&!bruteHost) return
        this.forestRecapWidth=(this.forestPlotBox?.clientWidth
            ||this.forestRecapHost?.clientWidth
            ||this.forestBruteHost?.clientWidth||null)
        this.recapChartByInput=new Map()
        /* Les funnels sont des Plot2DWebGL: chacun tient un contexte GPU. Le
           récap est reconstruit à chaque redimensionnement du graphe d'arbres,
           donc les anciens plots doivent être libérés AVANT que le DOM ne les
           oublie. Le plot lui-même coupe son hook de resize, mais il faut aussi
           le retirer de l'observateur de l'application: sinon l'observateur
           garde un conteneur mort. */
        const resizeObserver=this.origin?.resizeObserver
        for(const plot of this.funnelPlots??[]){
            resizeObserver?.unobserve?.(plot.container)
            plot.dispose?.()
        }
        this.funnelPlots=[]
        this.funnelFocusActions=[]
        host?.replaceChildren()
        bruteHost?.replaceChildren()
        const rows=(this.attributions??[])
            .map((_,index)=>this.forestRecap(index))
            .filter(Boolean)
        if(!rows.length){
            for(const target of [host,bruteHost]){
                if(!target) continue
                stylize(target.appendChild(CE("div",{},["run the brute force to fill this in"])),
                    {fontSize:"0.75em",opacity:"0.55"})
            }
            this.renderFunnelControlsPanel?.([])
            return
        }
        /* LE RÉCAPITULATIF DOIT DIRE CE QU'IL RÉCAPITULE, ET IL L'A AVAIT CESSÉ
           DE FAIRE.

           Il est posé sous le graphe d'ARBRES, et tout ce qu'il affiche —
           « 100 peak(s) · 90 attributed », une médiane en ppm — porte sur TOUT
           le spectre d'entrée du crible, alors que le graphe juste au-dessus
           ne dessine que les arbres sélectionnés. Les deux nombres ne
           correspondent à rien de ce qu'on voit, et rien ne le disait: on
           comparait 90 attribuées aux quelques pics du dessin et on en
           concluait que le réseau était cassé.

           L'étiquette « Attribution » qu'on avait retiré ne réparait rien non
           plus — elle ne disait pas « force brute » non plus. Elle est donc
           REMISE, mais dans le bloc, sur une seule ligne, et elle dit le mot
           qui départage les deux lectures.

           LA FENÊTRE EST DANS CETTE LIGNE ET NULLE PART AILLEURS DANS CE
           PANNEAU. C'est le réglage qui décide de tout ce qui suit — le trait
           pointillé du graphique est sa position — et le panneau forest ne
           l'affiche nulle part: sans elle, la règle en pointillés est une
           ligne sans raison d'être. */
        if(bruteHost){
        const ppm=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):null
        const caption=CE("div",{},[
            "Brute force — the sieve, not the trees above"
            +(ppm!==null?` · window ${this.formatPPM(ppm)} ppm`:"")
        ])
        stylize(caption,{
            fontSize:"0.72em",opacity:"0.6",fontWeight:"bold",
            flex:"0 0 auto"
        })
        bruteHost.appendChild(caption)
        for(const row of rows){
            const line=CE("div",{className:"an-recap-line"},[])
            stylize(line,{
                display:"flex",flexDirection:"column",gap:"2px",
                minHeight:"0",minWidth:"0",flex:"0 0 auto",
                paddingBottom:"6px",
                borderBottom:"1px solid rgba(255,255,255,0.08)"
            })
            const head=CE("div",{},[row.title])
            stylize(head,{fontSize:"0.72em",opacity:"0.65",overflow:"hidden"})
            line.appendChild(head)

            /* LE COMPTE EN TÊTE ET EN CHIFFRES LUS: c'est lui qui décide si la
               ligne vaut qu'on regarde la forme en dessous. */
            const counts=CE("div",{},[
                `${row.targets} peak(s) · ${row.attributed} attributed`
                +(row.unexplained>0?` · ${row.unexplained} with no formula`:"")
            ])
            stylize(counts,{fontSize:"0.72em",opacity:"0.85",overflow:"hidden"})
            line.appendChild(counts)

            if(row.truncated){
                /* UNE LISTE tronquée est un préfixe, et son histogramme est donc
                   plus étroit que la vérité. Le dire ici, sinon la forme passe
                   pour complète. */
                const warn=CE("div",{},["truncated — this histogram is a prefix"])
                stylize(warn,{fontSize:"0.72em",opacity:"0.7"})
                line.appendChild(warn)
            }

            /* L'HISTOGRAMME NE PORTE QUE SUR LE MARIAGE ACTUEL, et il est
               volontairement seul ici: le funnel isotopique a sa propre
               section, plus bas, avec son sélecteur et sa légende. Les mêler
               dans une même rangée faisait lire le funnel comme un second axe
               de l'histogramme alors qu'il compare d'autres formules. */
            const histogramLabel=CE("div",{},[
                "Mass error of the current marriage (ppm)"
            ])
            stylize(histogramLabel,{fontSize:"0.7em",opacity:"0.55"})
            line.appendChild(histogramLabel)
            const chartRow=CE("div",{className:"an-recap-charts"},[])
            stylize(chartRow,{
                display:"flex",gap:"10px",alignItems:"flex-end",
                minWidth:"0",overflow:"hidden"
            })
            const recapChart=this.drawForestRecapChart(row)
            this.recapChartByInput.set(row.inputIndex,recapChart)
            chartRow.append(recapChart,this.drawBruteShareChart(row))
            line.appendChild(chartRow)
            const parts=[`${row.readings} reading(s)`]
            if(row.keptMatches!==null) parts.push(`up to ${row.keptMatches}/peak`)
            parts.push(`median ${row.median===null
                ?"—":`${this.formatPPM(row.median)} ppm`}`)
            if(row.window!==null&&row.under!==null){
                parts.push(
                    `≤${this.formatPPM(row.window)} ppm ${Math.round(100*row.under)}%`,
                    `≤${this.formatPPM(row.window/2)} ppm ${Math.round(100*row.half)}%`,
                    `≤${this.formatPPM(row.window/10)} ppm ${Math.round(100*row.tenth)}%`)
            }else{
                parts.push("no ppm window")
            }
            const stats=CE("div",{},[parts.join(" · ")])
            stylize(stats,{fontSize:"0.72em",opacity:"0.8",overflow:"hidden"})
            line.appendChild(stats)
            bruteHost.appendChild(line)
        }
        }
        if(host) host.appendChild(this.renderFunnelSection(rows))
        this.renderFunnelControlsPanel?.(rows)
    }

    /* =====================================================================
       LE FUNNEL MASK — les rapports isotopiques des propositions.

       Le sélecteur ne propose que les éléments qui APPARAISSENT dans les
       propositions : un élément absent ne produira jamais de paire, et
       l'offrir promettrait un calcul qui ne rendrait rien. Les isotopes, eux,
       viennent de la table entière, parce que l'isotope lourd peut n'être
       proposé nulle part — c'est justement le cas que la simulation couvre.

       Le couple par défaut est `(A le plus léger, A suivant)`, c'est-à-dire
       M et M+1 : pour le carbone, ¹²C et ¹³C. C'est la seule paire dont le
       rapport se lit directement comme l'abondance naturelle. */
    funnelSelection(result){
        const elements=elementsInProposals(result?.entries)
        if(!elements.length) return null
        const pairable=elements.filter(record=>record.isotopes.length>=2)
        const pool=pairable.length?pairable:elements
        const record=pool.find(item=>item.symbol===this.funnelElement)
            ??pool.find(item=>item.symbol==="C")
            ??pool[0]
        const isotopes=record.isotopes
        const light=isotopes.find(item=>item.A===this.funnelLightA)??isotopes[0]
        const heavy=isotopes.find(item=>
                item.A!==light?.A&&item.A===this.funnelHeavyA)
            ??isotopes.find(item=>item.A!==light?.A)
            ??null
        return {
            elements,record,
            lightA:light?.A??null,
            heavyA:heavy?.A??null
        }
    }

    /* LE MARIAGE EFFECTIF, recalculé comme à la publication : les choix de
       réinspection comptent, sinon le surlignage désignerait un mariage que
       l'utilisateur a déjà refusé. Absent, le défaut du crible reprend. */
    funnelMarriageByPoint(result,inputIndex){
        const proposals=proposalsByPoint(result?.entries)
        if(!proposals.size) return null
        let wave=null
        try{ wave=this.collectInputWaves?.().waves?.[inputIndex]??null }catch{}
        const waveKey=typeof this.inspectionWaveKey==="function"
            ?this.inspectionWaveKey(wave,inputIndex)
            :`index:${inputIndex}`
        const map=new Map()
        for(const [index,list] of proposals){
            if(typeof this.inspectionMarriage==="function"){
                map.set(index,this.inspectionMarriage(waveKey,index,list).marriage)
            }else{
                map.set(index,list.length?list[0].key:null)
            }
        }
        return map
    }

    funnelMaskFor(inputIndex){
        const result=(this.attributions??[])[inputIndex]
        if(!result?.entries?.length) return null
        const selection=this.funnelSelection(result)
        if(!selection||selection.lightA===null||selection.heavyA===null) return null
        const ppm=Number(this.parameters?.ppm)>0?Number(this.parameters.ppm):10
        const cacheKey=`${inputIndex}|${selection.record.symbol}|${selection.lightA}|${selection.heavyA}|${ppm}`
        const cache=this.funnelMaskCache
        const cached=cache?.get(cacheKey)
        if(cached&&cached.result===result) return cached.mask
        const marriageByPoint=this.funnelMarriageByPoint(result,inputIndex)
        const mask=computeFunnelMask({
            entries:result.entries,
            peakList:result.peakList??null,
            element:selection.record.element??selection.record.symbol,
            lightA:selection.lightA,
            heavyA:selection.heavyA,
            ppm,
            marriageByPoint
        })
        mask.selection=selection
        mask.marriageByPoint=marriageByPoint
        cache?.set(cacheKey,{result,mask})
        return mask
    }

    /* LE SÉLECTEUR VIT AVEC LE FUNNEL, pas avec l'histogramme. Il vaut pour
       tous les spectres du lot, parce que changer d'élément par spectre
       créerait deux funnels dont les abscisses ne se compareraient plus. */
    renderFunnelControls(rows){
        const host=CE("div",{className:"an-funnel-controls"},[])
        stylize(host,{
            display:"flex",flexDirection:"column",gap:"6px",
            fontSize:"0.76em",margin:"2px 0 4px"
        })
        const firstIndex=rows[0]?.inputIndex??0
        const result=(this.attributions??[])[firstIndex]
        const selection=this.funnelSelection(result)
        if(!selection) return host
        const refresh=()=>{
            this.inspectionScores?.clear?.()
            this.funnelMaskCache?.clear?.()
            this.renderForestRecap?.()
            this.renderInspection?.()
        }
        const label=text=>{
            const span=CE("span",{},[text])
            stylize(span,{opacity:"0.6"})
            return span
        }
        const elementSelect=CE("select",{},[])
        for(const record of selection.elements){
            elementSelect.appendChild(CE("option",{value:record.symbol},[record.symbol]))
        }
        elementSelect.value=selection.record.symbol
        elementSelect.addEventListener("change",()=>{
            this.funnelElement=elementSelect.value
            this.funnelLightA=null
            this.funnelHeavyA=null
            refresh()
        })
        const lightSelect=CE("select",{},[])
        for(const isotope of selection.record.isotopes){
            lightSelect.appendChild(CE("option",{value:String(isotope.A)},[
                `${isotope.A}${selection.record.symbol}`
            ]))
        }
        lightSelect.value=String(selection.lightA)
        const heavySelect=CE("select",{},[])
        for(const isotope of selection.record.isotopes){
            if(isotope.A===selection.lightA) continue
            heavySelect.appendChild(CE("option",{value:String(isotope.A)},[
                `${isotope.A}${selection.record.symbol}`
            ]))
        }
        if(selection.heavyA!==null) heavySelect.value=String(selection.heavyA)
        lightSelect.addEventListener("change",()=>{
            this.funnelLightA=Number(lightSelect.value)
            if(this.funnelHeavyA===this.funnelLightA) this.funnelHeavyA=null
            refresh()
        })
        heavySelect.addEventListener("change",()=>{
            this.funnelHeavyA=Number(heavySelect.value)
            refresh()
        })
        const arrow=CE("span",{},["→"])
        stylize(arrow,{opacity:"0.6"})
        /* L'AXE DU FUNNEL EST ICI, PAS DANS CHAQUE CARTE: deux spectres du même
           lot doivent se lire sur la même abscisse, sinon on compare des
           nuages dont les x ne veulent pas dire la même chose. */
        const axisToggle=segmentToggle({
            get:()=>this.funnelXAxis??"intensity",
            set:value=>{
                if((this.funnelXAxis??"intensity")===value) return
                this.funnelXAxis=value
                refresh()
            },
            states:[
                {label:"signal",value:"intensity"},
                {label:"mass",value:"mass"},
                {label:"atoms",value:"atoms"},
                {label:"|Δ ppm|",value:"massError"},
                {label:"Δppm",value:"massErrorDiff"}
            ],
            title:"Funnel x-axis: signal, average pair mass, element count, cumulative |mass error|, or signed error difference between the two peaks"
        })
        /* L'ORDONNÉE EST GLOBALE ELLE AUSSI, pour la même raison: deux spectres
           du même lot doivent se comparer sur la même échelle verticale. */
        const yAxisToggle=segmentToggle({
            get:()=>this.funnelYAxis??"delta",
            set:value=>{
                if((this.funnelYAxis??"delta")===value) return
                this.funnelYAxis=value
                refresh()
            },
            states:[
                {label:"δ",value:"delta"},
                {label:"ratio",value:"ratio"},
                {label:"I ratio",value:"intensityRatio"}
            ],
            title:"Funnel y-axis: delta, isotopic ratio (Ih/Il/N), or raw intensity ratio (≈ N × natural)"
        })
        const ppmInput=CE("input",{
            type:"number",step:"0.1",min:"0",
            value:String(this.parameters?.ppm??10),
            title:"ppm window: re-runs the matching"
        },[])
        stylize(ppmInput,{width:"5.5em",fontSize:"0.92em",padding:"1px 3px"})
        ppmInput.addEventListener("change",()=>{
            const value=Number(ppmInput.value)
            if(!Number.isFinite(value)||value<=0) return
            this.parameters.ppm=value
            this.inspectionScores?.clear?.()
            if(typeof this.resolveAndPropagate==="function") this.resolveAndPropagate()
            else this.resolve?.()
        })
        const resolveButton=CE("button",{type:"button"},["Resolve"])
        stylize(resolveButton,{fontSize:"0.9em",padding:"1px 8px",cursor:"pointer"})
        resolveButton.addEventListener("click",()=>{
            if(typeof this.resolveAndPropagate==="function") this.resolveAndPropagate()
            else this.resolve?.()
        })
        const emToggle=CE("input",{type:"checkbox"},[])
        emToggle.checked=!!this.funnelEm
        emToggle.title="Fit a 2D Gaussian mixture (expectation-maximization) and set apart the component nearest (0,0)"
        emToggle.addEventListener("change",()=>{
            this.funnelEm=emToggle.checked
            refresh()
        })
        const emSelect=CE("select",{},[])
        for(const value of ["auto","2","3","4","5","6"]){
            emSelect.appendChild(CE("option",{value},[
                value==="auto"?"k auto":`k=${value}`
            ]))
        }
        emSelect.value=String(this.funnelEmK)
        emSelect.title="Number of Gaussian components: auto (BIC) or fixed"
        stylize(emSelect,{fontSize:"0.92em",padding:"0 2px"})
        emSelect.addEventListener("change",()=>{
            this.funnelEmK=emSelect.value
            this.funnelEm=true
            emToggle.checked=true
            refresh()
        })
        const focusButton=CE("button",{type:"button",title:"Zoom on the EM component nearest (0,0)"},["Focus (0,0)"])
        stylize(focusButton,{fontSize:"0.9em",padding:"1px 8px",cursor:"pointer"})
        focusButton.addEventListener("click",()=>{
            for(const action of this.funnelFocusActions??[]) action?.()
        })
        const note=CE("span",{},["δ = measured/natural − 1 · ratio = (I(M+1)/I(M))/N · I ratio = I(M+1)/I(M) · |Δ ppm| = |ppm light| + |ppm heavy| · Δppm = err(M+1) − err(M)"])
        stylize(note,{opacity:"0.55",fontSize:"0.92em"})
        const group=(...children)=>{
            const row=CE("div",{},[])
            stylize(row,{display:"flex",gap:"4px",alignItems:"center",flexWrap:"wrap"})
            row.append(...children)
            return row
        }
        host.append(
            group(label("element"),elementSelect,label("pair"),lightSelect,arrow,heavySelect),
            group(label("x-axis"),axisToggle),
            group(label("y-axis"),yAxisToggle),
            group(label("ppm"),ppmInput,resolveButton),
            group(emToggle,label("EM healthy cloud"),label("k"),emSelect,focusButton),
            note
        )
        return host
    }

    /* LA SECTION FUNNEL, SÉPARÉE DE L'HISTOGRAMME.

       L'histogramme ci-dessus ne parle que du mariage ACTUEL, jugé sur l'écart
       en masse. Le funnel pose l'autre question: ce mariage est-il cohérent
       avec le rapport isotopique qu'il implique, et existe-t-il une autre
       formule proposée pour le même pic qui le serait davantage? D'où sa
       propre section, son propre sélecteur et sa propre légende. */
    /* PUBLIER LE HOVER DU FUNNEL, comme le graphe de forêt le fait déjà.

       Un marqueur du funnel est attaché à un pic (`point`) du spectre source.
       On publie donc l'identité que les autres lecteurs savent résoudre —
       `sourceWaveId` + `sourcePointIndex` — et pas un `tracePoint` de trace GL,
       qui n'a de sens que dans les buffers de CE plot. Le pic survolé est
       l'ancre du delta: c'est lui que le spectre doit éclairer, que le delta
       l'ait été noté côté base ou côté satellite. */
    publishFunnelHover(marker,wave){
        if(!marker){
            dispatchEvent(this.events.broadcast.hoverSync(null))
            return
        }
        const metadata=wave?.metadata??{}
        const syncInfo={
            traceId:"funnel",
            x:Number.isFinite(marker.lightMz)?marker.lightMz:marker.x,
            y:Number.isFinite(marker.delta)?marker.delta:marker.y
        }
        if(typeof metadata.sourceWaveId==="string")
            syncInfo.sourceWaveId=metadata.sourceWaveId
        const title=metadata.sourceName??metadata.sourceWave??metadata.title
        if(typeof title==="string") syncInfo.sourceWaveTitle=title
        if(Number.isInteger(marker.point)){
            syncInfo.sourcePointIndex=marker.point
            syncInfo.tracePoint=marker.point
        }
        /* La clé de formule permet aux lecteurs qui tracent `formulaKeys`
           (Van Krevelen, collections) de viser la bonne lecture, et pas
           seulement le bon pic. */
        const formulaKey=typeof marker.key==="string"
            ?marker.key
            :(typeof marker.lightKey==="string"?marker.lightKey:null)
        if(formulaKey) syncInfo.formulaKey=formulaKey
        dispatchEvent(this.events.broadcast.hoverSync(syncInfo))
    }

    /* L'EM TOURNE DANS LE WORKER. Le résultat arrive après le rendu qui l'a
       demandé ; on reconstruit une seule fois par frame, même si plusieurs
       cartes répondent, pour ne pas repeindre le panneau N fois. */
    scheduleFunnelEmRefresh(){
        if(this._funnelEmRefreshPending) return
        this._funnelEmRefreshPending=true
        const run=()=>{
            this._funnelEmRefreshPending=false
            this.renderInspection?.()
            this.renderForestRecap?.()
        }
        if(typeof requestAnimationFrame==="function") requestAnimationFrame(run)
        else run()
    }

    renderFunnelSection(rows){
        const host=CE("section",{className:"an-funnel-section"},[])
        stylize(host,{
            display:"flex",flexDirection:"column",gap:"6px",
            minWidth:"0",flex:"0 0 auto"
        })
        for(const row of rows){
            const card=CE("div",{},[])
            stylize(card,{display:"flex",flexDirection:"column",gap:"4px",minWidth:"0"})
            const title=CE("div",{},[row.title])
            stylize(title,{fontSize:"0.72em",opacity:"0.65"})
            const mask=this.funnelMaskFor(row.inputIndex)
            const result=(this.attributions??[])[row.inputIndex]??null
            /* LA VAGUE SOURCE, pour que le hover publié porte son identité.
               Sans elle, les autres nœuds ne pourraient pas rattacher le point
               à un spectre précis. */
            const wave=(()=>{
                try{ return this.collectInputWaves?.().waves?.[row.inputIndex]??null }
                catch{ return null }
            })()
            const plotRow=CE("div",{className:"an-funnel-plotrow"},[])
            stylize(plotRow,{
                /* LES DEUX BLOCS PARTAGENT LA MÊME HAUTEUR. En `flex-start`, le
                   plus haut des deux laissait l'autre s'arrêter avant, et les
                   deux graphes ne se lisaient plus côte à côte. En `stretch`,
                   les cartes prennent la hauteur de la plus grande; les deux
                   tracés gardent leur hauteur fixe et un ressort absorbe le
                   reste, donc les deux zones de graphe sont identiques. */
                display:"flex",gap:"8px",alignItems:"stretch",
                flexWrap:"wrap",minWidth:"0"
            })
            const cluster=this.drawIsotopeCluster(row.inputIndex,mask,result)
            stylize(cluster.host,{flex:"1 1 320px",minWidth:"0",
                display:"flex",flexDirection:"column"})
            const funnelCard=this.drawForestFunnelChart(mask,{
                onFocus:marker=>{
                    cluster.focus?.(marker)
                    this.publishFunnelHover?.(marker,wave)
                },
                xAxis:this.funnelXAxis??"intensity",
                yAxis:this.funnelYAxis??"delta"
            })
            stylize(funnelCard,{flex:"1 1 320px",minWidth:"0",width:"auto",
                maxWidth:"100%",display:"flex",flexDirection:"column"})
            /* UN RESSORT EN BAS DE CHAQUE CARTE: il ne pousse rien, il absorbe
               la différence de hauteur entre les deux colonnes. Sans lui, la
               carte la plus courte s'étirerait mais laisserait un vide avant
               sa bordure. */
            const funnelSpring=CE("div",{},[])
            stylize(funnelSpring,{flex:"1 1 auto",minHeight:"0"})
            funnelCard.appendChild(funnelSpring)
            const clusterSpring=CE("div",{},[])
            stylize(clusterSpring,{flex:"1 1 auto",minHeight:"0"})
            cluster.host.appendChild(clusterSpring)
            plotRow.append(funnelCard,cluster.host)
            card.append(title,plotRow)
            /* LA LISTE DES SWAPS VIT DANS LE PANNEAU DROIT DU NŒUD ISOTOPIC
               MASK, pas sous le graphe: le centre montre la mesure (graphe +
               spectres), la droite porte les gestes. `renderFunnelControlsPanel`
               appelle `renderFunnelEmSwaps` quand la carte a été dessinée, donc
               les clés EM sont déjà posées ici. */
            host.appendChild(card)
        }
        return host
    }

    /* LA LISTE DES SWAPS — et elle n'existe que par l'EM.

       Le graphe a déjà ajusté le mélange dans le plan affiché et retenu la
       composante la plus proche de l'origine: c'est le seul filtre qui dise
       « ce marqueur est sain ». On ne propose donc plus de swaps hors de cette
       composante, et on ne les applique plus dos à dos: trois familles, une
       même porte.

         - new satellite        : le satellite n'est proposé par aucune formule;
         - existing isotopologue: deux formules déjà proposées se disputent le pic;
         - mass challenger      : le mariage courant gagne en masse mais ne lit
                                  aucun rapport isotopique, le challenger le lit.

       Les entrées se groupent par permutation (`C12:-1,C13:+1`): le même échange
       d'atome explique souvent plusieurs pics, et c'est cette lecture-là qu'on
       veut valider d'un geste. */
    funnelFormatPermutation(text){
        if(typeof text!=="string"||!text.trim()) return "no common permutation"
        const superscript={"0":"⁰","1":"¹","2":"²","3":"³","4":"⁴",
            "5":"⁵","6":"⁶","7":"⁷","8":"⁸","9":"⁹"}
        return text.split(",").map(term=>{
            const match=/^([A-Z][a-z]?)(\d*):([+-]?\d+)$/.exec(term.trim())
            if(!match) return term.trim()
            const [,symbol,label,delta]=match
            const mass=(label||"").split("")
                .map(digit=>superscript[digit]??digit).join("")
            const value=Number(delta)
            return `${symbol}${mass} ${value>0?"+":""}${value}`
        }).join(" · ")
    }

    funnelSwapCategoryLabel(category){
        if(category==="new-satellite") return "new satellite"
        if(category==="existing-isotopologue") return "existing isotopologue"
        return "mass challenger"
    }

    /* LE CODE COULEUR DE LA LISTE: un rond vert dit « le rapport est lu »; son
       cerne bleu dit d'où vient la lecture — plein pour un isotopologue déjà
       proposé, pointillé pour un satellite créé. Le diamant orange reprend la
       forme des challengers du graphe: le meilleur delta, mais aucun rapport. */
    funnelSwapCategoryBadge(category){
        const box=CE("span",{},[])
        stylize(box,{display:"inline-flex",alignItems:"center",
            justifyContent:"center",width:"14px",height:"14px",
            flex:"0 0 auto"})
        box.title=this.funnelSwapCategoryLabel(category)
        if(category==="mass-challenger"){
            const diamond=CE("span",{},[])
            stylize(diamond,{width:"8px",height:"8px",
                background:"rgba(255,179,71,0.95)",
                transform:"rotate(45deg)",borderRadius:"1px"})
            box.appendChild(diamond)
        }else{
            const dot=CE("span",{},[])
            stylize(dot,{
                width:"9px",height:"9px",borderRadius:"50%",
                background:"rgba(143,227,106,0.95)",boxSizing:"border-box",
                border:category==="new-satellite"
                    ?"1.5px dashed rgba(120,200,255,0.95)"
                    :"1.5px solid rgba(120,200,255,0.95)"
            })
            box.appendChild(dot)
        }
        return box
    }

    /* TOUT CE QUE L'EM AUTORISE, SANS DOUBLON.

       On lit les trois familles et on ne garde que les marqueurs de la
       composante d'origine (`mask.__emOriginKeys`, posée par le graphe). La clé
       d'un satellite est sa paire simulée (`lightPoint\u0000lightKey`); celle
       d'un swap est le pic et la formule visée (`point\u0000toKey`). */
    funnelEmSwapItems(mask){
        const origin=mask?.__emOriginKeys
        if(!origin||typeof origin.has!=="function"||!origin.size) return []
        const items=[]
        const seen=new Set()
        const push=item=>{
            if(seen.has(item.id)) return
            seen.add(item.id)
            items.push(item)
        }
        for(const creation of mask.simulatedCreations??[]){
            if(!creation.create) continue
            const pairKey=`${creation.lightPoint}\u0000${creation.lightKey}`
            if(!origin.has(pairKey)) continue
            push({
                id:`satellite|${creation.index}|${creation.satelliteSignature}`
                    +`|${creation.lightPoint}|${creation.lightKey}`,
                category:"new-satellite",
                point:creation.index,
                fromKey:creation.challengerKey??null,
                toKey:creation.satelliteFormula?.key??null,
                formula:creation.satelliteFormula??null,
                signature:creation.signature,
                groupKey:creation.groupKey,
                delta:creation.delta,
                mz:creation.heavyMz,
                intensity:creation.heavyIntensity,
                errorPpm:creation.heavySignedPpm
            })
        }
        const pushSwap=(swap,category)=>{
            if(typeof swap.toKey!=="string") return
            if(!origin.has(`${swap.index}\u0000${swap.toKey}`)) return
            push({
                id:`${category}|${swap.index}|${swap.toKey}`
                    +`|${swap.fromKey??""}`,
                category,
                point:swap.index,
                fromKey:swap.fromKey??null,
                toKey:swap.toKey,
                formula:null,
                signature:swap.signature,
                groupKey:swap.groupKey,
                delta:swap.toDelta,
                fromDelta:swap.fromDelta,
                gain:swap.gain
            })
        }
        for(const swap of mask.swaps??[]) pushSwap(swap,"existing-isotopologue")
        for(const swap of mask.simulatedReplacements??[])
            pushSwap(swap,"mass-challenger")
        return items
    }

    /* LE GROUPE EST LA PERMUTATION, pas la famille: un même échange d'atome
       peut à la fois créer un satellite et déplacer un mariage existant. */
    funnelEmSwapGroups(items){
        const map=new Map()
        for(const item of items){
            const key=item.groupKey||""
            let group=map.get(key)
            if(!group){
                group={key:key||null,signature:null,items:[]}
                map.set(key,group)
            }
            if(group.signature==null&&item.signature!=null)
                group.signature=item.signature
            group.items.push(item)
        }
        return [...map.values()].sort((a,b)=>
            b.items.length-a.items.length
            ||String(a.key??"").localeCompare(String(b.key??"")))
    }

    /* LA LISTE EST CELLE DES PERMUTATIONS, pas des pics: un groupe porte son
       en-tête (signature, catégories, compteur) et ses entrées défilent dans
       une fenêtre à hauteur bornée. On garde ainsi la lecture par permutation
       même quand le spectre porte des centaines de pics, sans peindre une
       ligne par pic. */
    renderFunnelEmSwaps(row,mask){
        const host=CE("div",{className:"an-funnel-em-swaps"},[])
        stylize(host,{display:"flex",flexDirection:"column",gap:"5px",
            minWidth:"0",marginTop:"2px"})
        if(!mask||mask.available===false) return host
        const items=this.funnelEmSwapItems(mask)
        if(!this.funnelEm){
            const note=CE("div",{},[
                "Swaps are validated by the EM cluster only — turn EM on to "
                +"review them."
            ])
            stylize(note,{fontSize:"0.78em",opacity:"0.6",lineHeight:"1.4"})
            host.appendChild(note)
            return host
        }
        const wave=(()=>{
            try{ return this.collectInputWaves?.().waves?.[row.inputIndex]??null }
            catch{ return null }
        })()
        const waveKey=typeof this.inspectionWaveKey==="function"
            ?this.inspectionWaveKey(wave,row.inputIndex)
            :`index:${row.inputIndex}`
        const hasUndo=typeof this.hasEmClusterUndo==="function"
            ?this.hasEmClusterUndo(waveKey)
            :!!this.emClusterUndo?.has?.(waveKey)
        const applicable=item=>item.category!=="new-satellite"||!!item.formula

        if(!items.length){
            const note=CE("div",{},[
                mask?.__emOriginKeys?.size
                    ?"No swap inside the EM component nearest the origin."
                    :"EM: waiting for the fit, or no healthy cluster to read."
            ])
            stylize(note,{fontSize:"0.78em",opacity:"0.6",lineHeight:"1.4"})
            host.appendChild(note)
            if(hasUndo){
                const revert=CE("button",{type:"button"},["revert EM marriages"])
                stylize(revert,{fontSize:"0.84em",padding:"1px 6px",
                    cursor:"pointer",alignSelf:"flex-start"})
                revert.addEventListener("click",()=>
                    this.revertEmClusterMarriages?.(waveKey))
                host.appendChild(revert)
            }
            return host
        }

        const applyItems=list=>{
            const additions=[]
            const marriages=[]
            for(const item of list){
                if(!applicable(item)) continue
                if(item.category==="new-satellite"){
                    additions.push({
                        point:item.point,formula:item.formula,
                        mz:item.mz,intensity:item.intensity,
                        errorPpm:item.errorPpm
                    })
                }else if(typeof item.toKey==="string"){
                    marriages.push({point:item.point,key:item.toKey})
                }
            }
            if(!additions.length&&!marriages.length) return
            this.applyEmClusterMarriages?.({
                waveIndex:row.inputIndex,waveKey,additions,marriages
            })
        }

        const groups=this.funnelEmSwapGroups(items)
        const selected=new Set()
        const selectable=items.filter(applicable)

        const header=CE("div",{},[])
        stylize(header,{display:"flex",gap:"8px",alignItems:"center",
            flexWrap:"wrap",fontSize:"0.9em"})
        const heading=CE("span",{},[
            `EM-validated swaps — ${items.length} in `
            +`${groups.length} permutation(s)`
        ])
        stylize(heading,{fontWeight:"bold",opacity:"0.92"})
        header.appendChild(heading)

        const selectAll=CE("input",{type:"checkbox"},[])
        selectAll.title="Select every applicable swap in the EM component"
        const selectAllLabel=CE("label",{},[])
        stylize(selectAllLabel,{display:"inline-flex",alignItems:"center",
            gap:"4px",cursor:"pointer",opacity:"0.85"})
        selectAllLabel.append(selectAll,CE("span",{},["select all"]))
        header.appendChild(selectAllLabel)

        const applySelected=CE("button",{type:"button"},["swap selected (0)"])
        stylize(applySelected,{fontSize:"0.86em",padding:"1px 6px",
            cursor:"pointer"})
        applySelected.disabled=true
        header.appendChild(applySelected)

        if(hasUndo){
            const revert=CE("button",{type:"button"},["revert"])
            revert.title="Undo the EM marriage validation for this spectrum"
            stylize(revert,{fontSize:"0.86em",padding:"1px 6px",
                cursor:"pointer"})
            revert.addEventListener("click",()=>
                this.revertEmClusterMarriages?.(waveKey))
            header.appendChild(revert)
        }
        host.appendChild(header)

        const groupHooks=[]
        const sync=()=>{
            applySelected.textContent=`swap selected (${selected.size})`
            applySelected.disabled=!selected.size
            const total=selectable.length
            selectAll.checked=total>0&&selected.size===total
            selectAll.indeterminate=selected.size>0&&selected.size<total
            for(const {check,list:groupList} of groupHooks){
                const picked=groupList.filter(item=>
                    selected.has(item.id)).length
                check.checked=picked>0&&picked===groupList.length
                check.indeterminate=picked>0&&picked<groupList.length
            }
        }
        selectAll.addEventListener("change",()=>{
            selected.clear()
            if(selectAll.checked)
                for(const item of selectable) selected.add(item.id)
            sync()
            for(const box of host.querySelectorAll?.("input[data-swap-id]")??[]){
                box.checked=selected.has(box.dataset.swapId)
            }
        })
        applySelected.addEventListener("click",()=>
            applyItems(items.filter(item=>selected.has(item.id))))

        const list=CE("div",{className:"an-funnel-em-swap-list"},[])
        stylize(list,{display:"flex",flexDirection:"column",gap:"4px",
            maxHeight:"32vh",overflowY:"auto",paddingRight:"2px"})
        host.appendChild(list)

        const categoryRank={"new-satellite":0,"existing-isotopologue":1,
            "mass-challenger":2}
        for(const group of groups){
            const groupItems=group.items
            const groupSelectable=groupItems.filter(applicable)
            const groupBox=CE("div",{className:"an-funnel-swap-group"},[])
            stylize(groupBox,{display:"flex",flexDirection:"column",gap:"2px",
                border:"1px solid rgba(255,255,255,0.10)",borderRadius:"4px",
                padding:"3px 5px",background:"rgba(255,255,255,0.02)"})

            const head=CE("div",{},[])
            stylize(head,{display:"flex",gap:"6px",alignItems:"center",
                flexWrap:"wrap",fontSize:"0.86em"})
            const groupCheck=CE("input",{type:"checkbox"},[])
            groupCheck.title="Select this whole permutation"
            if(!groupSelectable.length) groupCheck.disabled=true
            const signature=CE("span",{},[
                this.funnelFormatPermutation(group.signature??group.key)
            ])
            stylize(signature,{fontWeight:"bold",opacity:"0.9"})
            const counts=CE("span",{},[`${groupItems.length} peak(s)`])
            stylize(counts,{opacity:"0.6"})
            const badges=CE("span",{},[])
            stylize(badges,{display:"inline-flex",gap:"3px",alignItems:"center"})
            const categories=[...new Set(groupItems.map(item=>item.category))]
                .sort((a,b)=>categoryRank[a]-categoryRank[b])
            for(const category of categories) badges.appendChild(
                this.funnelSwapCategoryBadge(category))
            const swapGroup=CE("button",{type:"button"},[
                `swap group (${groupSelectable.length})`
            ])
            stylize(swapGroup,{fontSize:"0.84em",padding:"0 5px",
                cursor:groupSelectable.length?"pointer":"default"})
            swapGroup.disabled=!groupSelectable.length
            swapGroup.addEventListener("click",()=>applyItems(groupItems))
            head.append(groupCheck,badges,signature,counts,swapGroup)
            groupBox.appendChild(head)

            groupHooks.push({check:groupCheck,list:groupSelectable})
            groupCheck.addEventListener("change",()=>{
                for(const item of groupSelectable){
                    if(groupCheck.checked) selected.add(item.id)
                    else selected.delete(item.id)
                }
                sync()
                for(const box of groupBox.querySelectorAll?.(
                    "input[data-swap-id]")??[]){
                    box.checked=selected.has(box.dataset.swapId)
                }
            })

            const detail=CE("div",{},[])
            stylize(detail,{display:"flex",flexDirection:"column",gap:"1px",
                marginLeft:"18px",maxHeight:"14vh",overflowY:"auto"})
            for(const item of groupItems){
                const rowBox=CE("label",{},[])
                stylize(rowBox,{display:"flex",gap:"5px",alignItems:"center",
                    fontSize:"0.82em",opacity:applicable(item)?0.88:0.5,
                    cursor:applicable(item)?"pointer":"default"})
                const box=CE("input",{type:"checkbox"},[])
                box.dataset.swapId=item.id
                if(!applicable(item)) box.disabled=true
                box.addEventListener("change",()=>{
                    if(box.checked) selected.add(item.id)
                    else selected.delete(item.id)
                    sync()
                })
                rowBox.appendChild(box)
                rowBox.appendChild(this.funnelSwapCategoryBadge(item.category))
                const where=CE("span",{},[`peak ${item.point} · `])
                stylize(where,{opacity:"0.65"})
                rowBox.appendChild(where)
                const move=CE("span",{},[
                    `${item.fromKey??"—"} → ${item.toKey??"(new satellite)"}`
                ])
                stylize(move,{fontFamily:"monospace"})
                rowBox.appendChild(move)
                if(Number.isFinite(item.delta)){
                    const delta=CE("span",{},[
                        ` δ ${(item.delta*100).toFixed(2)} %`
                    ])
                    stylize(delta,{opacity:"0.6"})
                    rowBox.appendChild(delta)
                }
                detail.appendChild(rowBox)
            }
            groupBox.appendChild(detail)
            list.appendChild(groupBox)
        }
        sync()
        return host
    }

    isotopeClusterEnvelope(formula,ppm){
        if(!formula||typeof formula.isotopologues!=="function") return []
        const cache=this.clusterEnvelopeCache??(this.clusterEnvelopeCache=new Map())
        const key=`${formula.key??""}|${ppm}`
        const cached=cache.get(key)
        if(cached) return cached
        let peaks=[]
        try{
            const envelope=isotopologueEnvelope(formula,{
                mz:Number(formula.mz),spanDa:3.5,marginDa:0.6,
                ratio:1e-6,limit:500,mergePpm:ppm
            })
            peaks=envelope.peaks??[]
        }catch{
            peaks=[]
        }
        cache.set(key,peaks)
        return peaks
    }

    isotopeClusterGroupDescriptor(mask,result,swaps){
        const entries=result?.entries??[]
        const peakList=result?.peakList
        if(!entries.length||!peakList||!swaps?.length) return null
        const entryByPointKey=new Map()
        for(const entry of entries){
            const index=entry.target?.index
            if(index!==undefined&&index!==null)
                entryByPointKey.set(`${index}\u0000${entry.key}`,entry)
        }
        const first=swaps[0]
        const focalMz=peakList.x?.[first.index]
        if(!Number.isFinite(focalMz)) return null
        const ppm=Number(mask?.ppm)>0?Number(mask.ppm):10
        const series={married:[],challenger:[]}
        let maxOffset=0
        for(const swap of swaps){
            const measuredMz=peakList.x?.[swap.index]
            if(!Number.isFinite(measuredMz)) continue
            for(const [role,key] of [
                ["married",swap.fromKey],
                ["challenger",swap.toKey]
            ]){
                const entry=entryByPointKey.get(`${swap.index}\u0000${key}`)
                if(!entry?.formula) continue
                const envelope=this.isotopeClusterEnvelope(entry.formula,ppm)
                if(!envelope.length) continue
                const root=envelope.reduce((best,peak)=>
                    Math.abs(peak.mz-entry.formula.mz)
                        <Math.abs(best.mz-entry.formula.mz)?peak:best,envelope[0])
                if(!(root.probability>0)) continue
                const peaks=envelope.filter(peak=>peak.probability>0).map(peak=>({
                    mz:focalMz+(peak.mz-root.mz),
                    intensity:peak.probability/root.probability
                }))
                for(const peak of peaks)
                    maxOffset=Math.max(maxOffset,peak.mz-focalMz)
                series[role].push({swap,entry,key,peaks})
            }
        }
        if(!series.married.length&&!series.challenger.length) return null

        const firstFormula=series.married[0]?.entry?.formula
            ??series.challenger[0]?.entry?.formula
        const charge=Math.max(1,Math.abs(firstFormula?.charge??1))
        const step=Math.max(0.01,(mask?.adjacentMass??1)/charge)
        maxOffset=Math.max(maxOffset,step)
        const high=focalMz+maxOffset+step*0.6
        const low=focalMz-step*0.4
        const ticks=new Map([[focalMz,"focal peak = 1"]])
        for(let k=1;focalMz+k*step<high;k++)
            ticks.set(focalMz+k*step,`${k}× ${mask?.heavyA??""}${mask?.element??""}`)

        const specs=[]
        const addEnvelope=(role,color,title)=>{
            const peaks=series[role].flatMap(item=>item.peaks)
                .filter(peak=>peak.mz>=low&&peak.mz<=high)
            if(!peaks.length) return
            specs.push({id:`cluster:group:${role}:envelope`,title,options:{
                mode:"sticks-to-zero",layer:"gl",color,opacity:0.62,
                line:{size:1.5},marker:{size:0}
            },xs:peaks.map(peak=>peak.mz),ys:peaks.map(peak=>peak.intensity)})
        }
        addEnvelope("married","#4cc9f0","married formula simulations (focal = 1)")
        addEnvelope("challenger","#ffd166","challenger simulations (focal = 1)")
        specs.push({id:"cluster:group:targets",title:"normalized focal targets",options:{
            mode:"sticks-to-zero",layer:"gl",color:"rgba(235,240,245,0.35)",
            opacity:0.65,line:{size:1},marker:{size:0}
        },xs:[focalMz],ys:[1]})
        specs.push({id:"cluster:group:challenger-marks",title:"challenger focal points",options:{
            mode:"points",layer:"gl",color:"#ffd166",opacity:1,
            marker:{shape:"square",size:9},line:{size:1}
        },xs:[focalMz],ys:[1]})
        specs.push({id:"cluster:group:married-marks",title:"married focal points",options:{
            mode:"points",layer:"gl",color:"#4cc9f0",opacity:1,
            marker:{shape:"circle",size:7},line:{size:1}
        },xs:[focalMz],ys:[1]})
        const traces=specs.map(spec=>new XYTrace({
            id:spec.id,title:spec.title,options:spec.options,
            wave:Wave.fromCoordinates(
                Float64Array.from(spec.xs),Float64Array.from(spec.ys),
                {},["m/z","relative intensity"])
        }))
        let yMax=1
        for(const sample of [...series.married,...series.challenger])
            for(const peak of sample.peaks) yMax=Math.max(yMax,peak.intensity)
        return {
            ticks,
            build:()=>({
                traces,marriedLabels:[],challengerLabels:[],
                legend:[
                    {color:"#4cc9f0",label:`married spectra (${series.married.length})`,shape:"stick"},
                    {color:"#ffd166",label:`challenger spectra (${series.challenger.length})`,shape:"stick"},
                    {color:"#4cc9f0",label:"married focal peaks · all = 1",shape:"circle"},
                    {color:"#ffd166",label:"challenger focal peaks · all = 1",shape:"square"}
                ],
                details:`${swaps.length} swap(s) · ${series.married.length} married and `
                    +`${series.challenger.length} challenger envelopes, each normalized at its focal peak to 1.`,
                domain:[low,high],yDomain:[0,yMax*1.12]
            })
        }
    }

     /* LE CLUSTER ISOTOPIQUE DU PIC SÉLECTIONNÉ.

         À droite du funnel, la paire vue comme le spectromètre la voit : les pics
         MESURÉS de la fenêtre, les pics CIBLES de la paire (triangles blancs), la
         proposition qui porte le mariage actuel sur ces cibles (bleu) et les
         challengers de ces mêmes cibles (ambre). Les ratios théoriques viendront
         se superposer ici une fois leur calcul branché. */
    isotopeClusterDescriptor(mask,result,pointIndex){
        const entries=result?.entries??[]
        if(!entries.length) return null
        const entryByPointKey=new Map()
        const entryByKey=new Map()
        for(const entry of entries){
            const index=entry.target?.index
            if(index!==undefined&&index!==null)
                entryByPointKey.set(`${index}\u0000${entry.key}`,entry)
            if(!entryByKey.has(entry.key)) entryByKey.set(entry.key,entry)
        }
        const points=mask?.points??[]
        let point=pointIndex!==null&&pointIndex!==undefined
            ?points.find(item=>item.index===pointIndex)??null
            :null
        if(!point) point=points.find(item=>item.mismatch)??points[0]??null
        const focusIndex=point?point.index:null
        const actualKey=focusIndex!==null
            ?(mask?.marriageByPoint?.get?.(focusIndex)??point?.married??null)
            :null
        const challengerKey=point?.bestKey??null
        const deltaForKey=key=>{
            const hit=(point?.deltas??[]).find(item=>item.key===key)
            return hit?hit.delta:null
        }
        const ratioFor=key=>{
            if(focusIndex===null||typeof key!=="string") return null
            let best=null
            for(const ratio of mask?.ratios??[]){
                const light=ratio.lightPoint===focusIndex&&ratio.lightKey===key
                const heavy=ratio.heavyPoint===focusIndex&&ratio.heavyKey===key
                if(!light&&!heavy) continue
                if(!best||Math.abs(ratio.delta)<Math.abs(best.delta)) best=ratio
            }
            return best
        }
        const actualRatio=ratioFor(actualKey)
        const challengerRatio=ratioFor(challengerKey)
        const anchor=actualRatio??challengerRatio
        const peakX=Number.isFinite(result?.peakList?.x?.[focusIndex])
            ?result.peakList.x[focusIndex]:null
        const baseMz=anchor?.lightMz??peakX??null
        if(!(baseMz>0)) return null

        const dm=Number.isFinite(mask?.adjacentMass)&&mask.adjacentMass>0
            ?mask.adjacentMass
            :Math.max(1,(anchor?.heavyMz??baseMz+1)-baseMz)
        const charge=Math.max(1,Math.abs(anchor?.charge??1))
        const step=dm/charge
        const symbol=mask?.element??""
        const lightA=mask?.lightA??""
        const heavyA=mask?.heavyA??""
        let maxOffset=0
        const noteOffset=mz=>{
            if(Number.isFinite(mz)) maxOffset=Math.max(maxOffset,(mz-baseMz)/step)
        }
        for(const ratio of [actualRatio,challengerRatio]){
            if(!ratio) continue
            noteOffset(ratio.lightMz)
            noteOffset(ratio.heavyMz)
        }
        if(Number.isFinite(peakX)) noteOffset(peakX)
        const spanSteps=Math.max(1,Math.min(4,Math.round(maxOffset)))
        const low=baseMz-step*0.4
        const high=baseMz+step*(spanSteps+0.6)
        const ticks=new Map()
        for(let k=0;k<=spanSteps;k++){
            ticks.set(baseMz+k*step,k===0?`all ${lightA}${symbol}`:`${k}× ${heavyA}${symbol}`)
        }

        const xs=result?.peakList?.x??[]
        const ys=result?.peakList?.y??[]
        const measured=[]
        let windowMax=0

        const ppm=Number(mask?.ppm)>0?Number(mask.ppm):10
        const actualEntry=entryByPointKey.get(`${focusIndex}\u0000${actualKey}`)
            ??entryByKey.get(actualKey)??null
        const actualEnvelope=actualEntry?.formula
            ?this.isotopeClusterEnvelope(actualEntry.formula,ppm)
            :[]
        const challengerEntry=challengerKey!==actualKey
            ?entryByPointKey.get(`${focusIndex}\u0000${challengerKey}`)
                ??entryByKey.get(challengerKey)??null
            :null
        const challengerEnvelope=challengerEntry?.formula
            ?this.isotopeClusterEnvelope(challengerEntry.formula,ppm)
            :[]

        const actualDelta=actualRatio?.delta??deltaForKey(actualKey)
        const challengerDelta=challengerRatio?.delta??deltaForKey(challengerKey)

        const pointByIndex=new Map((mask?.points??[]).map(item=>[item.index,item]))
        const targetPoints=[]
        const addTarget=value=>{
            if(Number.isInteger(value)&&!targetPoints.includes(value)) targetPoints.push(value)
        }
        if(actualRatio){
            addTarget(actualRatio.lightPoint)
            addTarget(actualRatio.heavyPoint)
        }else if(challengerRatio){
            addTarget(challengerRatio.lightPoint)
            addTarget(challengerRatio.heavyPoint)
        }else if(focusIndex!==null){
            addTarget(focusIndex)
        }

        const targetMarks=[]
        const marriedMarks=[]
        const challengerMarks=[]
        const targetIntensities=[]
        for(const index of targetPoints){
            const mz=Number.isFinite(xs[index])?xs[index]:null
            const intensity=Number.isFinite(ys[index])?ys[index]:null
            if(mz===null||intensity===null) continue
            targetMarks.push({mz,intensity})
            if(intensity>0){
                measured.push({mz,intensity})
                if(intensity>windowMax) windowMax=intensity
            }
            if(intensity>0) targetIntensities.push(intensity)
            const info=pointByIndex.get(index)
            const marriedKey=(mask?.marriageByPoint?.get?.(index))??info?.married??null
            if(typeof marriedKey==="string"){
                const marriedEntry=entryByPointKey.get(`${index}\u0000${marriedKey}`)
                    ??entryByKey.get(marriedKey)??null
                marriedMarks.push({
                    index,key:marriedKey,mz,intensity,
                    notation:prettyNotation(marriedEntry?.notation
                        ??marriedEntry?.formula??marriedKey)
                })
            }
            const challengers=(info?.deltas??[]).filter(item=>item.key!==marriedKey)
            challengers.forEach((item,position)=>{
                const spread=challengers.length>1
                    ?(position-(challengers.length-1)/2)/(challengers.length-1)
                    :0
                challengerMarks.push({
                    index,key:item.key,
                    mz:mz+spread*step*0.18,intensity
                })
            })
        }
        if(!(windowMax>0)) windowMax=1
        const referenceFor=entry=>Number.isFinite(entry?.target?.intensity)
            &&entry.target.intensity>0
            ?entry.target.intensity
            :(Number.isFinite(ys[focusIndex])&&ys[focusIndex]>0
                ?ys[focusIndex]:windowMax)
        const actualReference=referenceFor(actualEntry)
        const challengerReference=referenceFor(challengerEntry)
        const targetMax=targetIntensities.length
            ?Math.max(...targetIntensities)
            :windowMax
        const yTop=Math.max(targetMax,Number.MIN_VALUE)*1.15
        const positive=targetIntensities.filter(value=>value>0)

        const build=logY=>{
            const yDomain=logY
                ?[Math.max(1e-9,(positive.length?Math.min(...positive):yTop/100)/1.5),yTop]
                :[0,yTop]
            const span=logY?Math.log(yDomain[1]/yDomain[0]):yDomain[1]-yDomain[0]
            const lift=(value,fraction)=>{
                const delta=fraction*span
                return logY
                    ?value*Math.exp(delta)
                    :Math.min(yDomain[1],value+delta)
            }
            const specs=[]
            specs.push({id:"cluster:measured",title:"measured",options:{
                mode:"sticks-to-zero",layer:"gl",color:"rgba(190,200,215,0.5)",
                opacity:0.8,line:{size:1},marker:{size:0}
            },xs:measured.map(item=>item.mz),ys:measured.map(item=>item.intensity)})
            const envelopePeaks=actualEnvelope.filter(peak=>
                peak.mz>=low&&peak.mz<=high&&peak.probability>0)
            if(envelopePeaks.length){
                specs.push({id:"cluster:actual-envelope",title:"actual theoretical envelope",options:{
                    mode:"sticks-to-zero",layer:"gl",color:"#4cc9f0",opacity:0.9,
                    line:{size:1.6},marker:{size:0}
                },xs:envelopePeaks.map(peak=>peak.mz),
                    ys:envelopePeaks.map(peak=>peak.probability*actualReference)})
            }
            const challengerEnvelopePeaks=challengerEnvelope.filter(peak=>
                peak.mz>=low&&peak.mz<=high&&peak.probability>0)
            if(challengerEnvelopePeaks.length){
                specs.push({id:"cluster:challenger-envelope",
                    title:"best challenger theoretical envelope",options:{
                        mode:"sticks-to-zero",layer:"gl",color:"#ffd166",opacity:0.9,
                        line:{size:1.6},marker:{size:0}
                    },xs:challengerEnvelopePeaks.map(peak=>peak.mz),
                    ys:challengerEnvelopePeaks.map(peak=>
                        peak.probability*challengerReference)})
            }
            if(challengerMarks.length){
                specs.push({id:"cluster:challengers",title:"challengers",options:{
                    mode:"points",layer:"gl",color:"#ffd166",opacity:0.95,
                    marker:{shape:"square",size:6},line:{size:1}
                },xs:challengerMarks.map(item=>item.mz),
                    ys:challengerMarks.map(item=>lift(item.intensity,0.02))})
            }
            if(marriedMarks.length){
                specs.push({id:"cluster:married",title:"current marriage",options:{
                    mode:"points",layer:"gl",color:"#4cc9f0",opacity:1,
                    marker:{shape:"circle",size:8},line:{size:1}
                },xs:marriedMarks.map(item=>item.mz),
                    ys:marriedMarks.map(item=>lift(item.intensity,0.05))})
            }
            if(targetMarks.length){
                specs.push({id:"cluster:target-mark",title:"target marker",options:{
                    mode:"points",layer:"gl",color:"#ffffff",opacity:0.95,
                    marker:{shape:"triangle-down",size:10},line:{size:1}
                },xs:targetMarks.map(item=>item.mz),
                    ys:targetMarks.map(item=>lift(item.intensity,0.09))})
            }
            const traces=specs.map(spec=>new XYTrace({
                id:spec.id,title:spec.title,options:spec.options,
                wave:Wave.fromCoordinates(
                    Float64Array.from(spec.xs),Float64Array.from(spec.ys),
                    {},["m/z","intensity"])
            }))
            const marriedLabels=marriedMarks.map(mark=>({
                id:`${mark.index}:${mark.key}`,
                mz:mark.mz,
                intensity:lift(mark.intensity,0.05),
                notation:mark.notation,color:"#4cc9f0"
            }))
            const challengerLabels=challengerMarks.map(mark=>{
                    const entry=entryByPointKey.get(`${mark.index}\u0000${mark.key}`)
                        ??entryByKey.get(mark.key)??null
                    return {
                        id:`challenger:${mark.index}:${mark.key}`,
                        mz:mark.mz,
                        intensity:lift(mark.intensity,0.02),
                        notation:prettyNotation(entry?.notation
                            ??entry?.formula??mark.key),
                        color:"#ffd166"
                    }
                })
            const legend=[{color:"rgba(190,200,215,0.75)",label:"measured target peaks",shape:"bar"}]
            if(targetMarks.length) legend.push({color:"#ffffff",label:"target peaks of the pair",shape:"triangle"})
            if(envelopePeaks.length)
                legend.push({color:"#4cc9f0",label:"married isotope simulation",shape:"stick"})
            if(marriedMarks.length) legend.push({color:"#4cc9f0",label:"current marriage proposal",shape:"circle"})
            if(challengerEnvelopePeaks.length)
                legend.push({color:"#ffd166",label:"challenger isotope simulation",shape:"stick"})
            if(challengerMarks.length) legend.push({color:"#ffd166",label:"challenger for these targets",shape:"square"})
            const fmt=value=>Number.isFinite(value)?`${(value*100).toFixed(2)} %`:"—"
            const lines=[
                `focused peak ${focusIndex??"—"} · ${measured.length} measured target peak(s)`,
                `actual ${actualKey??"(none)"} · δ ${fmt(actualDelta)}`,
                `challenger ${challengerKey??"(none)"} · δ ${fmt(challengerDelta)}`,
                `${targetMarks.length} target peak(s) · ${marriedMarks.length} marriage proposal(s) · ${challengerMarks.length} challenger(s)`
            ]
            return {
                traces,marriedLabels,challengerLabels,legend,details:lines.join("\n"),
                domain:[low,high],yDomain
            }
        }
        return {build,ticks}
    }

    clusterLegendItem(item){
        const host=CE("span",{},[])
        stylize(host,{display:"inline-flex",gap:"4px",alignItems:"center"})
        const swatch=CE("span",{},[])
        if(item.shape==="triangle"){
            stylize(swatch,{
                color:item.color,fontSize:"0.85em",lineHeight:"1",
                display:"inline-block",flex:"0 0 auto"
            })
            swatch.textContent="▾"
            const label=CE("span",{},[item.label])
            stylize(label,{opacity:"0.85"})
            host.append(swatch,label)
            return host
        }
        const shape=item.shape==="circle"
            ?{width:"10px",height:"10px",borderRadius:"50%"}
            :item.shape==="square"
                ?{width:"8px",height:"8px",borderRadius:"1px"}
                :item.shape==="stick"
                    ?{width:"3px",height:"12px",borderRadius:"1px"}
                    :item.shape==="bar"
                        ?{width:"6px",height:"12px",borderRadius:"1px"}
                        :{width:"10px",height:"10px",borderRadius:"2px"}
        stylize(swatch,{
            ...shape,background:item.color,display:"inline-block",flex:"0 0 auto"
        })
        const label=CE("span",{},[item.label])
        stylize(label,{opacity:"0.85"})
        host.append(swatch,label)
        return host
    }

    drawIsotopeCluster(inputIndex,mask,result){
        const host=CE("div",{className:"an-isotope-cluster"},[])
        stylize(host,{
            minWidth:"0",display:"flex",flexDirection:"column",gap:"4px",
            border:"1px solid rgba(255,255,255,0.12)",borderRadius:"6px",
            background:"rgba(255,255,255,0.03)",padding:"8px 8px 6px",
            boxSizing:"border-box"
        })
        const head=CE("div",{},[])
        stylize(head,{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"})
        const title=CE("div",{},["Isotopic cluster — measured vs theoretical"])
        stylize(title,{fontSize:"0.76em",fontWeight:"bold",opacity:"0.9"})
        let logY=false
        const logToggle=scaleToggle({
            get:()=>logY,
            set:value=>{
                if(value===logY) return
                logY=value
                applyLogScale()
            },
            leftLabel:"Lin",rightLabel:"Log",title:"Value axis scale"
        })
        logToggle.style.marginLeft="auto"
        head.append(title,logToggle)
        const subtitle=CE("div",{},["hover a funnel marker to focus a peak"])
        stylize(subtitle,{fontSize:"0.7em",opacity:"0.6"})
        const plotHost=CE("div",{className:"an-isotope-plot"},[])
        stylize(plotHost,{width:"100%",height:"300px",minHeight:"220px",
            minWidth:"0",flex:"0 0 auto"})
        const legend=CE("div",{},[])
        stylize(legend,{display:"flex",flexWrap:"wrap",gap:"10px",fontSize:"0.7em",opacity:"0.9"})
        const details=CE("div",{},[])
        stylize(details,{
            fontSize:"0.7em",lineHeight:"1.4",minHeight:"3.2em",
            whiteSpace:"pre-wrap",opacity:"0.85"
        })
        host.append(head,subtitle,plotHost,legend,details)

        if(!result){
            subtitle.textContent="no attribution yet"
            return {host,focus:()=>{}}
        }
        const plot=new Plot2DWebGL([],`${this.title} isotopes`,this.origin,plotHost,{})
        plot.pickEnabled=false
        this.funnelPlots=this.funnelPlots??[]
        this.funnelPlots.push(plot)
        plot.parameters.axis.bottom.autoLabel=false
        plot.parameters.axis.left.autoLabel=false
        plot.parameters.axis.bottom.label="m/z — isotopic composition"
        plot.parameters.axis.left.label="intensity"
        plot.parameters.axis.bottom.autoDomain=false
        plot.parameters.axis.left.autoDomain=true

        let formulaLabels=[]
        const drawGraph=plot.drawGraph.bind(plot)
        plot.drawGraph=()=>{
            drawGraph()
            const anchor=plot.graphSVG?.select(".anchor")
            if(!anchor) return
            const group=anchor.selectAll("g.cluster-formula-labels")
                .data([null]).join("g").attr("class","cluster-formula-labels")
            const {xScale,yScale}=plot.plotScales()
            group.selectAll("text").data(formulaLabels,label=>label.id)
                .join("text")
                .attr("x",label=>xScale(label.mz)+7)
                .attr("y",label=>yScale(label.intensity)-5)
                .attr("dominant-baseline","middle")
                .attr("fill",label=>label.color)
                .attr("font-size",12)
                .attr("font-weight",600)
                .attr("stroke","rgba(0,0,0,0.85)")
                .attr("stroke-width",2.5)
                .attr("paint-order","stroke")
                .attr("pointer-events","none")
                .text(label=>label.notation)
        }

        const tickState={ticks:new Map()}
        const baseApply=plot.applyTickReadability.bind(plot)
        plot.applyTickReadability=(generator,axis,scale,length)=>{
            if(axis==="bottom"&&tickState.ticks.size){
                return generator.tickValues([...tickState.ticks.keys()])
                    .tickFormat(value=>tickState.ticks.get(value)??"")
            }
            return baseApply(generator,axis,scale,length)
        }

        let descriptor=null
        const redraw=()=>{
            if(!descriptor){
                plot.setTraces([])
                legend.replaceChildren()
                details.textContent=""
                return
            }
            const data=descriptor.build(logY)
            formulaLabels=[...(data.marriedLabels??[]),
                ...(data.challengerLabels??[])]
            tickState.ticks=descriptor.ticks
            plot.parameters.axis.bottom.domain=data.domain
            plot.parameters.axis.left.autoDomain=false
            plot.parameters.axis.left.domain=data.yDomain
            plot.setTraces(data.traces)
            plot.drawGraph()
            legend.replaceChildren()
            for(const item of data.legend) legend.appendChild(this.clusterLegendItem(item))
            details.textContent=data.details
        }
        const applyLogScale=()=>{
            plot.parameters.axis.left.scale=logY?"log":"linear"
            redraw()
        }
        const focus=marker=>{
            const pointIndex=Number.isInteger(marker?.point)?marker.point:null
            descriptor=this.isotopeClusterDescriptor(mask,result,pointIndex)
            tickState.ticks=descriptor?.ticks??new Map()
            redraw()
        }
        const showPairSpectra=swaps=>{
            const grouped=this.isotopeClusterGroupDescriptor(mask,result,swaps)
            if(!grouped) return
            descriptor=grouped
            tickState.ticks=descriptor.ticks??new Map()
            redraw()
        }
        focus(null)
        requestAnimationFrame(()=>{ if(plotHost.isConnected) redraw() })
        return {host,focus,showPairSpectra}
    }

    /* LE FUNNEL, EN GRAND ET ZOOMABLE.

       `x` est l'intensité TOTALE des deux pics qui ont produit le rapport :
       c'est la quantité de signal qui a servi à le calcul, donc ce qui décide
       de sa précision. `y` est `delta`, l'écart relatif au rapport naturel.
       Un nuage qui se resserre vers la droite est un nuage sain.

       CHAQUE FORMULE PROPOSÉE A SON PROPRE DELTA. Le point du mariage actuel
       (vert s'il est aussi le plus cohérent, orange sinon) et les challengers
       (losange doré pour le meilleur d'entre eux, cercles creux pour les
       autres) sont donc tracés séparément : on voit à la fois ce que le crible
       a choisi et ce qu'il aurait pu choisir. */
    drawForestFunnelChart(mask,{onFocus=null,xAxis="intensity",yAxis="delta"}={}){
        const host=CE("div",{className:"an-funnel-chart"},[])
        stylize(host,{
            minWidth:"0",minHeight:"0",display:"flex",flexDirection:"column",
            gap:"6px",width:"100%",maxWidth:"100%",marginTop:"0",
            padding:"8px 8px 6px",border:"1px solid rgba(255,255,255,0.12)",
            borderRadius:"6px",background:"rgba(255,255,255,0.03)",
            boxSizing:"border-box"
        })
        /* L'EM EST UN ÉTAT DU NŒUD, PAS DU GRAPHIQUE: il survit aux
           reconstructions (changement d'axe, réinspection) parce qu'il décrit
           une question — « où est le nuage sain? » — et non un rendu. */
        if(this.funnelEm===undefined) this.funnelEm=false
        if(this.funnelEmK===undefined) this.funnelEmK="auto"
        /* LE MÊME EN-TÊTE QUE LE CLUSTER. Sans lui, la zone de tracé commençait
           plus haut que celle d'en face et les deux graphiques n'étaient pas
           alignés, même à hauteur égale. Le titre et le sous-titre reprennent
           donc exactement la taille de ceux de l'amas isotopique. */
        const funnelHead=CE("div",{},[])
        stylize(funnelHead,{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"})
        const funnelTitle=CE("div",{},["Isotopic funnel — measured vs natural"])
        stylize(funnelTitle,{fontSize:"0.76em",fontWeight:"bold",opacity:"0.9"})
        funnelHead.appendChild(funnelTitle)
        const funnelSubtitle=CE("div",{},[
            "hover a marker to compare the current marriage with its challengers"
        ])
        stylize(funnelSubtitle,{fontSize:"0.7em",opacity:"0.6"})
        host.append(funnelHead,funnelSubtitle)
        if(!mask||!(mask.ratios?.length)){
            const note=CE("div",{},[
                !mask?"funnel: no attribution yet"
                    :(mask.available===false?"funnel: element absent":"funnel: no isotopic pair")
            ])
            stylize(note,{fontSize:"0.72em",opacity:"0.55",padding:"4px 0"})
            host.appendChild(note)
            return host
        }

        const simulatedKeys=new Set()
        for(const ratio of mask.ratios){
            if(ratio.simulated||ratio.heavyKey==null){
                simulatedKeys.add(`${ratio.lightPoint}\u0000${ratio.lightKey}`)
            }
        }
        const markers=[]
        const candidateKeys=new Set()
        for(const point of mask.points??[]){
            for(const delta of point.deltas??[]){
                const id=`${point.index}\u0000${delta.key}`
                candidateKeys.add(id)
                const married=point.married===delta.key
                const best=point.bestKey===delta.key
                markers.push({
                    kind:married?(best?"marriedBest":"married")
                        :(best?"bestChallenger":"challenger"),
                    point:point.index,key:delta.key,
                    x:delta.totalIntensity,y:delta.delta,
                    totalIntensity:delta.totalIntensity,
                    lightMz:delta.lightMz,heavyMz:delta.heavyMz,
                    atoms:delta.atoms,
                    lightIntensity:delta.lightIntensity,
                    heavyIntensity:delta.heavyIntensity,
                    lightErrorPpm:delta.lightErrorPpm,
                    heavyErrorPpm:delta.heavyErrorPpm,
                    massErrorPpm:delta.massErrorPpm,
                    massErrorDiffPpm:delta.massErrorDiffPpm,
                    massErrorDa:delta.massErrorDa,
                    delta:delta.delta,ratio:delta.ratio,
                    ratioValue:delta.ratio,
                    married,best,simulatedPair:simulatedKeys.has(id)
                })
            }
        }
        for(const ratio of mask.ratios){
            if(!(ratio.simulated||ratio.heavyKey==null)) continue
            const id=`${ratio.lightPoint}\u0000${ratio.lightKey}`
            if(candidateKeys.has(id)) continue
            markers.push({
                kind:"simulated",point:null,key:ratio.lightKey,
                simulatedPair:true,
                x:ratio.totalIntensity,y:ratio.delta,ratio,
                totalIntensity:ratio.totalIntensity,
                lightMz:ratio.lightMz,heavyMz:ratio.heavyMz,
                atoms:ratio.atoms,
                lightIntensity:ratio.lightIntensity,
                heavyIntensity:ratio.heavyIntensity,
                lightErrorPpm:ratio.lightErrorPpm,
                heavyErrorPpm:ratio.heavyErrorPpm,
                massErrorPpm:ratio.massErrorPpm,
                massErrorDiffPpm:ratio.massErrorDiffPpm,
                massErrorDa:ratio.massErrorDa,
                delta:ratio.delta,ratioValue:ratio.ratio
            })
        }
        if(!markers.length){
            const note=CE("div",{},["funnel: no delta to plot"])
            stylize(note,{fontSize:"0.72em",opacity:"0.55",padding:"4px 0"})
            host.appendChild(note)
            return host
        }
        const priority={simulated:0,challenger:1,bestChallenger:2,married:3,marriedBest:4}
        markers.sort((a,b)=>priority[a.kind]-priority[b.kind])

        /* L'ABSCISSE EST AU CHOIX, ET ELLE RESTE LA MÊME SUR TOUTES LES
           TRACES. Le signal total dit la précision d'un rapport; la masse
           moyenne dit où se situe la paire dans le spectre; le nombre d'atomes
           de l'élément étudié dit la pente attendue — un rapport M+1 sur 6
           carbones et sur 60 n'ont pas la même sensibilité. Choisir l'axe est
           donc choisir la question, pas un simple confort de lecture. */
        let metric=xAxis==="mass"||xAxis==="atoms"||xAxis==="massError"
            ||xAxis==="massErrorDiff"?xAxis:"intensity"
        /* L'ORDONNÉE AUSSI EST AU CHOIX: le delta dit l'écart relatif, le
           rapport isotopique dit la valeur brute comparée à l'abondance
           naturelle, et le rapport d'intensités revient à `N × ratio` — il
           corrèle donc avec le nombre d'atomes de l'élément dans la formule. */
        let yMetric=yAxis==="ratio"||yAxis==="intensityRatio"?yAxis:"delta"
        const yValue=marker=>yMetric==="ratio"
            ?(Number.isFinite(marker.ratioValue)?marker.ratioValue:NaN)
            :yMetric==="intensityRatio"
                ?(marker.lightIntensity>0&&Number.isFinite(marker.heavyIntensity)
                    ?marker.heavyIntensity/marker.lightIntensity:NaN)
                :marker.delta
        const metricValue=marker=>metric==="mass"
            ?(Number.isFinite(marker.lightMz)&&Number.isFinite(marker.heavyMz)
                ?(marker.lightMz+marker.heavyMz)/2:NaN)
            :metric==="atoms"
                ?(Number.isFinite(marker.atoms)?marker.atoms:NaN)
                :metric==="massError"
                    ?(Number.isFinite(marker.massErrorPpm)?marker.massErrorPpm:NaN)
                    :metric==="massErrorDiff"
                        ?(Number.isFinite(marker.massErrorDiffPpm)
                            ?marker.massErrorDiffPpm:NaN)
                        :marker.totalIntensity

        const colorOf=marker=>marker.kind==="marriedBest"?"#8fe36a"
            :marker.kind==="married"?"#ffb347"
            :marker.kind==="bestChallenger"?"#ffd166"
            :marker.kind==="challenger"?"rgba(180,200,230,0.55)"
            :marker.kind==="swap"?"rgba(255,209,102,0.85)"
            :"rgba(120,200,255,0.92)"
        const shapeOf=marker=>marker.kind==="bestChallenger"?"diamond"
            :(marker.kind==="challenger"||marker.kind==="simulated")?"ring":"circle"
        const sizeOf=marker=>marker.kind==="married"||marker.kind==="marriedBest"?5
            :marker.kind==="bestChallenger"?5
            :marker.kind==="challenger"?4:5
        const titleOf={
            simulated:"M+1 found by mass, no proposed base",
            challenger:"other challenger δ",
            bestChallenger:"best challenger δ",
            married:"current marriage · not best",
            marriedBest:"current marriage · best δ"
        }

        const details=CE("div",{className:"an-funnel-details"},[])
        /* HAUTEUR FIXE, ET C'EST UNE CONDITION DE STABILITÉ, pas une question
           d'esthétique. Le texte passe de deux à plusieurs lignes selon le
           marqueur survolé; s'il pouvait changer la hauteur du bloc, il
           changerait celle de la rangée `auto` du panneau, donc la place du
           graphe d'arbres, donc le ResizeObserver de ce graphe, qui
           reconstruirait tout le récap — et le funnel perdrait son zoom à
           chaque survol. Avec une hauteur fixe, le texte défile. */
        stylize(details,{
            fontSize:"0.72em",lineHeight:"1.45",height:"5.6em",
            overflow:"auto",boxSizing:"border-box",
            padding:"4px 6px",border:"1px solid rgba(255,255,255,0.10)",
            borderRadius:"4px",background:"rgba(0,0,0,0.18)",
            color:"rgba(255,255,255,0.88)",whiteSpace:"pre-wrap"
        })
        /* LA SYNTHÈSE EM EST RECALCULÉE AVEC LES TRACES. Elle n'a de sens
           qu'après l'ajustement, donc `renderTraces` la remplit; le texte par
           défaut la relit sans recalculer. */
        let emState=null
        let emPendingState=false
        const showDefault=()=>{
            const flagged=(mask.points??[]).filter(point=>point.mismatch).length
            const simulated=(mask.ratios??[])
                .filter(ratio=>ratio.simulated||ratio.heavyKey==null).length
            let text=
                `${mask.ratios.length} pair(s) · ${mask.points?.length??0} peak(s) with a delta`
                +(simulated?` · ${simulated} M+1 found by mass`:"")
                +(flagged?` · ${flagged} mismatch(es)`:"")
            if(emState){
                text+=`\nEM: ${emState.k} component(s) · near-origin holds `
                    +`${emState.originCount} point(s) `
                    +`(mean ${emState.originMean[0].toFixed(2)}, `
                    +`${emState.originMean[1].toFixed(2)})`
            }else if(emPendingState){
                text+="\nEM: computing…"
            }
            details.textContent=text
                +"\nHover a marker to compare the current marriage with its challengers."
        }
        const showPoint=pointIndex=>{
            const point=(mask.points??[]).find(item=>item.index===pointIndex)
            if(!point){ showDefault(); return }
            const lines=[`Peak ${point.index} — current marriage: ${point.married??"(none)"}`]
            for(const delta of point.deltas){
                const tag=delta.key===point.married?"● married"
                    :delta.key===point.bestKey?"◆ best δ":"○ challenger"
                const suffix=simulatedKeys.has(`${point.index}\u0000${delta.key}`)
                    ?" · M+1 by mass":""
                const ratioText=Number.isFinite(delta.ratio)
                    ?` · R ${delta.ratio.toPrecision(4)}`:""
                const iText=delta.lightIntensity>0&&Number.isFinite(delta.heavyIntensity)
                    ?` · Ih/Il ${(delta.heavyIntensity/delta.lightIntensity).toPrecision(4)}`:""
                const eText=Number.isFinite(delta.massErrorPpm)
                    ?` · Σ|ppm| ${delta.massErrorPpm.toFixed(2)}`:""
                const dText=Number.isFinite(delta.massErrorDiffPpm)
                    ?` · Δppm ${delta.massErrorDiffPpm.toFixed(2)}`:""
                lines.push(`${tag}  ${delta.key}  δ ${(delta.delta*100).toFixed(2)} %${ratioText}${iText}${eText}${dText}${suffix}`)
            }
            details.textContent=lines.join("\n")
        }
        const showMarker=marker=>{
            if(marker?.point!==null&&marker?.point!==undefined){ showPoint(marker.point); return }
            if(marker?.ratio){
                details.textContent=
                    `Simulated satellite ${marker.key} — no proposed base\n`
                    +`δ ${(marker.y*100).toFixed(2)} %\n`
                    +`I ${marker.ratio.lightIntensity.toPrecision(4)}`
                    +` + ${marker.ratio.heavyIntensity.toPrecision(4)}`
                    +(Number.isFinite(marker.ratio.ratio)
                        ?`\nR ${marker.ratio.ratio.toPrecision(4)}`:"")
                    +(Number.isFinite(marker.ratio.massErrorPpm)
                        ?`\nΣ|ppm| ${marker.ratio.massErrorPpm.toFixed(2)}`:"")
                    +(Number.isFinite(marker.ratio.massErrorDiffPpm)
                        ?`\nΔppm ${marker.ratio.massErrorDiffPpm.toFixed(2)}`:"")
                return
            }
            showDefault()
        }
        showDefault()

        /* LE GRAPHIQUE EST UN PLOT2DWEBGL, PAS UN SVG D3.

           Le funnel précédent posait un nœud SVG par marqueur et par halo, et
           recalculait leurs positions à chaque geste de zoom. Sur un spectre de
           plusieurs milliers de pics, cela faisait payer le DOM à chaque frame.
           Le calque GL reçoit les mêmes points sous forme de buffers: le zoom
           ne déplace plus que la caméra, et les catégories deviennent des traces
           distinctes (une couleur et une forme par trace).

           La légende, le panneau de détail et les boutons restent en DOM: ils
           sont peu nombreux et doivent rester lisibles sans WebGL. */
        const plotHost=CE("div",{className:"an-funnel-plot"},[])
        stylize(plotHost,{
            width:"100%",height:"300px",minHeight:"220px",minWidth:"0",
            flex:"0 0 auto"
        })
        host.appendChild(plotHost)

        const markerByTrace=new Map()
        const plot=new Plot2DWebGL([],
            `${this.title} funnel`,this.origin,plotHost,{
                onHoverChange:info=>{
                    if(!info){ showDefault(); onFocus?.(null); return }
                    const marker=(markerByTrace.get(info.traceId)??[])[info.tracePoint]
                    showMarker(marker)
                    onFocus?.(marker??null)
                },
                onPinChange:info=>{
                    if(!info) return
                    const marker=(markerByTrace.get(info.traceId)??[])[info.tracePoint]
                    if(marker){
                        showMarker(marker)
                        onFocus?.(marker)
                    }
                }
            })
        this.funnelPlots=this.funnelPlots??[]
        this.funnelPlots.push(plot)
        plot.glRenderOptions.opacity=1
        plot.glLayer?.setOpacity?.(1)
        plot.parameters.axis.bottom.autoLabel=false
        plot.parameters.axis.left.autoLabel=false
        plot.parameters.axis.bottom.label="I(M) + I(M+1) — signal used by the ratio"
        plot.parameters.axis.left.label="δ = measured / natural − 1"

        /* LE CADRAGE EST CELUI DU FUNNEL, pas le cadrage générique du plot.
           En y, un delta se lit autour de zéro: on garde donc un domaine
           symétrique. En x, l'intensité totale part de zéro. Cette règle est
           branchée sur `autoDomainFor`, donc elle vaut aussi pour le zoom-out
           et le double-clic qui revient au cadrage automatique. */
        const baseAutoDomain=plot.autoDomainFor.bind(plot)
        plot.autoDomainFor=(axis,bounds)=>{
            if(axis==="left"&&bounds){
                /* SEUL LE DELTA SE LIT AUTOUR DE ZÉRO. Le rapport isotopique et
                   le rapport d'intensités sont positifs: les recentrer sur zéro
                   gaspillerait la moitié de la hauteur. */
                if(yMetric!=="delta"){
                    const low=Math.max(0,bounds.yMin)
                    const high=Math.max(low+1e-9,bounds.yMax)
                    const pad=(high-low)*0.06
                    return [low-pad,high+pad]
                }
                const span=Math.max(0.01,Math.abs(bounds.yMin),Math.abs(bounds.yMax))*1.15
                return [-span,span]
            }
            if(axis==="bottom"&&bounds){
                /* LE ZÉRO N'EST UN BORD QUE POUR LE SIGNAL. Une masse ou un
                   nombre d'atomes vit loin de zéro: forcer l'origine y
                   écraserait le nuage contre le bord droit. L'écart d'erreur,
                   lui, se lit DE PART ET D'AUTRE de zéro: c'est son signe qui
                   dit quel pic a dérivé le plus. */
                if(metric==="massErrorDiff"){
                    const span=Math.max(0.5,Math.abs(bounds.xMin),Math.abs(bounds.xMax))*1.15
                    return [-span,span]
                }
                const low=(metric==="intensity"||metric==="massError")
                    ?Math.min(0,bounds.xMin):bounds.xMin
                const high=Math.max(low+(metric==="atoms"?0.5:1),bounds.xMax)
                const pad=(high-low)*0.04
                return [low-pad,high+pad]
            }
            return baseAutoDomain(axis,bounds)
        }

        const updateBottomLabel=()=>{
            plot.parameters.axis.bottom.label=metric==="mass"
                ?"average m/z of the pair"
                :metric==="atoms"
                    ?`${mask.element??"element"} count in the base formula (N)`
                    :metric==="massError"
                        ?"cumulative |mass error| of the two peaks (ppm)"
                        :metric==="massErrorDiff"
                            ?"err(M+1) − err(M) (ppm)"
                            :"I(M) + I(M+1) — signal used by the ratio"
        }
        const updateLeftLabel=()=>{
            plot.parameters.axis.left.label=yMetric==="ratio"
                ?"isotopic ratio = (I(M+1)/I(M)) / N"
                :yMetric==="intensityRatio"
                    ?"I(M+1)/I(M)"
                    :"δ = measured / natural − 1"
        }

        const traces=[]
        const addTrace=(id,title,list,style)=>{
            if(!list.length) return
            const xs=new Float64Array(list.length)
            const ys=new Float64Array(list.length)
            for(let index=0;index<list.length;index++){
                xs[index]=list[index].x
                ys[index]=list[index].y
            }
            traces.push(new XYTrace({
                id,title,
                options:{mode:"points",layer:"gl",
                    color:style.color,opacity:style.opacity??1,
                    line:{size:1},
                    marker:{shape:style.shape??"circle",size:style.size??5}},
                wave:Wave.fromCoordinates(xs,ys,{},axisTags())
            }))
            markerByTrace.set(id,list)
        }
        /* TOUT LE TRACÉ EST RECONSTRUIT QUAND L'AXE CHANGE. Les points sont les
           mêmes, seule leur abscisse diffère: on remplace donc les traces en
           bloc plutôt que de déplacer des marqueurs un à un, et le zoom
           automatique repart sur le nouveau domaine. */
        let hasSwapSegments=false
        let emFit=null
        const axisTags=()=>[
            metric==="mass"?"mass":metric==="atoms"?"N"
                :metric==="massError"?"|ppm|"
                    :metric==="massErrorDiff"?"Δppm":"signal",
            yMetric==="ratio"?"ratio":yMetric==="intensityRatio"?"Ih/Il":"δ"
        ]
        /* LA CLÉ EST CELLE DU PLAN AFFICHÉ. Le résultat est rangé sur l'objet
           `mask`, qui est déjà mémorisé par le nœud pour cette sélection et ce
           ppm : changer d'axe redemande un ajustement, changer d'inspection
           crée un nouveau mask et repart de zéro. */
        const emKey=`${metric}|${yMetric}|${this.funnelEmK}`
        const emOptions=()=>{
            const requested=this.funnelEmK==="auto"?0:Number(this.funnelEmK)
            return {
                max_components:6,
                requested_k:Number.isInteger(requested)&&requested>0?requested:0,
                max_iter:400,tolerance:1e-7,seed:0x9e3779b9
            }
        }
        const requestEm=plotted=>{
            const pending=mask.__emPending??(mask.__emPending=new Set())
            if(pending.has(emKey)) return
            if(mask.__emErrors?.has(emKey)) return
            pending.add(emKey)
            const options=emOptions()
            const data=new Float64Array(plotted.length*2)
            for(let index=0;index<plotted.length;index++){
                data[2*index]=plotted[index].x
                data[2*index+1]=plotted[index].y
            }
            computePool.run("emGmm2d",
                {data,n_samples:plotted.length,...options},[data.buffer])
                .then(result=>{
                    if(result){
                        (mask.__emCache??(mask.__emCache=new Map())).set(emKey,result)
                    }else{
                        /* Un résultat vide ne doit pas relancer indéfiniment la
                           même demande à chaque reconstruction. */
                        ;(mask.__emErrors??(mask.__emErrors=new Set())).add(emKey)
                    }
                })
                .catch(err=>{
                    console.warn("[funnel] EM kernel unavailable, local fallback:",err)
                    try{
                        const points=plotted.map(marker=>[marker.x,marker.y])
                        const fallback=options.requested_k>0
                            ?fitGmm2d(points,{k:options.requested_k,
                                maxComponents:options.max_components})
                            :fitGmm2d(points,{maxComponents:options.max_components})
                        if(fallback){
                            (mask.__emCache??(mask.__emCache=new Map()))
                                .set(emKey,fallback)
                        }else{
                            (mask.__emErrors??(mask.__emErrors=new Set())).add(emKey)
                        }
                    }catch(fallbackError){
                        console.warn("[funnel] EM fallback failed:",fallbackError)
                        ;(mask.__emErrors??(mask.__emErrors=new Set())).add(emKey)
                    }
                })
                .finally(()=>{
                    pending.delete(emKey)
                    this.scheduleFunnelEmRefresh?.()
                })
        }
        const renderTraces=()=>{
            for(const marker of markers){
                marker.x=metricValue(marker)
                marker.y=yValue(marker)
                marker.emLabel=-1
            }
            const plotted=markers.filter(marker=>
                Number.isFinite(marker.x)&&Number.isFinite(marker.y))
            traces.length=0
            markerByTrace.clear()
            hasSwapSegments=false
            let xMin=Infinity
            let xMax=-Infinity
            for(const marker of plotted){
                if(marker.x<xMin) xMin=marker.x
                if(marker.x>xMax) xMax=marker.x
            }
            if(!Number.isFinite(xMin)) xMin=0
            if(!Number.isFinite(xMax)) xMax=1
            if(!(xMax>xMin)) xMax=xMin+1

            /* LE MÉLANGE EST AJUSTÉ DANS LE PLAN AFFICHÉ, pas dans un espace
               intermédiaire: c'est le nuage que l'utilisateur voit qu'on veut
               séparer. En |Δppm| et Δppm, l'origine est le lieu idéal; la
               composante dont la moyenne en est la plus proche est donc le
               nuage sain, et on atténue le reste pour le dégager. Ailleurs
               (signal, masse, atomes), l'origine n'a pas ce sens: la
               composante la plus proche de (0,0) est seulement mise en avant. */
            emFit=null
            emPendingState=false
            if(this.funnelEm&&plotted.length>=4){
                if(mask.__emCache?.has(emKey)){
                    emFit=mask.__emCache.get(emKey)
                }else if(!mask.__emErrors?.has(emKey)){
                    requestEm(plotted)
                    emPendingState=true
                }
                if(emFit){
                    plotted.forEach((marker,index)=>{
                        marker.emLabel=emFit.labels[index]
                    })
                }
            }
            /* QUELS MARQUEURS TOMBENT DANS LE CLUSTER SAIN. On garde l'identité
               de TOUS les marqueurs de la composante d'origine, pas seulement
               des paires simulées: un swap entre deux formules déjà proposées
               doit aussi pouvoir être reconnu par la liste, et les segments du
               graphe ne doivent tracer que ceux-là. La clé est celle des swaps
               (`point\u0000key`); pour un marqueur simulé (point nul), on
               retombe sur la paire (`lightPoint\u0000lightKey`) que la
               simulation a lue. Le calcul est fait AVANT les segments. */
            if(emFit){
                const originKeys=new Set()
                const originSimKeys=new Set()
                for(const marker of plotted){
                    if(marker.emLabel!==emFit.originComponent) continue
                    const pairKey=marker.point!==null&&marker.point!==undefined
                        ?`${marker.point}\u0000${marker.key}`
                        :(marker.ratio&&typeof marker.ratio==="object"
                            ?`${marker.ratio.lightPoint}\u0000${marker.ratio.lightKey}`
                            :null)
                    if(!pairKey) continue
                    originKeys.add(pairKey)
                    if(marker.simulatedPair) originSimKeys.add(pairKey)
                }
                mask.__emOriginKeys=originKeys
                mask.__emOriginSimKeys=originSimKeys
            }else{
                mask.__emOriginKeys=null
                mask.__emOriginSimKeys=null
            }
            const origin=emFit?emFit.originComponent:-1
            const isOrigin=marker=>!!emFit&&marker.emLabel===origin
            /* UNE CATÉGORIE SE SCINDE EN DEUX QUAND L'EM EST ACTIF: le nuage
               d'origine garde sa couleur et sa forme, le reste baisse
               d'intensité. On ne recolore pas par composante: la couleur dit
               déjà le rôle du marqueur (mariage, challenger, simulé), et la
               remplacer ferait perdre cette lecture. */
            const addGroup=(id,title,list,style)=>{
                if(!list.length) return
                if(!emFit){ addTrace(id,title,list,style); return }
                addTrace(`${id}:origin`,title,list.filter(isOrigin),style)
                const rest=list.filter(marker=>!isOrigin(marker))
                if(rest.length){
                    addTrace(`${id}:rest`,title,rest,{
                        ...style,
                        opacity:(style.opacity??1)*0.16
                    })
                }
            }

            /* CHAQUE PAIRE EST UN DISQUE CERCLÉ. Le cercle est PLEIN quand les
               deux formules sont proposées par le crible, et POINTILLÉ quand un
               membre n'existe que par la masse (isotopologue simulé). On lit
               donc d'un coup d'œil si le rapport repose sur deux lectures réelles
               ou sur une lecture reconstituée. */
            addGroup("funnel:pairSolid","pair with both formulae proposed",
                plotted.filter(marker=>marker.point!==null
                    &&marker.point!==undefined&&!marker.simulatedPair),
                {color:"rgba(190,205,225,0.55)",opacity:0.8,
                    shape:"ring",size:10})
            addGroup("funnel:pairDashed","pair with an isotopologue found by mass",
                plotted.filter(marker=>marker.simulatedPair),
                {color:"rgba(120,200,255,0.95)",shape:"dashed-ring",size:11})
            for(const kind of ["simulated","challenger","bestChallenger","married","marriedBest"]){
                addGroup(`funnel:${kind}`,titleOf[kind],
                    plotted.filter(marker=>marker.kind===kind),
                    {color:colorOf({kind}),shape:shapeOf({kind}),size:sizeOf({kind}),
                        opacity:kind==="challenger"?0.95:1})
            }
            const markerAt=new Map()
            for(const marker of plotted){
                if(marker.point===null||marker.point===undefined) continue
                markerAt.set(`${marker.point}\u0000${marker.key}`,marker)
            }
            /* LE SEGMENT N'A DE SENS QUE SI L'EM LE VALIDE. Le mariage ne se
               déplace plus hors du cluster sain: tracer tous les swaps ferait
               croire à des propositions que la liste refuse. */
            const swapX=[]
            const swapY=[]
            const originKeys=mask.__emOriginKeys
            for(const swap of mask.swaps??[]){
                if(!originKeys?.has?.(`${swap.index}\u0000${swap.toKey}`)) continue
                const from=markerAt.get(`${swap.index}\u0000${swap.fromKey}`)
                const to=markerAt.get(`${swap.index}\u0000${swap.toKey}`)
                if(!from||!to) continue
                swapX.push(from.x,to.x)
                swapY.push(from.y,to.y)
            }
            if(swapX.length){
                hasSwapSegments=true
                traces.unshift(new XYTrace({
                    id:"funnel:swap",
                    title:"swap to the better δ",
                    options:{mode:"segments",layer:"gl",
                        color:"rgba(255,209,102,0.85)",opacity:0.9,
                        line:{size:1.4},marker:{size:0}},
                    wave:Wave.fromCoordinates(
                        Float64Array.from(swapX),
                        Float64Array.from(swapY),{},axisTags())
                }))
            }
            /* LA RÉFÉRENCE NATURELLE SUIT L'ORDONNÉE CHOISIE. Pour un delta
               c'est zéro; pour le rapport isotopique c'est l'abondance
               théorique, une horizontale; pour le rapport d'intensités il n'y a
               PAS d'horizontale commune — le naturel vaut `N × théorique`, qui
               change à chaque formule. On pose donc un repère par couple, au
              -dessus duquel l'excès d'intensité se lit à l'œil. */
            if(yMetric==="intensityRatio"){
                const refs=plotted
                    .filter(marker=>Number.isFinite(marker.atoms))
                    .map(marker=>({x:marker.x,y:mask.theoretical*marker.atoms}))
                if(refs.length&&mask.theoretical>0){
                    traces.push(new XYTrace({
                        id:"funnel:natural",
                        title:"natural I ratio (N × natural), one dot per pair",
                        options:{mode:"points",layer:"gl",
                            color:"rgba(255,255,255,0.38)",opacity:0.75,
                            line:{size:1},marker:{shape:"ring",size:4}},
                        wave:Wave.fromCoordinates(
                            Float64Array.from(refs.map(ref=>ref.x)),
                            Float64Array.from(refs.map(ref=>ref.y)),{},axisTags())
                    }))
                    markerByTrace.set("funnel:natural",[])
                }
            }else{
                const naturalLow=(metric==="intensity"||metric==="massError")?0:xMin
                const naturalY=yMetric==="ratio"?mask.theoretical:0
                traces.push(new XYTrace({
                    id:"funnel:natural",
                    title:yMetric==="ratio"
                        ?"natural isotopic ratio (theoretical)"
                        :"natural ratio δ = 0",
                    options:{mode:"lines-between-points",layer:"gl",
                        color:"rgba(255,255,255,0.42)",opacity:0.8,
                        line:{size:1},marker:{size:0}},
                    wave:Wave.fromCoordinates(
                        Float64Array.from([naturalLow,xMax]),
                        Float64Array.from([naturalY,naturalY]),{},axisTags())
                }))
                markerByTrace.set("funnel:natural",[])
            }
            /* LES ELLIPSES SONT SOUS LES MARQUEURS. Le contour à 2σ de la
               composante d'origine est vert (le même vert que le mariage au
               meilleur δ); les autres composantes restent discrètes. Une
               composante vide ou quasi vide n'apporte rien: on ne dessine que
               celles qui portent des points. */
            if(emFit){
                const ellipseTraces=[]
                emFit.means.forEach((mean,component)=>{
                    if(!(emFit.counts[component]>0)) return
                    const isOrigin=component===emFit.originComponent
                    const ellipse=gaussianEllipse(
                        mean,emFit.covariances[component],
                        {radius:isOrigin?2:1.5,samples:72})
                    ellipseTraces.push(new XYTrace({
                        id:`funnel:em:${component}`,
                        title:isOrigin
                            ?"EM component nearest the origin"
                            :"EM other component",
                        options:{mode:"lines-between-points",layer:"gl",
                            color:isOrigin
                                ?"rgba(143,227,106,0.95)"
                                :"rgba(150,170,200,0.32)",
                            opacity:isOrigin?0.95:0.7,
                            line:{size:isOrigin?1.6:1},marker:{size:0}},
                        wave:Wave.fromCoordinates(
                            Float64Array.from(ellipse.map(point=>point[0])),
                            Float64Array.from(ellipse.map(point=>point[1])),
                            {},axisTags())
                    }))
                    markerByTrace.set(`funnel:em:${component}`,[])
                })
                ellipseTraces.sort((a,b)=>
                    (a.id.endsWith(`:${emFit.originComponent}`)?1:0)
                    -(b.id.endsWith(`:${emFit.originComponent}`)?1:0))
                traces.unshift(...ellipseTraces)
                emState={
                    k:emFit.k,
                    originCount:emFit.counts[emFit.originComponent]??0,
                    originMean:emFit.means[emFit.originComponent]
                }
            }else{
                emState=null
            }
            showDefault()
            plot.setTraces(traces)
            plot.drawGraph()
        }
        updateBottomLabel()
        updateLeftLabel()
        renderTraces()
        /* Le plot est construit dans une section encore détachée, où sa boîte
           mesure zéro: le premier drawGraph ne peut rien peindre. On redessine
           une fois la section posée dans le document. */
        requestAnimationFrame(()=>{
            if(host.isConnected) plot.drawGraph()
        })

        const legend=CE("div",{className:"an-funnel-legend"},[])
        stylize(legend,{
            display:"flex",flexWrap:"wrap",gap:"10px",
            fontSize:"0.7em",opacity:"0.9",alignItems:"center"
        })
        const addLegend=(kind,text)=>{
            const item=CE("span",{},[])
            stylize(item,{display:"inline-flex",alignItems:"center",gap:"4px"})
            const swatch=CE("span",{},[])
            const hollow=kind==="challenger"||kind==="simulated"
            stylize(swatch,{
                width:"9px",height:"9px",display:"inline-block",
                borderRadius:kind==="bestChallenger"?"0":"50%",
                transform:kind==="bestChallenger"?"rotate(45deg)":"none",
                background:hollow?"transparent":colorOf({kind}),
                border:"1px solid "+colorOf({kind})
            })
            item.append(swatch,CE("span",{},[text]))
            legend.appendChild(item)
        }
        const addRingLegend=(text,{dashed=false}={})=>{
            const item=CE("span",{},[])
            stylize(item,{display:"inline-flex",alignItems:"center",gap:"4px"})
            const swatch=CE("span",{},[])
            stylize(swatch,{
                width:"12px",height:"12px",display:"inline-block",
                borderRadius:"50%",boxSizing:"border-box",
                border:dashed
                    ?"1.5px dashed rgba(120,200,255,0.95)"
                    :"1.5px solid rgba(190,205,225,0.75)"
            })
            item.append(swatch,CE("span",{},[text]))
            legend.appendChild(item)
        }
        addLegend("marriedBest","current marriage · best δ")
        addLegend("married","current marriage · not best")
        addLegend("bestChallenger","best challenger δ")
        addLegend("challenger","other challenger δ")
        if(hasSwapSegments) addLegend("swap","swap to the better δ")
        if(markers.some(marker=>marker.point!==null&&marker.point!==undefined
            &&!marker.simulatedPair))
            addRingLegend("pair: both formulae proposed (solid ring)")
        if(markers.some(marker=>marker.simulatedPair))
            addRingLegend("pair: isotopologue found by mass (dashed ring)",
                {dashed:true})
        if(markers.some(marker=>marker.kind==="simulated"))
            addLegend("simulated","M+1 found by mass, no proposed base")
        if(emFit){
            const total=emFit.counts.reduce((sum,count)=>sum+count,0)
            const item=CE("span",{},[])
            stylize(item,{display:"inline-flex",alignItems:"center",gap:"4px"})
            const swatch=CE("span",{},[])
            stylize(swatch,{
                width:"13px",height:"9px",display:"inline-block",
                borderRadius:"50%",boxSizing:"border-box",
                border:"1.5px solid rgba(143,227,106,0.95)"
            })
            item.append(swatch,CE("span",{},[
                `EM nearest (0,0): ${emFit.counts[emFit.originComponent]??0}/${total}`
            ]))
            legend.appendChild(item)
        }
        host.append(legend,details)

        const zoomRow=CE("div",{className:"an-funnel-zoom"},[])
        stylize(zoomRow,{
            display:"flex",gap:"5px",alignItems:"center",
            fontSize:"0.7em",opacity:"0.75"
        })
        const makeButton=(text,title,action)=>{
            const button=CE("button",{type:"button"},[text])
            button.title=title
            stylize(button,{
                width:"22px",height:"20px",padding:"0",lineHeight:"18px",
                fontSize:"0.95em",cursor:"pointer",borderRadius:"3px",
                border:"1px solid rgba(255,255,255,0.25)",
                background:"rgba(255,255,255,0.08)",color:"inherit"
            })
            button.addEventListener("click",action)
            return button
        }
        const focusOrigin=()=>{
            if(!emFit) return
            const component=emFit.originComponent
            const mean=emFit.means[component]
            const covariance=emFit.covariances[component]
            const spanX=2.5*Math.sqrt(Math.max(covariance[0][0],1e-12))
            const spanY=2.5*Math.sqrt(Math.max(covariance[1][1],1e-12))
            const fallback=Math.max(Math.abs(mean[0]),Math.abs(mean[1]),1)
            plot.parameters.axis.bottom.autoDomain=false
            plot.parameters.axis.left.autoDomain=false
            plot.parameters.axis.bottom.domain=[
                mean[0]-(spanX>0?spanX:fallback),
                mean[0]+(spanX>0?spanX:fallback)
            ]
            plot.parameters.axis.left.domain=[
                mean[1]-(spanY>0?spanY:fallback),
                mean[1]+(spanY>0?spanY:fallback)
            ]
            plot.drawGraph()
        }
        /* La copie du focus reste près du graphique; les contrôles EM (on/off,
           k, focus) vivent désormais dans le widget de droite. */
        if(Array.isArray(this.funnelFocusActions)) this.funnelFocusActions.push(focusOrigin)
        const zoomControls=[]
        if(this.funnelEm&&emFit){
            zoomControls.push(makeButton("◎",
                "zoom on the EM component nearest (0,0)",focusOrigin))
        }
        zoomControls.push(CE("span",{},[
            "wheel or drag to zoom · double-click to reset"
        ]))
        zoomRow.append(...zoomControls)
        host.appendChild(zoomRow)

        const flagged=(mask.points??[]).filter(point=>point.mismatch).length
        if(flagged>0){
            const warn=CE("div",{},[`${flagged} peak(s) to re-inspect isotopically`])
            stylize(warn,{fontSize:"0.72em",color:"#ffb347",padding:"1px 0"})
            host.appendChild(warn)
        }
        return host
    }


    /* LA COURBE CUMULÉE, CALCULÉE À PART ET SANS D3.

       C'est la seule chose que ce graphique AFFIRME, donc c'est la seule
       partie qui mérite d'être lue sans le dessin: `forestRecap` donne les
       comptes, cette méthode donne la courbe, et le test peut vérifier les deux
       sans DOM ni navigateur.

       LE PREMIER POINT EST À ZÉRO ET NON À LA PREMIÈRE TRANCHE: la courbe part
       de « aucun pic encore expliqué » et monte par paliers jusqu'au bord de
       la dernière tranche. Le dernier point n'est PAS À 1, et c'est voulu: un
       pic sans formule n'appartient à aucune tranche, donc la proportion
       plafonne à `attributed/targets`. Une courbe qui atteint 100 % alors que
       des pics n'ont rien reçu serait la pire des mensonges — elle dirait
       « tout est expliqué » au moment précis où l'utilisateur demande quels
       pics ne le sont pas.

       ET LE DÉNOMINATEUR EST LE NOMBRE DE CIBLES, jamais le nombre de
       lectures: une cible peut porter trois formules et n'en est qu'une. */
    forestRecapSteps(row){
        const bins=row.counts.length
        const steps=[{error:0,share:0,count:0}]
        let running=0
        row.counts.forEach((count,index)=>{
            running+=count
            steps.push({
                error:row.domain*(index+1)/bins,
                share:row.targets>0?running/row.targets:0,
                count,
                low:row.domain*index/bins,
                high:row.domain*(index+1)/bins
            })
        })
        return steps
    }

    /* LE RÉCAP EN D3, ET LA COURBE CUMULÉE EST LA MOITIÉ UTILE.

       L'histogramme en `div` disait où se concentrent les erreurs, ce qui est
       vrai et peu utile: une attestation en masse donne un gros pic unique, et
       toutes les attributions d'exactitude comparable en donnent un
       aussi. Il ne disait surtout pas LA question qu'on se pose devant un
       crible: « si je serre la fenêtre, que je perds? ». Cette question est de
       forme CUMULÉE — la part des pics expliqués en dessous d'un seuil — et c'est
       elle qui décide si on change un réglage. Elle est donc tracée, et pas
       déduite de trois pourcentages écrits en toutes lettres.

       DEUX ÉCHELLES, ET ILS NE PEUVENT PAS ÊTRE UN SEUL AXE. Les barres
       comptent des pics, la courbe compte une fraction des CIBLES; une barre
       vaut dix fois plus qu'une autre selon les données, une courbe part de 0
       et finit à 100 % quoi qu'il arrive. Les confondre donnerait une courbe
       qui bouge selon la taille du lot — donc une lecture qui change quand on
       ne change rien. Deux axes, donc: les pics à gauche, la part à droite.

       LE DÉNOMINATEUR EST LE NOMBRE DE CIBLES, PAS LE NOMBRE DE LECTURES:
       un pic peut porter trois formules et n'est qu'une cible. Un pic sans
       formule, lui, n'a AUCUNE erreur à comparer: il n'a pas de courbe à dire.
       Il compterait au dénominateur sans jamais apparaître au numérateur — il
       ferait alors descendre la courbe, ce qui est la bonne chose: c'est lui
       qu'on voit manquer.

       LA COURBE EST EN MARCHES, pas en segments droits. La donnée est
       comptée par tranches: entre deux bords de tranche la proportion est
       constante par construction, et une oblique entre deux points dirait
       qu'il y a eu des pics entre les deux — donc afficherait une précision
       que la mesure n'a pas. */
    drawForestRecapChart(row,{maxWidth=null}={}){
        /* LE TROISIÈME ARGUMENT N'EST PAS OPTIONNEL, et il ne l'est pas par goût:
           `CE` fait `for (let elt of child)` sur un `undefined` et lève. Un
           `CE("div",{})` pour un conteneur vide est donc une exception, pas un
           div vide — et elle tombe au premier rendu du récap, donc au premier
           resolve. Le conteneur doit donc passer `[]`. */
        const host=CE("div",{},[])
        const bins=row.counts.length
        const HEIGHT=78
        const PAD={top:8,right:30,bottom:16,left:0}
        /* ENVIRON DIX PIXELS PAR TRANCHE. L'histogramme n'a pas à occuper
           toute la largeur du panneau: sa largeur suit le NOMBRE de tranches,
           plafonnée par la place disponible. Au-delà du plafond les barres
           rétrécissent au lieu de s'étirer, et le graphe d'arbres au-dessus
           garde son espace. */
        const available=Math.max(180,Math.floor(
            Math.max(this.forestBruteHost?.clientWidth||0,
                this.forestRecapHost?.clientWidth||0)||240))
        const cap=Number.isFinite(maxWidth)?Math.max(140,maxWidth):available
        const width=Math.min(cap,Math.max(140,PAD.left+PAD.right+Math.max(1,bins)*10))
        stylize(host,{
            display:"block",minWidth:"0",minHeight:"0",
            height:`${HEIGHT}px`,
            width:`${width}px`,maxWidth:"100%",alignSelf:"flex-start",
            flex:"0 0 auto"
        })
        const innerW=Math.max(40,width-PAD.left-PAD.right)
        const innerH=HEIGHT-PAD.top-PAD.bottom

        const x=d3.scaleLinear().domain([0,row.domain]).range([PAD.left,PAD.left+innerW])
        const yPeak=d3.scaleLinear().domain([0,Math.max(1,d3.max(row.counts)??1)])
            .range([PAD.top+innerH,PAD.top])
        const yShare=d3.scaleLinear().domain([0,1]).range([PAD.top+innerH,PAD.top])

        /* LA COURBE CUMULÉE: un point par BORD DE TRANCHE, parce que
           « au plus X ppm » se lit à un bord. Les marches, et non les
           obliques: la donnée est comptée par tranches, donc entre deux bords
           la proportion est constante par construction — une oblique dirait
           qu'il y a eu des pics entre les deux, donc afficherait une précision
           que la mesure n'a pas. */
        const steps=this.forestRecapSteps(row)

        const svg=d3.select(host).append("svg")
            .attr("width",width)
            .attr("height",HEIGHT)
            .attr("viewBox",`0 0 ${width} ${HEIGHT}`)
            /* PAS DE `preserveAspectRatio="none"`: il étirait le dessin dès que
               la largeur disponible différait du `viewBox`, et un histogramme
               étiré donne des barres de largeurs inégales. `meet` garde les
               proportions. */
            .attr("preserveAspectRatio","xMinYMid meet")
            .style("display","block")
            .style("shape-rendering","geometricPrecision")

        /* LES BARRES D'ABORD, ET DERRIÈRE: la courbe passe dessus.

           UNE BARRE EST UN CHEMIN À COINS ARRONDIS EN HAUT, pas un `rect`
           `crispEdges`: le rendu net forçait des coordonnées fractionnaires à
           se coller au pixel, ce qui donnait des largeurs irrégulières et un
           aspect « pixelisé ». Le chemin est antialiasé et garde la même largeur
           pour toutes les tranches. */
        const baseline=PAD.top+innerH
        const binWidth=innerW/bins
        const barGap=Math.min(2.5,binWidth*0.22)
        const roundedTopBar=(x0,barWidth,top)=>{
            const height=Math.max(1,baseline-top)
            const radius=height>3?Math.min(2.5,barWidth/2,height-1):0
            if(radius<=0){
                return `M${x0},${baseline} L${x0},${top} `
                    +`L${x0+barWidth},${top} L${x0+barWidth},${baseline} Z`
            }
            return `M${x0},${baseline} `
                +`L${x0},${top+radius} `
                +`Q${x0},${top} ${x0+radius},${top} `
                +`L${x0+barWidth-radius},${top} `
                +`Q${x0+barWidth},${top} ${x0+barWidth},${top+radius} `
                +`L${x0+barWidth},${baseline} Z`
        }
        svg.append("g").selectAll("path").data(row.counts).join("path")
            .attr("d",(count,index)=>
                roundedTopBar(PAD.left+index*binWidth+barGap/2,
                    Math.max(0.6,binWidth-barGap),yPeak(count)))
            /* ZÉRO COMPRIS ET IL SE VOIT: une tranche vide garde une hauteur
               d'un pixel, sinon elle se lit comme une absence de donnée alors
               que c'est une mesure nulle — et « rien ici » et « zéro ici » ne
               se ressemblent pas. */
            .attr("fill",(count,index)=>count>0
                ?this.constructor.forestErrorColor((index+0.5)/bins)
                :"rgba(127,140,155,0.28)")
            .append("title")
            .text((count,index)=>{
                const low=row.domain*index/bins
                const high=row.domain*(index+1)/bins
                return `${count} target(s): ${this.formatPPM(low)}–${this.formatPPM(high)} ppm`
            })

        /* LE REMPLISSAGE SOUS LA COURBE: il donne la PART VISIBLE d'un coup
           d'œil, et il est ce qu'on regarde en premier — « quelle moitié du
           spectre est déjà réglée ».

           `datum(steps)` ET NON `area()(steps)`: `d3.area` est un GÉNÉRATEUR,
           il transforme les données qu'on lui passe; appelé sans argument dans
           une sélection, il reçoit `undefined` et lève. Les deux écritures
           marchent, mais `datum` pose les données une fois pour toutes et le
           générateur se lit comme une définition de forme. */
        svg.append("path")
            .datum(steps)
            .attr("d",d3.area()
                .x(step=>x(step.error))
                .y0(PAD.top+innerH)
                .y1(step=>yShare(step.share))
                .curve(d3.curveStepAfter))
            .attr("fill","rgba(255,255,255,0.13)")
            .attr("pointer-events","none")

        svg.append("path")
            .datum(steps)
            .attr("d",d3.line()
                .x(step=>x(step.error))
                .y(step=>yShare(step.share))
                .curve(d3.curveStepAfter))
            .attr("fill","none")
            .attr("stroke","#ffffff")
            .attr("stroke-width",1.4)
            .attr("stroke-linejoin","round")
            .attr("pointer-events","none")

        /* LA FENÊTRE EN ppm, ET ELLE EST UN SEUIL DE RÉSERVE, PAS UN BORD DE
           TRANCHE. Elle traverse tout le graphique: en dessous, le crible a
           publishé; au-dessus, il a écarté. C'est la seule information que la
           forme ne donne pas et qu'il faut avoir sous les yeux. */
        let previewLayer=null
        if(Array.isArray(row.previewCounts)&&row.previewCounts.length===bins){
            const previewSteps=this.forestRecapSteps({...row,counts:row.previewCounts})
            previewLayer=svg.append("g").style("opacity",0).style("pointer-events","none")
            previewLayer.append("path")
                .datum(previewSteps)
                .attr("d",d3.line()
                    .x(step=>x(step.error))
                    .y(step=>yShare(step.share))
                    .curve(d3.curveStepAfter))
                .attr("fill","none")
                .attr("stroke","#4cc9f0")
                .attr("stroke-width",1.3)
                .attr("stroke-dasharray","3 2")
        }
        if(row.window!==null&&row.window<=row.domain){
            const wx=x(row.window)
            svg.append("line")
                .attr("x1",wx).attr("x2",wx)
                .attr("y1",PAD.top-4).attr("y2",PAD.top+innerH)
                .attr("stroke","rgba(255,255,255,0.7)")
                .attr("stroke-width",1)
                .attr("stroke-dasharray","3 2")
            svg.append("text")
                .attr("x",Math.min(wx+3,PAD.left+innerW-1))
                .attr("y",PAD.top-1)
                .attr("fill","rgba(255,255,255,0.8)")
                .attr("font-size",8.5)
                .attr("text-anchor",wx>PAD.left+innerW*0.7?"end":"start")
                .text(`${this.formatPPM(row.window)} ppm`)
        }

        /* L'AXE DES ppm, EN DESSOUS, et il porte la seule unité du graphique. */
        svg.append("g").attr("transform",`translate(0,${PAD.top+innerH})`)
            .call(d3.axisBottom(x)
                .ticks(Math.max(2,Math.min(5,Math.floor(innerW/60))))
                .tickSize(3)
                .tickFormat(value=>`${this.formatPPM(value)}`))
            .call(group=>group.selectAll("text")
                .attr("fill","rgba(255,255,255,0.65)")
                .attr("font-size",8.5))
            .call(group=>group.selectAll("line,path")
                .attr("stroke","rgba(255,255,255,0.35)"))
            .call(group=>group.select(".domain").attr("stroke","rgba(255,255,255,0.35)"))

        /* L'AXE DE LA PART, À DROITE: 0, moitié, 100 %. Trois repères, pas
           plus — au-delà, on ne lit plus une courbe, on la devine. */
        const shareAxis=svg.append("g")
            .attr("transform",`translate(${PAD.left+innerW},0)`)
            .call(d3.axisRight(yShare).tickValues([0,0.5,1]).tickSize(0)
                .tickFormat(value=>`${Math.round(value*100)}%`))
        shareAxis.selectAll("text")
            .attr("fill","rgba(255,255,255,0.65)")
            .attr("font-size",8.5)
            .attr("dx",2)
        shareAxis.select(".domain").remove()

        /* UN POINT PAR TRANCHE, AVEC SA VALEUR: le survol donne le couple
           (ppm, part) sans qu'il faille déduire la courbe à l'œil. */
        svg.append("g").selectAll("circle").data(steps).join("circle")
            .attr("cx",step=>x(step.error))
            .attr("cy",step=>yShare(step.share))
            .attr("r",step=>step.error>0&&step.error<=row.domain+1e-9?1.5:0)
            .attr("fill","#ffffff")
            .append("title")
            .text(step=>step.error===0
                ?"no target yet"
                :`${Math.round(step.share*100)}% of ${row.targets} target(s) within `
                    +`${this.formatPPM(step.error)} ppm`)

        /* LA LECTURE EN CHIFFRES, SOUS L'IMAGE ET DANS L'IMAGE. Elle ne double
           pas la courbe: elle en donne le point médian et les trois seuils de la
           fenêtre, que la courbe ne montre qu'à l'œil. */
        host.showPreview=on=>previewLayer?.style("opacity",on?0.95:0)
        host.hasPreview=!!previewLayer
        return host
    }

    /* LA PART ATTRIBUÉE, À CÔTÉ DE L'HISTOGRAMME.

       L'histogramme dit COMBIEN l'erreur est faible; il ne dit pas SUR COMBIEN
       de pics elle porte. Un anneau de couverture répond en un coup d'œil: la
       part des cibles qui ont un mariage, l'autre n'ayant reçu aucune formule
       dans la fenêtre. Les deux valeurs sortent déjà du même `row`, donc
       l'anneau et la ligne chiffrée ne peuvent pas se contredire. */
    drawBruteShareChart(row){
        const SIZE=78
        const HEIGHT=78
        const host=CE("div",{className:"an-recap-share"},[])
        const targets=Number(row?.targets)>0?Number(row.targets):0
        const attributed=Math.max(0,Math.min(targets,Number(row?.attributed)||0))
        const unattributed=Math.max(0,targets-attributed)
        stylize(host,{
            display:"flex",flexDirection:"column",alignItems:"center",
            justifyContent:"center",width:`${SIZE}px`,height:`${HEIGHT}px`,
            flex:"0 0 auto"
        })
        if(!targets){
            const empty=CE("span",{},["—"])
            stylize(empty,{fontSize:"0.7em",opacity:"0.5"})
            host.appendChild(empty)
            return host
        }
        const svg=d3.select(host).append("svg")
            .attr("width",SIZE).attr("height",HEIGHT)
            .attr("viewBox",`0 0 ${SIZE} ${HEIGHT}`)
            .style("display","block")
            .style("shape-rendering","geometricPrecision")
        const radius=Math.min(SIZE,HEIGHT)/2-3
        const innerRadius=radius*0.6
        const center=svg.append("g")
            .attr("transform",`translate(${SIZE/2},${HEIGHT/2})`)
        const data=[
            {label:"attributed",value:attributed,color:"#8fe36a"},
            {label:"with no formula",value:unattributed,
                color:"rgba(127,140,155,0.4)"}
        ].filter(item=>item.value>0)
        /* `d3.pie` + `d3.arc` avec un `cornerRadius` et un `padAngle`: les
           segments restent séparés et les angles adoucis, sans le rendu net
           forcé qui cassait les courbes sur les petits rayons. */
        const pie=d3.pie().value(item=>item.value).sort(null).padAngle(0.035)
        const arc=d3.arc().innerRadius(innerRadius).outerRadius(radius)
            .cornerRadius(1.6)
        center.selectAll("path").data(pie(data)).join("path")
            .attr("d",arc)
            .attr("fill",item=>item.data.color)
            .append("title")
            .text(item=>`${item.data.label}: ${item.data.value}/${targets} `
                +`(${Math.round(100*item.data.value/targets)}%)`)
        center.append("text")
            .attr("text-anchor","middle").attr("dy","0.32em")
            .attr("fill","#ffffff").attr("font-size",14).attr("font-weight","bold")
            .text(`${Math.round(100*attributed/targets)}%`)
        center.append("text")
            .attr("text-anchor","middle").attr("dy","1.85em")
            .attr("fill","rgba(255,255,255,0.55)").attr("font-size",7)
            .attr("letter-spacing","0.06em")
            .text("ATTRIBUTED")
        return host
    }

    /* LE RENDU DU PANNEAU, EN UN SEUL ENDROIT.

       Récapitulatif et graphique ensemble, parce qu'ils lisent le même état. Les
       appeler séparément depuis deux endroits différents laisserait
       inévitablement un chemin où l'un est repeint sans l'autre — et un
       récapitulatif qui annonce cent cibles pendant que le graphique en montre
       trente est le défaut le plus coûteux de tous: il ne se remarque qu'en
       comparant les deux. */
    /* DÉMARRE LA BOUCLE D'ANIMATION SI NÉCESSAIRE. */
    startForestAnimation(){
        if(this.forestAnimationFrame!=null) return
        /* UN JETON PAR BOUCLE: le tick EST async (il ATTEND le worker), donc
           il peut se réveiller APRÈS un `stop` — ou après un `start` plus
           récent. Sans jeton, ce réveil remettrait un rAF: boucle relancée en
           double, deux avancées par frame. */
        const token=++this.forestAnimationToken
        const tick=async ()=>{
            const done=await this.advanceForestAnimation()
            if(token!==this.forestAnimationToken) return
            if(!done){
                this.forestAnimationFrame=requestAnimationFrame(tick)
            }else{
                this.forestAnimationFrame=null
            }
        }
        this.forestAnimationFrame=requestAnimationFrame(tick)
    }

    /* ARRÊTE LA BOUCLE D'ANIMATION. */
    stopForestAnimation(){
        /* LE JETON AVANT TOUT: le tick en vol doit voir le changement quand
           il se réveille, sinon son `requestAnimationFrame` final relance ce
           qu'on vient d'arrêter. */
        this.forestAnimationToken++
        if(this.forestAnimationFrame!=null){
            cancelAnimationFrame(this.forestAnimationFrame)
            this.forestAnimationFrame=null
        }
        /* LES SESSIONS DU WORKER SURVIVENT, ET C'EST VOLONTAIRE: le worker
           est TIRÉ — il ne calcule que sur `resume`, donc une animation
           arrêtée ne consomme rien, et les positions déjà calculées sont
           reprises au prochain démarrage au lieu de repartir du cercle. */
    }

    async renderForestOverview(){
        if(!this.forestPlot) return
        this.renderForestRecap()
        await this.renderForestPlot()
        /* AUCUNE CASE COCHÉE: RIEN À ANIMER.
           Le layout en cache appartient à la sélection précédente; le laisser
           tourner repeignait ses arbres en « points blancs » alors que la
           sélection est vide — un fantôme qui ne correspond à aucune case. */
        if(!this.forestSelected.size){
            this.stopForestAnimation()
            return
        }
        /* Force animation check on UPDATED layout (renderForestPlot creates new animated layout). */
        const cached=this.forestLayoutOf
        if(cached?.layout?.animating){
            this.startForestAnimation()
        }else{
            /* Fallback: si on a des graphes sélectionnés mais pas d'animation, forcer le mode animé. */
            if(this.forestSelected.size>0 && this.forestPlotBox){
                await this.renderForestPlot()  // recrée le layout animé
                const cached2=this.forestLayoutOf
                if(cached2?.layout?.animating){
                    this.startForestAnimation()
                }else{
                    this.stopForestAnimation()
                }
            }else{
                this.stopForestAnimation()
            }
        }
    }

    buildForestPlan(){
        const asked=Number(this.parameters.forestCharge)
        const charge=Number.isFinite(asked)&&asked>0?Math.abs(asked):0
        /* LE PLAN DE LIAISON, ET IL EST SÉPARÉ DU PLAN D'ATTRIBUTION.

           On ne peut pas prendre `this.plan`: ses briques viennent de la liste de
           gauche, et c'est précisément ce qu'on veut pouvoir ignorer. On bâtit
           donc un PLAN PROPRE à partir de la liste de droite — avec le même
           constructeur, donc les mêmes lectures, les mêmes diagnostics et les
           mêmes règles d'isotopes, sans rien réécrire.

           AUCUN ADDUCT ICI, et c'est délibéré: une référence sert à comparer des
           ÉCARTS de m/z, et un adduit porte une charge, pas un incrément de
           masse. `chargeAuto` est donc désactivé et les bornes mises à 0 — une
           brique de masse n'a pas de charge, et c'est le seul moyen d'éviter
           qu'un plan sans adduct hérite d'un `chargeSet` qui n'a aucun sens
           ici. */
        const groups=this.forestGroupList()
        let bricks=null
        const diagnostics=[]
        if(!groups.length){
            diagnostics.push("no group to link with: add one above, or the network has no reference")
        }
        if(this.loadedTable){
            try{
                bricks=buildPlan({
                    combining:groups,
                    ionising:[],
                    ratio:1,
                    chargeMin:0,chargeMax:0,
                    chargeAuto:false,
                    table:this.loadedTable
                })
                diagnostics.push(...bricks.diagnostics)
            }catch(error){
                /* UNE LISTE ILLISIBLE EST UNE PANNE DE LECTURE, pas de
                   physique: le panneau doit rester affichable et le dire, sinon
                   l'utilisateur croit que l'application est cassée alors que
                   c'est sa liste qui l'est. */
                diagnostics.push(`the groups to link could not be read: ${error.message}`)
                bricks=null
            }
        }else{
            diagnostics.push("the periodic table is still loading — no reference mass yet")
        }
        this.forestLinkPlan=bricks
        this.forestPlan=forestStandards(bricks??{items:[]},{charge})
        /* La liste des charges ATTEIGNABLES est affichée quand le champ est à 0,
           parce que c'est elle qui décide de la division: sans cette ligne,
           « 0 » se lirait « charge nulle » alors qu'il veut dire « celle du
           plan ». */
        if(this.forestChargeLabel){
            const derived=charge>0
                ?`${charge}+ assumed — the references are divided by ${charge}`
                :`from the plan: |z| in {${this.plan?.chargeSet?.join(", ")??"none"}}, `+
                 `references divided by the charge read there`
            this.forestChargeLabel.textContent=derived
            this.forestChargeLabel.title=charge>0
                ?"you pinned the charge; the plan's own window is ignored here"
                :"the plan decides, so the network follows the adduct lists"
        }
        return this.forestPlan
    }

    /* TEMPS 2 — LE GROS CALCUL, par le worker.

       Un worker et un noyau Rust, comme le crible: le thread principal reste
       libre pendant que l'arbre se construit, et le panneau peut afficher ce
       qu'il est en train de faire au lieu de figer.

       LE REPLI EST LE MÊME CALCUL. Si le wasm est absent ou périmé, ou si le
       worker tombe, on repasse par `growForest` — l'ORACLE du test de parité,
       donc exactement le même arbre, pas une approximation. Un repli « approché »
       laisserait deux physiques dans le programme, et celle qui répondrait serait
       celle qu'on ne testerait pas. */
    async growForestAsync(wave,standards,cut=0){
        const half=wave.size/2
        const x=new Float64Array(half)
        const y=new Float64Array(half)
        if(wave.core.length>=wave.size){
            for(let i=0;i<half;i++) x[i]=wave.core[i]
            for(let i=0;i<half;i++) y[i]=wave.core[i+half]
        }
        const points=new SortedPoints(x,y)
        /* LE NOYAU VEUT DES MASSES TRIÉES, et il ne les trie pas lui-même:
           payer un tri par appel serait le poste qu'il existe pour supprimer.
           `SortedPoints` est donc construit ICI et non au resolve — le réseau
           a ses propres réglages, il ne dépend pas du crible. */
        const tolerance=Number(this.parameters.forestTolerance)
        const degreeMax=Number(this.parameters.forestDegreeMax)
        const payload={params:{
            masses:Array.from(points.order.map(index=>points.x[index])),
            intensities:Array.from(points.order.map(index=>points.y[index])),
            standards:standards.masses,
            tolerance:Number.isFinite(tolerance)&&tolerance>0?tolerance:DEFAULT_LINK_TOLERANCE,
            /* LE DEGRÉ EST UN COMPTE, ET IL EST ARRONDI ICI, AU DERNIER ENDROIT
           AVANT LE NOYAU. C'est la seule ligne par où la valeur entre dans le
           calcul, donc elle ferme tous les chemins d'un coup: la saisie, la
           restauration de session, un appel programmatique.

           Pourquoi c'est nécessaire: le noyau borne un sommet par
           `degree_max as usize`, et Rust tronque vers zéro. Une valeur entre 0
           et 1 passe le test « > 0 » — donc les deux circuits croient tous deux
           qu'un plafond est demandé — puis tronque à 0. Et là les deux langages
           lisent ce 0 à l'opposé: `Some(0)` en Rust est un plafond de zéro, donc
           AUCUNE arête n'est gardée et le réseau ressort vide; `if(cap && …)`
           en JS voit un 0 falsy, donc le plafond est désactivé et toutes les
           arêtes sont gardées. Même réglage, réseau vide en wasm et réseau
           complet en repli JS.

           Le champ arrondit déjà à la saisie, ce qui est ce que voit l'utilisateur
           et ce qui évite d'afficher une valeur que le calcul n'utilise pas.
           Cette ligne est la DERNIÈRE garantie, pas la première. */
            degreeMax:Number.isFinite(degreeMax)&&degreeMax>0?Math.trunc(degreeMax):0,
            /* LA COUPURE PART AU NOYAU, et non au retour: c'est le noyau qui
               possède les poids triés, donc lui seul peut dire « prends les N
               meilleurs » sans les renvoyer d'abord pour être recoupés. */
            limit:Number.isFinite(cut)&&cut>0?cut:0
        }}
        let forest=null
        try{
            const answer=await computePool.run("attributionForest",payload)
            forest=answer?.forest??null
            if(!forest) throw new Error(answer?.fallback??"le noyau n'a rien rendu")
        }catch(error){
            /* LE MOTIF EST NOMMÉ, puis on retombe — comme pour le crible. */
            console.warn("[network] kernel unavailable, JS fallback:",error)
            forest=growForest(payload.params)
        }
        return {forest,points}
    }

    /* TEMPS 3 — LA LECTURE, et elle est FAITE ICI, pas dans le panneau.

       Le noyau rend des tableaux; l'écran veut des lignes. La conversion vit
       dans `forestComponents` — donc dans un fichier testable sans DOM — et le
       panneau ne fait que les peindre. C'est le découpage que
       `collectionReader.test.mjs` a établi pour la moitié DOM du programme. */
    async startForest({keepCut=false}={}){
        const run=++this.forestRun
        /* LA COUPURE EST UN RANG DE POIDS, PAS UNE INDICE DE COMPOSANT.

           Le noyau trie les candidats par erreur croissante, donc « garder les
           N premiers» et « garder les N meilleurs» sont la même chose — et c'est
           ce second sens qui a un sens physique. */
        if(!keepCut){
            for(const state of this.forestInputStates.values()){
                state.cut=0
                state.weights=[]
                state.suggestion=null
                state.cutAutomatic=false
            }
            for(let index=0;index<this.collectInputWaves().waves.length;index++)
                this.forestState(index).cut=0
        }
        this.forestBusy=true
        const {waves,skipped}=this.collectInputWaves()
        this.forestSkipped=skipped
        /* LE RÉSEAU NE DÉPEND PAS DU CRIBLE. On ne teste donc PAS `this.plan`
           (le plan d'ATTRIBUTION, construit au Resolve) : `buildForestPlan()`
           bâtit le sien à partir de la liste de droite, et il doit pouvoir
           répondre avant le premier Resolve. Garder sur `this.plan` faisait
           sortir `startForest` sans un mot quand une vague était branchée
           mais que le crible n'avait jamais tourné. */
        if(!waves.length){
            this.forests=[]
            this.forestComponents=[]
            this.forestErrors=["nothing to link: no XY wave is connected"]
            this.forestBusy=false
            this.renderForestButton(false)
            this.renderForest()
            return
        }
        this.renderForestButton(true)
        const standards=this.buildForestPlan()
        if(!standards.masses.length){
            /* AUCUNE RÉFÉRENCE EST UN CAS NORMAL, pas une panne: une liste de
               groupes vide, ou une table pas encore arrivée. Le panneau le dit
               et le bouton reste visible — c'est le même traitement que la
               sonde de masse, qui répond « loading… » au lieu de se taire. */
            this.forests=[]
            this.forestComponents=[]
            this.forestErrors=[...standards.diagnostics]
            this.forestBusy=false
            this.renderForest()
            this.renderForestButton(false)
            return
        }
        const forests=[]
        const components=[]
        const errors=[...standards.diagnostics]
        for(let i=0;i<waves.length;i++){
            if(run!==this.forestRun) return
            if(i>0) await new Promise(resolve=>setTimeout(resolve,0))
            if(run!==this.forestRun) return
            const wave=waves[i]
            const title=wave.metadata?.sourceName??wave.metadata?.sourceWave??wave.metadata?.title??`input ${i+1}`
            try{
                const state=this.forestState(i)
                const {forest,points}=await this.growForestAsync(wave,standards,state.cut)
                forests.push(forest)
                state.weights=forest.weights??[]
                state.suggestion=suggestWeightCut(state.weights)
                state.cutAutomatic=!!state.cut&&state.cut===state.suggestion?.index
                components.push({
                    title,
                    sourceWaveId:wave.metadata?.sourceWaveId,
                    points,
                    components:forestComponents(forest,standards)
                })
            }catch(error){
                /* UN SPECTRE QUI ÉCHOUE N'ARRÊTE PAS LES AUTRES. Un réseau
                   cassé est un résultat cassé, pas un nœud mort. */
                const message=error?.message??String(error)
                errors.push(`${title}: ${message}`)
                forests.push(null)
                components.push({title,points:null,components:[]})
            }
        }
        if(run!==this.forestRun) return
        /* LA COUPURE SUGGÉRÉE EST APPLIQUÉE TOUTE SEULE, ET UNE SEULE FOIS.

           C'est ce que faisait Igor: son `kruskal4mass` s'arrêtait sur son critère
           statistique, donc l'arbre qui en sortait était DÉJÀ coupé, et la
           marche sur la courbe servait à comprendre pourquoi — pas à la
           provoquer. Sans cela, un vrai spectre donne un réseau où presque tout
           est relié, et la liste des groupes n'apprend rien.

           Elle n'est appliquée que si le détecteur a trouvé une VRAIE marche
           (`index` strictement entre 0 et le nombre de liens): « aucune marche
           saillante » et « pas assez de liens » rendent le compte entier, donc
           la condition les écarte d'elle-même. */
        if(await this.autoApplyForestCut(keepCut)){
            return
        }
        this.forests=forests
        this.forestComponents=components
        this.forestErrors=errors
        /* NOUVEAU RÉSEAU = NOUVELLES RANGES: on efface la sélection, les merges,
           les racines choisies et les copies. Un merge ou une copie est une
           opération JS par-dessus le réseau du noyau: un nouveau « Grow
           network » régénère l'état brut. */
        for(const state of this.forestInputStates.values()){
            state.selected.clear()
            state.merges.clear()
            state.treeState.clear()
            state.duplicates=[]
            state.duplicateSerial=-1
            state.activeRank=null
        }
        this.renderForestButton(false)
        this.forestBusy=false
        this.renderForest()
    }

    /* LA COUPURE AUTOMATIQUE, ET ELLE EST UN SECOND PASSAGE.

       Le noyau rend la courbe ENTIÈRE même quand il est coupé — c'est elle qui
       montre où l'on coupe — donc il faut d'abord le calculer pour connaître la
       marche, puis le recalculer pour l'appliquer. Deux appels au noyau, donc:
       le second est le seul qui publie, et il est marqué `keepCut` pour ne pas
       boucler.

       On ne l'économiserait qu'en rejouant seulement l'union-find sur la courbe
       déjà rendue; le noyau ne rend pas son état interne, et surtout ce
       chemin-là ne serait testé que par lui-même. Deux appels, c'est le prix
       d'un seul chemin de calcul. */
    async autoApplyForestCut(keepCut){
        if(keepCut) return false
        let changed=false
        for(const state of this.forestInputStates.values()){
            const suggestion=state.suggestion
            const weights=state.weights??[]
            if(!suggestion||!(suggestion.index>0&&suggestion.index<weights.length)) continue
            state.cut=suggestion.index
            state.cutAutomatic=true
            changed=true
        }
        if(!changed) return false
        /* ON SE SOUVIENT QUE C'EST LE PROGRAMME QUI A COUPÉ, parce que la ligne
           du dessous le dira. Écrire « coupure à la marche détectée » sans dire
           qui l'a posée laisserait croire que l'utilisateur l'a choisie — et il
           vient de le voir apparaître. */
        await this.startForest({keepCut:true})
        return true
    }

    /* LE BOUTON PENDANT LE CALCUL, et il le dit sur lui-même.

       Un bouton qu'on peut recliquer pendant qu'il travaille fait planter
       le nœud si le calcul est lent, et un bouton muet laisse croire qu'un
       second appui serait sans effet — les deux sont le même défaut, vu
       d'endroits différents. */
    renderForestButton(busy){
        const button=this.forestButton
        if(!button) return
        button.textContent=busy?"growing…":"Grow network"
        button.disabled=!!busy
        button.style.opacity=busy?"0.6":"1"
        button.title=busy
            ?"building the minimum spanning forest — the worker is on it"
            :"link the measured peaks whose m/z gap matches a reference mass"
    }

    /* LE CURSEUR, GLISSÉ, ET L'ARBRE RECALCULÉ AU RELÂCHEMENT.

       Le calcul est refait à chaque relâchement, jamais pendant le glissement:
       un noyau par pixel déplacé transformerait un geste de lecture en calcul
       de plusieurs secondes. Pendant le geste on ne dessine que le trait — ce
       qui est instantané — et le panneau ne change de contenu qu'à la fin.

       LE GESTE EST UN CLICK, PAS UN DRAG, et c'est délibéré: sur une courbe de
       cinq mille points, viser un rang au pixel près est faisable; viser une
       VALEUR au pixel près, non. Un glissement ajoute donc de la précision et
       retire de la certitude — et l'utilisateur voit où il coupe. */
    /* LA GÉOMÉTRIE DE LA COURBE, CALCULÉE UNE SEULE FOIS, POUR LES DEUX SENS.

       Dessiner et lire sont deux conversions inverses de la même chose, et
       elles doivent employer les mêmes nombres. Écrites chacune de leur côté,
       elles divergent — et c'est un curseur décalé: la marge de gauche vaut
       10 % dans le dessin, elle doit valoir 10 % dans le curseur.

       L'ERREUR QU'ELLE RÉPARE: `rankAt` mélangeait des FRACTIONS et des
       PIXELS dans une même expression — `box.width - forestPlotLeft`, où
       `forestPlotLeft` vaut 0.10 sans unité. Le résultat ne mesurait rien, le
       long « usable » se simplifiait en à-peu-près la largeur totale, et le
       curseur ignorait la marge: en décalé d'un maximum à gauche, exact au
       bord droit, donc un décalage qui BOUGE — qui se lit comme un bug, pas
       comme une imprécision.

       LA BOÎTE EST LA ZONE DE FOND ET PAS LA BORDURE: le bitmap n'occupe que
       le content box, alors que `getBoundingClientRect()` rend le border box.
       Mesurer depuis celui-là ajoute l'épaisseur de la bordure à l'origine —
       un pixel — et emploie une largeur qui n'est pas celle du dessin. */
    forestCurveGeometry(){
        const canvas=this.forestCanvas
        if(!canvas) return null
        const rect=canvas.getBoundingClientRect()
        const width=Math.max(80,Math.round(canvas.clientWidth||rect.width))
        const height=Math.max(80,Math.round(canvas.clientHeight||rect.height))
        const left=this.forestPlotLeft*width
        const usable=Math.max(1,width-left-this.forestPlotRight*width)
        return {rect,width,height,left,usable,x0:rect.left+(canvas.clientLeft??0)}
    }

    wireForestCursor(){
        const canvas=this.forestCanvas
        if(!canvas) return
        let dragging=false
        const rankAt=event=>{
            const weights=this.forestWeights
            if(!weights?.length) return null
            /* L'INVERSE EXACT DE `xOf`, ET RIEN D'AUTRE: mêmes marges, même
               largeur, même unité, lues à l'endroit même où le dessin les lit.
               C'est ce partage qui empêche les deux de diverger — une seconde
               écriture du calcul reprendrait aussitôt le décalage. */
            const geometry=this.forestCurveGeometry()
            if(!geometry) return null
            const along=(event.clientX-geometry.x0-geometry.left)/geometry.usable
            return Math.round(Math.max(0,Math.min(1,along))*(weights.length-1))
        }
        canvas.addEventListener("pointerdown",event=>{
            if(!this.forestWeights?.length) return
            dragging=true
            canvas.setPointerCapture?.(event.pointerId)
            const rank=rankAt(event)
            if(rank!==null) this.drawForestCurve(rank)
        })
        canvas.addEventListener("pointermove",event=>{
            if(!dragging) return
            const rank=rankAt(event)
            if(rank!==null) this.drawForestCurve(rank)
        })
        const finish=event=>{
            if(!dragging) return
            dragging=false
            const rank=rankAt(event)
            if(rank!==null) this.setForestCut(rank)
        }
        canvas.addEventListener("pointerup",finish)
        canvas.addEventListener("pointercancel",()=>{ dragging=false })
        canvas.addEventListener("dblclick",()=>this.applySuggestedCut())
    }

    /* APPLIQUER UNE COUPURE, et c'est un NOUVEAU CALCUL COMPLET.

       La coupure ne se dessine pas: elle se reconstruit par-dessus le même
       trié, donc Kruskal doit repasser. On pourrait s'économiser ce calcul en
       rejouant seulement l'union-find, mais le noyau ne rend pas son état
       interne — et un « mode rapide » qui ne serait testé que par lui-même
       finirait par diverger du chemin normal. Le coût est celui d'un appel de
       plus, et le noyau est fait pour ça. */
    async setForestCut(rank){
        if(this.forestBusy) return
        this.forestCut=Math.max(1,Math.round(rank))
        /* ICI C'EST L'UTILISATEUR, même s'il reprend la suggestion par un
           double-clic: la ligne du dessous dira qu'il l'a posée lui-même, et
           non que le programme l'a trouvée. */
        this.forestCutAutomatic=false
        await this.startForest({keepCut:true})
    }

    /* LA COUPURE SUGGÉRÉE, et elle s'applique en UN geste.

       Le bouton n'est pas « appliquer la suggestion » mais le double-clic sur
       la courbe: couper est un réglage, et un réglage se pose là où se lit la
       chose qu'il règle. Le bouton, lui, reste « Grow network ». */
    applySuggestedCut(){
        if(!this.forestSuggestion) return
        this.setForestCut(this.forestSuggestion.index)
    }

    /* LES MARGES DU DESSIN, et elles sont SUR LE NŒUD, pas dans le dessin.

       Le curseur doit convertir un pixel en rang, et cette conversion doit
       employer les mêmes marges que le tracé. Les garder dans une variable
       d'instance plutôt que dans le corps du dessin, c'est la seule façon que
       les deux ne divergent pas — et un curseur décalé d'une marge se lit
       comme un calcul faux, pas comme un graphique mal aligné. */
    forestPlotLeft=0.10
    forestPlotRight=0.01

    /* LE CODE COULEUR, ET CE SONT LES COULEURS DE L'APPLICATION.

       Rien n'est inventé ici. Le vert est l'accent lime des dossiers
       (`--accent`, `rgba(172,255,47,·)`), le blanc est le texte (`--text`), le
       bleu est celui des listes ionisantes et du champ de sonde
       (`rgba(120,180,255,·)`). Le rouge ne vient pas de la palette — c'est le
       seul ajout, et il est justifié : il ne sert qu'à montrer ce que la
       coupure a JETÉ, donc il doit être la seule couleur que le reste du
       panneau n'emploie pas.

       LA RÉPARTITION: la DONNÉE est verte, la DÉCISION est bleue, ce qui est
       ÉLIMINÉ est rouge. Trois rôles, trois couleurs, et aucune n'est
       ambivalente — un trait qui change de couleur selon qu'on l'a choisi ou
       suggéré serait illisible. */
    forestColors={
        curve:"#aef22e",           // --accent, le lime des dossiers
        suggestion:"#dfe6ee",      // --text, le blanc des libellés
        cut:"#78b4ff",             // rgba(120,180,255), les listes ionisantes
        discarded:"#d9534f",       // ce que la coupure a jeté
        wash:"rgba(217,83,79,0.10)"
    }

    /* LE DESSIN, et il ne dépend que du NŒUD.

       Tout ce qu'il lui faut — la courbe, la coupure en cours, celle que le
       détecteur suggère — vit sur le nœud. Il n'a donc aucun état propre, et un
       redessin demandé par un réglage ne peut pas afficher la courbe d'un ancien
       calcul: il n'y a rien d'autre à afficher. */
    drawForestCurve(dragRank=null){
        const canvas=this.forestCanvas
        if(!canvas) return
        const weights=this.forestWeights??[]
        const ratio=window.devicePixelRatio??1
        /* LA MÊME GÉOMÉTRIE QUE LE CURSEUR — c'est le principe de la méthode:
           largeur, marge et origine se lisent UNE fois, et le trait comme la
           croix s'en servent tous les deux. */
        const geometry=this.forestCurveGeometry()
        if(!geometry) return
        const {width,height,left,usable}=geometry
        /* LE CANVAS EST MIS À L'ÉCHELLE DU DISPOSITIF, sinon la courbe est
           floue sur tout écran à haute densité — et une courbe floue fait poser
           le curseur au mauvais pixel. */
        if(canvas.width!==Math.round(width*ratio)||canvas.height!==Math.round(height*ratio)){
            canvas.width=Math.round(width*ratio)
            canvas.height=Math.round(height*ratio)
        }
        const ctx=canvas.getContext("2d")
        ctx.setTransform(ratio,0,0,ratio,0,0)
        ctx.clearRect(0,0,width,height)
        if(!weights.length){
            ctx.fillStyle="rgba(255,255,255,0.45)"
            ctx.font="11px system-ui, sans-serif"
            ctx.textAlign="center"
            ctx.fillText("no link yet — press Grow network",width/2,height/2)
            return
        }
        /* (largeur, marge et course: forestCurveGeometry, au-dessus) */
        /* L'ÉCHELLE LOG, ET LE PLANCHER N'EST PAS UN DÉTAIL DE DESSIN.

           Les erreurs vont de 1e-7 à 1 Da: six ordres de grandeur, donc une
           échelle linéaire écraserait tout le bas de la courbe — et le bas est
           justement ce qui distingue un lien crédible d'un lien au hasard. Le
           plancher est le plus petit poids NON NUL, ramené d'un cran: un zéro
           exact n'a pas de logarithme, et le plateau du FT-ICR doit quand même se
           voir — au plancher, ce qui est honnête plutôt que flatteur. */
        const positive=weights.filter(weight=>Number.isFinite(weight)&&weight>0)
        /* Math.min(...array) et Math.max(...array) éclatent le tableau en
           arguments individuels: au-delà de quelques dizaines de milliers de
           points, le moteur JS lève « RangeError: too many function arguments ».
           On parcourt donc le tableau en boucle, sans limite d'arguments. */
        let smallest=Infinity
        for(const w of positive){ if(w<smallest) smallest=w }
        if(!positive.length) smallest=1e-6
        const floor=smallest/10
        let top=-Infinity
        for(const w of positive){ if(w>top) top=w }
        if(!positive.length||smallest*10>top) top=smallest*10
        const decades=Math.max(1,Math.log10(top/floor))
        const yOf=weight=>{
            const value=Number.isFinite(weight)&&weight>0?weight:floor
            return height-3-((Math.log10(Math.max(value,floor))-Math.log10(floor))/decades)*(height-6)
        }
        const xOf=rank=>left+(weights.length<2?usable/2:(rank/(weights.length-1))*usable)
        /* LE TRACE, en DEUX PASSES, et c'est ce qui rend la coupure lisible.

           La courbe est tracée d'abord en vert jusqu'à la coupure, puis en rouge
           au-delà — donc on VOIT ce que le réseau a refusé, sans avoir à lire un
           nombre. Un trait d'une seule couleur obligeait à compter les points,
           et un remplissage de la moitié gardée colorait le graphique entier.

           Le pas s'adapte à la largeur: au-delà de deux points par pixel, on en
           saute. Cela change l'allure, jamais le classement — donc jamais la
           coupure, ni le curseur, qui travaillent sur `weights` et pas sur ce qui
           est tracé. */
        const cut=this.forestDrawCut??this.forestCut??weights.length
        const kept=Math.max(0,Math.min(cut,weights.length))
        /* LE LAVAGE ROUGE, avant les traits: il doit passer SOUS la courbe,
           sinon il l'efface — et c'est la courbe qu'on vient lire. */
        if(kept<weights.length){
            const x=xOf(kept)
            ctx.fillStyle=this.forestColors.wash
            ctx.fillRect(x,0,width-x,height)
        }
        const stride=Math.max(1,Math.ceil(weights.length/usable))
        const strokeRange=(from,to,color)=>{
            if(!(to>from)) return
            ctx.strokeStyle=color
            ctx.lineWidth=1
            ctx.beginPath()
            let first=true
            for(let rank=from;rank<to;rank+=stride){
                const x=xOf(rank)
                const y=yOf(weights[rank])
                if(first){ ctx.moveTo(x,y); first=false }
                else ctx.lineTo(x,y)
            }
            /* LE DERNIER POINT DE LA PASSE EST DESSINÉ QUOI QU'IL ARRIVE: sans
               lui la courbe s'arrête un cran avant sa fin, et la fin est
               justement la partie qui regarde le texte — « ces liens-là, on ne
               les croit pas ». */
            const x=xOf(to-1)
            const y=yOf(weights[to-1])
            if(first) ctx.moveTo(x,y)
            else ctx.lineTo(x,y)
            ctx.stroke()
        }
        strokeRange(0,kept,this.forestColors.curve)
        strokeRange(kept,weights.length,this.forestColors.discarded)
        this.drawForestMarks(ctx,{xOf,yOf,width,height,left,usable})
    }

    /* LES MARQUES: LA COUPURE, ET LA MARCHE SUGGÉRÉE.

       Deux traits et non un, parce que ce sont deux choses: le trait VERT est ce
       que le curseur a choisi, le CERCLE est ce que le détecteur proposerait. Ils
       se confondent quand l'utilisateur accepte la suggestion — et c'est la
       bonne nouvelle, pas un défaut: la ligne verte s'est posée exactement là où
       l'algorithme voyait la même marche. */
    drawForestMarks(ctx,{xOf,yOf,width,height,left,usable}){
        const weights=this.forestWeights??[]
        const suggestion=this.forestSuggestion
        const cut=this.forestDrawCut??this.forestCut??weights.length
        /* LE CERCLE, D'ABORD, POUR QU'IL RESTE VISIBLE SOUS LE TRAIT. */
        if(suggestion&&suggestion.index<weights.length&&suggestion.index>0){
            const x=xOf(suggestion.index)
            const y=yOf(weights[suggestion.index])
            ctx.strokeStyle=this.forestColors.suggestion
            ctx.lineWidth=1.5
            ctx.beginPath()
            ctx.arc(x,y,5,0,2*Math.PI)
            ctx.stroke()
        }
        if(cut>0&&cut<weights.length){
            const x=xOf(cut)
            ctx.strokeStyle=this.forestColors.cut
            ctx.lineWidth=1.5
            ctx.beginPath()
            ctx.moveTo(x,0)
            ctx.lineTo(x,height)
            ctx.stroke()
        }
        /* LES GRADUATIONS, deux en suffisent: le nombre de liens, et l'ordre de
           grandeur de l'erreur. Un axe de plus serait de l'encre pour rien — le
           lecteur veut savoir « combien » et « à quel niveau », pas lire une
           échelle logarithmique entière. */
        ctx.fillStyle="rgba(255,255,255,0.55)"
        ctx.font="9px system-ui, sans-serif"
        ctx.textAlign="left"
        ctx.fillText(`${weights.length}`,left,height-1)
        ctx.textAlign="right"
        ctx.fillText(`${weights.length-1}`,width-this.forestPlotRight*width,height-1)
        ctx.textAlign="left"
        ctx.fillText(this.forestCurveTopLabel??"",left+1,9)
    }

    /* LA LISTE DES GROUPES DE LIAISON, et elle est le MIROIR de celle de gauche.

       Même cadre, même police, même bouton de suppression: une liste qu'on lit
       différemment des deux côtés de l'écran ferait douter le lecteur sur ce qui
       est réglé où. Trois colonnes disparaissent, et c'est le fond de la
       différence:

       — `min`/`max` n'ont pas de sens ici. Une référence sert à comparer des
         écarts, pas à compter des occurrences: borner un lien à « au moins
         deux » n'aurait aucun effet, donc une case qui n'en a pas est une case
         qui ment.
       — `ratio` non plus, dans la forme où il est présenté à gauche. Il
         ouvrirait les isotopes d'un groupe, donc il changerait la liste de
         liens — or c'est ici que la liste EST le réglage. Un isotope
         supplémentaire ne se règle pas dans une case de la ligne: il s'ajoute
         comme une ligne, avec son nom.

       La ligne est donc formule + suppression, et les DEUX blocs isotopiques
       possibles d'un même groupe apparaissent en dessous, comme à gauche: c'est
       ce qui dit si « 13C » a été écrit ou si le groupe n'en a qu'un. */
    forestGroupList(){
        /* `readGroups` est la MÊME lecture que celle de gauche, donc une
           session ancienne — qui portait une chaîne — se relit ici sans
           migration. Elle donne aussi les défauts par groupe, et ces défauts
           n'ont aucun effet: ils servent à `buildPlan`, qui a besoin d'un
           `{min,max,ratio}` même quand personne ne les saisit. */
        return this.readGroups(this.parameters.forestGroups,"combining")
    }

    renderForestGroupTable(){
        const table=this.forestGroupTable
        if(!table) return
        table.rows.replaceChildren()
        const groups=this.forestGroupList()
        if(!groups.length){
            const empty=CE("div",{},["— no group to link with —"])
            stylize(empty,{fontSize:"0.8em",opacity:"0.5",padding:"2px"})
            table.rows.appendChild(empty)
            return
        }
        groups.forEach((entry,index)=>{
            table.rows.appendChild(this.drawForestGroupRow(entry,index))
        })
    }

    drawForestGroupRow(entry,index){
        const row=CE("div",{},[])
        stylize(row,{
            display:"grid",gap:"3px",alignItems:"center",
            gridTemplateColumns:"1fr 1.6em"
        })
        const name=CE("span",{},[String(entry.group)])
        stylize(name,{
            fontSize:"0.85em",fontFamily:"monospace",overflow:"hidden",
            textOverflow:"ellipsis",whiteSpace:"nowrap"
        })
        name.title=entry.group
        row.appendChild(name)
        const remove=CE("button",{type:"button",title:"Stop using this group to link"},["✕"])
        stylize(remove,{
            fontSize:"0.8em",lineHeight:"1",padding:"2px",cursor:"pointer",
            color:"inherit",background:"rgba(255,255,255,0.08)",
            border:"1px solid rgba(255,255,255,0.15)",borderRadius:"2px"
        })
        remove.addEventListener("click",()=>{
            const groups=this.forestGroupList()
            if(!groups[index]) return
            groups.splice(index,1)
            this.commitForestGroups(groups)
        })
        row.appendChild(remove)
        /* LES BLOCS ISOTOPIQUES, sur la rangée du dessous et en pleine largeur,
           comme à gauche. Sans eux, écrire « 13C » ne se distinguerait pas d'une
           coquille: le groupe le plus probable serait pris, silencieusement. */
        const blocks=this.forestIsotopeBlocks(index)
        const listing=CE("div",{},[
            blocks.length
                ? blocks.map(block=>`${block.notation} ${block.mass.toFixed(4)}`).join("  ·  ")
                : "— no isotope block —"
        ])
        stylize(listing,{
            gridColumn:"1 / -1",minWidth:0,
            fontSize:"0.72em",fontFamily:"monospace",opacity:"0.72",
            paddingTop:"1px",paddingBottom:"3px",lineHeight:"1.5",
            wordBreak:"break-word",textAlign:"left"
        })
        listing.title=blocks.length
            ? blocks.map(block=>`${block.notation} — ${block.mass.toFixed(4)} Da`).join("\n")
            : "this group produced no mass: check its spelling"
        row.appendChild(listing)
        return row
    }

    /* LES BRIQUES D'UNE LIGNE DE LIAISON, lues sur le plan DE LIAISON.

       `this.plan` est le plan d'attribution et ne dit rien de cette liste;
       lire ses briques ici afficherait les groupes de gauche sous la liste de
       droite — c'est-à-dire l'erreur exacte que la liste autonome existe pour
       éviter. */
    forestIsotopeBlocks(index){
        const key=`combining#${index}`
        const source=this.forestLinkPlan?.combinables??[]
        return source
            .filter(block=>block.groupIndex===key)
            .map(block=>({
                notation:prettyNotation(block.notation),
                key:block.key,
                mass:block.atomicMass
            }))
    }

    /* AJOUTER OU RETIRER UN GROUPE DE LIAISON.

       Le réseau n'est PAS relancé: une liste de groupes change les masses de
       référence, donc elle change l'arbre — mais l'arbre ne se lit qu'après un
       « Grow network », comme le reste du panneau. Relancer ici viderait la
       courbe et la liste à chaque frappe, et l'utilisateur verrait un panneau
       clignoter au lieu de voir sa liste.

       Le réseau reste donc marqué comme à recalculer, ce qui est exactement ce
       que le nœud sait dire. */
    commitForestGroups(groups){
        this.parameters.forestGroups=groups
        /* PAS DE RENDU ICI: `refreshForestPlan` repeint déjà la table, mais
           APRÈS `buildForestPlan` — donc avec les bons `groupIndex`. Un
           `renderForestGroupTable` ici peindrait avec l'ancien plan (blocs
           isotopiques décalés), puis serait écrasé par le rendu juste après:
           du travail DOM pour un état que personne ne voit. */
        this.refreshForestPlan()
    }

    addForestGroup(value){
        const text=String(value??"").trim()
        if(!text) return
        const groups=this.forestGroupList()
        groups.push({group:text})
        this.commitForestGroups(groups)
        if(this.forestGroupInput) this.forestGroupInput.value=""
    }
    /*   il rend le résultat. Les réglages y sont parce qu'ils bornent l'arbre, et
       ils sont donc dans la même colonne que lui — mais le LECTEUR est le
       bouton, la courbe et la liste, pas les cases. */
    /* LE PANNEAU DU RÉSEAU, et il ne fait qu'une chose de plus que le gauche:
       il rend le résultat. Les réglages y sont parce qu'ils bornent l'arbre, et
       ils sont donc dans la même colonne que lui — mais le LECTEUR est le
       bouton, la courbe et la liste, pas les cases.

       L'ORDRE EST CELUI DE LA DÉCISION: d'abord QUOI relier, ensuite À QUELLE
       PRÉCISION, enfin COMBIEN de liens. C'est l'ordre dans lequel on se pose
       les questions, et il place la liste juste au-dessus des bornes comme tu
       l'as demandé. */
    forestLinkTable(content,label){
        const box=CE("div",{className:"an-group-table"},[])
        const caption=CE("div",{className:"an-caption"},[label])
        const rows=CE("div",{className:"an-group-rows"},[])
        stylize(caption,{fontSize:"0.8em",opacity:"0.85"})
        stylize(box,{
            display:"flex",flexDirection:"column",gap:"3px",
            padding:"5px 6px 6px",
            border:"1px solid rgba(255,255,255,0.14)",borderRadius:"4px",
            background:"rgba(255,255,255,0.025)",
            marginBottom:"8px"
        })
        /* LE TITRE DIT À QUOI ÇA SERT, parce que deux listes de groupes sur un
           même écran ne se devinent pas: celle de gauche décide des FORMULES,
           celle-ci des LIENS. */
        caption.title="The masses used to link two measured peaks. Independent of the combining groups: link on CH2 only while attributing with the full set"
        box.append(caption,rows)
        content.appendChild(box)
        return {box,rows}
    }

    setupForestPanel(){
        if(!this.forestAccordion) return
        const content=this.forestAccordion.DOMelt.content
        content.replaceChildren()
        this.forestAccordion.setSizingMode("content")
        /* LE GRAPHE N'EST PLUS ICI: il vit dans sa fenêtre centrale.
           Il est repeint par `renderForest()`, qui est le seul endroit où l'état
           du réseau change. */
        stylize(content,{
            display:"grid",
            "grid-template-columns":"minmax(0, 1fr)",
            padding:"4px",
            gap:"4px"
        })
        /* LA LISTE D'ABORD: le champ d'ajout, puis le cadre, comme à gauche où
           le champ est AU-DESSUS de sa liste et non à côté — les deux se lisent
           ensemble parce qu'ils font deux gestes différents. */
        this.forestGroupInput=this.field(content,
            "Add a group to link",
            "",
            {onCommit:(value)=>this.addForestGroup(value)},
            "CH2, NH, O, 13C... Adds one row to the table below. Enter applies it. This list is INDEPENDENT of the combining groups on the left: it decides what links peaks, not what formulas are attributed"
        )
        this.forestGroupTable=this.forestLinkTable(content,"Groups to link")
        this.renderForestGroupTable()

    /* LES TROIS RÉGLAGES SUR DEUX RANGÉES, parce qu'ils vont par paires.

           La fenêtre et le plafond sont tous deux des bornes de l'arbre, et les
           poser l'un sous l'autre les ferait passer pour une hiérarchie. La
           charge vient ensuite: elle se déduit du plan le plus souvent, donc
           elle est lisible et rarement saisie. */
        const bounds=CE("div",{className:"an-row"},[])
        stylize(bounds,{
            display:"grid",
            "grid-template-columns":"1fr 1fr",
            gap:"6px",
            "align-items":"start"
        })
        content.appendChild(bounds)
        this.forestToleranceInput=this.field(bounds,"Link window (Da)",this.parameters.forestTolerance,{
            tag:"number",
            onCommit:(raw)=>this.commitForestNumber("forestTolerance",raw,0,100)
        },"How close two peaks must be to a reference mass to be linked. Igor used 0.5 as a constant; here it is a setting, because it is a geometry and not a physics")
        this.forestDegreeMaxInput=this.field(bounds,"Max degree",this.parameters.forestDegreeMax,{
            tag:"number",
            onCommit:(raw)=>this.commitForestNumber("forestDegreeMax",raw,0,8,true)
        },"How many links one peak may hold. 0 = no limit (Igor's GrowForest); 2 gives a chain, Igor's GrowReticles")
        this.forestChargeInput=this.field(content,"Charge (0 = the plan's)",this.parameters.forestCharge,{
            tag:"number",
            onCommit:(raw)=>this.commitForestNumber("forestCharge",raw,0,8)
        },"The reference masses are divided by this charge, because a gap of m/z shrinks as the charge grows. Igor compared masses to m/z gaps, which is only right for 1+")
        this.forestChargeLabel=CE("div",{className:"an-charges"},[])
        stylize(this.forestChargeLabel,{fontSize:"0.8em",lineHeight:"1.35"})
        content.appendChild(this.forestChargeLabel)
        /* LE BOUTON, et il EST UN BOUTON, pas un réglage.

           Le réseau est le calcul le plus long du nœud — un crible sur 10 000
           pics — et il ne se lance ni à la frappe ni au resolve: le resolve
           appartient à l'attribution, qui a ses propres sorties. Relancer le
           crible parce qu'on a changé la fenêtre de lien serait du travail
           payé pour un résultat identique, et faire du réseau un effet de bord
           du crible lierait deux questions qui se répondent séparément. */
        this.forestButton=CE("button",{type:"button"},["Grow network"])
        stylize(this.forestButton,{
            fontSize:"0.85em",padding:"3px 10px",cursor:"pointer",
            color:"inherit",background:"rgba(255,255,255,0.08)",
            border:"1px solid rgba(255,255,255,0.2)",borderRadius:"3px"
        })
        this.forestButton.addEventListener("click",()=>this.startForest())
        content.appendChild(this.forestButton)
        /* SELECTION DES ARBRES.
        
           La sélection se fait par la case à cocher de chaque ligne; cette
           rangée ne garde que les actions globales et le mode de layout. */
        const selectionRow=CE("div",{className:"an-row"},[])
        stylize(selectionRow,{
            display:"grid",
            "grid-template-columns":"auto auto auto auto",
            gap:"6px",
            "align-items":"center"
        })
        content.appendChild(selectionRow)
        this.forestSelectAllBtn=CE("button",{type:"button",title:"Check every tree"},["Check all"])
        stylize(this.forestSelectAllBtn,{fontSize:"0.8em",padding:"2px 8px",cursor:"pointer"})
        this.forestSelectAllBtn.addEventListener("click",()=>this.setForestCheckedForAll(true))
        selectionRow.appendChild(this.forestSelectAllBtn)
        this.forestDeselectAllBtn=CE("button",{type:"button",title:"Uncheck every tree"},["Uncheck all"])
        stylize(this.forestDeselectAllBtn,{fontSize:"0.8em",padding:"2px 8px",cursor:"pointer"})
        this.forestDeselectAllBtn.addEventListener("click",()=>this.setForestCheckedForAll(false))
        selectionRow.appendChild(this.forestDeselectAllBtn)
        /* LE MERGE, ET IL NE S'ALLUME QU'À PLUSIEURS ARBRES.
           Fusionne les arbres dessinés (les sélectionnés) en chaîne du plus
           grand au plus petit, en reliant leurs racines par leur différence
           stoichiométrique — brique ajoutée au plan si elle n'existe pas.
           La grille repart avec les positions courantes: seul le segment
           ajouté tire, les arbres existants ne repartent pas du cercle. */
        this.forestMergeBtn=CE("button",{type:"button",title:"Merge the selected trees, biggest first: link their roots by stoichiometric difference"},[ "Merge"])
        stylize(this.forestMergeBtn,{fontSize:"0.8em",padding:"2px 8px",cursor:"pointer"})
        this.forestMergeBtn.addEventListener("click",async ()=>{
            this.forestMergeBtn.disabled=true
            this.forestMergeBtn.textContent="merging…"
            try{
                const error=await this.mergeSelectedForests()
                if(error&&this.forestReadout) this.forestReadout.textContent=error
            }finally{
                this.forestMergeBtn.disabled=false
                this.forestMergeBtn.textContent="Merge"
            }
        })
        selectionRow.appendChild(this.forestMergeBtn)
        /* ATTRIBUER TOUTES LES RACINES, même les arbres non sélectionnés.
           Le crible est mémoïsé par graphe: ce bouton ne fait donc que le
           premier passage, et les lignes affichent ensuite leur formule. */
        this.forestAttributeAllBtn=CE("button",{
            type:"button",
            title:"Compute the root formula of every tree (the selected ones are published as Formula Collections)"
        },["Attribute all roots"])
        stylize(this.forestAttributeAllBtn,{
            fontSize:"0.8em",padding:"2px 8px",cursor:"pointer"
        })
        this.forestAttributeAllBtn.addEventListener("click",async()=>{
            this.forestAttributeAllBtn.disabled=true
            const label=this.forestAttributeAllBtn.textContent
            this.forestAttributeAllBtn.textContent="attributing…"
            try{
                for(const batch of this.forestGraphs??[]){
                    for(const graph of batch.graphs??[]) await this.attributeTree(graph)
                }
                this.renderForestList()
                this.renderForestOverview()
            }finally{
                this.forestAttributeAllBtn.disabled=false
                this.forestAttributeAllBtn.textContent=label
            }
        })
        selectionRow.appendChild(this.forestAttributeAllBtn)
        /* LA FORMULE DE LA RACINE, ET ELLE EST FACULTATIVE.
        
           Vide, elle laisse le Probe choisir la meilleure lecture de la masse
           de la racine. Écrite, elle devient la formule imposée de l'arbre
           actif; on peut aussi cliquer une lecture du Probe pour la poser. */
        this.forestRootFormulaInput=this.field(content,"Root formula","",{
            onCommit:(raw)=>this.commitForestRootFormula(raw)
        },"Formula attributed to the root of the active tree. Empty: best Probe reading. Click a Probe reading to use it.")
        /* LA COURBE DES POIDS, et c'est ELLE qui rend le résultat lisible.

           Une liste de composants dit QUOI il reste, mais pas POURQUOI on a
           arrêté là: sans la courbe, un groupe de trois pics et un groupe de
           quatorze se lisent de la même façon. La courbe est l'argument — les
           erreurs des liens, triées — et le curseur est la décision.

           Un `<canvas>` 2D, et non le Plot2D du programme: ce n'est pas une
           trace de spectre mais un profil en échelle log avec un curseur, et
           Plot2DWebGL dessine des séries sur des axes, pas une distribution
           d'ordres de grandeur. Le réutiliser ici coûterait plus de code caché
           qu'il n'y en a dans un canvas, et il ne gère pas le glissement du
           curseur. */
        this.forestCanvas=CE("canvas",{className:"an-forest-curve"},[])
        stylize(this.forestCanvas,{
            width:"100%",height:"150px",display:"block",
            background:"rgba(255,255,255,0.04)",
            border:"1px solid rgba(255,255,255,0.15)",
            borderRadius:"3px",cursor:"crosshair",touchAction:"none"
        })
        content.appendChild(this.forestCanvas)
        this.forestCurveLabel=CE("div",{className:"an-forest-label"},[])
        stylize(this.forestCurveLabel,{fontSize:"0.75em",lineHeight:"1.35",opacity:"0.85"})
        content.appendChild(this.forestCurveLabel)
        this.wireForestCursor()
        /* LA LECTURE, et elle est RENDUE TOUTE SEULE quand elle arrive.

           `forest.js` fait la conversion ligne par ligne et `componentLine` la
           met en forme; le panneau ne connaît ni le noyau ni les tableaux, donc
           il ne peut pas se tromper de numérotation — celle que le noyau a
           fixée. */
        /* LA LISTE EST UNE TABLE VIRTUALISÉE, SANS EN-TÊTE.
           `VirtualTable` possède le scroll et recycle les lignes; les colonnes
           restent propres à l'arbre et sont remplies par `drawForestTreeRow`. */
        this.forestTreeTable=new VirtualTable({
            rowHeight:AttributionForestMethods.FOREST_ROW_HEIGHT,
            columns:this.forestTreeColumns(),
            rows:[],
            showHeader:true,
            fixedHeight:false,
            rowLayout:true,
            cellStyle:false,
            classes:{
                table:"sat-table an-forest-table",
                head:"sat-head",
                headRow:"sat-head-row",
                headCell:"sat-head-cell",
                headText:"sat-head-text",
                headSort:"sat-head-sort",
                rows:"fc-viewport-wrap sat-rows an-forest-list",
                row:"sat-row an-forest-row",
                cell:"sat-cell"
            },
            tieBreak:(left,right)=>(left.graph?.rank??0)-(right.graph?.rank??0),
            rowStyle:(_row,element)=>{
                element.style.height=`${AttributionForestMethods.FOREST_ROW_HEIGHT}px`
                element.style.borderBottom="1px solid rgba(255,255,255,0.06)"
                element.style.fontSize="1em"
                element.style.lineHeight="1"
                element.style.overflow="hidden"
            },
            onRowElement:element=>{
                element.addEventListener("click",()=>{
                    if(element._row?.graph)
                        this.activateForestTree(element._row.graph.rank)
                })
            },
            afterRow:(element,row)=>this.drawForestTreeRow(element,row)
        })
        this.forestTreeList=this.forestTreeTable.list
        this.forestListViewport=this.forestTreeTable.element
        stylize(this.forestListViewport,{
            height:`${AttributionForestMethods.FOREST_ROW_HEIGHT*8+27}px`,
            minHeight:"0",minWidth:"0",overflow:"hidden",
            background:"rgba(255,255,255,0.03)",
            border:"1px solid rgba(255,255,255,0.12)",borderRadius:"3px"
        })
        stylize(this.forestTreeTable.grid,{
            position:"relative",minHeight:"0",minWidth:"0",
            overflowY:"auto",contain:"strict"
        })
        content.appendChild(this.forestListViewport)
        this.forestReadout=CE("div",{style:{
            fontSize:"0.8em",lineHeight:"1.35",whiteSpace:"pre-wrap"
        }},[])
        content.appendChild(this.forestReadout)
        this.renderForest()
    }

    /* UN RÉGLAGE DU RÉSEAU, ET IL NE MARQUE PAS LE CRIBLE.

       Les trois entiers du panneau de droite ne changent rien à l'attribution:
       le resolve produit les formules, et elles ne bougent pas parce qu'on a
       changé la fenêtre d'un lien. Les propager au `needsResolve` du crible
       ferait recalculer des milliers de formules pour un résultat identique,
       et repeindrait le nœud « sale » alors que ses sorties sont à jour — le
       défaut inverse, et tout aussi mensonger. */
/* `integer` distingue les bornes qui sont un COMPTE de celles qui sont une
   MESURE. Ce n'est pas décoratif, c'est ce qui tient les deux circuits
   d'accord: le noyau borne un sommet par `degree_max as usize`, et Rust
   TRONQUE vers zéro. Une valeur entre 0 et 1 — 0,5 — passe le test « > 0 » des
   deux côtés (donc toutes deux croient qu'un plafond est demandé) puis tronque
   à 0. Et là les deux langages lisent ce 0 différemment: en Rust `Some(0)` est
   un plafond de zéro, donc AUCUNE arête n'est gardée et le réseau ressort vide;
   en JS `if(cap && …)` voit un 0 falsy, donc le plafond est désactivé et toutes
   les arêtes sont gardées. Le même réglage donnait un réseau vide en wasm et un
   réseau complet en repli JS. On borne donc à l'ENTIER ici, à la source, pour
   que la valeur qui atteint le noyau soit déjà celle qu'il veut dire.

   La troncature précède la borne: -2,4 devient -2 puis 0, et non pas borné
   à 0 deux fois. */
    commitForestNumber(name,raw,low,high,integer=false){
        const value=Number(raw)
        const whole=integer&&Number.isFinite(value)?Math.trunc(value):value
        const bounded=Number.isFinite(whole)?Math.min(high,Math.max(low,whole)):low
        if(bounded===this.parameters[name]){
            this.renderForest()
            return
        }
        this.parameters[name]=bounded
        const input=this[`${name.charAt(0).toUpperCase()}${name.slice(1)}Input`]
        if(input) input.value=String(bounded)
        this.renderForest()
    }

    /* LES DEUX BOUTONS SONT DES CASES, PAS UNE SÉLECTION À PART.
       Ils cochent/décochent les mêmes rangs que les cases de la liste, puis
       forcent l'état visuel des cases déjà peintes: `renderForest` repeint la
       fenêtre, mais le pool peut avoir été recyclé entre-temps et un `checked`
       posé sur une ligne qui n'est plus la sienne mentirait. */
    setForestCheckedForAll(checked){
        const batch=this.activeForestBatch()
        for(const graph of batch?.graphs??[]){
            if(checked) this.forestSelected.add(graph.rank)
            else this.forestSelected.delete(graph.rank)
        }
        if(checked){
            if(!Number.isInteger(this.forestActiveRank)&&this.forestSelected.size){
                this.forestActiveRank=this.forestSelected.values().next().value
            }
        }else{
            this.forestActiveRank=null
        }
        this.renderForest()
        this.syncForestCheckboxes()
    }
    selectAllForestTrees(){
        this.setForestCheckedForAll(true)
    }
    deselectAllForestTrees(){
        this.setForestCheckedForAll(false)
    }
    /* L'ÉTAT DES CASES EST RELU DEPUIS LA SÉLECTION, JAMAIS DEVINÉ.
       Les lignes sont un pool: la même case sert à plusieurs arbres au fil du
       défilement. Après un repaint, on repose `checked` sur la ligne que
       l'élément porte MAINTENANT — c'est ce qui manquait pour que « Check
       all » coche réellement les cases visibles. */
    syncForestCheckboxes(){
        for(const element of this.forestTreeList?.pool??[]){
            const graph=element.view?.graph
            const check=element.cells?.check
            if(!graph||!check) continue
            check.checked=this.forestSelected.has(graph.rank)
        }
    }

    /* LA LECTURE PEINTE.

       Trois choses et pas une de plus: ce que le réseau est (les références),
       ce qu'il a produit (les composants, classés par taille comme le noyau les
       a classés), et ce qui a été refusé (les diagnostics).

       LE CLIC VA À LA SONDE, et c'est le geste d'Igor: son `TreeListAction`
       prenait la ligne, en faisait un ROI, et attribuait depuis `roipnts[0]`.
       Ici le ROI n'existe pas — ce programme n'a pas d'état global — donc le clic
       fait ce qui existe: il met cette masse dans la SONDE, qui est déjà
       l'outil « quelle formule est-ce? » du nœud. Le clic et la sonde répondent
       donc à la même question, par le même chemin.

       LA LECTURE EST SÉPARÉE DU RÉSEAU, ET C'EST CE QUI REND LE PLAN BON
       MARCHÉ. `forestPlan` n'a qu'un lecteur — le compte des masses de
       référence, ci-dessous — donc rafraîchir ici ne rafraîchit QUE ceci.
    */
    renderForestReadout(){
        if(!this.forestReadout) return
        const lines=[]
        if(this.forestPlan){
            const {masses,labels,charge}=this.forestPlan
            lines.push(masses.length
                ?`${masses.length} reference mass(es) at |z|=${charge}: ${labels.join(", ")}`
                :"no reference mass yet")
        }else{
            lines.push("no reference list yet — press Grow network")
        }
        for(const line of this.forestErrors??[]) lines.push(line)
        if(this.forestSkipped) lines.push(`${this.forestSkipped} input(s) skipped: not an XY wave`)
        for(const batch of this.forestComponents??[]){
            if(!batch) continue
            const forest=this.forestForestOf(batch)
            lines.push(`${batch.title}: ${batch.components.length} component(s)`+
                (forest?.candidates
                    ?`, ${forest.edgeCount} link(s) out of ${forest.candidates} candidates`
                    :""))
        }
        this.forestReadout.textContent=lines.join("\n")
    }

    /* LE PANNEAU ENTIÈR, ET UN SEUL APPEL. Le plan n'y entre pas: la
       lecture ci-dessus le porte toute seule. */
    renderForest(){
        if(!this.forestTreeList) return
        this.renderForestReadout()
        /* LA COURBE EST REDESSINÉE À CHAQUE LECTURE, et c'est gratuit: le
           tracé tient dans un canvas de 300 points et ne fait aucun calcul.
           Elle doit suivre les RÉGLAGES — un changement de fenêtre de lien
           change les poids — donc la peindre à la main serait une deuxième
           vérité à maintenir. */
        this.drawForestCurve(this.forestDrawCut??this.forestCut??null)
        this.renderForestCurveLine()
        /* LES GRAPHES AVANT LA LISTE, ET L'ORDRE EST LE CORRECTIF: `forestRow`
           affiche la masse du sommet racine (`graph.rootIndex`), donc les
           graphes doivent exister avant que la liste ne se peigne — sinon la
           ligne retombe sur `component.rootMass` (la racine Rust) et ment à
           nouveau, pour une seule frame puis pour de bon si rien ne repeint. */
        this.buildForestGraphs()
        this.renderForestList()
        /* LE GRAPHE ET LE RÉCAPITULATIF, ICI ET NULLE PART AILLEURS. C'est
           cette méthode que `startForest` appelle sur chacune de ses
           branches — résultat, aucune référence, plan illisible — donc c'est
           le seul endroit où les deux sont repeints ensemble. */
        this.renderForestOverview()
        /* PUBLIER LES FORMULACOLLECTIONS DES ARBRES SÉLECTIONNÉS (output[1]). */
        this.publishForestCollections()
    }

    /* CRÉER ET PUBLIER LES FORMULACOLLECTIONS POUR LES ARBRES SÉLECTIONNÉS.
    
       Chaque arbre sélectionné génère une FormulaCollection via propagateForest.
       On utilise stateToFormula du plan pour partager la table périodique
       (pas de duplication → pas de session à 85 Mo). */
    async publishForestCollections(){
        const inputIndex=this.forestInputIndex??0
        const state=this.forestState(inputIndex)
        if(!state.selected.size) {
            this.outputs[1]=[]
            return
        }
        if(!this.loadedTable) await this.table()
        if(!this.loadedTable) {
            this.outputs[1]=[]
            return
        }
        const ppm=Number(this.parameters.ppm)>0?Number(this.parameters.ppm):10
        const batch=this.forestGraphs?.[inputIndex]
        if(!batch?.graphs?.length) {
            this.outputs[1]=[]
            return
        }
        const collections=[]
        /* UN SEUL CRIBLE, ET IL EST MÉMOÏSÉ PAR ARBRE: c'est celui de
           `attributeTree` (sonde racine + propagation), dont le `Map` garde
           chaque arbre tant que les réglages ne changent pas. La version
           précédente en avait recopié une copie SYNCHRONE ici — deux cribles
           par clic pour un seul résultat, et zéro cache pour aucun des deux,
           puisque `buildPlan()` reconstruit son plan à chaque appel. */
        let fresh=false
        for(const graph of batch.graphs){
            const rank=graph.rank
            if(!state.selected.has(rank)) continue
            const known=this.forestAttributions?.byGraph?.has(graph)??false
            const result=await this.attributeTree(graph)
            if(!result) continue
            if(!known) fresh=true
            /* Construire la FormulaCollection avec les formules propagées. */
            const name=graph.duplicateOf!=null
                ?`${batch.title??"attribution"} copy of tree #${graph.duplicateOf}`
                :`${batch.title??"attribution"} tree #${rank}`
            const collection=new FormulaCollection({name,table:this.loadedTable,ppm})
            /* Points: les pics du spectre correspondant aux vertices de l'arbre.
               row.mass = masse du vertex (mesurée), row.mz = mz de la formule.
               setPoints/match calcule l'erreur : (measured - formula.mz)/formula.mz * 1e6
               L'intensité vient du vertex du graphe. */
            const points=[]
            const items=[]
            const intensityByIndex=new Map(graph.vertices.map(v=>[v.index,v.intensity]))
            for(const row of result.rows){
                const formula=row.formula
                if(!formula) continue
                items.push({formula,sourceText:row.notation})
                const measuredMz=row.mass
                if(!Number.isFinite(measuredMz)||measuredMz<=0) continue
                const intensity=intensityByIndex.get(row.index)??0
                points.push({mz:measuredMz,key:formula.key,intensity})
            }
            /* UN SEUL `addAll` POUR TOUT L'ARBRE, jamais un par ligne:
               `match()` est en O(n log n) — il retrie TOUTES les entrées et
               réapplique TOUS les points. Appeler `addAll([une formule])` dans
               la boucle faisait passer le coût de O(n log n) à O(N² log N), et
               c'était la seule chose qui rendait la première image lente sur un
               arbre de 3000 pics (l'animation, elle, ne refait rien de tout ça
               et restait fluide). Le résultat est identique: `match()` est
               idempotent. */
            collection.addAll(items)
            collection.setPoints(points)
            collections.push(collection)
        }
        if(inputIndex!==(this.forestInputIndex??0)) return
        this.outputs[1]=collections
        this.resolveChildren()
        /* LES FORMULES ARRIVENT APRÈS LE PREMIER COUP DE PINCEAU: `renderForest`
           a peint avant que le crible n'ait tourné — anneaux gris, pas
           d'étiquette, pas de couleur d'erreur. On repeint alors, UNE SEULE
           FOIS: le cache rend `fresh` faux aux visites suivantes, donc une
           sélection qui ne change rien ne paie pas ce second rendu. */
        if(fresh) this.renderForestOverview()
        if(fresh) this.renderForestList()
    }

    /* LA PHRASE SOUS LA COURBE, et elle dit CE QUI EST GARDÉ.

       Un graphique sans légende oblige à compter les points; une légende sans
       graphique laisse deviner où l'on coupe. Les deux ensemble disent en une
       ligne ce que la liste des groupes va montrer en détail. */
    renderForestCurveLine(){
        if(!this.forestCurveLabel) return
        const weights=this.forestWeights??[]
        if(!weights.length){
            this.forestCurveLabel.textContent=""
            return
        }
        const used=this.forestCut||weights.length
        const suggestion=this.forestSuggestion
        const parts=[`${used} of ${weights.length} link(s) kept`]
        if(this.forestCut&&suggestion){
            /* ON DIT QUAND MÊME CE QUE LE DÉTECTEUR PENSE, même quand
               l'utilisateur a choisi ailleurs: sinon une coupure manuelle
               devient une affirmation, alors qu'elle n'est qu'un choix. */
            if(suggestion.index===used){
                parts.push(`cut at the detected step (${suggestion.reason})`)
                /* ET SI C'EST LE PROGRAMME QUI L'A POSÉE, ON LE DIT. La
                   coupure est automatique au premier calcul: sans le mot, la
                   ligne ferait croire que l'utilisateur l'a choisie, et il ne
                   l'a pas fait — il vient de la voir apparaître. */
                if(this.forestCutAutomatic) parts.push("applied on its own")
            }else{
                parts.push(`detector suggested ${suggestion.index} (${suggestion.reason})`)
            }
        }
        parts.push("click the curve to cut elsewhere, double-click to take the suggestion")
        this.forestCurveLabel.textContent=parts.join("  ·  ")
    }


    /* L'ARBRE D'UN LOT, et le lien entre les deux tableaux est ISOLÉ ICI.

       `forests` et `forestComponents` se remplissent dans la même boucle et
       d'abord à la même taille — mais deux tableaux parallèles sont un contrat
       implicite, et un `indexOf` qui ne trouve pas doit renvoyer `null` plutôt
       qu'un autre lot. Une fonction, un endroit. */
    forestForestOf(batch){
        const index=(this.forestComponents??[]).indexOf(batch)
        if(index<0) return null
        return (this.forests??[])[index]??null
    }

    /* LA LISTE DES ARBRES, VIRTUALISÉE.

       Un réseau peut compter des milliers de composants et une copie par
       arbre: peindre la liste entière à chaque case cochée rendrait la
       sélection lente et ferait sauter le défilement. `VirtualTable` ne garde
       que la fenêtre visible; la hauteur du contenu reste juste parce qu'une
       ligne vaut exactement `FOREST_ROW_HEIGHT` px. */
    renderForestList(){
        const table=this.forestTreeTable
        if(!table) return
        this.renderForestInputSelect()
        const rows=this.forestListRows()
        table.setRows(rows.length?rows:[{kind:"empty"}])
        this.syncForestCheckboxes()
        this.syncForestRootFormulaField()
    }

    /* LES LIGNES SONT LES GRAPHES, PAS LES COMPOSANTS.
       Un merge remplace ses sources, une copie s'ajoute à côté: c'est déjà
       l'affaire de `buildForestGraphs`, et la liste n'a pas à le redécider.
       Elle étiquette seulement le genre pour le dessin. */
    forestListRows(){
        const rows=[]
        const batch=this.activeForestBatch()
        for(const graph of batch?.graphs??[]){
            const kind=graph.duplicateOf!=null
                ?"duplicate"
                :(graph.mergedFrom?.length?"merged":"tree")
            rows.push({kind,graph,batch})
        }
        return rows
    }
    renderForestInputSelect(){
        const select=this.forestInputSelect
        if(!select) return
        const batches=this.forestGraphs??[]
        const selected=Math.min(this.forestInputIndex??0,Math.max(0,batches.length-1))
        this.forestInputIndex=selected
        select.replaceChildren()
        batches.forEach((batch,index)=>{
            const title=batch.title??`input ${index+1}`
            select.appendChild(CE("option",{value:String(index)},[
                `${index+1}. ${title}`
            ]))
        })
        select.disabled=batches.length<2
        select.value=String(selected)
        select.style.display=batches.length?"":"none"
    }

    forestTreeColumns(){
        return [
            {key:"check",label:"",width:"1.5em",tag:"input",sortable:false},
            {key:"name",label:"Tree",width:"3em",
                sortValue:row=>row.graph?.rank??null},
            {key:"size",label:"Size",width:"3.5em",
                sortValue:row=>row.graph?.size??null},
            {key:"seed",label:"Seed",width:"minmax(5em,1fr)",tag:"select",
                sortValue:row=>row.graph?.rootIndex??null},
            {key:"mass",label:"Root m/z",width:"6.5em",
                sortValue:row=>this.forestRootVertex(row.graph)?.mass??null},
            {key:"formula",label:"Formula",width:"minmax(5em,1.4fr)",
                sortValue:row=>this.forestRootReading(row.graph)?.notation??null,
                render:()=>{}},
            {key:"duplicate",label:"",width:"2em",tag:"button",sortable:false,
                render:()=>{}},
            {key:"remove",label:"",width:"2em",tag:"button",sortable:false,
                render:()=>{}}
        ]
    }

    /* UNE LIGNE, CONSTRUITE UNE FOIS ET REMPLIE ENSUITE.
       `VirtualTable` possède les cellules et les recycle; cette méthode ne
       fait que connecter leurs contrôles une fois et rafraîchir leur contenu. */
    drawForestTreeRow(element,row){
        if(!element||!row) return
        const cells=element._cells
        element.view=row
        element.cells=cells
        if(!element._forestControlsWired){
            element._forestControlsWired=true
            const check=cells.check
            check.type="checkbox"
            check.title="Select this tree"
            stylize(check,{margin:"0",justifySelf:"center"})
            for(const cell of [cells.name,cells.size,cells.mass]){
                stylize(cell,{
                    minWidth:"0",overflow:"hidden",
                    textOverflow:"ellipsis",whiteSpace:"nowrap"
                })
            }
            stylize(cells.size,{opacity:"0.85"})
            stylize(cells.mass,{opacity:"0.85"})
            check.addEventListener("click",event=>event.stopPropagation())
            check.addEventListener("change",()=>{
                const current=element._row
                if(current?.graph)
                    this.toggleForestSelection(current.graph.rank,check.checked)
            })
            const seedSelect=cells.seed
            seedSelect.title="Change this tree's seed vertex"
            stylize(seedSelect,{
                width:"100%",minWidth:"0",height:"1.35em",
                fontSize:"0.85em",padding:"0 2px",
                color:"inherit",background:"rgba(255,255,255,0.08)",
                border:"1px solid rgba(255,255,255,0.2)",borderRadius:"3px"
            })
            for(const eventName of ["click","mousedown","pointerdown"]){
                seedSelect.addEventListener(eventName,event=>event.stopPropagation())
            }
            seedSelect.addEventListener("change",()=>{
                const current=element._row
                if(current?.graph)
                    this.setForestSeed(current.graph,Number(seedSelect.value))
            })
            const root=cells.formula
            const formula=CE("span",{className:"an-forest-formula"},[])
            const rootSelect=CE("select",{className:"an-forest-root-select"},[])
            stylize(root,{
                minWidth:"0",overflow:"hidden",
                display:"grid",alignItems:"center"
            })
            stylize(formula,{
                overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"
            })
            stylize(rootSelect,{
                width:"100%",minWidth:"0",height:"1.35em",
                fontSize:"0.85em",padding:"0 2px",
                color:"inherit",background:"rgba(255,255,255,0.08)",
                border:"1px solid rgba(255,255,255,0.2)",borderRadius:"3px"
            })
            root.append(formula,rootSelect)
            element._forestCells={formula,rootSelect}
            for(const eventName of ["click","mousedown","pointerdown"]){
                rootSelect.addEventListener(eventName,event=>event.stopPropagation())
            }
            rootSelect.addEventListener("change",()=>{
                const current=element._row
                if(!current?.graph||rootSelect.value==="current") return
                const readings=rootSelect._readings??[]
                const entry=readings[Number(rootSelect.value)]
                if(entry) this.setForestRootFormulaByRank(
                    current.graph.rank,entry.formula,entry.notation)
            })
            cells.duplicate.textContent="⧉"
            cells.duplicate.title=
                "Duplicate this tree: a blue copy with its own root and formula"
            const smallButton={
                fontSize:"0.9em",padding:"0 4px",cursor:"pointer",
                color:"inherit",background:"transparent",
                border:"1px solid rgba(255,255,255,0.2)",borderRadius:"3px"
            }
            stylize(cells.duplicate,smallButton)
            cells.duplicate.addEventListener("click",event=>{
                event.stopPropagation()
                const current=element._row
                if(current?.graph) this.duplicateForestTree(current.graph.rank)
            })
            cells.remove.textContent="×"
            cells.remove.title="Delete this copy"
            stylize(cells.remove,smallButton)
            cells.remove.addEventListener("click",event=>{
                event.stopPropagation()
                const current=element._row
                if(current?.graph) this.removeForestDuplicate(current.graph.rank)
            })
        }
        const forestCells=element._forestCells
        const empty=row?.kind==="empty"
        cells.check.style.display=empty?"none":""
        cells.duplicate.style.display=empty?"none":""
        cells.remove.style.display=empty?"none":""
        cells.size.style.display=empty?"none":""
        cells.mass.style.display=empty?"none":""
        cells.seed.style.display=empty?"none":""
        cells.formula.style.display=empty?"none":""
        if(empty){
            cells.check.checked=false
            cells.name.textContent="— no network yet —"
            cells.name.style.gridColumn="1 / -1"
            cells.name.style.opacity="0.5"
            cells.name.style.fontStyle="italic"
            cells.duplicate.style.display="none"
            cells.remove.style.display="none"
            element.style.background="transparent"
            element.style.borderLeft="3px solid transparent"
            element.title=""
            return
        }
        cells.name.style.gridColumn=""
        const {graph,kind}=row
        const selected=this.forestSelected.has(graph.rank)
        const duplicate=kind==="duplicate"
        const reading=this.forestRootReading(graph)
        cells.name.style.fontStyle=""
        cells.name.style.opacity=""
        cells.remove.style.display=duplicate?"":"none"
        cells.check.checked=selected
        cells.check.title=selected?"Deselect this tree":"Select this tree"
        cells.name.textContent=`#${graph.rank}`
        cells.name.title=duplicate
            ?`copy of #${graph.duplicateOf}`
            :`tree #${graph.rank}`
        cells.size.textContent=`${graph.size}`
        const rootMass=this.forestRootVertex(graph)?.mass
        cells.mass.textContent=Number.isFinite(rootMass)?rootMass.toFixed(5):"—"
        const seedSelect=cells.seed
        const vertices=graph.vertices??[]
        seedSelect.replaceChildren()
        for(const vertex of vertices){
            const label=Number.isFinite(vertex.mass)
                ?`#${vertex.index} · ${vertex.mass.toFixed(5)} m/z`
                :`#${vertex.index}`
            seedSelect.appendChild(CE("option",{value:String(vertex.index)},[label]))
        }
        seedSelect.value=String(graph.rootIndex)
        seedSelect.disabled=vertices.length<2
        const notation=reading?.formula?prettyNotation(reading.formula):null
        const readings=Number.isFinite(rootMass)
            ?this.forestProbeReadings?.get(rootMass)??null
            :null
        const canChoose=Array.isArray(readings)&&readings.length>0
        forestCells.formula.style.display=canChoose?"none":""
        forestCells.rootSelect.style.display=canChoose?"":"none"
        if(canChoose){
            const override=graph.rootFormulaOverride
            const currentNotation=override?.notation
                ??(override?.formula?prettyNotation(override.formula):null)
                ??notation
            forestCells.rootSelect.replaceChildren()
            let selectedIndex=-1
            readings.forEach((entry,index)=>{
                const entryNotation=prettyNotation(entry.notation)
                forestCells.rootSelect.appendChild(
                    CE("option",{value:String(index)},[entryNotation]))
                if(selectedIndex<0&&currentNotation&&entryNotation===currentNotation)
                    selectedIndex=index
            })
            if(selectedIndex<0&&currentNotation){
                forestCells.rootSelect.appendChild(
                    CE("option",{value:"current"},[currentNotation]))
                forestCells.rootSelect.value="current"
            }else if(selectedIndex>=0){
                forestCells.rootSelect.value=String(selectedIndex)
            }else{
                forestCells.rootSelect.value="0"
            }
            forestCells.rootSelect._readings=readings
            forestCells.rootSelect.title="Change this tree's root formula"
        }else{
            forestCells.rootSelect._readings=null
            forestCells.formula.textContent=notation??"…"
            forestCells.formula.title=reading
                ?`${notation}${reading.errorPpm!=null?` · ${reading.errorPpm.toFixed(2)} ppm`:""}`
                :"The root formula is computed when the tree is drawn"
        }
        element.style.background=duplicate
            ?"rgba(120,180,255,0.14)"
            :(selected?"rgba(172,255,47,0.16)":"transparent")
        element.style.borderLeft=duplicate
            ?`3px solid ${graph.colour??AttributionForestMethods.FOREST_DUPLICATE_COLOUR}`
            :(selected?"3px solid #aef22e":"3px solid transparent")
        element.title=[
            duplicate
                ?`blue copy of tree #${graph.duplicateOf}: its root and formula are independent`
                :(kind==="merged"?`merged from ${graph.mergedFrom.join(", ")}`:`tree #${graph.rank}`),
            `${graph.size} peak(s), ${graph.links.length} link(s), total error ${graph.weight.toFixed(3)} Da`,
            notation
                ?`root ${notation}${reading.errorPpm!=null?` (${reading.errorPpm.toFixed(2)} ppm)`:""}`
                :"root formula pending",
            "",
            "check to select · click to probe the root · ⧉ duplicates · × deletes a copy"
        ].join("\n")
    }

    /* LA CASE À COCHER EST LA SÉLECTION, et le Ctrl n'y ajoute rien: elle
       coche ou décoche, un point. Cocher rend l'arbre actif et sonde sa racine
       — c'est la même lecture que le Probe, donc la même attribution. */
    toggleForestSelection(rank,checked){
        if(checked){
            this.forestSelected.add(rank)
            this.forestActiveRank=rank
            this.onForestTreeSelected(rank)
        }else{
            this.forestSelected.delete(rank)
            if(this.forestActiveRank===rank){
                const next=this.forestSelected.values().next()
                this.forestActiveRank=next.done?null:next.value
                this.syncForestRootFormulaField()
            }
        }
        this.renderForest()
    }

    /* CLIQUER LA LIGNE NE SÉLECTIONNE PAS: ça sonde. La sélection reste le
       geste de la case, pour qu'un clic d'exploration ne défasse pas un choix. */
    activateForestTree(rank){
        const graph=this.forestGraphByRank(rank)
        if(!graph) return
        this.forestActiveRank=rank
        this.syncForestRootFormulaField()
        this.onForestTreeSelected(rank)
    }

    async setForestSeed(graph,vertexIndex){
        const vertex=this.setForestRootIndex(graph,vertexIndex)
        if(!vertex) return false
        this.closeForestSegmentEditor?.()
        this.forestSelected.add(graph.rank)
        this.forestActiveRank=graph.rank
        this.syncForestRootFormulaField?.()
        this.onForestTreeSelected?.(graph.rank)
        try{
            await this.publishForestCollections()
        }catch{}
        try{
            await this.attributeTree?.(graph)
        }catch{}
        this.broadcastForestPoint?.(graph,vertex)
        this.renderForestList()
        this.renderForestOverview()
        return true
    }

    /* LA RACINE EST SONDÉE, PAS ATTRIBUÉE D'OFFICE. `probeMass` remplit le
       panneau et trie les lectures; la formule retenue reste celle que
       `attributeTree` choisit — la meilleure lecture — tant que l'utilisateur
       n'en impose pas une autre. */
    onForestTreeSelected(rank){
        const graph=this.forestGraphByRank(rank)
        const root=this.forestRootVertex(graph)
        if(!root||!Number.isFinite(root.mass)) return
        /* UN SEUL CHEMIN VERS LA PROBE: champ + lectures ensemble. */
        this.applyProbeMass?.(root.mass)
    }

    /* DUPLIQUER, ET LA COPIE EST BLEUE.
       Le rang de la copie est NÉGATIF: le noyau numérote ses composants à
       partir de 0, donc aucun rang négatif ne peut entrer en collision avec un
       arbre réel. La copie vit dans `forestDuplicates`, clonée à chaque
       reconstruction; sa racine et sa formule sont propres. */
    duplicateForestTree(rank){
        const graph=this.forestGraphByRank(rank)
        if(!graph) return
        let serial=Number.isInteger(this.forestDuplicateSerial)?this.forestDuplicateSerial:-1
        while(this.forestGraphByRank(serial)!=null) serial--
        this.forestDuplicateSerial=serial-1
        const definition={
            rank:serial,
            sourceRank:rank,
            colour:AttributionForestMethods.FOREST_DUPLICATE_COLOUR
        }
        this.forestDuplicates??=[]
        this.forestDuplicates.push(definition)
        this.forestTreeState??=new Map()
        this.forestTreeState.set(serial,{
            rootIndex:graph.rootIndex,
            rootFormulaOverride:null
        })
        this.forestSelected.add(serial)
        this.forestActiveRank=serial
        this.renderForest()
        this.onForestTreeSelected(serial)
    }

    /* SUPPRIMER UNE COPIE, ET SES COPIES AVEC ELLE.
       Une copie de copie référence un rang qui va disparaître: la laisser
       donnerait une définition orpheline que `buildForestGraphs` ignorerait
       en silence. On retire donc la fermeture des descendantes d'un coup. */
    removeForestDuplicate(rank){
        const definitions=this.forestDuplicates??[]
        if(!definitions.some(definition=>definition.rank===rank)) return
        const removing=new Set([rank])
        let changed=true
        while(changed){
            changed=false
            for(const definition of definitions){
                if(removing.has(definition.sourceRank)&&!removing.has(definition.rank)){
                    removing.add(definition.rank)
                    changed=true
                }
            }
        }
        this.forestDuplicates=definitions.filter(definition=>!removing.has(definition.rank))
        for(const gone of removing){
            this.forestSelected.delete(gone)
            this.forestTreeState?.delete(gone)
        }
        if(removing.has(this.forestActiveRank)){
            const next=this.forestSelected.values().next()
            this.forestActiveRank=next.done?null:next.value
        }
        this.renderForest()
    }

    /* IMPOSER LA FORMULE D'UNE RACINE, PAR SON RANG. C'est le chemin des
       lectures cliquables de `probeMass` et du champ « Root formula ». */
    setForestRootFormulaByRank(rank,formula,notation){
        if(!Number.isInteger(rank)) return
        const graph=this.forestGraphByRank(rank)
        if(graph) this.setForestRootFormula(graph,formula,notation)
    }
    setForestRootFormula(graph,formula,notation){
        if(!graph||!formula) return
        this.forestTreeState??=new Map()
        const state=this.forestTreeState.get(graph.rank)??{}
        state.rootIndex=graph.rootIndex
        state.rootFormulaOverride={formula,notation:notation??prettyNotation(formula)}
        this.forestTreeState.set(graph.rank,state)
        graph.rootFormulaOverride=state.rootFormulaOverride
        this.forestAttributions?.byGraph?.delete(graph)
        /* PAS DE `renderForest` ICI: il reconstruirait les graphes et
           relancerait l'animation de mise en page. On publie l'arbre tel
           quel, et le rendu des lectures se fait à l'arrivée du résultat. */
        this.syncForestRootFormulaField()
        this.renderForestList()
        this.publishForestCollections()
    }

    /* LE CHAMP MANUEL. Vide, il retire la formule imposée et rend la racine
       au Probe. Écrit, il parse la formule et l'impose à l'arbre actif. */
    async commitForestRootFormula(raw){
        const graph=this.activeForestGraph()
        if(!graph) return
        const text=String(raw??"").trim()
        if(!text){
            this.clearForestRootFormula(graph)
            return
        }
        if(!this.loadedTable) await this.table()
        if(!this.loadedTable) return
        let formula
        try{
            formula=Formula.parse(text,this.loadedTable)
        }catch(error){
            if(this.forestReadout)
                this.forestReadout.textContent=`cannot read "${text}": ${error.message}`
            this.syncForestRootFormulaField()
            return
        }
        if(!formula){
            if(this.forestReadout)
                this.forestReadout.textContent=`cannot read "${text}"`
            this.syncForestRootFormulaField()
            return
        }
        this.setForestRootFormula(graph,formula,text)
    }
    clearForestRootFormula(graph){
        if(!graph) return
        const state=this.forestTreeState?.get(graph.rank)
        if(state) state.rootFormulaOverride=null
        graph.rootFormulaOverride=null
        this.forestAttributions?.byGraph?.delete(graph)
        this.syncForestRootFormulaField()
        this.renderForestList()
        this.publishForestCollections()
    }
    /* LE CHAMP SUIT L'ARBRE ACTIF, et il est désactivé sans arbre actif:
       taper une formule sans savoir à qui elle s'applique serait un piège. */
    syncForestRootFormulaField(){
        const input=this.forestRootFormulaInput
        if(!input) return
        const graph=this.activeForestGraph()
        if(!graph){
            input.value=""
            input.disabled=true
            return
        }
        input.disabled=false
        const reading=this.forestRootReading(graph)
        /* LE CHAMP RESTE EN NOTATION BRUTE: il est ÉDITABLE, et
           `prettyNotation` produit des indices Unicode que `Formula.parse`
           ne sait pas relire. Le joli est dans la liste, pas dans la saisie. */
        input.value=reading?.notation??""
    }

    /* UNE LIGNE DE GRAPHE FUSIONNÉ: même contrat que `forestRow`, mais les
       chiffres viennent du graphe mergé (sommets/liens concaténés) et
       l'infobulle distingue les liens d'origine des segments ajoutés. */
    forestMergedRow(graph,batch){
        const isSelected=this.forestSelected.has(graph.rank)
        const root=graph.vertices.find(v=>v.index===graph.rootIndex)
        const row=CE("div",{className:"an-forest-row",pilot:this},[
            componentLine({rank:graph.rank,size:graph.size,
                rootMass:root?.mass??graph.meanMass,peakMass:root?.mass??graph.meanMass,
                weight:graph.weight,links:graph.links})
        ])
        stylize(row,{
            fontSize:"0.8em",lineHeight:"1.35",cursor:"pointer",
            padding:"2px 4px",borderRadius:"3px",
            background:isSelected?"rgba(172,255,47,0.18)":"rgba(255,178,46,0.08)",
            border:isSelected?"2px solid #aef22e":"1px dashed rgba(255,178,46,0.55)",
            boxShadow:isSelected?"0 0 8px rgba(172,255,47,0.4)":"none"
        })
        const points=batch.points
        const mergedLabels=new Set((graph.mergedLinks??[]).map(link=>`${link.u}-${link.v}`))
        row.title=[
            `merged from ${graph.mergedFrom.map(rank=>`#${rank}`).join(", ")} · root ${(root?.mass??0).toFixed(5)}`,
            `total error ${graph.weight.toFixed(3)} Da over ${graph.links.length} link(s)`,
            ...graph.links.map(link=>{
                /* `u`/`v` sont des rangs TRIÉS (l'indice du noyau), pas des
                   indices d'arrivée: `points.x[...]` lisait donc la masse d'un
                   AUTRE pic dès que le spectre n'était pas déjà trié. */
                const from=points?.massAt?.(link.u)
                const to=points?.massAt?.(link.v)
                const masses=[from,to].filter(v=>Number.isFinite(v))
                    .map(v=>v.toFixed(4)).join(" ↔ ")
                const tag=mergedLabels.has(`${link.u}-${link.v}`)?" [merge]":""
                return `${link.label??`#${link.standard}`}: ${masses} (${link.weight.toFixed(3)} Da)${tag}`
            }),
            "",
            "click to toggle selection, Ctrl+click for additive"
        ].join("\n")
        row.addEventListener("click",(e)=>{
            if(Number.isFinite(root?.mass)){
                this.applyProbeMass?.(root.mass)
            }
            const additive=e.ctrlKey||e.metaKey
            if(!additive) this.forestSelected.clear()
            if(this.forestSelected.has(graph.rank)){
                this.forestSelected.delete(graph.rank)
            }else{
                this.forestSelected.add(graph.rank)
            }
            this.renderForest()
        })
        return row
    }

    /* UNE LIGNE DE COMPOSANT, et son infobulle porte les PIÈCES.

       La ligne dit la taille, l'ancêtre et l'erreur totale; l'infobulle dit
       quelles références ont fait les liens et quelles masses sont reliées. Sur
       une ligne de six mots, il n'y a pas la place du détail — et le détail est
       ce qui permet de JUGER le groupe.
       
       Le clic TOGGLE la sélection. Ctrl/Cmd + clic = additive (garde les autres).
       La sélection synchronise la liste et le graphe. */
    forestRow(component,batch){
        const isSelected=this.forestSelected.has(component.rank)
        /* LA RACINE AFFICHÉE EST CELLE QUI PROPAGE, PAS CELLE DU NOYAU.
           `component.rootMass` est la racine Rust (`forest.componentRoot`) ;
           la sonde, les étiquettes du graphe et la Formula Collection partent
           de `graph.rootIndex` (désignée par `forestRoot`). La ligne disait
           l'une pendant que tout le reste disait l'autre. On affiche la masse
           du sommet racine du graphe, avec repli sur le composant. */
        const batchIndex=(this.forestComponents??[]).indexOf(batch)
        const graphsBatch=(this.forestGraphs??[])[batchIndex]
        const treeGraph=graphsBatch?.graphs?.find(g=>g.rank===component.rank)
        const treeRoot=treeGraph?.vertices?.find(v=>v.index===treeGraph.rootIndex)
        const displayRootMass=treeRoot?.mass??component.rootMass
        const row=CE("div",{className:"an-forest-row",pilot:this},[
            componentLine({...component,rootMass:displayRootMass})
        ])
        stylize(row,{
            fontSize:"0.8em",lineHeight:"1.35",cursor:"pointer",
            padding:"2px 4px",borderRadius:"3px",
            background:isSelected?"rgba(172,255,47,0.18)":"rgba(255,255,255,0.05)",
            border:isSelected?"2px solid #aef22e":"1px solid rgba(255,255,255,0.12)",
            boxShadow:isSelected?"0 0 8px rgba(172,255,47,0.4)":"none"
        })
        const points=batch.points
        row.title=[
            `root ${displayRootMass.toFixed(5)} · tallest ${component.peakMass.toFixed(5)}`,
            `total error ${component.weight.toFixed(3)} Da over ${component.links.length} link(s)`,
            ...component.links.map(link=>{
                /* `u`/`v` sont des rangs TRIÉS (l'indice du noyau), pas des
                   indices d'arrivée: `points.x[...]` lisait donc la masse d'un
                   AUTRE pic dès que le spectre n'était pas déjà trié. */
                const from=points?.massAt?.(link.u)
                const to=points?.massAt?.(link.v)
                const masses=[from,to].filter(v=>Number.isFinite(v))
                    .map(v=>v.toFixed(4)).join(" ↔ ")
                return `${link.label??`#${link.standard}`}: ${masses} (${link.weight.toFixed(3)} Da)`
            }),
            "",
            "click to toggle selection, Ctrl+click for additive"
        ].join("\n")
        row.addEventListener("click",(e)=>{
            /* LE GRAPHE NE VIT PAS DANS CE LOT: `batch` est un lot de
               `forestComponents` (title, points, components), et les graphes
               vivent dans le lot PARALLÈLE de `forestGraphs` (title, points,
               graphs) bâti par `buildForestGraphs`. L'ancien code cherchait
               `batch.graphs` — indéfini ici — donc `graph` restait indéfini et
               la masse retombait sur `component.rootMass`, la racine du noyau
               Rust. La sonde lisait alors une racine pendant que `attributeTree`,
               les étiquettes du graphe et la sortie en propageaient une autre
               (`graph.rootIndex`, désignée par `forestRoot`): la sonde disait
               juste, tout le reste disait autre chose. On rejoint le graphe par
               l'index du lot, et la masse sondée est celle du sommet racine. */
            const batchIndex=(this.forestComponents??[]).indexOf(batch)
            const graphsBatch=(this.forestGraphs??[])[batchIndex]
            const graph=graphsBatch?.graphs?.find(g=>g.rank===component.rank)
            const rootVertex=graph?.vertices?.find(v=>v.index===graph.rootIndex)
            const mass=rootVertex?.mass??component.rootMass
            if(Number.isFinite(mass)){
                this.applyProbeMass?.(mass)
            }
            /* LA RACINE N'EST PAS TOUCHÉE ICI, ET C'EST LE CORRECTIF.

               CE BLOC RACINAIT L'ARBRE SUR `component.root` — la racine que le
               noyau Rust rend dans `forest.componentRoot`. Ce n'est PAS la même
               valeur que `graph.rootIndex`, que `forestGraph` a choisie par
               `forestRoot` (le défaut de masse le plus élevé parmi les pics près
               de la moyenne). Deux autorités pour une seule décision.

               La conséquence était invisible et silencieuse: le MÊME arbre se
               propageait depuis un pic différent selon qu'on l'avait obtenu par
               « Grow network » ou en cliquant sa ligne dans la liste. Les
               formules changeaient, l'erreur ppm changeait, et rien ne le
               signalait — un `graph.rootIndex` est un nombre, il est juste faux.

               `forestRoot` est donc le SEUL endroit qui décide, et un clic sur
               une ligne ne fait que SONDE et SÉLECTION. Celui qui veut une autre
               racine la prend en cliquant un SOMMET du graphe, où le geste veut
               explicitement dire « propage depuis ce pic » — et ce chemin-là
               invalide bien le cache de cet arbre.

               `comp.root` n'est plus réécrit non plus: il ne sert plus qu'à
               l'infobulle de la ligne, où il reste la racine du noyau.

               ET LE NOM DE LA SONDE N'EST PAS ÉCRIT EN CLAIR ICI, exprès: un
               commentaire qui cite l'appel fait matcher le commentaire au lieu
               du code, et le test de contrat vérifierait une phrase. */
            const additive=e.ctrlKey||e.metaKey
            if(!additive) this.forestSelected.clear()
            if(this.forestSelected.has(component.rank)){
                this.forestSelected.delete(component.rank)
            }else{
                this.forestSelected.add(component.rank)
            }
            this.renderForest()
        })
        return row
    }
}

