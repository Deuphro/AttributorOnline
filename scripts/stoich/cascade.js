/* =====================================================================
   cascade.js — ordre de tranches et indices de groupe pour le cube de
   cascade par rang (cascade / empilement).

   Le cœur de la demande « voir tout ensemble »: au lieu d'afficher chaque
   groupe de rang-1 dans son propre Plot2D, on les empile le long d'un axe
   Z = numéro de groupe dans un seul cube 3D, avec la courbe fittée au-dessus
   des points mesurés de la même tranche.

   On expose ici la partie PURE — ce qui se teste dans un test node sans DOM.
   (Le module scripts/stoich/cascadeTraces.js construit les traces 3D.)
   ===================================================================== */
import {rankTableRows,sortRankRows} from "./rankTable.js"

/* Ordre dans lequel les groupes d'un niveau de rang sont affichés, de la
   tranche z=1 vers les plus hautes. Les plus gros d'abord, la clé du résidu
   au même nombre de formules: c'est l'ordre dans lequel le nœud commence
   déjà à trier ses groupes (voir recomputeModel), et il n'y a pas de raison
   que la vue en désordre. `level.groups` est déjà trié en descendant par
   counts; on renvoie les INDEX dans level.groups (0,1,2…), ordonnés pour
   l'affichage. Le premier élément de la liste porte l'indice de groupe 1
   pour l'utilisateur. */
export function rankGroupOrder(level){
    if(!level?.groups) return []
    const order=level.groups
        .map((group,index)=>({group,index}))
        .sort((left,right)=>
            (Number(right.group.formulas?.length)||0)-(Number(left.group.formulas?.length)||0)
            || String(left.group.representative??"").localeCompare(String(right.group.representative??"")))
    return order.map(entry=>entry.index)
}

/* L'indice 1-based du groupe pour la tranche z. `order` est le résultat de
   rankGroupOrder(level) et `levelGroupIndex` l'index du groupe dans
   level.groups. Le numéro de tranche est la position du groupe dans
   l'ordre d'affichage, plus un, pour qu'il démarre à 1. */
export function groupIndex(levelGroupIndex,order){
    const position=order.indexOf(levelGroupIndex)
    return position>=0?position+1:levelGroupIndex+1
}

/* L'ORDRE D'AFFICHAGE DÉCOULANT D'UN TRI DE TABLE. Le wz de chaque groupe
   dans le cube (sa tranche) doit coincider avec la position de sa ligne dans
   la liste de rang: quand on trie une colonne de table, le z du groupe change
   dans le cube AUSSI. Pour eviter que les deux vues ne derivent, le tri de le
   rang et l'ordre des tranches partagent le MEME critere: cette fonction
   passe par les lignes de rankTable (rankTableRows + sortRankRows) et
   renvoie les INDEX des groupes dans level.groups, dans l'ordre ou leurs
   lignes apparaissent.

   `sortKey=null` → tri par défaut sur la richesse, identique a rankGroupOrder
   mais via les memes lignes que la table (garde le groupNumber comme dernier
   mot, ce qui rend l'ordre EQUIVALENT mais pas forcement le meme objet). */
export function rankDisplayOrder(level,{sortKey=null,descending=false,fitByGroupKey=null,qualityMetric="rmse"}={}){
    if(!level?.groups) return []
    const rows=sortKey
        ?sortRankRows(rankTableRows(level,{fitByGroupKey,qualityMetric}),sortKey,descending)
        :rankTableRows(level,{fitByGroupKey,qualityMetric})
    return rows.map(row=>row.index)
}

/* Le repeat index d'une formule dans son groupe : la coordonnée sur le
   générateur du rang, mesurée depuis l'origine de la classe, arrondie à
   l'entier. C'est la même arithmétique que fitPointsForGroup côté nœud, et
   c'est elle qui donne à l'axe x du cascade sa signification physique.
   Faute de générateur lisible, on renvoie null et la vue retombe sur la
   position dans le groupe. */
export function groupRepeatIndices(level,group){
    const generator=level?.vectors?.[0]
    if(!Array.isArray(generator)||!Array.isArray(group?.representative)) return null
    const axis=generator.findIndex(value=>Number(value)!==0)
    if(axis<0) return null
    const rep=Number(group.representative[axis])||0
    const gen=Number(generator[axis])||0
    if(!(gen!==0)) return null
    const xs=group.formulas.map(formula=>{
        const coord=Number(formula?.stoichiometry?.[axis])||0
        const coefficient=(coord-rep)/gen
        const rounded=Math.round(coefficient)
        return Math.abs(coefficient-rounded)>1e-8?null:rounded
    })
    if(xs.some(value=>value===null)) return null
    const min=Math.min(...xs)
    return group.formulas.map((formula,index)=>xs[index]-min+1)
}


/* Les DEUX repeat indices d'une formule dans un groupe de rang >= 2 : on
   decompose le vecteur de stoichiometrie sur la base generatrice du niveau
   (les deux premiers vecteurs independants), puis on ramene chaque axe a son
   minimum entier a 1. C'est la grille (i,j) qui porte les surfaces du cube :
   les deux axes du sol sont les deux repetitions, la hauteur empile
   l'intensite et la tranche du groupe. */
export function groupRepeatIndices2D(level,group){
    const u=level?.vectors?.[0]
    const v=level?.vectors?.[1]
    const representative=group?.representative
    const formulas=group?.formulas
    if(!Array.isArray(u)||!Array.isArray(v)||!Array.isArray(representative)||!Array.isArray(formulas)) return null
    let axisA=-1,axisB=-1,det=0
    for(let a=0;a<u.length-1&&axisA<0;a++){
        for(let b=a+1;b<u.length;b++){
            const candidate=Number(u[a])*Number(v[b])-Number(u[b])*Number(v[a])
            if(Math.abs(candidate)>1e-12){
                axisA=a
                axisB=b
                det=candidate
                break
            }
        }
    }
    if(axisA<0||Math.abs(det)<=1e-12) return null
    const raw=formulas.map(formula=>{
        const stoichiometry=formula?.stoichiometry
        if(!Array.isArray(stoichiometry)) return null
        const dx=(Number(stoichiometry[axisA])||0)-(Number(representative[axisA])||0)
        const dy=(Number(stoichiometry[axisB])||0)-(Number(representative[axisB])||0)
        const i=(dx*Number(v[axisB])-dy*Number(v[axisA]))/det
        const j=(Number(u[axisA])*dy-Number(u[axisB])*dx)/det
        const ri=Math.round(i),rj=Math.round(j)
        if(!Number.isSafeInteger(ri)||!Number.isSafeInteger(rj)
            ||Math.abs(i-ri)>1e-8||Math.abs(j-rj)>1e-8) return null
        return {i:ri,j:rj}
    })
    if(raw.some(value=>value===null)) return null
    if(!raw.length) return null
    const iMin=Math.min(...raw.map(value=>value.i))
    const jMin=Math.min(...raw.map(value=>value.j))
    return raw.map(value=>({i:value.i-iMin+1,j:value.j-jMin+1}))
}
