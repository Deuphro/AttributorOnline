import {CE,stylize} from "../util.js"
import {VirtualRowList} from "./VirtualRowList.js"
import {sortRankRows} from "../stoich/rankTable.js"

/* =====================================================================
   VirtualSortTable — a sortable column header ABOVE a virtualized row
   list (the same windowed viewport FormulaCollectionNode uses, so the
   memory profile is a dozen rows no matter how many groups a rank has).

   The header is rebuilt whenever the column set changes (the fit
   columns appear only after a fit), and each cell of the header sorts
   its column ascending on first click, descending on the second, and
   so on. Sorting never hits the DOM: the rows are re-sorted in memory
   and the window repaints.

   Hover/leave on a row call back so the node can sync the 3D cubes.
   ===================================================================== */
export class VirtualSortTable{
    static ROW_HEIGHT=30
    constructor({columns=[],rows=[],metric=null,onSort=null,onHover=null,onLeave=null}={}){
        this.base=[]                 // rows as produced by rankTableRows
        this.columns=[]              // the CURRENT column set (=== header)
        this.sortKey=columns[0]?.key??null
        this.descending=false
        this.metric=metric           // the quality column actually shown
        this.onSort=onSort
        this.onHover=onHover
        this.onLeave=onLeave
        this.grid=CE("div",{className:"fc-viewport-wrap sat-rows"},[])
        this.list=new VirtualRowList({
            rowHeight:VirtualSortTable.ROW_HEIGHT,
            onRow:(element,row,index)=>this.drawRow(element,row,index),
            /* THE WRAP SCROLLS, not the viewport: the viewport is
               position:absolute inside it and its own scrollTop stays 0, so
               VirtualRowList must read and write the scroll position on the
               WRAP (see VirtualRowList's own note on the subject). */
            scrollElement:this.grid
        })
        this.grid.appendChild(this.list.element)
        /* A FIXED-HEIGHT dead zone below the header would waste whatever space
           the per-rank details block actually gets, so the scrollbox is a
           grid row that grows: minmax(0,1fr) inside the details block that
           wraps the whole table. */
        this.header=CE("div",{className:"sat-head"},[])
        this.element=CE("div",{className:"sat-table"},[this.header,this.grid])
        this.setColumns(columns)
        this.setRows(rows)
    }
    /* --- setup ----------------------------------------------------- */
    setColumns(columns){
        if(!Array.isArray(columns)||!columns.length) return
        const signature=columns.map(column=>column.key).join("|")
        if(signature===this._columnSignature) return
        this._columnSignature=signature
        this.columns=columns
        if(!this.columns.some(column=>column.key===this.sortKey)){
            this.sortKey=columns[0].key
            this.descending=false
        }
        this.header.replaceChildren()
        const row=CE("div",{className:"sat-head-row"},[])
        row.style.gridTemplateColumns=this.gridColumnTemplate()
        for(const column of columns){
            const cell=CE("button",{
                type:"button",
                className:"sat-head-cell",
                title:column.label??column.key
            },[])
            const text=CE("span",{className:"sat-head-text"},[column.label??column.key])
            const indicator=CE("span",{className:"sat-head-sort"},["↕"])
            cell.append(text,indicator)
            cell.addEventListener("click",()=>{
                if(this.sortKey===column.key){
                    this.descending=!this.descending
                }else{
                    this.sortKey=column.key
                    this.descending=false
                }
                this.onSort?.(this.sortKey,this.descending)
                this.applySort()
            })
            if(column.key===this.sortKey){
                indicator.textContent=this.descending?"↓":"↑"
                cell.classList.add("active")
            }
            row.appendChild(cell)
        }
        this.header.appendChild(row)
        this.list.paintLater?.()
    }
    /* the shared cell grid: numeric columns stay narrow, quality columns
       breathe — the same template is read by the header and every row */
    gridColumnTemplate(){
        return this.columns.map(column=>
            /groupNumber|formulaCount|intensity|targetCount|model/.test(column.key)
                ?"minmax(2.4em,1fr)"
                :"minmax(4em,1.6fr)"
        ).join(" ")
    }
    /* --- data -------------------------------------------------------- */
    setRows(rows){
        this.base=Array.isArray(rows)?rows:[]
        /* The window is the demand: ~ten rows at most (the user asked for a
           dozen), and only as many as there actually are — a 3-group rank must
           not leave a 300px dead zone waiting for groups that do not exist. */
        const rowsVisible=Math.max(1,Math.min(10,this.base.length))
        this.grid.style.height=`${rowsVisible*VirtualSortTable.ROW_HEIGHT}px`
        this.applySort()
    }
    /* A row element that VirtualRowList recycles; when `element` is null it
       must BUILD one (the pool only grows, never shrinks). */
    drawRow(element,row,index){
        if(!element){
            element=CE("div",{className:"sat-row"},[])
            element.style.display="grid"
            element.style.alignContent="center"
            element.style.padding="0 4px"
            element.style.boxSizing="border-box"
            element.style.overflow="hidden"
            element.addEventListener("mouseenter",()=>this.onHover?.(row))
            element.addEventListener("mouseleave",()=>this.onLeave?.(row))
            element._cells={}
        }
        element.style.gridTemplateColumns=this.gridColumnTemplate()
        element.dataset.groupKey=row?.group?.key??""
        element.classList.toggle("has-fit",!!row&&!row.error&&!!row.fit)
        element.classList.toggle("fit-error",!!row&&!!row.error)
        for(const column of this.columns){
            let cell=element._cells[column.key]
            if(!cell){
                cell=CE("span",{className:"sat-cell"},[])
                cell.style.minWidth="0"
                cell.style.overflow="hidden"
                cell.style.textOverflow="ellipsis"
                cell.style.whiteSpace="nowrap"
                element._cells[column.key]=cell
                element.appendChild(cell)
            }
            cell.textContent=this.cellText(row,column)
            cell.style.textAlign=column.align==="right"?"right":"left"
        }
        /* drop cells whose columns no longer exist (a fresh header may have
           removed a fit column and the pooled row must not keep it) */
        for(const key of Object.keys(element._cells)){
            if(!this.columns.some(column=>column.key===key)){
                element._cells[key].remove()
                delete element._cells[key]
            }
        }
        return element
    }
    cellText(row,column){
        if(!row) return ""
        const key=column.key
        switch(key){
            case "groupNumber": return row.groupNumber
            case "formulaCount": return row.formulaCount
            case "intensity": return this.formatNumber(row.intensity)
            case "targetCount": return row.targetCount
            case "model": return row.model??"—"
            case "parameters": {
                if(row.error) return "error"
                if(!row.parameters) return "—"
                return Object.entries(row.parameters)
                    .map(([name,value])=>`${name}=${this.formatNumber(value)}`)
                    .join(" · ")
            }
            default:
                /* the chosen quality metric column (`rmse`, `r²`, …) */
                return row.quality===null||row.quality===undefined
                    ?"—"
                    :this.formatNumber(row.quality)
        }
    }
    formatNumber(value){
        if(value===null||value===undefined||!Number.isFinite(Number(value))) return "—"
        return new Intl.NumberFormat(undefined,{maximumSignificantDigits:5}).format(Number(value))
    }
    applySort(){
        const rows=this.base.length&&this.sortKey
            ?sortRankRows(this.base,this.sortKey,this.descending)
            :this.base
        this.list.setRows(rows)
    }
    dispose(){
        this.list?.dispose()
        this.header.remove()
        this.grid.remove()
        this.element.remove()
    }
}
