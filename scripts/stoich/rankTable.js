/* =====================================================================
   rankTable.js — la table VIRTUALISÉE de groupes par rang (widget droit).

   La table est l'outil d'inspection fin des groupes rang par rang. Elle
   réunit ce que l'ancien dialog éclatait sur deux panneaux (« series » et
   « models ») : pour chaque groupe d'un rang — numéro, nombre de formules,
   intensité cumulée, nombre de cibles — puis, une fois le fit lancé, le
   modèle, SES paramètres (qui dépendent du modèle) et la métrique de
   qualité choisie.

   Ce module est PUR (aucun DOM) : il produit les lignes et le tri que la
   vue appelle. La virtualisation (fenêtre de ~10 lignes rendues) reste la
   responsabilité de VirtualRowList côté nœud.
   ===================================================================== */

/* La métrique de qualité du fit qui devient une colonne. Tout est stocké
   au sommet du résultat de fit (et non sous `parameters`). */
export const QUALITY_METRICS=[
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

/* Les paramètres par modèle, dans l'ordre lisible. Un fit stocke ses
   paramètres sous `result.parameters` (un objet). */
export const MODEL_PARAMETERS={
    wesslau:["amplitude","alpha","mu"],
    flory_schulz:["amplitude","a"],
    schulz_zimm:["amplitude","z","Mn"],
    flory_schulz_2d:["amplitude","a","b"],
    wesslau_2d:["amplitude","alphaI","muI","alphaJ","muJ","rho"],
    bivariate_normal_2d:["amplitude","muI","sigmaI","muJ","sigmaJ","rho"]
}
export const MODEL_LABELS={
    wesslau:"Weßlau",
    flory_schulz:"Flory–Schulz",
    schulz_zimm:"Schulz–Zimm",
    flory_schulz_2d:"Flory–Schulz 2D",
    wesslau_2d:"Weßlau 2D",
    bivariate_normal_2d:"Bivarié Normal"
}

/* Les colonnes « métadonnées de groupe », communes à tous les rangs. Le contenu
   des cellules est CENTRÉ (comme les en-têtes) : la table est un outil de
   lecture par rang, pas un tableau de nombres à comparer colonne par colonne —
   l'alignement à droite exhortait l'œil à comparer des colonnes que la
   virtualisation rend inutile de comparer. */
export const GROUP_COLUMNS=[{
    key:"groupNumber",label:"Group",align:"center"
},{
    key:"formulaCount",label:"Formulas",align:"center"
},{
    key:"intensity",label:"Intensity",align:"center"
},{
    key:"targetCount",label:"Targets",align:"center"
}]

/* ------------------------------------------------------------------
   rankTableRows(level, {fitByGroupKey, qualityMetric})

   `level`                — un niveau de projectionLevels (rang 1, 2, …).
   `fitByGroupKey`        — Map groupe.key -> résultat de fit | null/absent.
   `qualityMetric`        — clé de QUALITY_METRICS, colonne de qualité.

   Retourne un tableau de lignes {group, index, rank, ...colonnes}.
   Une ligne n'a de valeurs de fit que si le groupe a un fit réussi.
   ------------------------------------------------------------------ */
export function rankTableRows(level,{fitByGroupKey=null,qualityMetric="rmse"}={}){
    const rows=[]
    const groups=level?.groups??[]
    for(let position=0;position<groups.length;position++){
        const group=groups[position]
        const fit=fitByGroupKey?.get?.(group.key)??null
        const error=fit?.error??null
        const formulas=group.formulas??[]
        const intensity=group.intensity??formulas.reduce((sum,formula)=>sum+(Number(formula.intensity)||0),0)
        const targetCount=group.targetCount??formulas.reduce((sum,formula)=>sum+(formula.targets?.length??0),0)
        const quality=!error&&fit?Number(fit[qualityMetric]):null
        rows.push({
            group,
            index:position,
            rank:level.rank,
            groupNumber:position+1,
            formulaCount:formulas.length,
            intensity,
            targetCount,
            fit,
            error,
            model:!error&&fit?MODEL_LABELS[fit.model]??fit.model:null,
            parameters:!error&&fit?fit.parameters:null,
            quality:Number.isFinite(quality)?quality:null,
            qualityMetric:error?"":qualityMetric
        })
    }
    return rows
}

/* Les valeurs de tri par colonne, alignées sur le type (nombre d'abord,
   puis chaîne — les deux types ne se comparent pas entre eux sans tri
   numérique→null). La ligne ne garde de la métrique de qualité que la valeur
   de la métrique COURANTE (`quality`) et son nom (`qualityMetric`) : une
   colonne de métrique ne trie donc que si elle EST cette métrique choisie. */
function columnValue(row,key){
    switch(key){
        case "groupNumber": return row.groupNumber
        case "formulaCount": return row.formulaCount
        case "intensity": return row.intensity
        case "targetCount": return row.targetCount
        case "model": return row.model??""
        case "parameters": return JSON.stringify(row.parameters??{})
        default: {
            /* colonne de qualité (rmse/r²/…) ou inconnue */
            if(key===row.qualityMetric) return row.quality
            const value=row[key]
            return typeof value==="number"?value:null
        }
    }
}

/* Un champ de tri stable : les valuers de type « null » passent en fin
   (les groupes sans fit restent après ceux qui en ont), l'ordre est
   croissant, et le groupNumber départage les égalités. */
export function compareRows(left,right,key){
    const av=columnValue(left,key)
    const bv=columnValue(right,key)
    const aNull=av===null||av===undefined||(typeof av==="number"&&!Number.isFinite(av))
    const bNull=bv===null||bv===undefined||(typeof bv==="number"&&!Number.isFinite(bv))
    if(aNull&&bNull) return left.groupNumber-right.groupNumber
    if(aNull) return 1
    if(bNull) return -1
    if(typeof av==="number"&&typeof bv==="number") return av-bv
    return String(av).localeCompare(String(bv))
}

/* Retourne une copie triée des lignes. `descending` inverse le comparateur
   mais conserve le groupNumber comme dernier mot (le tri primaire reste la
   colonne choisie, jamais inversé par l'égalité). */
export function sortRankRows(rows,key,descending=false){
    const sign=descending?-1:1
    return [...rows].sort((a,b)=>{
        const base=compareRows(a,b,key)
        if(base===0) return 0
        return sign*base
    })
}
