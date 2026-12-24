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
    constructor({columns=[],rows=[],metric=null,onSort=null,onHover=null,onLeave=null,onTogglePin=null,isPinned=null,sort=null}={}){
        this.base=[]                 // rows as produced by rankTableRows
        this.columns=[]              // the CURRENT column set (=== header)
        this.sortKey=columns[0]?.key??null
        this.descending=false
        this.metric=metric           // the quality column actually shown
        this.hoveredGroupKey=null    // group.key of the row currently hovered from a cube
        this.onSort=onSort
        this.onHover=onHover
        this.onLeave=onLeave
        /* PIN COLUMN: `onTogglePin(row, checked)` is the checkbox of a ROW,
           `isPinned(row)` re-stamps its state every time the pool recycles the
           row. When the pin column is present, the header gets a spacer in the
           same slot and every row a leading 2em checkbox. */
        this.onTogglePin=onTogglePin
        this.isPinned=isPinned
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
        /* SCROLL REPAINTS. VirtualRowList never listens to scroll itself —
           the box that scrolls belongs to the caller, so the caller must tell
           it when the viewport moved. FormulaCollectionNode attaches exactly
           this listener on its wrap; without it the window of pooled rows is
           fixed at the first position and scrolling rolls a frozen list. */
        this._onScroll=()=>this.list?.paint()
        this.grid.addEventListener("scroll",this._onScroll,{passive:true})
        /* A FIXED-HEIGHT dead zone below the header would waste whatever space
           the per-rank details block actually gets, so the scrollbox is a
           grid row that grows: minmax(0,1fr) inside the details block that
           wraps the whole table. */
        this.header=CE("div",{className:"sat-head"},[])
        this.element=CE("div",{className:"sat-table"},[this.header,this.grid])
        this.setColumns(columns)
        this.setRows(rows)
        /* RE-STAMPED SORT. The node rebuilds this table at every state change
           (fit, metric choice, …) and hands back the sort it stored, so the
           rows reappear in the SAME order the user left them — and the cubes
           read the same sort from the node. A stored key that is no longer a
           column (a metric column that the filter swapped away) is simply
           ignored and the default sort stands. */
        if(sort?.key) this.setSort(sort.key,sort.descending)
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
        if(this.hasPinColumn()){
            /* diamond slot over the row checkboxes: the header checkbox for
               "all" lives in the rank title bar (node side), so this is a
               spacer, not a control — a clickable one would fight the sort. */
            const spacer=CE("span",{className:"sat-pin-head"},[])
            spacer.title="Pin the group from its row to keep it highlighted in the cubes"
            spacer.setAttribute("aria-hidden","true")
            row.appendChild(spacer)
        }
        for(const column of columns){
            const cell=CE("button",{
                type:"button",
                className:"sat-head-cell",
                title:column.label??column.key
            },[])
            /* CE writes res[k]= on a plain object, so a dashed `data-key`
               property would never reach the attribute — dataset is the field
               the header reads back to refresh its indicators. */
            cell.dataset.key=column.key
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
                this.refreshHeaderIndicators()
                this.applySort()
            })
            row.appendChild(cell)
        }
        this.header.appendChild(row)
        /* the header must SAY which column is active from the very first
           paint, so setColumns ends with the same sync the click uses */
        this.refreshHeaderIndicators()
        this.list.paintLater?.()
    }
    /* The sort gesture reads back on the header: the active column shows ↑/↓
       and the others return to ↕. Without it a click reorders the rows and
       the header looks untouched, which is how a sort reads as "nothing
       happened". */
    refreshHeaderIndicators(){
        for(const cell of this.header.querySelectorAll(".sat-head-cell")){
            const active=cell.dataset.key===this.sortKey
            cell.classList.toggle("active",active)
            const indicator=cell.querySelector(".sat-head-sort")
            if(indicator) indicator.textContent=active?(this.descending?"↓":"↑"):"↕"
        }
    }
    /* re-seed the active sort from OUTSIDE (the node's stored sort). Only a
       key that is still a column is honoured; the default sort then stands.
       The same path the header click uses, so the indicator follows. */
    setSort(key,descending=false){
        if(!key||!this.columns.some(column=>column.key===key)) return
        this.sortKey=key
        this.descending=!!descending
        this.refreshHeaderIndicators()
        this.applySort()
    }

    /* the shared cell grid: numeric columns stay narrow, quality columns
       breathe — the same template is read by the header and every row. A pin
       column prepends a fixed 2em slot for the row checkboxes. */
    gridColumnTemplate(){
        const body=this.columns.map(column=>
            /groupNumber|formulaCount|intensity|targetCount|model/.test(column.key)
                ?"minmax(2.4em,1fr)"
                :"minmax(4em,1.6fr)"
        ).join(" ")
        return this.hasPinColumn()?`2em ${body}`:body
    }
    hasPinColumn(){
        return typeof this.onTogglePin==="function"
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
    /* Highlight (and scroll into view) the row carrying `groupKey`, e.g. when
       the user hovers a point in a rank cube. Returns true if a row matched. */
    setHoveredRow(groupKey){
        if(!groupKey){
            this.clearHoveredRow()
            return false
        }
        this.hoveredGroupKey=groupKey
        this.list.paint()
        const index=this.scrollToGroupKey(groupKey)
        return index>=0
    }
    /* Clear any cube-driven row highlight. */
    clearHoveredRow(){
        this.hoveredGroupKey=null
        this.list.paint()
    }
    /* Scroll the virtual list to the row carrying `groupKey` (sorted order).
       Returns the row index or -1. */
    scrollToGroupKey(groupKey){
        if(!groupKey) return -1
        const index=this.list.rows.findIndex(row=>row?.group?.key===groupKey)
        if(index>=0) this.list.scrollToRow(index)
        return index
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
            /* THE ROW AT EVENT TIME, NOT AT BUILD TIME. The pool RECYCLES the
               same element for a different row on every scroll/repaint, and a
               closure over the build-time `row` would hover-sync the FIRST row
               the element was ever built for. drawRow stamps the current row
               on the element, and the handlers read the stamp. */
            element.addEventListener("mouseenter",()=>this.onHover?.(element._row??row))
            element.addEventListener("mouseleave",()=>this.onLeave?.(element._row??row))
            element._cells={}
            /* THE PIN CHECKBOX, BUILT ONCE. The pool recycles the element for
               a different row on every scroll, so the loop below re-stamps
               `checked` from `isPinned(row)` at every draw — the build-time
               closure only wires the click, which then reads the CURRENT row
               off the stamp. */
            if(this.hasPinColumn()){
                const pin=CE("label",{className:"sat-cell sat-pin-cell"},[])
                const pinInput=CE("input",{type:"checkbox",className:"sat-pin-box"})
                pinInput.title="Keep this group highlighted in the 3D cubes"
                pinInput.addEventListener("click",event=>event.stopPropagation())
                pinInput.addEventListener("change",()=>{
                    const current=element._row??row
                    if(current?.group&&this.onTogglePin){
                        this.onTogglePin(current,pinInput.checked)
                    }
                })
                pin.appendChild(pinInput)
                element._pin={cell:pin,input:pinInput}
                element.appendChild(pin)
            }
        }
        element._row=row
        element.style.gridTemplateColumns=this.gridColumnTemplate()
        element.dataset.groupKey=row?.group?.key??""
        element.classList.toggle("has-fit",!!row&&!row.error&&!!row.fit)
        element.classList.toggle("fit-error",!!row&&!!row.error)
        element.classList.toggle("pinned",!!(this.isPinned?.(row)??false))
        element.classList.toggle("hovered",!!(row?.group&&row.group.key===this.hoveredGroupKey))
        /* keep the pin column in step with the header: rows recycled when the
           column was absent must drop their stale checkbox */
        if(this.hasPinColumn()){
            if(element._pin) element._pin.input.checked=!!(this.isPinned?.(row)??false)
        }else if(element._pin){
            element._pin.cell.remove()
            element._pin=null
        }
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
            cell.style.textAlign=column.align==="center"?"center":column.align==="right"?"right":"left"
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
        if(this._onScroll){
            this.grid.removeEventListener("scroll",this._onScroll)
            this._onScroll=null
        }
        this.list?.dispose()
        this.header.remove()
        this.grid.remove()
        this.element.remove()
    }
}
