/* =====================================================================
   cascadeTraces.js - construction des TRACES du cube de cascade par rang.

   C'est ici qu'une liste de groupes d'un niveau de rang (avec leurs
   formules et eventuellement un fit) devient un ensemble de traces 3D que
   Plot3DWebGL sait afficher. UNE trace par groupe, UNE trace par fit -
   c'est ce qui rend le hide/shade par groupe bon marche (cf cascade.js).
   ===================================================================== */
import {Wave,Segment3DTrace,SurfaceTrace} from "../formats.js"
import {rankGroupOrder,groupRepeatIndices} from "./cascade.js"

/* Couleur stable d'un groupe pour le cascade - un degrade dore par numero
   de tranche, du meme esprit que le groupColor existant du noeud, pour que
   les tranches voisines restent distinguables en perspective. */
function cascadeGroupColor(group,z){
    if(group?.color) return group.color
    const golden=(z-1)*0.618033988749895
    const hue=(0.12+golden)%1
    return `hsl(${Math.round(hue*360)},72%,58%)`
}

/* ------------------------------------------------------------------------
   L'ÉTENDUE DU PAVÉ pour le rang 1. Le cube par défaut écrase les tranches :
   z (numéro de groupe) va de 1 à Ng tandis que x (repeat index) n'a que
   quelques colonnes. Chaque axe mappé sur [-1,1], UN pas de groupe vaut
   2/(Ng-1) monde quand UN pas de repeat index vaut 2/(nRep-1) — avec 20
   tranches et 4 colonnes, les tranches sont 6× plus fines que les colonnes,
   et le moulage du fit n'est pas jugeable.

   On garde donc x a pleine taille du cube (l'espacement actuel des colonnes
   est celui que l'oeil connait déjà) et on étire z proportionnellement au
   nombre de pas de tranches : chaque tranche a la même épaisseur visuelle
   que chaque colonne. y (intensité) garde toute la hauteur. Le ratio est
   écrit ici parce qu'il duplique exactement les coordonnées que
   buildCascadeTraces va écrire dans les traces (repeat indices ou chute sur
   la position dans le groupe) — pas une seconde copie de l'arithmétique.
   ------------------------------------------------------------------------ */
export function cascadeBoxExtent(level){
    let xMin=Infinity,xMax=-Infinity
    for(const group of level?.groups??[]){
        const xs=groupRepeatIndices(level,group)
        const formulas=group.formulas??[]
        for(let i=0;i<formulas.length;i++){
            const k=xs?xs[i]:i
            if(k<xMin) xMin=k
            if(k>xMax) xMax=k
        }
    }
    if(!Number.isFinite(xMin)) return {x:1,y:1,z:1}
    const xSpan=Math.max(xMax-xMin,1)
    const zSpan=Math.max((level.groups.length-1)||0,1)
    return {x:1,y:1,z:zSpan/xSpan}
}

/* ----------------------------------------------------------------
   buildCascadeTraces(level, {rank, fitForGroup})

   `level` - un niveau de projectionLevels (rankOneLevel pour le rang 1).
   `fitForGroup` - groupe -> fitDistribution|null. Sert a dessiner la
       polyligne du modele AU-DESSUS des tiges de la meme tranche.

   Chaque trace Segment3DTrace (id `cascade/rank{r}/g{idx+1}`) porte UNE TIGE
   par formule (base intensite 0 -> intensite), dans un `wave` [nx*2,1,3] lu en
   paires; le moteur lit la colonne z comme une COORDONNEE, pas comme une
   hauteur: on y met directement la tranche.
   ---------------------------------------------------------------- */

