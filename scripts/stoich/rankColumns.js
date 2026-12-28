/* =====================================================================
   rankColumns.js — la description de la table des groupes par rang.

   Tout ce qui est propre à la stoechiométrie vit ici : le jeu de colonnes
   (métadonnées de groupe, puis modèle/paramètres/métrique après un fit),
   comment chaque cellule est rendue, comment chaque colonne se trie, et le
   thème CSS `.sat-*`. VirtualTable (scripts/ui/VirtualTable.js) ne connaît
   que ce contrat déclaratif.
   ===================================================================== */
import {GROUP_COLUMNS,QUALITY_METRICS} from "./rankTable.js"

const NARROW_WIDTH="minmax(2.4em,1fr)"
const WIDE_WIDTH="minmax(4em,1.6fr)"
const NARROW_KEYS=new Set(["groupNumber","formulaCount","intensity","targetCount","model"])

export const RANK_TABLE_CLASSES={
    table:"sat-table",
    head:"sat-head",
    headRow:"sat-head-row",
    headCell:"sat-head-cell",
    headText:"sat-head-text",
    headSort:"sat-head-sort",
    rows:"fc-viewport-wrap sat-rows",
    row:"sat-row",
    cell:"sat-cell",
    pinHead:"sat-pin-head",
    pinCell:"sat-pin-cell",
    pinBox:"sat-pin-box"
}

export function rankRowClass(row){
    return [
        row&&!row.error&&row.fit?"has-fit":null,
        row&&row.error?"fit-error":null
    ].filter(Boolean).join(" ")
}

export function formatRankNumber(value){
    if(value===null||value===undefined||!Number.isFinite(Number(value))) return "—"
    return new Intl.NumberFormat(undefined,{maximumSignificantDigits:5}).format(Number(value))
}

function rendererFor(key){
    switch(key){
        case "groupNumber": return (cell,row)=>{cell.textContent=row.groupNumber}
        case "formulaCount": return (cell,row)=>{cell.textContent=row.formulaCount}
        case "intensity": return (cell,row)=>{cell.textContent=formatRankNumber(row.intensity)}
        case "targetCount": return (cell,row)=>{cell.textContent=row.targetCount}
        case "model": return (cell,row)=>{cell.textContent=row.model??"—"}
        case "parameters": return (cell,row)=>{
            if(row.error) cell.textContent="error"
            else if(!row.parameters) cell.textContent="—"
            else cell.textContent=Object.entries(row.parameters)
                .map(([name,value])=>`${name}=${formatRankNumber(value)}`)
                .join(" · ")
        }
        default: return (cell,row)=>{
            cell.textContent=row.quality===null||row.quality===undefined
                ?"—"
                :formatRankNumber(row.quality)
        }
    }
}

function sortValueFor(key){
    switch(key){
        case "groupNumber": return row=>row.groupNumber
        case "formulaCount": return row=>row.formulaCount
        case "intensity": return row=>row.intensity
        case "targetCount": return row=>row.targetCount
        case "model": return row=>row.model??""
        case "parameters": return row=>JSON.stringify(row.parameters??{})
        default: return row=>key===row.qualityMetric
            ?row.quality
            :(typeof row[key]==="number"?row[key]:null)
    }
}

function decorate(column){
    return {
        align:"center",
        ...column,
        width:column.width??(NARROW_KEYS.has(column.key)?NARROW_WIDTH:WIDE_WIDTH),
        sortValue:column.sortValue??sortValueFor(column.key),
        render:column.render??rendererFor(column.key)
    }
}

function defaultColumns({hasFits=false,metricDef=null,qualityMetric="rmse"}){
    const columns=[...GROUP_COLUMNS]
    if(hasFits){
        const metric=metricDef??QUALITY_METRICS.find(entry=>entry.key===qualityMetric)??QUALITY_METRICS[0]
        columns.push({key:"model",label:"Model",align:"center"})
        columns.push({key:"parameters",label:"Parameters",align:"center"})
        columns.push({key:metric.key,label:metric.label,align:"center"})
    }
    return columns
}

export function rankColumns({columns=null,hasFits=false,metricDef=null,qualityMetric="rmse"}={}){
    const list=Array.isArray(columns)&&columns.length
        ?columns
        :defaultColumns({hasFits,metricDef,qualityMetric})
    return list.map(decorate)
}
