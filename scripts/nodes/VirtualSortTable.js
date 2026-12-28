import {VirtualTable} from "../ui/VirtualTable.js"
import {RANK_TABLE_CLASSES,rankColumns,rankRowClass} from "../stoich/rankColumns.js"

/* =====================================================================
   VirtualSortTable — compatibilité pour la table des groupes par rang.

   Le composant générique est VirtualTable (scripts/ui/VirtualTable.js) ;
   ce module ne garde que l'ancien nom et les défauts propres à la
   stoechiométrie (colonnes de rang, thème .sat-*, épinglage des groupes).
   ===================================================================== */
export class VirtualSortTable extends VirtualTable{
    static ROW_HEIGHT=30
    constructor({
        metric=null,
        columns=[],
        rows=[],
        sort=null,
        onTogglePin=null,
        isPinned=null,
        ...rest
    }={}){
        super({
            ...rest,
            rowHeight:VirtualSortTable.ROW_HEIGHT,
            columns:rankColumns({columns,qualityMetric:metric??"rmse"}),
            rows,
            sort,
            classes:RANK_TABLE_CLASSES,
            rowClass:rankRowClass,
            rowKey:row=>row?.group?.key,
            rowData:row=>({groupKey:row?.group?.key??""}),
            tieBreak:(left,right)=>left.groupNumber-right.groupNumber,
            maxVisibleRows:10,
            selection:onTogglePin||isPinned?{
                isChecked:isPinned??(()=>false),
                onToggle:onTogglePin??(()=>{}),
                checkedClass:"pinned",
                headerTitle:"Pin the group from its row to keep it highlighted in the cubes",
                itemTitle:"Keep this group highlighted in the 3D cubes"
            }:null
        })
        this.metric=metric
    }
    scrollToGroupKey(groupKey){
        return this.setHoveredRow(groupKey)
    }
}
