import {NodeWithRightAccordionGraph} from "./NodeWithRightAccordionGraph.js"
import {Formula, Stoichiometry, FormulaCollection} from "../chemistry.js"
import {CE, stylize} from "../util.js"
import {SOCKET} from "../socketTypes.js"
import {
    resolveMatchingSource,
    matchingRuleById,
    defaultRuleOrder,
    formatScore
} from "../matchingRules.js"
import {
    buildBinaryMatrix,
    groupBinaryPatterns,
    agglomerativeDendrogram,
    layoutDendrogram,
    vennRegions,
    patternLabel
} from "../binaryTests.js"
import {
    analyseMarriageDeltas,
    marriageDeltaForTarget,
    MARRIAGE_DELTA_ORDER,
    MARRIAGE_DELTA_META
} from "../marriageDeltas.js"
import {prettyNotation, formatCount} from "./formulaCollectionHelpers.js"
import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7/+esm"

const RULE_GROUPS = [
    {id: "source", label: "Source membership"},
    {id: "element", label: "Elements"},
    {id: "isotope", label: "Isotopes"},
    {id: "structure", label: "Structure & marriage"},
    {id: "stoichiometry", label: "Stoichiometric models"}
]

const finite = value => Number.isFinite(value) ? Number(value) : null

export class MatchingCenterNode extends NodeWithRightAccordionGraph {
    static menuTitle = "Matching center"
    static socketTypes = {
        inputs: [SOCKET.FORMULA_COLLECTION],
        outputs: [SOCKET.FORMULA_COLLECTION]
    }

