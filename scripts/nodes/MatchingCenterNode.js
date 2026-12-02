import {NodeWithRightAccordionGraph} from "./NodeWithRightAccordionGraph.js"
import {Formula, Stoichiometry, FormulaCollection} from "../chemistry.js"
import {CE, stylize} from "../util.js"
import {SOCKET} from "../socketTypes.js"

/* -------------------------------------------------------------------------
   MatchingCenterNode — prototype du futur « centre d'appariement ».

   Entrée: UNE FORMULA_COLLECTION multiplexée (comme SankeyNode: n'importe
   quel nombre de parents sur le câble, chaque sortie pouvant elle-même être
   un tableau de collections). Lecture multi-lecteurs, mêmes formes acceptées
   que FormulaCollectionNode/SankeyNode.

   Sortie: AUCUNE pour l'instant — le nœud est une lentille sur ce qui
   arrive. Il liste les SOURCES (collections reques) et les CANDIDATS (les
   points porteurs de propositions, matière première du mariage), dans un
   dialogue central plein écran et non fermable, comme chez SankeyNode.

   Le dialogue graph de la base (NodeWithRightAccordionGraph) est détourné
   en hôte de liste: `createGraph` rend null pour ne jamais allouer de
   contexte WebGL — une liste n'est pas un graphe.
   ------------------------------------------------------------------------- */

export class MatchingCenterNode extends NodeWithRightAccordionGraph {
    static menuTitle = "Matching center"
    static socketTypes = {
        inputs: [SOCKET.FORMULA_COLLECTION],
        outputs: []
    }

    constructor(title, inputs, outputs, origin, destinationFlow, position = {x: 180, y: 10}) {
        super(title, inputs, outputs, origin, destinationFlow, position)
        this.parameters = {...this.parameters}
        this.lastSources = []
        this.lastCandidates = []
        this.anchorPrepared = false
        this.listHost = null
        this._redrawFrame = null
    }

    /* Le dialogue graph de la base sert d'hôte: pas de WebGL à allouer. */
    createGraph(dialog, label) {
        return null
    }

    registered(e) {
        super.registered(e)
        if (!this.anchorPrepared) {
            const anchors = this.DOMelt.querySelectorAll && this.DOMelt.querySelectorAll(".input.anchor")
            if (anchors && anchors[0]) anchors[0].innerHTML = "<title>Formula collections (multiplexed)</title>"
            this.anchorPrepared = true
        }
        if (this.accordion) {
            this.renderAccordion?.()
        }
        this.draw()
    }

    reveal() {
        this.refreshFromLinks()
        super.reveal()
    }


    /* ---------------------------------------------------------------------
       LECTURE DE L'ENTRÉE MULTIPLEXÉE.
       Les mêmes formes que SankeyNode: Formules seules, tableaux, objets
       {name, formulas|entries|items, points}, et FormulaCollection réelles.
       Contrairement à Sankey, on garde POINTS et MARIAGE: ce sont eux qui
       fabriquent la liste des candidats.
       --------------------------------------------------------------------- */
    collectCollections() {
        const sources = []
        const seen = new Set()
        for (const input of this.inputs) {
            if (!(input instanceof Map)) continue
            for (const [parent, values] of input) {
                const parentName = parent?.events?.registrationName ?? parent?.title ?? "collection"
                for (const output of values ?? []) {
                    this.collectFromOutput(output, parentName, sources, seen, 0)
                }
            }
        }
        return sources
    }

    collectFromOutput(value, parentName, sources, seen, depth) {
        if (value == null || depth > 16) return
        if (!this.remember(value, seen)) return

        if (value instanceof FormulaCollection) {
            const source = this.asSource(value, parentName)
            if (source) sources.push(source)
            return
        }
        if (value instanceof Formula || value instanceof Stoichiometry) {
            const source = this.asSource(value, parentName)
            if (source) sources.push(source)
            return
        }
        if (Array.isArray(value)) {
            if (this.isFormulaList(value)) {
                const source = this.asSource(value, parentName)
                if (source) sources.push(source)
                return
            }
            for (const child of value) {
                this.collectFromOutput(child, parentName, sources, seen, depth + 1)
            }
            return
        }
        if (value instanceof Map) {
            for (const child of value.values()) {
                this.collectFromOutput(child, parentName, sources, seen, depth + 1)
            }
            return
        }
        if (typeof value === "object") {
            const formulas = value.formulas ?? value.entries ?? value.items
            if (Array.isArray(formulas)) {
                const source = this.asSource(value, parentName)
                if (source) sources.push(source)
                return
            }
            if (value.formula != null || value.notation != null || value.key != null) {
                const source = this.asSource(value, parentName)
                if (source) sources.push(source)
                return
            }
            const proto = Object.getPrototypeOf(value)
            if (proto === Object.prototype || proto === null) {
                for (const child of Object.values(value)) {
                    if (child && typeof child === "object") {
                        this.collectFromOutput(child, parentName, sources, seen, depth + 1)
                    }
                }
            }
        }
    }

