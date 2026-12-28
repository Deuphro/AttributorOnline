/* =====================================================================
   VirtualTable — table virtualisée triable, SANS métier.

   Elle compose :
     - un bandeau d'en-têtes cliquables (tri asc/desc, indicateur ↑/↓/↕),
     - un conteneur scrollable + VirtualRowList (fenêtre de lignes recyclées),
     - une colonne de sélection optionnelle (case à cocher par ligne).

   Ce qui varie d'un tableau à l'autre est déclaré par l'appelant :
     - `columns` : {key,label,align,width,sortable,sortValue,compare,render}
       `render(cell,row,ctx)` remplit une cellule recyclée ; s'il renvoie
       une chaîne elle est écrite dans `cell.textContent`.
     - `rowKey(row)` / `rowData(row)` : identité d'une ligne (hover,
       scroll) et attributs `dataset.*` posés sur l'élément de ligne.
     - `rowClass(row)` : classes d'état de la ligne (hors `hovered`).
     - `selection` : {isChecked,onToggle,checkedClass,headerTitle,itemTitle}.
     - `classes` : noms de classes CSS (surchargeables pour réutiliser un
       thème existant, ex. `.sat-*` de la stoechiométrie).
     - `tieBreak(a,b)` : départage des égalités de tri.
     - `manualSort` : garde les en-têtes et leur état, mais laisse l'appelant
       fournir les lignes déjà ordonnées (utile aux listes avec lignes enfants).

   Le tri et les valeurs nulles vivent dans scripts/tableSort.js.
   ===================================================================== */
import {CE} from "../util.js"
import {VirtualRowList} from "../nodes/VirtualRowList.js"
import {sortRows} from "../tableSort.js"

const DEFAULT_CLASSES={
    table:"vt-table",
    head:"vt-head",
    headRow:"vt-head-row",
    headCell:"vt-head-cell",
    headText:"vt-head-text",
    headSort:"vt-head-sort",
    rows:"vt-rows",
    row:"vt-row",
    cell:"vt-cell",
    pinHead:"vt-pin-head",
    pinCell:"vt-pin-cell",
    pinBox:"vt-pin-box"
}