    constructor(title, inputs, outputs, origin, destinationFlow, position = {x: 180, y: 10}) {
        super(title, inputs, outputs, origin, destinationFlow, position)
        this.parameters = {...this.parameters, ppm: 10}
        this.ruleOrder = defaultRuleOrder()
        this.enabledRules = new Set(defaultRuleOrder())
        this.excludedInputs = new Set()
        this.manualMarriages = new Map()
        this.activeSourceIndex = 0
        this.selectedTests = new Set()
        this.binarySelectionTouched = false
        this.lastSources = []
        this.includedSources = []
        this.matchingResults = new Map()
        this.binaryItems = []
        this.binaryTests = []
        this.binaryViews = new Map()
        this.binaryViewId = "elements"
        this.binaryDetail = null
        this.openTargetKey = null
        this.marriageOnlyAmbiguous = false
        /* Collapse state of the re-inspection groups, preserved across the
           `render()` that rebuilds the DOM. */
        this.marriageGroupsOpen = {modified: true, unchanged: false}
        /* Snapshot the dashboard redraws from, so a resize can repaint the SVG
           without rebuilding the whole re-inspection list. */
        this.dashboardHost = null
        this.mcBarHost = null
        this.mcStripHost = null
        this._dashResult = null
        this._dashDeltas = null
        this.anchorPrepared = false
        this.centerPrepared = false
        this.centerHost = null
        this.dendrogramHost = null
        this.vennHost = null
        this._redrawFrame = null
    }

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
        if (!this.centerPrepared) {
            this.setupCenter()
            this.centerPrepared = true
        }
        this.renderRightPanel()
        this.render()
        this.draw()
        this.showCenter()
    }

    reveal() {
        this.showCenter()
        this.refreshFromLinks()
        super.reveal()
    }

    /* Every node that owns a central window must raise it itself: the central
       panel stacks every node's window as an absolutely positioned sibling, and
       only the focused one is on top. The base class creates the window but never
       brings it back when the node is selected again, so a node whose window was
       buried by a later one would look empty - it is simply behind. */
    showCenter() {
        const dialog = this.graphDialog
        if (!dialog?.DOMelt?.window) return
        dialog.DOMelt.window.style.display = "grid"
        dialog.focus?.()
        dialog.DOMelt.window.focus?.()
    }

    setupCenter() {
        const content = this.graphDialog?.DOMelt?.content
        if (!content) return
        content.replaceChildren()
        stylize(content, {
            display: "grid",
            gridTemplateRows: "minmax(0,1fr)",
            padding: "0",
            overflow: "hidden"
        })
        const scroller = CE("div", {className: "mc-views"}, [])
        stylize(scroller, {
            height: "100%",
            overflowY: "auto",
            overflowX: "hidden",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
            padding: "12px 16px",
            boxSizing: "border-box",
            background: "var(--code-bg)"
        })
        scroller.handleResize = () => this.scheduleRedraw()
        content.append(scroller)
        this.centerHost = scroller
    }

    scheduleRedraw() {
        if (this._redrawFrame) return
        this._redrawFrame = requestAnimationFrame(() => {
            this._redrawFrame = null
            const view = this.currentBinaryView()
            this.drawDendrogram(view)
            if (view?.id === "selection") this.drawVenn(view)
            this.drawMarriageDashboard()
        })
    }

    /* --------------------------------------------------------------- */
    /* reading the multiplexed input                                   */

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
        const used = new Set()
        sources.forEach((source, index) => {
            let key = this.sourceKey(source, index)
            let unique = key
            let suffix = 1
            while (used.has(unique)) unique = `${key}#${suffix++}`
            used.add(unique)
            source.key = unique
        })
        return sources
    }

    collectFromOutput(value, parentName, sources, seen, depth) {
        if (value == null || depth > 16) return
        if (typeof value === "object" && !this.remember(value, seen)) return
        const source = this.asSource(value, parentName)
        if (source) {
            sources.push(source)
            return
        }
        if (Array.isArray(value)) {
            for (const child of value) this.collectFromOutput(child, parentName, sources, seen, depth + 1)
            return
        }
        if (value instanceof Map) {
            for (const child of value.values()) this.collectFromOutput(child, parentName, sources, seen, depth + 1)
            return
        }
        if (typeof value === "object") {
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

    sourceKey(source, index) {
        for (const target of source.points ?? []) {
            const id = target.point?.sourceWaveId ?? target.sourceWaveId
            if (typeof id === "string" && id.length) return `id:${id}`
        }
        if (source.name) return `name:${source.name}`
        return `index:${index}`
    }

    asSource(item, parentName) {
        if (item == null) return null
        if (item instanceof FormulaCollection) {
            const entries = Array.isArray(item.entries) ? item.entries : []
            const points = Array.isArray(item.points) ? item.points : []
            if (!entries.length && !points.length) return null
            return this.sourceFromParts(item.name ?? parentName, parentName, entries, points, item)
        }
        if (item instanceof Formula || item instanceof Stoichiometry) {
            return this.sourceFromParts(parentName, parentName, [item], [], null)
        }
        if (Array.isArray(item)) {
            return this.isFormulaList(item)
                ? this.sourceFromParts(parentName, parentName, item, [], null)
                : null
        }
        if (typeof item === "object") {
            const entries = item.formulas ?? item.entries ?? item.items
            if (Array.isArray(entries)) {
                const points = Array.isArray(item.points) ? item.points : []
                return this.sourceFromParts(
                    item.name ?? item.title ?? parentName,
                    parentName,
                    entries,
                    points,
                    item instanceof FormulaCollection ? item : null
                )
            }
            if (item.formula != null || item.notation != null || item.key != null) {
                return this.sourceFromParts(item.name ?? parentName, parentName, [item], [], null)
            }
        }
        return null
    }

    isFormulaList(entries) {
        return entries.length > 0 && entries.every(entry => {
            if (entry instanceof Formula || entry instanceof Stoichiometry) return true
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false
            if (entry instanceof FormulaCollection) return false
            if (Array.isArray(entry.formulas) || Array.isArray(entry.entries) || Array.isArray(entry.items)) return false
            return entry.formula != null || entry.notation != null || entry.key != null
        })
    }

    sourceFromParts(name, parentName, entries, points, collection) {
        const candidates = new Map()
        for (const entry of entries) {
            const candidate = this.asCandidate(entry)
            if (candidate) candidates.set(candidate.key, candidate)
        }
        const targets = []
        points.forEach((point, index) => {
            const target = this.asTarget(point, index, entries)
            if (target) targets.push(target)
        })
        for (const target of targets) {
            for (const proposal of target.proposals) {
                if (candidates.has(proposal.key)) continue
                const candidate = this.synthesiseCandidate(proposal.key, proposal, target)
                if (candidate) candidates.set(candidate.key, candidate)
            }
        }
        if (!candidates.size && !targets.length) return null
        return {name, parentName, entries, points, candidates, targets, collection}
    }

    asCandidate(entry) {
        if (entry == null) return null
        if (entry instanceof Formula || entry instanceof Stoichiometry) {
            const mz = finite(entry.mz)
            return {
                key: entry.key,
                notation: String(entry),
                mz,
                mass: finite(entry.mass),
                charge: finite(entry.charge),
                molecule: entry.root?.moleculeKey ?? null,
                coreMolecule: entry.root?.coreMoleculeKey ?? null,
                logProbability: null,
                formula: entry,
                entry
            }
        }
        if (typeof entry !== "object") return null
        const formula = entry.formula instanceof Formula || entry.formula instanceof Stoichiometry
            ? entry.formula
            : null
        const key = entry.key ?? formula?.key
        if (typeof key !== "string") return null
        const mz = finite(entry.mz ?? formula?.mz)
        return {
            key,
            notation: entry.notation ?? String(formula ?? entry.formula ?? key),
            mz,
            mass: finite(entry.mass ?? formula?.mass),
            charge: finite(entry.charge ?? formula?.charge),
            molecule: entry.molecule ?? formula?.root?.moleculeKey ?? null,
            coreMolecule: entry.coreMolecule ?? formula?.root?.coreMoleculeKey ?? null,
            logProbability: finite(entry.logProbability),
            formula,
            entry
        }
    }

    asTarget(point, fallbackIndex, entries) {
        if (!point || typeof point !== "object") return null
        const index = Number.isInteger(point.index) ? point.index : fallbackIndex
        const mz = finite(point.mz ?? point.mass)
        const proposals = []
        const seen = new Set()
        if (Array.isArray(point.proposals)) {
            point.proposals.forEach((spec, position) => {
                if (typeof spec === "string") {
                    if (seen.has(spec)) return
                    seen.add(spec)
                    proposals.push({key: spec, errorPpm: null, logProbability: null, rank: position})
                    return
                }
                if (!spec || typeof spec.key !== "string" || seen.has(spec.key)) return
                seen.add(spec.key)
                proposals.push({
                    key: spec.key,
                    errorPpm: finite(spec.errorPpm),
                    logProbability: finite(spec.logProbability),
                    rank: Number.isInteger(spec.rank) ? spec.rank : position
                })
            })
        }
        if (!proposals.length && Array.isArray(entries)) {
            for (const entry of entries) {
                const key = entry?.key
                if (typeof key !== "string" || seen.has(key)) continue
                for (const link of entry.proposals ?? []) {
                    const linkIndex = link?.source?.index
                    const samePoint = link?.source === point
                        || (Number.isInteger(linkIndex) && linkIndex === index)
                    if (!samePoint) continue
                    seen.add(key)
                    proposals.push({
                        key,
                        errorPpm: finite(link.errorPpm),
                        logProbability: finite(entry.logProbability),
                        rank: Number.isInteger(link.rank) ? link.rank : proposals.length
                    })
                    break
                }
            }
        }
        if (!proposals.length && typeof point.key === "string") {
            proposals.push({key: point.key, errorPpm: null, logProbability: null, rank: 0})
        }
        proposals.sort((a, b) => {
            const rank = (a.rank ?? 0) - (b.rank ?? 0)
            if (rank) return rank
            return Math.abs(a.errorPpm ?? Infinity) - Math.abs(b.errorPpm ?? Infinity)
        })
        return {
            index,
            mz,
            intensity: finite(point.intensity) ?? 0,
            proposals,
            marriage: Object.prototype.hasOwnProperty.call(point, "marriage") ? point.marriage : undefined,
            point
        }
    }

    synthesiseCandidate(key, proposal, target) {
        let mz = finite(target?.mz)
        if (Number.isFinite(mz) && Number.isFinite(proposal?.errorPpm)) {
            mz = mz / (1 + proposal.errorPpm / 1e6)
        }
        return {
            key,
            notation: key,
            mz: Number.isFinite(mz) ? mz : null,
            mass: null,
            charge: null,
            molecule: null,
            coreMolecule: null,
            logProbability: finite(proposal?.logProbability),
            formula: null,
            entry: null,
            synthetic: true
        }
    }

    /* --------------------------------------------------------------- */
    /* resolution                                                      */

    activeRuleIds() {
        return this.ruleOrder.filter(id => this.enabledRules.has(id) && matchingRuleById(id))
    }

    manualForSource(source) {
        const map = new Map()
        const prefix = `${source.key}#`
        for (const [key, value] of this.manualMarriages) {
            if (!key.startsWith(prefix)) continue
            const index = Number(key.slice(prefix.length))
            if (Number.isInteger(index)) map.set(index, value)
        }
        return map
    }

    async resolve() {
        this.status = "pending"
        const collected = this.collectCollections()
        this.lastSources = collected
        this.includedSources = collected.filter(source => !this.excludedInputs.has(source.key))
        this.matchingResults = new Map()
        for (const source of this.includedSources) {
            this.matchingResults.set(source.key, resolveMatchingSource(source, {
                ruleIds: this.activeRuleIds(),
                manual: this.manualForSource(source)
            }))
        }
        this.rebuildBinaryModel()
        this.publishOutput()
        this.renderRightPanel()
        this.render()
        this.status = this.includedSources.length ? "resolved" : "floating"
        if (this.destination?.isSelected?.(this)) this.showCenter()
    }

    async resolveAndPropagate() {
        this.showCenter()
        await this.resolve()
        await this.resolveChildren()
    }

    async startResolve() {
        await this.resolve()
    }

    refreshFromLinks() {
        this.destination?.syncInputs(this).then(() => {
            const hasData = this.inputs.some(input => input instanceof Map && input.size > 0)
            if (hasData) {
                this.startResolve()
                return
            }
            this.lastSources = []
            this.includedSources = []
            this.matchingResults = new Map()
            this.binaryItems = []
            this.binaryTests = []
            this.binaryViews = new Map()
            this.binaryDetail = null
            this.publishOutput()
            this.renderRightPanel()
            this.render()
            this.status = "floating"
        })
    }

    restoreAfterImport() {
        super.restoreAfterImport()
        this.status = "floating"
        this.refreshFromLinks()
    }

    /* --------------------------------------------------------------- */
    /* publishing                                                      */

    publishOutput() {
        const published = []
        for (const source of this.includedSources) {
            const result = this.matchingResults.get(source.key)
            if (!result) continue
            const marriages = new Map()
            for (const [index, entry] of result.byTarget) marriages.set(index, entry.key)
            if (source.collection instanceof FormulaCollection) {
                published.push(this.cloneCollection(source, marriages))
            } else {
                published.push(this.descriptorCollection(source, marriages))
            }
        }
        this.outputs[0] = published.length ? published : null
    }

    cloneCollection(source, marriages) {
        const original = source.collection
        const collection = new FormulaCollection({
            name: source.name,
            table: original.table,
            ppm: original.ppm
        })
        const items = []
        for (const entry of original.entries ?? []) {
            if (!entry?.formula) continue
            const sourceText = original.sources?.get(entry.key) ?? entry.notation ?? String(entry.formula)
            items.push({formula: entry.formula, sourceText})
        }
        collection.addAll(items)
        for (const entry of original.entries ?? []) {
            const added = collection.find(entry.key)
            if (!added) continue
            added.logProbability = entry.logProbability ?? null
            added.recipe = entry.recipe ?? null
        }
        const points = (original.points ?? []).map((point, index) => {
            const targetIndex = Number.isInteger(point.index) ? point.index : index
            const copy = {...point, index: targetIndex}
            if (marriages.has(targetIndex)) copy.marriage = marriages.get(targetIndex)
            return copy
        })
        collection.setPoints(points)
        return collection
    }

    descriptorCollection(source, marriages) {
        const formulas = []
        for (const candidate of source.candidates.values()) {
            formulas.push({
                key: candidate.key,
                notation: candidate.notation,
                mz: candidate.mz,
                mass: candidate.mass,
                charge: candidate.charge,
                molecule: candidate.molecule,
                coreMolecule: candidate.coreMolecule,
                logProbability: candidate.logProbability
            })
        }
        const points = source.targets.map(target => {
            const copy = {
                index: target.index,
                mz: target.mz,
                intensity: target.intensity,
                proposals: target.proposals.map(proposal => ({...proposal}))
            }
            if (marriages.has(target.index)) copy.marriage = marriages.get(target.index)
            return copy
        })
        return {name: source.name, formulas, points}
    }

    /* --------------------------------------------------------------- */
    /* binary tests                                                    */

    rebuildBinaryModel() {
        const items = new Map()
        const elementSet = new Set()
        const isotopeSet = new Set()

        const ensure = candidate => {
            let item = items.get(candidate.key)
            if (!item) {
                item = {
                    id: candidate.key,
                    key: candidate.key,
                    label: candidate.notation ?? candidate.key,
                    sources: new Set(),
                    elements: new Set(),
                    isotopes: new Set(),
                    cores: new Set(),
                    hasPartner: false,
                    clusterSize: 1,
                    married: false,
                    ambiguous: false
                }
                items.set(candidate.key, item)
            }
            return item
        }

        for (const source of this.includedSources) {
            const result = this.matchingResults.get(source.key)
            if (!result) continue
            const marriedKeys = new Set()
            for (const entry of result.byTarget.values()) {
                if (typeof entry.key === "string") marriedKeys.add(entry.key)
            }
            for (const candidate of source.candidates.values()) {
                const item = ensure(candidate)
                item.sources.add(source.key)
                this.collectComposition(item, candidate.formula)
                const stat = result.ctx.stats.get(candidate.key)
                if (stat) {
                    if (stat.partners.size) item.hasPartner = true
                    item.clusterSize = Math.max(item.clusterSize, stat.clusterSize)
                }
                if (marriedKeys.has(candidate.key)) item.married = true
                const core = candidate.coreMolecule ?? candidate.molecule
                if (core) item.cores.add(core)
            }
            for (const target of result.targets) {
                if ((target.proposals?.length ?? 0) < 2) continue
                for (const proposal of target.proposals) {
                    const item = items.get(proposal.key)
                    if (item) item.ambiguous = true
                }
            }
        }

        for (const item of items.values()) {
            for (const symbol of item.elements) elementSet.add(symbol)
            for (const isotope of item.isotopes) isotopeSet.add(isotope)
        }

        const modelCounts = new Map()
        for (const item of items.values()) {
            for (const core of item.cores) modelCounts.set(core, (modelCounts.get(core) ?? 0) + 1)
        }
        const modelCores = [...modelCounts.entries()]
            .filter(([, count]) => count >= 2)
            .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
            .slice(0, 12)
            .map(([core]) => core)

        const tests = []
        for (const source of this.includedSources) {
            const label = source.name ?? source.key
            tests.push({
                id: `source:${source.key}`,
                label: `in ${label}`,
                group: "source",
                test: item => item.sources.has(source.key)
            })
        }
        for (const symbol of [...elementSet].sort()) {
            tests.push({
                id: `el:${symbol}`,
                label: `has ${symbol}`,
                group: "element",
                test: item => item.elements.has(symbol)
            })
        }
        for (const isotope of [...isotopeSet].sort()) {
            tests.push({
                id: `iso:${isotope}`,
                label: `has ${isotope}`,
                group: "isotope",
                test: item => item.isotopes.has(isotope)
            })
        }
        tests.push({id: "hasPartner", label: "has isotope partner", group: "structure", test: item => item.hasPartner})
        tests.push({id: "cluster2", label: "in cluster (≥2)", group: "structure", test: item => item.clusterSize >= 2})
        tests.push({id: "married", label: "married", group: "structure", test: item => item.married})
        tests.push({id: "ambiguous", label: "ambiguous", group: "structure", test: item => item.ambiguous})
        for (const core of modelCores) {
            tests.push({
                id: `model:${core}`,
                label: `model ${core}`,
                group: "stoichiometry",
                test: item => item.cores.has(core)
            })
        }

        this.binaryItems = [...items.values()]
        this.binaryTests = tests
        this.refreshTestSelection()
        this.rebuildBinaryViews()
    }

    collectComposition(item, formula) {
        if (!(formula?.composition instanceof Map)) return
        for (const [element, byA] of formula.composition) {
            const symbol = element?.symbol
            if (!symbol) continue
            let total = 0
            const present = []
            for (const [A, count] of byA) {
                if (!count) continue
                total += count
                present.push(A)
            }
            if (!total) continue
            item.elements.add(symbol)
            let major = null
            if (Array.isArray(element.isotopes) && element.isotopes.length) {
                major = element.isotopes.reduce(
                    (best, isotope) => (isotope.abundance ?? 0) > (best?.abundance ?? -1) ? isotope : best,
                    null
                )?.A ?? null
            }
            for (const A of present) {
                if (major !== null && A === major) continue
                item.isotopes.add(`${symbol}${A}`)
            }
        }
    }

    defaultTestIds() {
        const ids = []
        for (const source of this.includedSources.slice(0, 3)) ids.push(`source:${source.key}`)
        for (const id of ["hasPartner", "cluster2", "married"]) {
            if (this.binaryTests.some(test => test.id === id)) ids.push(id)
        }
        return ids
    }

    refreshTestSelection() {
        const existing = new Set(this.binaryTests.map(test => test.id))
        for (const id of [...this.selectedTests]) {
            if (!existing.has(id)) this.selectedTests.delete(id)
        }
        if (!this.binarySelectionTouched) {
            this.selectedTests.clear()
            for (const id of this.defaultTestIds()) this.selectedTests.add(id)
        }
    }

    buildBinaryView(id, label, description, tests) {
        if (!this.binaryItems.length || !tests.length) {
            return {id, label, description, tests, matrix: null, grouped: null, tree: null}
        }
        const matrix = buildBinaryMatrix(this.binaryItems, tests)
        const grouped = groupBinaryPatterns(matrix, {maxPatterns: 48})
        const tree = grouped.patterns.length
            ? agglomerativeDendrogram(grouped.patterns, {metric: "hamming", linkage: "average"})
            : null
        return {id, label, description, tests, matrix, grouped, tree}
    }

    rebuildBinaryViews() {
        const elementTests = this.binaryTests.filter(test => test.group === "element")
        const sourceTests = this.binaryTests.filter(test => test.group === "source")
        const selectionTests = this.binaryTests.filter(test => this.selectedTests.has(test.id))
        const views = new Map()
        views.set("elements", this.buildBinaryView(
            "elements",
            "Element composition",
            "Groups formulas by which of their elements they contain.",
            elementTests
        ))
        views.set("sources", this.buildBinaryView(
            "sources",
            "Source membership",
            "Groups formulas by which input sources they appear in.",
            sourceTests
        ))
        views.set("selection", this.buildBinaryView(
            "selection",
            "Selected tests",
            "Groups formulas by the binary tests you ticked below.",
            selectionTests
        ))
        this.binaryViews = views
        if (!views.get(this.binaryViewId)?.tests.length) {
            this.binaryViewId = elementTests.length ? "elements" : sourceTests.length ? "sources" : "selection"
        }
        if (this.binaryDetail) {
            const view = views.get(this.binaryDetail.viewId)
            const pattern = view?.grouped?.patterns.find(entry => entry.key === this.binaryDetail.key)
            if (!pattern) this.binaryDetail = null
            else this.binaryDetail = {
                ...this.binaryDetail,
                label: patternLabel(pattern, view.tests, {maxTests: 4}),
                items: pattern.items
            }
        }
    }

    currentBinaryView() {
        return this.binaryViews.get(this.binaryViewId) ?? null
    }

    /* --------------------------------------------------------------- */
    /* rendering                                                       */

    render() {
        if (!this.centerHost) {
            this.setupCenter()
            this.centerPrepared = !!this.centerHost
        }
        if (!this.centerHost) return
        this.centerHost.replaceChildren()
        this.centerHost.append(this.renderHeader())
        this.centerHost.append(this.renderMarriageSection())
        this.centerHost.append(this.renderBinarySection())
    }

    renderHeader() {
        const header = CE("div", {style: {display: "flex", flexDirection: "column", gap: "2px"}}, [])
        header.append(CE("div", {style: {fontSize: "1.1em", fontWeight: "bold"}}, ["Matching center"]))
        const targets = this.includedSources.reduce((sum, source) =>
            sum + (source.targets?.length ?? 0), 0)
        const candidates = this.includedSources.reduce((sum, source) =>
            sum + (source.candidates?.size ?? 0), 0)
        header.append(CE("div", {style: {fontSize: "0.85em", opacity: 0.6}}, [
            `${this.includedSources.length} source(s) · ${formatCount(targets)} target(s) · `+
            `${formatCount(candidates)} candidate(s) · ${formatCount(this.binaryItems.length)} formula(e)`
        ]))
        return header
    }

    renderMarriageSection() {
        const section = CE("div", {style: {display: "flex", flexDirection: "column", gap: "6px"}}, [])
        const heading = CE("div", {style: {fontWeight: "bold", fontSize: "0.95em", borderBottom: "1px solid rgba(255,255,255,0.12)", paddingBottom: "4px"}}, [
            "Re-inspection"
        ])
        section.append(heading)
        section.append(this.note("Choose the effective marriage of each target peak. Choices apply immediately and republish downstream."))
        if (!this.includedSources.length) {
            section.append(this.note("No source yet — connect a Formula Collection to the input anchor."))
            return section
        }
        if (this.includedSources.length > 1) {
            const select = CE("select", {style: {fontSize: "0.85em", maxWidth: "360px"}}, [])
            this.includedSources.forEach((source, index) => {
                const option = CE("option", {value: String(index)}, [source.name ?? source.key])
                select.append(option)
            })
            this.activeSourceIndex = Math.min(Math.max(0, this.activeSourceIndex), this.includedSources.length - 1)
            select.value = String(this.activeSourceIndex)
            select.addEventListener("change", () => {
                this.activeSourceIndex = Number(select.value) || 0
                this.openTargetKey = null
                this.render()
            })
            section.append(select)
        }
        const sourceIndex = Math.max(0, Math.min(this.activeSourceIndex, this.includedSources.length - 1))
        const source = this.includedSources[sourceIndex]
        const result = this.matchingResults.get(source.key)
        if (!result) {
            section.append(this.note("This source produced no matching result."))
            return section
        }
        const ruleLine = CE("div", {style: {fontSize: "0.9em", opacity: 0.85, lineHeight: 1.35}}, [])
        const names = this.activeRuleIds().map(id => matchingRuleById(id)?.label ?? id)
        ruleLine.textContent = names.length
            ? `Rule priority: ${names.join(" › ")}`
            : "No rule enabled — marriages fall back to the original cribble rank."
        section.append(ruleLine)
        const marriedCount = [...result.byTarget.values()].filter(entry => entry.key).length
        const ambiguous = result.targets.filter(target => (target.proposals?.length ?? 0) > 1).length
        const allEntries = [...result.byTarget.values()]
        const allDeltas = analyseMarriageDeltas(result, allEntries)
        const modifiedCount = allDeltas.modified
        const summaryLine = CE("div", {style: {fontSize: "0.95em", opacity: 0.85}}, [
            `${result.targets.length} target(s) · ${marriedCount} married · ${ambiguous} ambiguous · ` +
            `${modifiedCount} marriage change(s)`
        ])
        section.append(summaryLine)
        const filter = CE("label", {style: {display: "flex", gap: "6px", alignItems: "center", fontSize: "0.9em", opacity: 0.9}}, [])
        const checkbox = CE("input", {type: "checkbox"}, [])
        /* WHERE the marriages moved. Two small SVG graphs above the re-inspection
           list: a distribution bar of the change categories and a strip of every
           target's m/z tiled by that category. Both are reproduced through the
           legend below, so a user never has to keep the category colours in mind. */
        const dashboard = CE("div", {className: "mc-dashboard", style: {display: "grid", gap: "8px", margin: "2px 0"}}, [])
        const barHost = CE("div", {className: "mc-marriage-bar", style: {height: "40px", position: "relative"}}, [])
        const stripHostWrap = CE("div", {style: {height: "96px", position: "relative"}}, [])
        const stripHost = CE("div", {className: "mc-marriage-strip", style: {height: "100%", position: "absolute", inset: 0}}, [])
        stripHostWrap.append(stripHost)
        const legendHost = CE("div", {className: "mc-marriage-legend", style: {display: "flex", flexWrap: "wrap", gap: "6px 14px", fontSize: "0.9em", opacity: 0.95}}, [])
        for (const id of MARRIAGE_DELTA_ORDER) {
            const meta = MARRIAGE_DELTA_META[id]
            legendHost.append(CE("span", {style: {display: "inline-flex", alignItems: "center", gap: "6px"}}, [
                CE("span", {style: {width: "12px", height: "12px", display: "inline-block", background: meta.color, borderRadius: "3px"}}, []),
                CE("span", {}, [`${meta.label} (${allDeltas.counts.get(id) ?? 0})`])
            ]))
        }
        dashboard.append(barHost, stripHostWrap, legendHost)
        section.append(dashboard)
        checkbox.checked = !!this.marriageOnlyAmbiguous
        checkbox.addEventListener("change", () => {
            this.marriageOnlyAmbiguous = checkbox.checked
            this.render()
        })
        filter.append(checkbox, CE("span", {}, ["ambiguous only"]))
        section.append(filter)
        const list = CE("div", {style: {display: "flex", flexDirection: "column", gap: "8px", maxHeight: "52vh", overflowY: "auto", padding: "2px"}}, [])
        const mzOrder = target => Number.isFinite(target.mz) ? target.mz : Infinity
        const ordered = [...result.byTarget.values()]
            .filter(entry => !this.marriageOnlyAmbiguous || (entry.target.proposals?.length ?? 0) > 1)
            .sort((a, b) => {
                const left = mzOrder(a.target)
                const right = mzOrder(b.target)
                if (left === right) return a.target.index - b.target.index
                return left - right
            })
        if (ordered.length) {
            const modified = ordered.filter(e => marriageDeltaForTarget(e) !== "same")
            const unchanged = ordered.filter(e => marriageDeltaForTarget(e) === "same")
            let expanded = true
            for (const [id, members, title] of [
                ["modified", modified, `Modified marriages (${modified.length})`],
                ["unchanged", unchanged, `Unchanged (${unchanged.length})`]
            ]) {
                if (!members.length) continue
                const open = this.marriageGroupsOpen[id] ?? expanded
                if (expanded && members.length) {
                    this.marriageGroupsOpen[id] = open
                    expanded = false
                }
                const folder = CE("details", {style: {marginTop: "2px"}}, [])
                folder.open = open
                folder.addEventListener("toggle", () => {
                    this.marriageGroupsOpen[id] = folder.open
                })
                folder.append(CE("summary", {style: {
                    cursor: "pointer",
                    fontWeight: "600",
                    fontSize: "0.95em",
                    opacity: 0.9,
                    padding: "3px 0"
                }}, [title]))
                if (open) {
                    const inner = CE("div", {style: {display: "flex", flexDirection: "column", gap: "4px", margin: "2px 0 0", paddingLeft: "4px"}}, [])
                    for (const entry of members) inner.append(this.renderTargetCard(source, entry))
                    folder.append(inner)
                }
                list.append(folder)
            }
        } else {
            list.append(this.note(this.marriageOnlyAmbiguous
                ? "No ambiguous target in this source."
                : "No target to re-inspect."))
        }
        section.append(list)
        /* Snapshot what the dashboard should show, then draw the SVG graphs once
           the (just-built) strip and bar hosts are in the DOM. */
        this.dashboardHost = dashboard
        this.mcBarHost = barHost
        this.mcStripHost = stripHost
        this._dashResult = result
        this._dashDeltas = allDeltas
        queueMicrotask(() => {
            if (this.mcBarHost && this.mcStripHost) this.drawMarriageDashboard()
        })
        return section
    }

    /* One categorical strip and one small bar. Both read `this._dashResult` and
       `this._dashDeltas`, so a window resize can repaint them without rebuilding
       the re-inspection list. */
    drawMarriageDashboard() {
        if (!this.mcBarHost || !this.mcStripHost) return
        const source = this.includedSources[this.activeSourceIndex]
        const sourceKey = source?.key
        drawMarriageStrip(this._dashResult, this._dashDeltas, this.mcStripHost,
            sourceKey ? index => {
                this.openTargetKey = `${sourceKey}#${index}`
                this.render()
            } : null)
        drawFlatBar(this._dashResult, this._dashDeltas, this.mcBarHost)
    }

    renderTargetCard(source, entry) {
        const target = entry.target
        const cardKey = `${source.key}#${target.index}`
        const delta = marriageDeltaForTarget(entry)
        const deltaMeta = MARRIAGE_DELTA_META[delta]
        const details = CE("details", {className: `mc-target mc-delta-${delta}`}, [])
        details.open = this.openTargetKey === cardKey
        details.addEventListener("toggle", () => {
            if (details.open) this.openTargetKey = cardKey
            else if (this.openTargetKey === cardKey) this.openTargetKey = null
        })
        const before = entry.target?.marriage
            ? this.candidateLabel({key: entry.target.marriage})
            : null
        const current = entry.key ? this.candidateLabel(entry.item?.candidate) : "(none)"
        const mz = target.mz != null ? target.mz.toFixed(5) : "?"
        const summary = CE("summary", {style: {
            cursor: "pointer",
            fontSize: "0.95em",
            lineHeight: 1.5,
            display: "flex",
            alignItems: "center",
            gap: "8px",
            flexWrap: "wrap"
        }}, [])
        summary.append(CE("span", {className: "mc-delta-chip", style: {
            display: "inline-block",
            fontSize: "0.85em",
            lineHeight: "1.3",
            padding: "2px 9px",
            borderRadius: "10px",
            background: deltaMeta.color,
            color: "#0b0e14",
            whiteSpace: "nowrap",
            flexShrink: "0"
        }}, [deltaMeta.label]))
        const text = CE("span", {}, [])
        text.textContent = `${mz}  ·  ${target.proposals.length} candidate(s)  ·  ${current}` +
            (entry.manual ? "  ·  manual" : "")
        summary.append(text)
        if ((delta === "changed" || delta === "removed") && before) {
            const arrow = CE("span", {style: {opacity: 0.65, whiteSpace: "nowrap"}}, [
                `← ${before}`
            ])
            summary.append(arrow)
        }
        details.append(summary)
        const body = CE("div", {style: {display: "flex", flexDirection: "column", gap: "3px", padding: "3px 4px 6px"}}, [])
        const actions = CE("div", {style: {display: "flex", gap: "5px", margin: "2px 0 4px"}}, [])
        const best = CE("button", {type: "button", title: "Forget this choice and use the stable result"}, ["Default (best)"])
        const engaged = CE("button", {type: "button", title: "Keep the candidates but refuse this marriage"}, ["Engaged only"])
        for (const button of [best, engaged]) {
            stylize(button, {fontSize: "0.75em", padding: "1px 6px", cursor: "pointer"})
        }
        best.addEventListener("click", () => this.clearManual(source, target.index))
        engaged.addEventListener("click", () => this.setManual(source, target.index, null))
        actions.append(best, engaged)
        body.append(actions)
        for (const item of entry.candidates) {
            body.append(this.renderCandidateRow(source, target, entry, item))
        }
        if (!entry.candidates.length) body.append(this.note("No candidate for this peak."))
        details.append(body)
        return details
    }

    renderCandidateRow(source, target, entry, item) {
        const candidate = item.candidate
        const proposal = item.proposal
        const married = entry.key === item.key
        const row = CE("label", {style: {
            display: "grid",
            gridTemplateColumns: "auto minmax(0, 1fr)",
            gap: "6px",
            alignItems: "start",
            cursor: "pointer",
            padding: "3px 4px",
            borderRadius: "4px",
            background: married ? "rgba(97,175,239,0.14)" : "transparent",
            border: married ? "1px solid rgba(97,175,239,0.35)" : "1px solid transparent"
        }}, [])
        const radio = CE("input", {type: "radio", name: `mc-${source.key}-${target.index}`}, [])
        radio.checked = married
        radio.addEventListener("change", () => {
            if (radio.checked) this.setManual(source, target.index, item.key)
        })
        const text = CE("div", {style: {display: "flex", flexDirection: "column", gap: "2px", minWidth: 0}}, [])
        const line1 = CE("div", {style: {display: "flex", gap: "7px", alignItems: "baseline", flexWrap: "wrap"}}, [])
        const notation = CE("span", {style: {fontFamily: "monospace", fontSize: "0.95em", fontWeight: married ? "bold" : "normal"}}, [
            this.candidateLabel(candidate)
        ])
        line1.append(notation)
        const ppm = Number.isFinite(proposal?.errorPpm) ? proposal.errorPpm : null
        line1.append(CE("span", {style: {fontSize: "0.88em", opacity: 0.8}}, [
            ppm != null ? `${ppm >= 0 ? "+" : ""}${ppm.toFixed(2)} ppm` : "no ppm"
        ]))
        const stat = this.matchingResults.get(source.key)?.ctx.stats.get(item.key)
        if (stat) {
            if (stat.partners.size) line1.append(this.chip(`iso ${stat.partners.size}`, "#98c379"))
            if (stat.clusterSize > 1) line1.append(this.chip(`cluster ${stat.clusterSize}`, "#e5c07b"))
            line1.append(this.chip(`shared ${stat.proposedCount}`, "#9b9b9b"))
        }
        text.append(line1)
        if (item.scores?.length) {
            const scoreLine = CE("div", {style: {fontSize: "0.8em", opacity: 0.65, fontFamily: "monospace"}}, [])
            scoreLine.textContent = item.scores
                .map((score, index) => `${matchingRuleById(this.activeRuleIds()[index])?.id ?? "?"}=${formatScore(score)}`)
                .join("  ")
            text.append(scoreLine)
        }
        row.append(radio, text)
        return row
    }

    chip(text, color) {
        return CE("span", {style: {
            fontSize: "0.82em",
            padding: "1px 8px",
            borderRadius: "9px",
            border: `1px solid ${color}`,
            color,
            opacity: 0.95
        }}, [text])
    }

    candidateLabel(candidate) {
        if (!candidate) return "?"
        const notation = candidate.notation ?? candidate.key ?? "?"
        try { return prettyNotation(notation) } catch { return notation }
    }

    renderBinarySection() {
        const section = CE("div", {style: {display: "flex", flexDirection: "column", gap: "8px"}}, [])
        const heading = CE("div", {style: {fontWeight: "bold", fontSize: "0.95em", borderBottom: "1px solid rgba(255,255,255,0.12)", paddingBottom: "4px"}}, [
            "Binary tests"
        ])
        section.append(heading)
        if (!this.binaryItems.length) {
            section.append(this.note("No formula to test yet."))
            return section
        }
        section.append(this.renderBinaryTabs())
        const view = this.currentBinaryView()
        if (!view || !view.tests.length) {
            section.append(this.note(view?.id === "selection"
                ? "Tick at least one test below to cluster the formulas."
                : "No test is available for this view yet."))
            if (view?.id === "selection") section.append(this.renderTestPicker())
            return section
        }
        section.append(CE("div", {style: {fontSize: "0.8em", opacity: 0.65}}, [
            `${formatCount(this.binaryItems.length)} formula(e) · ${view.tests.length} test(s) · `+
            `${formatCount(view.grouped?.totalPatterns ?? 0)} distinct ensemble(s)`
        ]))
        section.append(this.note(view.description))
        if (view.id === "selection") section.append(this.renderTestPicker())
        this.dendrogramHost = CE("div", {style: {width: "100%", overflowX: "auto"}}, [])
        section.append(this.dendrogramHost)
        const ensembles = this.renderEnsembles(view)
        if (ensembles) section.append(ensembles)
        const detail = this.renderBinaryDetail(view)
        if (detail) section.append(detail)
        if (view.id === "selection") {
            this.vennHost = CE("div", {style: {display: "flex", gap: "12px", alignItems: "flex-start", flexWrap: "wrap"}}, [])
            section.append(this.vennHost)
        }
        this.drawDendrogram(view)
        if (view.id === "selection") this.drawVenn(view)
        return section
    }

    renderBinaryTabs() {
        const host = CE("div", {style: {display: "flex", gap: "5px", flexWrap: "wrap"}}, [])
        for (const id of ["elements", "sources", "selection"]) {
            const view = this.binaryViews.get(id)
            const button = CE("button", {type: "button"}, [view?.label ?? id])
            const active = this.binaryViewId === id
            stylize(button, {
                fontSize: "0.78em",
                padding: "2px 9px",
                cursor: "pointer",
                borderRadius: "10px",
                border: active ? "1px solid rgba(97,175,239,0.8)" : "1px solid rgba(255,255,255,0.18)",
                background: active ? "rgba(97,175,239,0.18)" : "transparent"
            })
            button.addEventListener("click", () => {
                if (this.binaryViewId === id) return
                this.binaryViewId = id
                this.binaryDetail = null
                this.render()
            })
            host.append(button)
        }
        return host
    }

    renderEnsembles(view) {
        const patterns = view.grouped?.patterns ?? []
        if (!patterns.length) return this.note("No ensemble to list.")
        const details = CE("details", {}, [])
        const summary = CE("summary", {style: {cursor: "pointer", fontSize: "0.8em", opacity: 0.8}}, [])
        summary.textContent = `Ensembles (${view.grouped.totalPatterns}) — open to list the formulas of each set`
        details.append(summary)
        const copyAll = CE("button", {type: "button"}, ["Copy all sets"])
        stylize(copyAll, {fontSize: "0.72em", padding: "1px 6px", cursor: "pointer", margin: "2px 0 4px"})
        copyAll.addEventListener("click", () => this.copyEnsembles(view))
        details.append(copyAll)
        const list = CE("div", {style: {display: "flex", flexDirection: "column", gap: "2px", maxHeight: "24vh", overflowY: "auto"}}, [])
        for (const pattern of patterns) {
            const selected = this.binaryDetail?.viewId === view.id && this.binaryDetail?.key === pattern.key
            const row = CE("div", {style: {
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) auto auto",
                gap: "6px",
                alignItems: "center",
                padding: "2px 4px",
                borderRadius: "3px",
                background: selected ? "rgba(97,175,239,0.16)" : "transparent"
            }}, [])
            row.append(CE("span", {style: {fontSize: "0.75em", fontFamily: "monospace", overflow: "hidden"}}, [
                patternLabel(pattern, view.tests, {maxTests: 4})
            ]))
            row.append(CE("span", {style: {fontSize: "0.72em", opacity: 0.6}}, [`×${pattern.count}`]))
            const show = CE("button", {type: "button"}, ["Formulas"])
            stylize(show, {fontSize: "0.72em", padding: "1px 6px", cursor: "pointer"})
            show.addEventListener("click", () => {
                this.binaryDetail = {
                    viewId: view.id,
                    key: pattern.key,
                    label: patternLabel(pattern, view.tests, {maxTests: 4}),
                    items: pattern.items
                }
                this.render()
            })
            row.append(show)
            list.append(row)
        }
        details.append(list)
        if (view.grouped?.truncated) {
            details.append(this.note(`Showing the ${patterns.length} most frequent of ${view.grouped.totalPatterns} sets.`))
        }
        return details
    }

    renderBinaryDetail(view) {
        if (!this.binaryDetail || this.binaryDetail.viewId !== view.id) return null
        const items = this.binaryDetail.items ?? []
        const block = CE("div", {style: {
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            border: "1px solid rgba(97,175,239,0.3)",
            borderRadius: "5px",
            padding: "6px 8px",
            background: "rgba(97,175,239,0.06)"
        }}, [])
        const head = CE("div", {style: {display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap"}}, [])
        head.append(CE("span", {style: {fontSize: "0.82em", fontWeight: "bold"}}, [
            `${this.binaryDetail.label} — ${formatCount(items.length)} formula(e)`
        ]))
        const copy = CE("button", {type: "button"}, ["Copy formulas"])
        const copyKeys = CE("button", {type: "button"}, ["Copy keys"])
        for (const button of [copy, copyKeys]) stylize(button, {fontSize: "0.72em", padding: "1px 6px", cursor: "pointer"})
        copy.addEventListener("click", () => this.copyText(items.map(item => this.itemLabel(item)).join("\n"), copy))
        copyKeys.addEventListener("click", () => this.copyText(items.map(item => item.key).join("\n"), copyKeys))
        head.append(copy, copyKeys)
        block.append(head)
        const list = CE("div", {style: {
            display: "flex",
            flexDirection: "column",
            gap: "1px",
            maxHeight: "22vh",
            overflowY: "auto",
            fontFamily: "monospace",
            fontSize: "0.75em"
        }}, [])
        if (!items.length) list.append(this.note("No formula in this set."))
        for (const item of items) {
            list.append(CE("div", {style: {whiteSpace: "nowrap", overflow: "hidden"}}, [
                this.itemLabel(item)
            ]))
        }
        block.append(list)
        return block
    }

    itemLabel(item) {
        const text = item?.label ?? item?.key ?? "?"
        try { return prettyNotation(text) } catch { return text }
    }

    copyEnsembles(view) {
        const lines = [`# ${view.label} — ${formatCount(this.binaryItems.length)} formula(e)`]
        for (const pattern of view.grouped?.patterns ?? []) {
            lines.push(`${patternLabel(pattern, view.tests, {maxTests: 4})}\t${pattern.count}`)
            for (const item of pattern.items) lines.push(`\t${this.itemLabel(item)}`)
        }
        this.copyText(lines.join("\n"))
    }

    copyText(text, button = null) {
        const done = () => {
            if (!button) return
            const previous = button.textContent
            button.textContent = "Copied"
            setTimeout(() => { button.textContent = previous }, 900)
        }
        if (globalThis.navigator?.clipboard?.writeText) {
            globalThis.navigator.clipboard.writeText(text).then(done).catch(() => this.copyFallback(text, done))
            return
        }
        this.copyFallback(text, done)
    }

    copyFallback(text, done = () => {}) {
        const textarea = CE("textarea", {style: {position: "fixed", left: "-9999px", top: "0"}}, [])
        textarea.value = text
        document.body.append(textarea)
        textarea.select()
        try { document.execCommand("copy") } catch {}
        textarea.remove()
        done()
    }

    renderTestPicker() {
        const host = CE("div", {style: {display: "flex", flexDirection: "column", gap: "6px"}}, [])
        const groups = new Map()
        for (const test of this.binaryTests) {
            let list = groups.get(test.group)
            if (!list) { list = []; groups.set(test.group, list) }
            list.push(test)
        }
        for (const group of RULE_GROUPS) {
            const tests = groups.get(group.id)
            if (!tests?.length) continue
            const block = CE("div", {style: {display: "flex", flexDirection: "column", gap: "2px", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "5px", padding: "4px 6px"}}, [])
            const head = CE("div", {style: {display: "flex", gap: "6px", alignItems: "center", fontSize: "0.78em", fontWeight: "600", opacity: 0.8}}, [])
            head.append(CE("span", {}, [group.label]))
            const all = CE("button", {type: "button"}, ["all"])
            const none = CE("button", {type: "button"}, ["none"])
            for (const button of [all, none]) stylize(button, {fontSize: "0.7em", padding: "0 5px", cursor: "pointer", marginLeft: "auto"})
            none.style.marginLeft = "2px"
            all.addEventListener("click", () => {
                for (const test of tests) this.selectedTests.add(test.id)
                this.binarySelectionTouched = true
                this.afterTestSelection()
            })
            none.addEventListener("click", () => {
                for (const test of tests) this.selectedTests.delete(test.id)
                this.binarySelectionTouched = true
                this.afterTestSelection()
            })
            head.append(all, none)
            block.append(head)
            const grid = CE("div", {style: {display: "flex", flexWrap: "wrap", gap: "3px 10px"}}, [])
            for (const test of tests) {
                const label = CE("label", {style: {display: "flex", gap: "4px", alignItems: "center", fontSize: "0.77em", cursor: "pointer"}}, [])
                const box = CE("input", {type: "checkbox"}, [])
                box.checked = this.selectedTests.has(test.id)
                box.addEventListener("change", () => {
                    if (box.checked) this.selectedTests.add(test.id)
                    else this.selectedTests.delete(test.id)
                    this.binarySelectionTouched = true
                    this.afterTestSelection()
                })
                label.append(box, CE("span", {}, [test.label]))
                grid.append(label)
            }
            block.append(grid)
            host.append(block)
        }
        return host
    }

    afterTestSelection() {
        this.rebuildBinaryViews()
        this.render()
    }

    drawDendrogram(view = this.currentBinaryView()) {
        const host = this.dendrogramHost
        if (!host) return
        host.replaceChildren()
        if (!view?.tree || !view.tests.length) {
            host.append(this.note("No ensemble to cluster."))
            return
        }
        const available = host.clientWidth > 120 ? host.clientWidth : 720
        const plotWidth = Math.max(220, available - 220)
        const layout = layoutDendrogram(view.tree, {width: plotWidth, leafGap: 16})
        const labelWidth = 200
        const totalWidth = plotWidth + labelWidth + 12
        const totalHeight = layout.height + 12
        const svg = d3.select(host).append("svg")
            .attr("width", totalWidth)
            .attr("height", totalHeight)
            .attr("viewBox", `0 0 ${totalWidth} ${totalHeight}`)
        const root = svg.append("g").attr("transform", "translate(6,6)")
        const mirror = value => plotWidth - value
        root.append("g")
            .selectAll("line")
            .data(layout.links)
            .join("line")
            .attr("x1", link => mirror(link.x1))
            .attr("y1", link => link.y1)
            .attr("x2", link => mirror(link.x2))
            .attr("y2", link => link.y2)
            .attr("stroke", "rgba(180,190,200,0.55)")
            .attr("stroke-width", 1.2)
        const leaves = root.append("g")
            .selectAll("g")
            .data(layout.leaves)
            .join("g")
        leaves.append("circle")
            .attr("cx", link => mirror(link.x))
            .attr("cy", link => link.y)
            .attr("r", 2.4)
            .attr("fill", "#61afef")
        leaves.append("text")
            .attr("x", link => mirror(link.x) + 7)
            .attr("y", link => link.y + 3.5)
            .attr("fill", "currentColor")
            .attr("font-size", "0.72em")
            .attr("font-family", "monospace")
            .text(leaf => `${patternLabel(leaf.pattern, view.tests, {maxTests: 3})}  ×${leaf.pattern.count}`)
        if (view.grouped?.truncated) {
            const note = CE("div", {style: {fontSize: "0.72em", opacity: 0.6, marginTop: "4px"}}, [
                `Showing the ${view.grouped.patterns.length} most frequent of ${view.grouped.totalPatterns} distinct ensembles.`
            ])
            host.append(note)
        }
    }

    drawVenn(view = this.binaryViews.get("selection")) {
        const host = this.vennHost
        if (!host) return
        host.replaceChildren()
        const tests = (view?.tests ?? []).slice(0, 3)
        if (!tests.length || !view?.matrix) {
            host.append(this.note("Select up to three tests to draw a Venn diagram."))
            return
        }
        const rows = view.matrix.rows
        const sets = tests.map((test, index) => ({
            id: test.id,
            label: test.label,
            members: new Set(rows.filter(row => row.values[index]).map(row => row.item.id))
        }))
        const venn = vennRegions(sets)
        const width = 280
        const height = 230
        const svg = d3.select(host).append("svg")
            .attr("width", width)
            .attr("height", height)
            .attr("viewBox", `0 0 ${width} ${height}`)
        const positions = this.vennCircles(sets.length)
        const colors = ["#61afef", "#e5c07b", "#98c379"]
        positions.forEach((circle, index) => {
            svg.append("circle")
                .attr("cx", circle.cx)
                .attr("cy", circle.cy)
                .attr("r", circle.r)
                .attr("fill", colors[index])
                .attr("fill-opacity", 0.14)
                .attr("stroke", colors[index])
                .attr("stroke-opacity", 0.75)
        })
        const textPositions = this.vennTextPositions(sets.length)
        for (const region of venn.regions) {
            if (!region.count || !region.mask) continue
            const position = textPositions[region.mask]
            if (!position) continue
            svg.append("text")
                .attr("x", position.x)
                .attr("y", position.y)
                .attr("text-anchor", "middle")
                .attr("fill", "currentColor")
                .attr("font-size", "0.78em")
                .attr("font-family", "monospace")
                .text(region.count)
        }
        const legend = CE("div", {style: {display: "flex", flexDirection: "column", gap: "3px", fontSize: "0.78em"}}, [])
        sets.forEach((set, index) => {
            const line = CE("div", {style: {display: "flex", gap: "6px", alignItems: "center"}}, [])
            line.append(CE("span", {style: {width: "10px", height: "10px", borderRadius: "50%", background: colors[index], flex: "0 0 auto"}}, []))
            line.append(CE("span", {}, [`${set.label} (${formatCount(venn.sets[index].size)})`]))
            legend.append(line)
        })
        host.append(svg.node(), legend)
    }

    vennCircles(count) {
        if (count <= 1) return [{cx: 140, cy: 115, r: 82}]
        if (count === 2) return [{cx: 105, cy: 115, r: 78}, {cx: 175, cy: 115, r: 78}]
        return [{cx: 140, cy: 88, r: 72}, {cx: 100, cy: 145, r: 72}, {cx: 180, cy: 145, r: 72}]
    }

    vennTextPositions(count) {
        if (count <= 1) return {1: {x: 140, y: 118}}
        if (count === 2) return {
            1: {x: 88, y: 118},
            2: {x: 192, y: 118},
            3: {x: 140, y: 118}
        }
        return {
            1: {x: 140, y: 62},
            2: {x: 92, y: 158},
            4: {x: 188, y: 158},
            3: {x: 118, y: 112},
            5: {x: 162, y: 112},
            6: {x: 140, y: 162},
            7: {x: 140, y: 126}
        }
    }

    note(text) {
        return CE("div", {style: {fontSize: "0.9em", opacity: 0.75, fontStyle: "italic"}}, [text])
    }

    /* --------------------------------------------------------------- */
    /* right panel: inputs and rule priorities                         */

    renderRightPanel() {
        const content = this.accordion?.DOMelt?.content
        if (!content) return
        content.replaceChildren()
        stylize(content, {display: "flex", flexDirection: "column", gap: "10px", padding: "6px"})
        content.append(this.renderInputsPanel())
        content.append(this.renderRulesPanel())
    }

    renderInputsPanel() {
        const block = CE("div", {style: {display: "flex", flexDirection: "column", gap: "3px"}}, [])
        block.append(CE("div", {style: {fontWeight: "bold", fontSize: "0.9em"}}, ["Inputs"]))
        block.append(this.note("Every collection wired to the input is re-read. Uncheck one to leave it out."))
        if (!this.lastSources.length) {
            block.append(this.note("Connect a FormulaCollection (Attribution or Isotopic mask output)."))
            return block
        }
        const actions = CE("div", {style: {display: "flex", gap: "6px", marginTop: "4px"}}, [])
        const all = CE("button", {type: "button"}, ["All"])
        const none = CE("button", {type: "button"}, ["None"])
        for (const button of [all, none]) stylize(button, {fontSize: "0.8em", padding: "1px 6px", cursor: "pointer"})
        all.addEventListener("click", () => {
            this.excludedInputs.clear()
            this.resolveAndPropagate()
        })
        none.addEventListener("click", () => {
            for (const source of this.lastSources) this.excludedInputs.add(source.key)
            this.resolveAndPropagate()
        })
        actions.append(all, none)
        block.append(actions)
        for (const source of this.lastSources) {
            const line = CE("label", {style: {
                display: "grid",
                gridTemplateColumns: "auto minmax(0, 1fr)",
                gap: "6px",
                alignItems: "start",
                padding: "3px 4px",
                borderRadius: "3px",
                background: this.excludedInputs.has(source.key) ? "transparent" : "rgba(255,255,255,0.04)"
            }}, [])
            const box = CE("input", {type: "checkbox"}, [])
            box.checked = !this.excludedInputs.has(source.key)
            box.addEventListener("change", () => {
                if (box.checked) this.excludedInputs.delete(source.key)
                else this.excludedInputs.add(source.key)
                this.resolveAndPropagate()
            })
            const text = CE("div", {style: {display: "flex", flexDirection: "column", gap: "1px", minWidth: 0}}, [])
            text.append(CE("div", {style: {fontSize: "0.8em", overflow: "hidden"}}, [source.name ?? source.key]))
            text.append(CE("div", {style: {fontSize: "0.7em", opacity: 0.6}}, [
                `${formatCount(source.candidates.size)} formula(e) · ${formatCount(source.targets.length)} peak(s)`
            ]))
            line.append(box, text)
            block.append(line)
        }
        return block
    }

    renderRulesPanel() {
        const block = CE("div", {style: {display: "flex", flexDirection: "column", gap: "3px"}}, [])
        block.append(CE("div", {style: {fontWeight: "bold", fontSize: "0.9em"}}, ["Matching rules"]))
        block.append(this.note("Higher rules break ties first. Reordering recomputes the stable marriage."))
        const reset = CE("button", {type: "button"}, ["Reset order"])
        stylize(reset, {fontSize: "0.75em", padding: "1px 6px", cursor: "pointer", alignSelf: "flex-start", margin: "3px 0"})
        reset.addEventListener("click", () => {
            this.ruleOrder = defaultRuleOrder()
            this.enabledRules = new Set(defaultRuleOrder())
            this.resolveAndPropagate()
        })
        block.append(reset)
        this.ruleOrder.forEach((id, index) => {
            const rule = matchingRuleById(id)
            if (!rule) return
            const row = CE("div", {style: {
                display: "grid",
                gridTemplateColumns: "auto minmax(0, 1fr) auto",
                gap: "5px",
                alignItems: "center",
                padding: "3px 4px",
                borderRadius: "3px",
                background: this.enabledRules.has(id) ? "rgba(255,255,255,0.04)" : "transparent",
                opacity: this.enabledRules.has(id) ? 1 : 0.55
            }}, [])
            const box = CE("input", {type: "checkbox"}, [])
            box.checked = this.enabledRules.has(id)
            box.title = rule.description
            box.addEventListener("change", () => {
                if (box.checked) this.enabledRules.add(id)
                else this.enabledRules.delete(id)
                this.resolveAndPropagate()
            })
            const label = CE("div", {style: {display: "flex", flexDirection: "column", minWidth: 0}}, [])
            label.append(CE("span", {style: {fontSize: "0.79em"}}, [`${index + 1}. ${rule.label}`]))
            label.append(CE("span", {style: {fontSize: "0.66em", opacity: 0.55, lineHeight: 1.25}}, [rule.description]))
            const buttons = CE("div", {style: {display: "flex", flexDirection: "column", gap: "1px"}}, [])
            const up = CE("button", {type: "button", title: "Raise priority"}, ["▲"])
            const down = CE("button", {type: "button", title: "Lower priority"}, ["▼"])
            for (const button of [up, down]) stylize(button, {fontSize: "0.6em", lineHeight: 1, padding: "0 3px", cursor: "pointer"})
            up.disabled = index === 0
            down.disabled = index === this.ruleOrder.length - 1
            up.addEventListener("click", () => this.moveRule(id, -1))
            down.addEventListener("click", () => this.moveRule(id, 1))
            buttons.append(up, down)
            row.append(box, label, buttons)
            block.append(row)
        })
        return block
    }

    moveRule(id, delta) {
        const index = this.ruleOrder.indexOf(id)
        const target = index + delta
        if (index < 0 || target < 0 || target >= this.ruleOrder.length) return
        const next = [...this.ruleOrder]
        ;[next[index], next[target]] = [next[target], next[index]]
        this.ruleOrder = next
        this.resolveAndPropagate()
    }

    /* --------------------------------------------------------------- */
    /* manual marriages                                                */

    clearManual(source, targetIndex) {
        this.manualMarriages.delete(`${source.key}#${targetIndex}`)
        this.recomputeSource(source)
    }

    setManual(source, targetIndex, key) {
        const mapKey = `${source.key}#${targetIndex}`
        const result = this.matchingResults.get(source.key)
        const stable = result?.assigned.get(targetIndex) ?? null
        if (key === stable) this.manualMarriages.delete(mapKey)
        else this.manualMarriages.set(mapKey, key)
        this.recomputeSource(source)
    }

    recomputeSource(source) {
        this.showCenter()
        const result = resolveMatchingSource(source, {
            ruleIds: this.activeRuleIds(),
            manual: this.manualForSource(source)
        })
        this.matchingResults.set(source.key, result)
        this.publishOutput()
        this.render()
        Promise.resolve(this.resolveChildren()).catch(() => {})
    }

    /* --------------------------------------------------------------- */
    /* state                                                           */

    summarizeState(){
        /* The matching configuration and how many sources feed it. The
           marriages and tests stay out: they are the payload, not summary. */
        return {
            params:{
                ppm:this.parameters?.ppm??10,
                activeSource:this.activeSourceIndex??0,
                enabledRules:this.enabledRules?.size??0
            },
            result:{
                sources:Array.isArray(this.lastSources)?this.lastSources.length:0
            }
        }
    }

    serializeState() {
        return {
            ruleOrder: [...this.ruleOrder],
            enabledRules: [...this.enabledRules],
            excludedInputs: [...this.excludedInputs],
            selectedTests: [...this.selectedTests],
            binarySelectionTouched: this.binarySelectionTouched,
            binaryViewId: this.binaryViewId,
            manualMarriages: [...this.manualMarriages],
            activeSourceIndex: this.activeSourceIndex,
            marriageOnlyAmbiguous: this.marriageOnlyAmbiguous
        }
    }

    restoreState(state) {
        if (!state || typeof state !== "object") return
        if (Array.isArray(state.ruleOrder)) {
            const known = new Set(defaultRuleOrder())
            const order = state.ruleOrder.filter(id => known.has(id))
            for (const id of defaultRuleOrder()) if (!order.includes(id)) order.push(id)
            this.ruleOrder = order
        }
        if (Array.isArray(state.enabledRules)) {
            this.enabledRules = new Set(state.enabledRules.filter(id => matchingRuleById(id)))
        }
        if (Array.isArray(state.excludedInputs)) this.excludedInputs = new Set(state.excludedInputs)
        if (Array.isArray(state.selectedTests)) this.selectedTests = new Set(state.selectedTests)
        if (typeof state.binarySelectionTouched === "boolean") {
            this.binarySelectionTouched = state.binarySelectionTouched
        }
        if (["elements", "sources", "selection"].includes(state.binaryViewId)) {
            this.binaryViewId = state.binaryViewId
        }
        if (Array.isArray(state.manualMarriages)) {
            this.manualMarriages = new Map(state.manualMarriages)
        }
        if (Number.isInteger(state.activeSourceIndex)) this.activeSourceIndex = state.activeSourceIndex
        if (typeof state.marriageOnlyAmbiguous === "boolean") {
            this.marriageOnlyAmbiguous = state.marriageOnlyAmbiguous
        }
    }

    suicide(options = {}) {
        if (this._redrawFrame) {
            cancelAnimationFrame(this._redrawFrame)
            this._redrawFrame = null
        }
        this.centerHost = null
        this.dendrogramHost = null
        this.vennHost = null
        this.lastSources = []
        this.includedSources = []
        this.matchingResults = new Map()
        super.suicide(options)
    }
}

/* --------------------------------------------------------------------------
   Module-level helpers for the marriage-change dashboard. Pure SVG drawing:
   they never touch node state, they just render `result` + `deltas` into a
   host element. `result` is a resolved source (matchingRules.js), `deltas`
   comes from `analyseMarriageDeltas`.
   ------------------------------------------------------------------------ */

function drawFlatBar(result, deltas, host) {
    host.replaceChildren()
    if (!result || !deltas || !host.clientWidth) return
    const width = host.clientWidth
    const height = 40
    const svg = d3.select(host).append("svg")
        .attr("width", width)
        .attr("height", height)
        .attr("viewBox", `0 0 ${width} ${height}`)
    const total = Math.max(1, deltas.total)
    let cursor = 0
    for (const id of MARRIAGE_DELTA_ORDER) {
        const count = deltas.counts.get(id) ?? 0
        if (!count) continue
        const meta = MARRIAGE_DELTA_META[id]
        const segmentWidth = (count / total) * width
        const segment = svg.append("rect")
            .attr("x", cursor)
            .attr("y", 4)
            .attr("width", Math.max(0, segmentWidth - 1))
            .attr("height", 22)
            .attr("rx", 3)
            .attr("fill", meta.color)
            .attr("fill-opacity", id === "same" ? 0.35 : 0.85)
        segment.append("title")
            .text(`${meta.label}: ${count}`)
        cursor += segmentWidth
    }
    svg.append("text")
        .attr("x", 4)
        .attr("y", 36)
        .attr("fill", "currentColor")
        .attr("font-size", 11)
        .text(`${deltas.modified} modified · ${deltas.unchanged} unchanged`)
}

function drawMarriageStrip(result, deltas, host, onClick = null) {
    host.replaceChildren()
    if (!result || !deltas || !host.clientWidth) return
    const width = host.clientWidth
    const height = 96
    const svg = d3.select(host).append("svg")
        .attr("width", width)
        .attr("height", height)
        .attr("viewBox", `0 0 ${width} ${height}`)
    const entries = [...(result?.byTarget?.values?.() ?? [])]
        .filter(entry => typeof entry?.target?.index === "number")
    if (!entries.length) return
    const finiteMZ = entries.map(entry => entry.target.mz).filter(Number.isFinite)
    const mzMin = finiteMZ.length ? Math.min(...finiteMZ) : 0
    const mzMax = finiteMZ.length ? Math.max(...finiteMZ) : 1
    const mzSpan = Math.max(1e-9, mzMax - mzMin)
    const laneHeight = height / MARRIAGE_DELTA_ORDER.length
    const laneOf = index => index * laneHeight + laneHeight / 2
    const labelWidth = 100
    const plotWidth = Math.max(10, width - labelWidth)
    const plotX = labelWidth
    const x = value => plotX + (Number.isFinite(value) ? (value - mzMin) / mzSpan : 0) * (plotWidth - 8)
    const laneTitle = [
        ["manual", "Manual choice"], ["changed", "Re-married"], ["added", "Newly married"],
        ["removed", "Engaged only"], ["same", "Unchanged"]
    ]
    svg.append("g").selectAll("text")
        .data(laneTitle.map(([id, label], index) => ({label, index})))
        .join("text")
        .attr("x", 6)
        .attr("y", d => laneOf(d.index) + 4)
        .attr("text-anchor", "start")
        .attr("fill", "currentColor")
        .attr("font-size", 12)
        .attr("opacity", 0.9)
        .text(d => d.label)
    const rects = svg.append("g").selectAll("rect")
        .data(entries)
        .join("rect")
        .attr("x", entry => x(entry.target.mz))
        .attr("y", entry => {
            const delta = marriageDeltaForTarget(entry)
            return laneOf(MARRIAGE_DELTA_ORDER.indexOf(delta))
        })
        .attr("width", 7)
        .attr("height", 7)
        .attr("rx", 1.5)
        .attr("fill", entry => MARRIAGE_DELTA_META[marriageDeltaForTarget(entry)].color)
        .attr("fill-opacity", entry => marriageDeltaForTarget(entry) === "same" ? 0.35 : 0.9)
        .attr("index", entry => entry.target.index)
        .style("cursor", onClick ? "pointer" : null)
        .on("click", onClick ? (event, entry) => onClick(entry.target.index) : null)
    rects.append("title")
        .text(entry => {
            const delta = marriageDeltaForTarget(entry)
            return `m/z ${Number.isFinite(entry.target.mz) ? entry.target.mz.toFixed(5) : "?"} · ${MARRIAGE_DELTA_META[delta].label} · ${entry.key ?? "engaged only"}`
        })
}