    remember(value, seen) {
        if (!value || typeof value !== "object") return true
        if (seen.has(value)) return false
        seen.add(value)
        return true
    }

    isFormulaList(entries) {
        return entries.length > 0 && entries.every(entry => {
            if (entry instanceof Formula || entry instanceof Stoichiometry) return true
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false
            if (entry instanceof FormulaCollection) return false
            if (Array.isArray(entry.formulas) || Array.isArray(entry.entries) || Array.isArray(entry.items)) {
                return false
            }
            return entry.formula != null || entry.notation != null || entry.key != null
        })
    }


    /* UNE SOURCE = {name, formulas, points}. Les points gardent leurs
       proposals ET leur marriage: c'est la matière des candidats. */
    asSource(item, parentName = "collection") {
        if (item == null) return null
        if (item instanceof FormulaCollection) {
            if (item.entries?.length || (item.points ?? []).length) {
                return {
                    name: item.name ?? parentName,
                    parentName,
                    formulas: item.entries.map(entry => this.flatFormula(entry)).filter(Boolean),
                    points: (item.points ?? []).map(point => this.flatPoint(point)).filter(Boolean)
                }
            }
            return null
        }
        if (item instanceof Formula || item instanceof Stoichiometry) {
            const formula = this.flatFormula(item)
            return formula ? {name: parentName, parentName, formulas: [formula], points: []} : null
        }
        if (Array.isArray(item)) {
            const formulas = item.map(entry => this.flatFormula(entry)).filter(Boolean)
            return formulas.length ? {name: parentName, parentName, formulas, points: []} : null
        }
        if (typeof item === "object") {
            const formulas = item.formulas ?? item.entries ?? item.items
            if (Array.isArray(formulas)) {
                const flat = formulas.map(entry => this.flatFormula(entry)).filter(Boolean)
                return (flat.length || (item.points ?? []).length)
                    ? {
                        name: item.name ?? item.title ?? parentName,
                        parentName,
                        formulas: flat,
                        points: (item.points ?? []).map(point => this.flatPoint(point)).filter(Boolean)
                    }
                    : null
            }
            if (item.formula != null || item.notation != null || item.key != null) {
                const formula = this.flatFormula(item)
                return formula
                    ? {name: item.name ?? parentName, parentName, formulas: [formula], points: []}
                    : null
            }
        }
        return null
    }

    flatFormula(entry) {
        if (entry == null) return null
        if (entry instanceof Formula || entry instanceof Stoichiometry) {
            return {
                key: entry.key ?? String(entry),
                notation: String(entry)
            }
        }
        if (typeof entry === "object") {
            const notation = entry.notation ?? entry.key ?? (typeof entry === "object" ? String(entry.formula ?? "") : "")
            if (!notation) return null
            return {
                key: String(entry.key ?? entry.formula?.key ?? notation),
                notation: String(notation)
            }
        }
        return null
    }

    /* Un point = un pic mesuré. On garde ses propositions (candidats) et son
       mariage courant, l'un et l'autre ayant servi, ou devant servir, au
       raffinement. */
    flatPoint(point) {
        if (point == null || typeof point !== "object") return null
        const mz = Number.isFinite(Number(point.mz ?? point.mass)) ? Number(point.mz ?? point.mass) : null
        return {
            key: typeof point.key === "string" ? point.key : null,
            mz,
            index: point.index,
            intensity: Number.isFinite(Number(point.intensity)) ? Number(point.intensity) : 0,
            marriage: Object.prototype.hasOwnProperty.call(point, "marriage") ? point.marriage : undefined,
            proposals: Array.isArray(point.proposals) ? point.proposals : [],
            sourceWaveTitle: typeof point.sourceWaveTitle === "string" ? point.sourceWaveTitle : undefined,
            sourceWaveId: typeof point.sourceWaveId === "string" ? point.sourceWaveId : undefined
        }
    }


    /* ---------------------------------------------------------------------
       CANDIDATS — la matière du mariage.
       Un candidat est un point qui porte des propositions, ou un mariage
       courant. Toutes les sources sont aplaties en une liste unique, triée
       par m/z croissant: c'est elle que le centre montrera comme « à
       raffiner » à l'avenir.
       --------------------------------------------------------------------- */
    collectCandidates(sources) {
        const hits = []
        for (const source of sources) {
            for (const point of source.points) {
                const proposals = point.proposals ?? []
                const married = Object.prototype.hasOwnProperty.call(point, "marriage") && point.marriage != null
                if (proposals.length || married) {
                    hits.push({source, point})
                }
            }
        }
        hits.sort((a, b) => (a.point.mz ?? Infinity) - (b.point.mz ?? Infinity))
        return hits
    }