export class VirtualTable{
    static ROW_HEIGHT=30
    constructor({
        rowHeight=VirtualTable.ROW_HEIGHT,
        columns=[],
        rows=[],
        sort=null,
        onSort=null,
        onHover=null,
        onLeave=null,
        rowKey=null,
        rowData=null,
        rowClass=null,
        tieBreak=null,
        selection=null,
        manualSort=false,
        classes=null,
        maxVisibleRows=10,
        showHeader=true,
        fixedHeight=true,
        rowLayout=true,
        cellStyle=true,
        onRowElement=null,
        rowStyle=null,
        afterRow=null
    }={}){
        this.rowHeight=rowHeight
        this.classes={...DEFAULT_CLASSES,...(classes??{})}
        this.base=[]
        this.columns=[]
        this.sortKey=this.firstSortableKey(columns)
        this.descending=!!columns.find(column=>column.key===this.sortKey)?.sortDescendingByDefault
        this.hoveredKey=null
        this.onSort=onSort
        this.onHover=onHover
        this.onLeave=onLeave
        this.rowKey=rowKey
        this.rowData=rowData
        this.rowClass=rowClass
        this.tieBreak=tieBreak
        this.selection=selection
        this.manualSort=manualSort
        this.maxVisibleRows=maxVisibleRows
        this.showHeader=showHeader
        this.fixedHeight=fixedHeight
        this.rowLayout=rowLayout
        this.cellStyle=cellStyle
        this.onRowElement=onRowElement
        this.rowStyle=rowStyle
        this.afterRow=afterRow
        this.grid=CE("div",{className:this.classes.rows},[])
        this.list=new VirtualRowList({
            rowHeight:this.rowHeight,
            onRow:(element,row,index)=>this.drawRow(element,row,index),
            scrollElement:this.grid
        })
        this.grid.appendChild(this.list.element)
        this._onScroll=()=>this.list?.paint()
        this.grid.addEventListener("scroll",this._onScroll,{passive:true})
        this.header=showHeader?CE("div",{className:this.classes.head},[]):null
        this.element=showHeader?CE("div",{className:this.classes.table},[this.header,this.grid]):this.grid
        this.setColumns(columns)
        this.setRows(rows)
        if(sort?.key) this.setSort(sort.key,sort.descending)
    }
    /* --- colonnes / en-tête ------------------------------------------ */
    firstSortableKey(columns){
        return (columns??[]).find(column=>column.sortable!==false)?.key??null
    }
    setColumns(columns){
        if(!Array.isArray(columns)||!columns.length) return
        const signature=columns.map(column=>[
            column.key,column.label??"",column.width??"",column.sortable!==false,
            column.tag??"",column.className??"",!!column.sortDescendingByDefault
        ].join(":")).join("|")
        if(signature===this._columnSignature) return
        this._columnSignature=signature
        this.columns=columns
        const current=this.columns.find(column=>column.key===this.sortKey)
        if((!current&&!this.manualSort)||(current&&current.sortable===false)){
            this.sortKey=this.firstSortableKey(columns)
            this.descending=!!columns.find(column=>column.key===this.sortKey)?.sortDescendingByDefault
        }
        if(!this.header){
            this.list?.paintLater?.()
            return
        }
        this.header.replaceChildren()
        const row=CE("div",{className:this.classes.headRow},[])
        row.style.gridTemplateColumns=this.gridColumnTemplate()
        if(this.hasSelection()){
            const spacer=CE("span",{className:this.classes.pinHead},[])
            if(this.selection.headerTitle) spacer.title=this.selection.headerTitle
            spacer.setAttribute("aria-hidden","true")
            row.appendChild(spacer)
        }
        for(const column of this.columns){
            const sortable=column.sortable!==false
            const cell=sortable
                ?CE("button",{type:"button",className:this.classes.headCell,title:column.label??column.key},[])
                :CE("span",{className:this.classes.headCell,title:column.label??column.key},[])
            cell.dataset.key=column.key
            const text=CE("span",{className:this.classes.headText},[column.label??column.key])
            if(sortable){
                const indicator=CE("span",{className:this.classes.headSort},["↕"])
                cell.append(text,indicator)
                cell.addEventListener("click",()=>{
                    if(this.sortKey===column.key){
                        this.descending=!this.descending
                    }else{
                        this.sortKey=column.key
                        this.descending=!!column.sortDescendingByDefault
                    }
                    const handled=this.onSort?.(this.sortKey,this.descending)
                    this.refreshHeaderIndicators()
                    if(handled!==false) this.applySort()
                })
            }else{
                cell.appendChild(text)
            }
            row.appendChild(cell)
        }
        this.header.appendChild(row)
        this.refreshHeaderIndicators()
        this.list?.paintLater?.()
    }
    refreshHeaderIndicators(){
        if(!this.header) return
        for(const cell of this.header.querySelectorAll(`.${this.classes.headCell}`)){
            if(!cell.dataset.key) continue
            const active=cell.dataset.key===this.sortKey
            cell.classList.toggle("active",active)
            const indicator=cell.querySelector(`.${this.classes.headSort}`)
            if(indicator) indicator.textContent=active?(this.descending?"↓":"↑"):"↕"
        }
    }
    setSort(key,descending=false){
        const column=this.columns.find(entry=>entry.key===key)
        if((!column&&!this.manualSort)||(column&&column.sortable===false)) return
        this.sortKey=key
        this.descending=!!descending
        this.refreshHeaderIndicators()
        this.applySort()
    }
    gridColumnTemplate(){
        const body=this.columns.map(column=>column.width??"minmax(4em,1.6fr)").join(" ")
        return this.hasSelection()?`2em ${body}`:body
    }
    hasSelection(){
        return typeof this.selection?.isChecked==="function"
    }
    /* --- données ------------------------------------------------------ */
    setRows(rows){
        this.base=Array.isArray(rows)?rows:[]
        const rowsVisible=Math.max(1,Math.min(this.maxVisibleRows,this.base.length))
        if(this.fixedHeight) this.grid.style.height=`${rowsVisible*this.rowHeight}px`
        this.applySort()
    }
    setHoveredRow(key){
        if(!key){
            this.clearHoveredRow()
            return false
        }
        this.hoveredKey=key
        this.list.paint()
        const index=this.list.rows.findIndex(row=>this.rowKey?.(row)===key)
        if(index>=0) this.list.scrollToRow(index)
        return index>=0?index:-1
    }
    clearHoveredRow(){
        this.hoveredKey=null
        this.list.paint()
    }
    applySort(){
        const found=this.columns.find(entry=>entry.key===this.sortKey)??null
        const column=found&&found.sortable!==false?found:null
        const rows=!this.manualSort&&this.base.length&&column
            ?sortRows(this.base,{column,descending:this.descending,tieBreak:this.tieBreak})
            :this.base
        this.list.setRows(rows)
    }
    /* --- rendu d'une ligne recyclée ---------------------------------- */
    displayValue(row,column){
        if(!row) return ""
        if(typeof column.displayValue==="function") return column.displayValue(row)
        return row[column.key]
    }
    drawRow(element,row,index){
        if(!element){
            element=CE("div",{className:this.classes.row},[])
            if(this.rowLayout){
                element.style.display="grid"
                element.style.alignContent="center"
                element.style.padding="0 4px"
                element.style.boxSizing="border-box"
                element.style.overflow="hidden"
            }
            this.onRowElement?.(element)
            element.addEventListener("mouseenter",()=>this.onHover?.(element._row??row))
            element.addEventListener("mouseleave",()=>this.onLeave?.(element._row??row))
            element._cells={}
            if(this.hasSelection()){
                const pin=CE("label",{className:`${this.classes.cell} ${this.classes.pinCell}`},[])
                const pinInput=CE("input",{type:"checkbox",className:this.classes.pinBox})
                if(this.selection.itemTitle) pinInput.title=this.selection.itemTitle
                pinInput.addEventListener("click",event=>event.stopPropagation())
                pinInput.addEventListener("change",()=>{
                    const current=element._row??row
                    this.selection.onToggle?.(current,pinInput.checked)
                })
                pin.appendChild(pinInput)
                element._pin={cell:pin,input:pinInput}
                element.appendChild(pin)
            }
            /* VirtualRowList appelle onRow(null,null,…) pour CONSTRUIRE :
               la ligne n'existe pas encore, le remplissage viendra au tour
               suivant avec l'élément et la vraie ligne. */
            element._row=null
            return element
        }
        element._row=row
        if(this.rowLayout) element.style.gridTemplateColumns=this.gridColumnTemplate()
        this.rowStyle?.(row,element)
        if(this.rowData&&row){
            const data=this.rowData(row)??{}
            for(const [name,value] of Object.entries(data)) element.dataset[name]=value??""
        }
        const classes=[this.classes.row]
        const extra=this.rowClass?.(row)
        if(extra) classes.push(extra)
        if(this.hoveredKey!=null&&this.rowKey?.(row)===this.hoveredKey) classes.push("hovered")
        element.className=classes.filter(Boolean).join(" ")
        if(this.hasSelection()){
            const checked=!!this.selection.isChecked?.(row)
            if(element._pin){
                element._pin.input.checked=checked
                if(this.selection.checkedClass) element.classList.toggle(this.selection.checkedClass,checked)
            }
        }else if(element._pin){
            element._pin.cell.remove()
            element._pin=null
        }
        for(const column of this.columns){
            let cell=element._cells[column.key]
            if(!cell){
                const classNames=[this.classes.cell,column.className].filter(Boolean)
                cell=CE(column.tag??"span",{className:classNames.join(" ")},[])
                if(column.tag==="button") cell.type=column.type??"button"
                if(this.cellStyle){
                    cell.style.minWidth="0"
                    cell.style.overflow="hidden"
                    cell.style.textOverflow="ellipsis"
                    cell.style.whiteSpace="nowrap"
                }
                element._cells[column.key]=cell
                element.appendChild(cell)
            }
            if(column.align) cell.style.textAlign=column.align==="center"?"center":column.align==="right"?"right":"left"
            const context={table:this,element,row,column}
            if(typeof column.render==="function"){
                const rendered=column.render(cell,row,context)
                if(typeof rendered==="string") cell.textContent=rendered
            }else{
                const value=this.displayValue(row,column)
                cell.textContent=value===null||value===undefined?"":String(value)
            }
        }
        for(const key of Object.keys(element._cells)){
            if(!this.columns.some(column=>column.key===key)){
                element._cells[key].remove()
                delete element._cells[key]
            }
        }
        this.afterRow?.(element,row)
        return element
    }
    dispose(){
        if(this._onScroll){
            this.grid.removeEventListener("scroll",this._onScroll)
            this._onScroll=null
        }
        this.list?.dispose()
        this.header?.remove()
        this.grid.remove()
        this.element.remove()
    }
}
