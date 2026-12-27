/* =====================================================================
   cascadeTraces.js - construction des TRACES du cube de cascade par rang.

   C'est ici qu'une liste de groupes d'un niveau de rang (avec leurs
   formules et eventuellement un fit) devient un ensemble de traces 3D que
   Plot3DWebGL sait afficher. UNE trace par groupe, UNE trace par fit -
   c'est ce qui rend le hide/shade par groupe bon marche (cf cascade.js).
   ===================================================================== */
import {Wave,Segment3DTrace,SurfaceTrace} from "../formats.js"
import {rankGroupOrder,groupRepeatIndices,groupRepeatIndices2D} from "./cascade.js"
import {evaluateDistribution} from "../distributionFitKernel.js"

/* Couleur stable d'un groupe pour le cascade - un degrade dore par numero
   de tranche, du meme esprit que le groupColor existant du noeud, pour que
   les tranches voisines restent distinguables en perspective. */
export function cascadeGroupColor(group,z){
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

/* --------------------------------------------------------------------
   LE RIDEAU DU FIT. Le modele vit sur les repeat indices observes (quelques
   points). Pour une vue lisible, on re-trace sa COURBE 10 fois plus dense le
   long de x (FIT_DENSITY), puis on en fait une NAPPE VERTICALE qui descend
   de la courbe jusqu'au sol (intensite 0) - la traduction de « une surface
   qui va jusqu'au sol » au lieu d'un fil couleur dur.

   sampleFit re-echantillonne le MODELE quand ses parametres sont connus
   (le fit retourne aussi parameterVector: Float64Array [amplitude, shape,
   location] et options {m0, massUnit, xIsIndex, ...}), sinon le repli est
   une interpolation lineaire des yPred - la forme est moins juste mais les
   points du modele restent relies, et c'est le sentier que le test node
   peut exercer sans worker.
   -------------------------------------------------------------------- */
const FIT_DENSITY=10

function interpFit(fit,x){
    const xs=fit.x
    if(x<=xs[0]) return Number(fit.yPred[0])||0
    if(x>=xs[xs.length-1]) return Number(fit.yPred[xs.length-1])||0
    for(let i=0;i<xs.length-1;i++){
        const xa=xs[i],xb=xs[i+1]
        if(x>=xa&&x<=xb){
            const t=(x-xa)/Math.max(xb-xa,1e-12)
            return Number(fit.yPred[i])*(1-t)+Number(fit.yPred[i+1])*t
        }
    }
    return Number(fit.yPred[xs.length-1])||0
}

function sampleFit(fit,density=FIT_DENSITY){
    if(!fit?.x?.length||fit.x.length<2) return null
    const x0=Number(fit.x[0]),x1=Number(fit.x[fit.x.length-1])
    if(!(x1>x0)) return null
    const count=(fit.x.length-1)*density+1
    const x=new Float64Array(count)
    const y=new Float64Array(count)
    /* Argument d'ordre du kernel: [amplitude, shape, location], le meme ordre
       qui a construit fit.parameters via settings.parameterNames. */
    const params=fit.parameterVector??(fit.parameters?Array.from(Object.values(fit.parameters)):null)
    const hasModel=fit.model&&params&&fit.options
    for(let i=0;i<count;i++){
        const t=i/(count-1)
        const xi=x0+(x1-x0)*t
        x[i]=xi
        y[i]=hasModel
            ?evaluateDistribution(fit.model,xi,params,fit.options)
            :interpFit(fit,xi)
    }
    return {x,y}
}

/* A group's own maximum sets its normalisation scale. Formula peaks and the
   sampled fit share that scale so the model keeps its height relative to the
   measured stems; without a fit the formula peaks alone define the scale. */
function sampledGroupScale(formulas,dense){
    let max=0
    for(const formula of formulas??[]){
        const value=Math.abs(Number(formula?.intensity)||0)
        if(value>max) max=value
    }
    if(dense){
        for(const value of dense.y){
            const magnitude=Math.abs(Number(value)||0)
            if(magnitude>max) max=magnitude
        }
    }
    return max>0?max:1
}

export function groupNormalizationScale(group,fit=null){
    return sampledGroupScale(group?.formulas??[],sampleFit(fit))
}

export function buildCascadeTraces(level,{rank=1,fitForGroup=()=>null,order=null,normalize=false}={}){
    if(!level?.groups) return []
    const traces=[]
    const ordered=order??rankGroupOrder(level)
    const groups=level.groups
    /* On itere DANS l'ordre d'affichage: order[p]=index du groupe qui porte
       la tranche p+1, pour que les groupes les plus riches (premiers de
       order) tombent en bas du cube de cascade et restent lisibles. */
    for(let p=0;p<ordered.length;p++){
        const group=groups[ordered[p]]
        const z=p+1
        const formulas=group.formulas??[]
        const nx=formulas.length
        const fit=fitForGroup?.(group)??null
        const dense=sampleFit(fit)
        const scale=normalize?sampledGroupScale(formulas,dense):1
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
                const intensity=(Number(f.intensity)||0)/scale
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
        // RIDEAU du fit: la courbe du modele, densifiee 10x le long des repeat
        // indices, puis extendede jusqu'au sol (intensite 0). SurfaceTrace lit
        // une grille [nx, ny]: ny=2, ligne 0 = la courbe, ligne 1 = le sol, et
        // la 3e colonne porte la TRANCHES en coordonnee brute (directZ) - la
        // nappe est donc verticale dans le cube, pas un tapis horizontal.
        if(dense){
            const nx=dense.x.length
            const wave=new Wave(nx,2,3)
            wave.labels=["repeat index","intensity",`group ${z}`]
            for(let i=0;i<nx;i++){
                wave.core[wave.index(i,0,0)]=dense.x[i]
                wave.core[wave.index(i,0,1)]=dense.y[i]/scale
                wave.core[wave.index(i,0,2)]=z
                wave.core[wave.index(i,1,0)]=dense.x[i]
                wave.core[wave.index(i,1,1)]=0
                wave.core[wave.index(i,1,2)]=z
            }
            traces.push(new SurfaceTrace({
                id:`cascade/rank${rank}/g${z}/fit`,
                title:`rank ${rank} - group ${z} fit`,
                wave,
                options:{
                    /* directZ: la 3e colonne est la tranche (coordonnee brute),
                       pas une hauteur - buildSurface ecrit world.z(z) sans la
                       mapper, et peint la nappe d'une couleur UNIE (celle du
                       groupe) a la place du ramp de hauteur. L'opacite reduite
                       fait qu'elle se lit comme un fond, pas comme un fil. */
                    directZ:true,
                    color:cascadeGroupColor(group,z),
                    opacity:0.45
                }
            }))
        }
    }
    return traces
}

/* ---------------------------------------------------------------------
   Les ranks superieurs vivent sur une GRILLE (i,j) de repetition: chaque
   groupe porte UNE TIGE PAR MESURE (de la base de sa bande jusqu'a son
   intensite, comme la cascade du rang 1). Aucune surface n'est tracee pour
   les mesures : elle ecraserait la lecture. Un fit 2D, quand le groupe en a
   un, ajoute la SEULE SURFACE du modele, echantillonnee par le noeud
   (`fitSurfaceForGroup` renvoie deja {nx, ny, core} avec x=i, y=j, z=hauteur
   en intensites ORIGINALES, non normalisees) - ce module reste PUR: il ne
   sait pas echantillonner, il ne fait que lire la grille qu'on lui donne, a
   la meme echelle et sur le meme zOffset que les tiges observees.
   --------------------------------------------------------------------- */
export const RANK_STACK_HEIGHT=0.28
export const RANK_STACK_Z_STEP=0.6
export const RANK_STACK_FIT_LIFT=0.02
export const RANK_ISOLATE_HEIGHT=1

export function rankStackGlobalMax(level){
    let globalMax=1
    for(const group of level?.groups??[]){
        for(const formula of group.formulas??[]){
            const value=Number(formula.intensity)||0
            if(value>globalMax) globalMax=value
        }
    }
    return globalMax
}

export function rankStackHeightValue(intensity,{level=null,normalize=false,groupMax=1,z=1,fit=false,globalMax=null,isolated=false}={}){
    const fraction=(()=>{
        if(isolated){
            const scale=Math.max(Number(groupMax)||0,Number.MIN_VALUE)
            return Math.min(1,Math.max(0,(Number(intensity)||0)/scale))
        }
        const maximum=globalMax??rankStackGlobalMax(level)
        const scale=normalize
            ?Math.max(Number(groupMax)||0,Number.MIN_VALUE)
            :Math.max(Number(maximum)||0,Number.MIN_VALUE)
        return Math.min(1,Math.max(0,(Number(intensity)||0)/scale))
    })()
    if(isolated){
        return fraction*RANK_ISOLATE_HEIGHT+(fit?RANK_STACK_FIT_LIFT:0)
    }
    return fraction*RANK_STACK_HEIGHT+(Math.max(1,Number(z)||1)-1)*RANK_STACK_Z_STEP
        +(fit?RANK_STACK_FIT_LIFT:0)
}

/* `isolatedKey` reduit la pile a UN groupe et lui rend TOUTE l'amplitude de
   l'axe intensite : plus d'offset d'empilement, height=1 au lieu de 0.28, et
   une echelle propre au groupe (son max) quel que soit `normalize`. Le cube
   recadre alors naturellement ses bornes sur ce seul groupe. */
export function buildRankStackTraces(level,{rank=1,order=null,normalize=false,isolatedKey=null,fitSurfaceForGroup=()=>null}={}){
    if(!level?.groups) return []
    const traces=[]
    const ordered=order??rankGroupOrder(level)
    const groups=level.groups
    const globalMax=rankStackGlobalMax(level)
    const isolated=isolatedKey!=null
    for(let p=0;p<ordered.length;p++){
        const group=groups[ordered[p]]
        const z=p+1
        if(isolated&&group.key!==isolatedKey) continue
        const formulas=group.formulas??[]
        if(!formulas.length) continue
        const groupMax=sampledGroupScale(formulas,null)
        const height=isolated?RANK_ISOLATE_HEIGHT:RANK_STACK_HEIGHT
        const heightRange=isolated
            ?[0,RANK_ISOLATE_HEIGHT]
            :(normalize?[0,1]:[0,globalMax])
        const zOffset=isolated?0:(z-1)*RANK_STACK_Z_STEP
        const coords2D=groupRepeatIndices2D(level,group)
        const xs1=coords2D?null:groupRepeatIndices(level,group)
        const positions=formulas.map((formula,index)=>{
            const ij=coords2D?.[index]??{i:xs1?.[index]??index+1,j:1}
            return {i:ij.i,j:ij.j,intensity:Number(formula.intensity)||0}
        })
        /* UNE TIGE PAR MESURE, comme la cascade du rang 1 : base de la bande
           -> intensite de la formule. Segment3DTrace ne passe pas par le
           height mapping : on ecrit donc directement l'ordonnee empilee en y,
           a cote de x=i et z=j. */
        const stemWave=new Wave(positions.length*2,1,3)
        stemWave.labels=["repeat index i","intensity","repeat index j"]
        for(let index=0;index<positions.length;index++){
            const position=positions[index]
            const top=rankStackHeightValue(position.intensity,{
                normalize,groupMax,globalMax,z,isolated
            })
            stemWave.core[stemWave.index(index*2,0,0)]=position.i
            stemWave.core[stemWave.index(index*2,0,1)]=zOffset
            stemWave.core[stemWave.index(index*2,0,2)]=position.j
            stemWave.core[stemWave.index(index*2+1,0,0)]=position.i
            stemWave.core[stemWave.index(index*2+1,0,1)]=top
            stemWave.core[stemWave.index(index*2+1,0,2)]=position.j
        }
        traces.push(new Segment3DTrace({
            id:`stack/rank${rank}/g${z}`,
            title:`rank ${rank} - group ${z}`,
            wave:stemWave,
            options:{
                color:cascadeGroupColor(group,z),
                opacity:0.95,
                pointColors:group.pointColors??null,
                ramp:true
            }
        }))
        const fitSurface=fitSurfaceForGroup?.(group)??null
        if(fitSurface&&fitSurface.nx>1&&fitSurface.ny>1&&fitSurface.core){
            const {nx:fsNx,ny:fsNy,core:fsCore}=fitSurface
            const fitWave=new Wave(fsNx,fsNy,3)
            fitWave.labels=["repeat index i","repeat index j","intensity"]
            for(let iy=0;iy<fsNy;iy++){
                for(let ix=0;ix<fsNx;ix++){
                    const cell=iy*fsNx+ix
                    fitWave.core[fitWave.index(ix,iy,0)]=fsCore[cell]
                    fitWave.core[fitWave.index(ix,iy,1)]=fsCore[fsNx*fsNy+cell]
                    fitWave.core[fitWave.index(ix,iy,2)]=fsCore[2*fsNx*fsNy+cell]/(isolated||normalize?Math.max(groupMax,Number.MIN_VALUE):1)
                }
            }
            traces.push(new SurfaceTrace({
                id:`stack/rank${rank}/g${z}/fit`,
                title:`rank ${rank} - group ${z} fit 2D`,
                wave:fitWave,
                options:{
                    colormap:"viridis",
                    height,
                    heightAxis:"y",
                    heightRange,
                    zOffset:isolated?RANK_STACK_FIT_LIFT:(z-1)*RANK_STACK_Z_STEP+RANK_STACK_FIT_LIFT,
                    opacity:0.55
                }
            }))
        }
    }
    return traces
}