    /* ---------------------------------------------------------------------
       RÉSOLUTION — un simple passage: lire ce qui arrive, en faire des
       sources et des candidats, repeindre. Pas de sortie à propager: le
       nœud est une lentille, pas une étape.
       --------------------------------------------------------------------- */
    async resolve() {
        this.status = "pending"
        const sources = this.collectCollections()
        this.lastSources = sources
        this.lastCandidates = this.collectCandidates(sources)
        this.renderLists()
        this.status = (this.lastCandidates.length || sources.length) ? "resolved" : "floating"
    }

    async startResolve() {
        await this.resolve()
    }

    refreshFromLinks() {
        this.destination?.syncInputs(this).then(() => {
            const hasData = this.inputs.some(input => input instanceof Map && input.size > 0)
            if (hasData) {
                this.startResolve()
            } else {
                this.lastSources = []
                this.lastCandidates = []
                this.status = "floating"
                this.renderLists()
            }
        })
    }

    restoreAfterImport() {
        super.restoreAfterImport()
        this.status = "floating"
        this.refreshFromLinks()
    }

    scheduleRedraw() {
        if (this._redrawFrame) return
        this._redrawFrame = requestAnimationFrame(() => {
            this._redrawFrame = null
            this.renderLists()
        })
    }

    ensureListHost(content) {
        if (this.listHost && this.listHost.isConnected) return this.listHost
        content.replaceChildren()
        const host = CE("div", {
            style: {
                position: "relative",
                width: "100%",
                height: "100%",
                overflow: "auto",
                padding: "12px 16px",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                gap: "14px",
                background: "var(--code-bg)"
            }
        }, [])
        /* Le même hook que Sankey: la fenêtre et le ResizeObserver de l'app
           s'appuient dessus pour redessiner quand la taille change. */
        host.handleResize = () => this.scheduleRedraw()
        this.listHost = host
        content.append(host)
        return host
    }

    /* Listes, APAISÉES pour la lecture: sources en haut, candidats dessous.
       Chaque section est bornée par sa propre fenêtre scrollable — on ne
       déroule jamais des centaines de lignes d'un coup. */
    renderLists() {
        const content = this.graphDialog?.DOMelt?.content
        if (!content) return
        const host = this.ensureListHost(content)
        const sources = this.lastSources ?? []
        const candidates = this.lastCandidates ?? []
        host.replaceChildren()
        if (!sources.length) {
            host.append(this.emptyState())
            return
        }
        const header = CE("div", {style: {display: "flex", flexDirection: "column", gap: "2px"}}, [])
        header.append(CE("div", {style: {fontSize: "1.1em", fontWeight: "bold"}}, ["Matching center"]))
        header.append(CE("div", {style: {fontSize: "0.85em", opacity: 0.6}}, [
            `${sources.length} source${sources.length > 1 ? "s" : ""} — ${candidates.length} candidate${candidates.length > 1 ? "s" : ""}`
        ]))
        host.append(header)
        host.append(this.renderSourcesBlock(sources))
        const candidatesBlock = this.renderCandidatesBlock(candidates)
        if (candidatesBlock) host.append(candidatesBlock)
    }

    emptyState() {
        return CE("div", {style: {fontSize: "0.95em", opacity: 0.6, fontStyle: "italic"}}, [
            "No sources yet — connect a Formula Collection to the input anchor."
        ])
    }

