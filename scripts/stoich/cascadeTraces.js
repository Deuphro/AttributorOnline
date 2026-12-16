/* =====================================================================
   cascadeTraces.js — construction des TRACES du cube de cascade par rang.

   C'est ici qu'une liste de groupes d'un niveau de rang (avec leurs
   formules et éventuellement un fit) devient un ensemble de traces 3D que
   Plot3DWebGL sait afficher. UNE trace par groupe, UNE trace par fit —
   c'est ce qui rend le hide/shade par groupe bon marché (cf cascade.js).
   ===================================================================== */
import {Wave,Segment3DTrace,SurfaceTrace} from "../formats.js"
import {rankGroupOrder,groupIndex,groupRepeatIndices} from "./cascade.js"

/* Couleur stable d'un groupe pour le cascade — un dégradé doré par numéro
   de tranche, du même esprit que le groupColor existant du nœud, pour que
   les tranches voisines restent distinguables en perspective. */
function cascadeGroupColor(group,z){
    if(group?.color) return group.color
    const golden=(z-1)*0.618033988749895
    const hue=(0.12+golden)%1
    return `hsl(${Math.round(hue*360)},72%,58%)`
}

/* ----------------------------------------------------------------
   buildCascadeTraces(level, {rank, fitForGroup})

   `level` — un niveau de projectionLevels (rankOneLevel pour le rang 1).
   `fitForGroup` — groupe -> fitDistribution|null. Sert à dessiner la
       polyligne du modèle AU-DESSUS des tiges de la même tranche.

   Chaque trace Segment3DTrace (id `cascade/rank{r}/g{idx+1}`) porte UNE TIGE
   par formule (base intensité 0 → intensité), dans un `wave` [nx*2,1,3] lu en
   paires; le moteur lit la colonne z comme une COORDONNÉE, pas comme une
   hauteur: on y met directement la tranche.
   ---------------------------------------------------------------- */

export function buildCascadeTraces(level,{rank=1,fitForGroup=()=>null}={}){
    if(!level?.groups) return []
    const traces=[]
    const order=rankGroupOrder(level)
    const groups=level.groups
    /* On itère DANS l'ordre d'affichage: order[p]=index du groupe qui porte
       la tranche p+1, pour que les groupes les plus riches (premiers de
       order) tombent en bas du cube de cascade et restent lisibles. */
    for(let p=0;p<order.length;p++){
        const group=groups[order[p]]
        const z=p+1
        const formulas=group.formulas??[]
        const nx=formulas.length
        if(nx>0){
            /* UNE TIGE PAR FORMULE au lieu d'un point: le segment part de la
               base (intensité 0) et monte à l'intensité de la formule, sur le
               même repeat index et la même tranche — le figuré « bâton » qui
               rend la hauteur intrinsèquement lisible (et prêt à recevoir un
               gradient d'intensité via pointColors par tige). */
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
                title:`rank ${rank} · group ${z}`,
                wave,
                options:{color:cascadeGroupColor(group,z),opacity:0.95,pointColors:group.pointColors??null}
            }))
        }
        // polyligne du fit, le long de la même tranche: un segment par
        // paire de points consécutifs (Segment3DTrace lit les couples).
        const fit=fitForGroup?.(group)
        if(fit?.yPred?.length&&fit.x?.length>1){
            const nx=fit.x.length
            const wave=new Wave(nx*2,1,3)
            wave.labels=["repeat index","intensity",`group ${z}`]
            for(let i=0;i<nx;i++){
                const k=fit.x[i]
                const y=fit.yPred[i]
                wave.core[wave.index(i*2,0,0)]=k
                wave.core[wave.index(i*2,0,1)]=y
                wave.core[wave.index(i*2,0,2)]=z
                wave.core[wave.index(i*2+1,0,0)]=k
                wave.core[wave.index(i*2+1,0,1)]=y
                wave.core[wave.index(i*2+1,0,2)]=z
            }
            traces.push(new Segment3DTrace({
                id:`cascade/rank${rank}/g${z}/fit`,
                title:`rank ${rank} · group ${z} fit`,
                wave,
                options:{color:cascadeGroupColor(group,z),opacity:0.9}
            }))
        }
    }
    return traces
}

/* ---------------------------------------------------------------------
   Les ranks supérieurs n'ont pas de fit pour l'instant; le nuage y est une
   série de TRANCHES DE SURFACE, une par groupe, empilées sur z dans l'ordre
   des groupes. C'est la généralisation naturelle du cascade: on a deux
   dimensions libres par classe, donc chaque groupe devient un tapis au lieu
   d'une courbe.
   --------------------------------------------------------------------- */
export function buildRankStackTraces(level,{rank=1}={}){
    if(!level?.groups) return []
    const traces=[]
    const order=rankGroupOrder(level)
    const groups=level.groups
    /* une échelle de hauteur COMMUNE à toutes les tranches: c'est elle qui
       rend les intensités comparables entre groupes — chaque tapis normalise
       sa forme à sa propre hauteur, mais sa magnitude reste lisible dans le
       cube, pas juste à l'intérieur de sa tranche */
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
        /* une grille grossière par groupe: la première dimension du free
           reste sous forme de ligne, la seconde est dépliée en colonnes pour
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
                /* la colonne z porte la HAUTEUR (l'intensité): c'est la
                   colonne que buildSurface projette via surfaceHeightMap.
                   L'échelonnage en tranches se fait par zOffset, en unités de
                   hauteur post-mapping, pour que chaque tapis ait sa bande */
                wave.core[wave.index(ix,iy,2)]=Number(f.intensity)||0
            }
        }
        traces.push(new SurfaceTrace({
            id:`stack/rank${rank}/g${z}`,
            title:`rank ${rank} · group ${z}`,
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
