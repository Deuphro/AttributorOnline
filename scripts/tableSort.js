/* =====================================================================
   tableSort.js — tri générique de lignes de tableau, sans DOM ni métier.

   Sert à VirtualTable (scripts/ui/VirtualTable.js) et à rankTable.js.
   Une colonne décrit son tri de l'une des deux façons suivantes :
     - `sortValue(row)` : valeur comparée (nombre, chaîne, null…), les
       valeurs absentes/NaN vont en fin de tableau dans les DEUX sens ;
     - `compare(a,b)`   : comparateur complet, la direction est appliquée
       par sortRows (renvoyer <0, 0, >0).
   `tieBreak(a,b)` départage les égalités et n'est jamais inversé par
   `descending` : l'ordre des lignes reste stable quand on inverse le tri.
   ===================================================================== */

export function isMissingSortValue(value){
    return value===null||value===undefined
        ||(typeof value==="number"&&!Number.isFinite(value))
}

export function compareSortValues(left,right){
    const aMissing=isMissingSortValue(left)
    const bMissing=isMissingSortValue(right)
    if(aMissing&&bMissing) return 0
    if(aMissing) return 1
    if(bMissing) return -1
    if(typeof left==="number"&&typeof right==="number") return left-right
    return String(left).localeCompare(String(right))
}

export function columnValue(row,column){
    if(!column) return null
    if(typeof column.sortValue==="function") return column.sortValue(row)
    return row?.[column.key]??null
}

export function compareRowsByColumn(left,right,column,{descending=false}={}){
    if(!column) return 0
    const sign=descending?-1:1
    if(typeof column.compare==="function"){
        const base=column.compare(left,right)
        return base===0?0:sign*base
    }
    const av=columnValue(left,column)
    const bv=columnValue(right,column)
    const base=compareSortValues(av,bv)
    if(base===0) return 0
    if(isMissingSortValue(av)||isMissingSortValue(bv)) return base
    return sign*base
}

export function sortRows(rows,{column=null,columns=null,key=null,descending=false,tieBreak=null}={}){
    const resolved=column??(columns&&key?columns.find(entry=>entry.key===key)??null:null)
    return [...(rows??[])].sort((left,right)=>{
        const base=compareRowsByColumn(left,right,resolved,{descending})
        if(base!==0) return base
        return typeof tieBreak==="function"?tieBreak(left,right):0
    })
}