    renderSourcesBlock(sources) {
        const block = CE("div", {style: {display: "flex", flexDirection: "column", gap: "3px"}}, [])
        block.append(CE("div", {style: {fontWeight: "bold", fontSize: "0.95em", borderBottom: "1px solid rgba(255,255,255,0.12)", paddingBottom: "4px"}}, [`Sources (${sources.length})`]))
        const scroller = CE("div", {style: {maxHeight: "24vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: "2px"}}, [])
        for (const source of sources) {
            const formulasCount = source.formulas?.length ?? 0
            const pointsCount = source.points?.length ?? 0
            const row = CE("div", {style: {display: "flex", gap: "8px", alignItems: "baseline", fontSize: "0.9em", padding: "2px 4px", borderRadius: "4px", borderBottom: "1px solid rgba(255,255,255,0.05)"}}, [])
            row.append(CE("span", {style: {width: "8px", height: "8px", borderRadius: "50%", background: "#98c379", alignSelf: "center", flex: "0 0 auto"}}, []))
            row.append(CE("span", {}, [source.name ?? source.parentName ?? "?"]))
            row.append(CE("span", {style: {opacity: 0.55, fontSize: "0.85em", marginLeft: "auto"}}, [
                `${formulasCount} formula${formulasCount > 1 ? "s" : ""} · ${pointsCount} point${pointsCount > 1 ? "s" : ""}`
            ]))
            scroller.append(row)
        }
        block.append(scroller)
        return block
    }

    renderCandidatesBlock(candidates) {
        if (!candidates.length) return null
        const block = CE("div", {style: {display: "flex", flexDirection: "column", gap: "4px"}}, [])
        block.append(CE("div", {style: {fontWeight: "bold", fontSize: "0.95em", borderBottom: "1px solid rgba(255,255,255,0.12)", paddingBottom: "4px"}}, [`Candidates (${candidates.length})`]))
        const scroller = CE("div", {style: {display: "flex", flexDirection: "column", gap: "4px", maxHeight: "52vh", overflowY: "auto", padding: "4px 2px"}}, [])
        for (const hit of candidates) {
            scroller.append(this.renderCandidateRow(hit))
        }
        block.append(scroller)
        return block
    }

    renderCandidateRow(hit) {
        const point = hit.point
        const source = hit.source
        const proposals = point.proposals ?? []
        const row = CE("div", {style: {display: "flex", flexDirection: "column", gap: "3px", border: "1px solid rgba(255,255,255,0.10)", borderRadius: "6px", padding: "5px 8px", fontSize: "0.85em", background: "rgba(255,255,255,0.02)"}}, [])
        const line1 = CE("div", {style: {display: "flex", gap: "8px", alignItems: "baseline"}}, [])
        line1.append(CE("span", {style: {fontWeight: "bold"}}, [point.key ?? "point"]))
        const mzText = point.mz != null ? point.mz.toFixed(4) : "—"
        line1.append(CE("span", {style: {opacity: 0.7}}, [`m/z ${mzText}`]))
        if (point.intensity) line1.append(CE("span", {style: {opacity: 0.55}}, [`I=${point.intensity}`]))
        line1.append(CE("span", {style: {opacity: 0.6, marginLeft: "auto", fontSize: "0.82em"}}, [source.name ?? source.parentName ?? "?"]))
        row.append(line1)
        const marriage = this.describeMarriage(point)
        const line2 = CE("div", {style: {display: "flex", gap: "6px", alignItems: "center"}}, [])
        line2.append(CE("span", {style: {fontSize: "0.82em", opacity: 0.6}}, ["Marriage: "]))
        line2.append(CE("span", {style: {fontSize: "0.85em", fontWeight: "bold", color: marriage.known ? "#61afef" : "#e5c07b", opacity: 0.9}}, [marriage.text]))
        row.append(line2)
        if (proposals.length) {
            const chips = CE("div", {style: {display: "flex", flexWrap: "wrap", gap: "4px"}}, [])
            for (const prop of proposals.slice(0, 6)) {
                const info = this.proposalInfo(prop)
                chips.append(CE("span", {style: {fontSize: "0.8em", padding: "1px 7px", borderRadius: "10px", border: "1px solid rgba(255,255,255,0.18)", fontFamily: "monospace"}}, [
                    info.notation, info.relationship === "marriage" ? " ✓" : ""
                ]))
            }
            if (proposals.length > 6) {
                chips.append(CE("span", {style: {fontSize: "0.8em", opacity: 0.5}}, [`+${proposals.length - 6} more`]))
            }
            row.append(chips)
        }
        return row
    }


    describeMarriage(point) {
        if (!Object.prototype.hasOwnProperty.call(point, "marriage")) return {known: false, text: "— not set"}
        if (point.marriage == null) return {known: false, text: "explicitly unmarried"}
        const info = this.proposalInfo(point.marriage)
        return {known: true, text: info.notation ?? String(point.marriage)}
    }

    proposalInfo(prop) {
        if (typeof prop === "string") return {notation: prop, relationship: undefined}
        if (!prop || typeof prop !== "object") return {notation: "?", relationship: undefined}
        return {
            notation: prop.notation ?? prop.key ?? prop.formula?.key ?? "?",
            relationship: prop.relationship
        }
    }

    suicide(options = {}) {
        if (this._redrawFrame) {
            cancelAnimationFrame(this._redrawFrame)
            this._redrawFrame = null
        }
        this.listHost = null
        this.lastSources = []
        this.lastCandidates = []
        super.suicide(options)
    }

}