export function buildCascadeTraces(level,{rank=1,fitForGroup=()=>null}={}){
    if(!level?.groups) return []
    const traces=[]
    const order=rankGroupOrder(level)
    const groups=level.groups
    /* On itere DANS l'ordre d'affichage: order[p]=index du groupe qui porte
       la tranche p+1, pour que les groupes les plus riches (premiers de
       order) tombent en bas du cube de cascade et restent lisibles. */
    for(let p=0;p<order.length;p++){
        const group=groups[order[p]]
        const z=p+1
        const formulas=group.formulas??[]
        const nx=formulas.length
        if(nx>0){
            /* UNE TIGE PAR FORMULE au lieu d'un point: le segment part de la
               base (intensite 0) et monte a l'intensite de la formule, sur le
               meme repeat index et la meme tranche - le figure " baton " qui
               rend la hauteur intrinsequement lisible (et pret a recevoir un
               gradient d'intensite via pointColors par tige). */
            const wave=new Wave(nx*2,1,3)
            wave.labels=["repeat index","intensity",`group ${z}`]
            const xs=groupRepeatIndices(level,group)
            for(let i=0;i<nx;i++){
                const f=formulas[i]
                const intensity=Number(f.intensity)||0
                const k=xs?xs[i]:i
                wave.core[wave.index(i*2,0,0)]=k
                wave.core[wave.index(i*2,0,1)]=0
                wave.core[wave.index(i*2,0,2)]=z
                wave.core[wave.index(i*2+1,0,0)]=k
                wave.core[wave.index(i*2+1,0,1)]=intensity
                wave.core[wave.index(i*2+1,0,2)]=z
            }
            traces.push(new Segment3DTrace({
                id:`cascade/rank${rank}/g${z}`,
                title:`rank ${rank} - group ${z}`,
                wave,
                options:{color:cascadeGroupColor(group,z),opacity:0.95,pointColors:group.pointColors??null,ramp:true}
            }))
        }
        // polyligne du fit, le long de la meme tranche: Segment3DTrace lit des
        // couples DISJOINTS (sommets 0-1, 2-3, ...). Une polyligne de nx points
        // = nx-1 segments consecutifs, donc chaque point interieur est ecrit
        // deux fois: p0,p1,p1,p2,p2,p3,... -> 2*(nx-1) sommets au total.
        const fit=fitForGroup?.(group)
        if(fit?.yPred?.length&&fit.x?.length>1){
            const nx=fit.x.length
            const wave=new Wave((nx-1)*2,1,3)
            wave.labels=["repeat index","intensity",`group ${z}`]
            for(let i=0;i<nx-1;i++){
                wave.core[wave.index(i*2,0,0)]=fit.x[i]
                wave.core[wave.index(i*2,0,1)]=fit.yPred[i]
                wave.core[wave.index(i*2,0,2)]=z
                wave.core[wave.index(i*2+1,0,0)]=fit.x[i+1]
                wave.core[wave.index(i*2+1,0,1)]=fit.yPred[i+1]
                wave.core[wave.index(i*2+1,0,2)]=z
            }
            traces.push(new Segment3DTrace({
                id:`cascade/rank${rank}/g${z}/fit`,
                title:`rank ${rank} - group ${z} fit`,
                wave,
                options:{color:cascadeGroupColor(group,z),opacity:0.9}
            }))
        }
    }
    return traces
}

/* ---------------------------------------------------------------------
   Les ranks superieurs n'ont pas de fit pour l'instant; le nuage y est une
   serie de TRANCHES DE SURFACE, une par groupe, empilees sur z dans l'ordre
   des groupes. C'est la generalisation naturelle du cascade: on a deux
   dimensions libres par classe, donc chaque groupe devient un tapis au lieu
   d'une courbe.
   --------------------------------------------------------------------- */
export function buildRankStackTraces(level,{rank=1}={}){
    if(!level?.groups) return []
    const traces=[]
    const order=rankGroupOrder(level)
    const groups=level.groups
    /* une echelle de hauteur COMMUNE a toutes les tranches: c'est elle qui
       rend les intensites comparables entre groupes - chaque tapis normalise
       sa forme a sa propre hauteur, mais sa magnitude reste lisible dans le
       cube, pas juste a l'interieur de sa tranche */
    let globalMax=1
    for(const group of groups){
        for(const formula of group.formulas??[]){
            const value=Number(formula.intensity)||0
            if(value>globalMax) globalMax=value
        }
    }
    const height=0.28
    const zStep=0.6
    for(let p=0;p<order.length;p++){
        const group=groups[order[p]]
        const z=p+1
        const formulas=group.formulas??[]
        if(!formulas.length) continue
        /* une grille grossiere par groupe: la premiere dimension du free
           reste sous forme de ligne, la seconde est depliee en colonnes pour
           donner une surface lisible (un tapis par groupe, pas une pelote) */
        const nx=formulas.length
        const ny=Math.min(6,formulas.length)
        const wave=new Wave(nx,ny,3)
        wave.labels=["repeat index","intensity",`group ${z}`]
        const xs=groupRepeatIndices(level,group)
        for(let iy=0;iy<ny;iy++){
            for(let ix=0;ix<nx;ix++){
                const f=formulas[ix]
                wave.core[wave.index(ix,iy,0)]=xs?xs[ix]:ix
                wave.core[wave.index(ix,iy,1)]=Number(f.intensity)||0
                /* la colonne z porte la HAUTEUR (l'intensite): c'est la
                   colonne que buildSurface projette via surfaceHeightMap.
                   L'echelonnage en tranches se fait par zOffset, en unites de
                   hauteur post-mapping, pour que chaque tapis ait sa bande */
                wave.core[wave.index(ix,iy,2)]=Number(f.intensity)||0
            }
        }
        traces.push(new SurfaceTrace({
            id:`stack/rank${rank}/g${z}`,
            title:`rank ${rank} - group ${z}`,
            wave,
            options:{
                colormap:"coolwarm",
                height,
                heightRange:[0,globalMax],
                zOffset:(z-1)*zStep,
                opacity:0.8
            }
        }))
    }
    return traces
}
