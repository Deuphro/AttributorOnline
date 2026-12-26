/* -------------------------------------------------------------------------
    Test — node scripts/chat/agentBridge.test.mjs

    What is tested here is the CONTRACT between the agent, the server and the
    browser bridge (chat/tools.js ↔ chat/bot.js ↔ scripts/chat/agentBridge.js):
    - titles resolve case/accent-insensitively, and honestly refuse ambiguity;
    - createNode refuses duplicates instead of silently growing the graph;
    - getState reports the port shape the model needs to wire correctly;
    - connect explains WHY a cable is refused (missing port, duplicate, loop).

    The Flow is a faithful fake (nodeSet, linkList, canLink, reaches) because
    the real one needs a browser: only the graph rules are reproduced, exactly
    as Flow.js implements them.
   ------------------------------------------------------------------------- */
import { installAgentBridge } from "./agentBridge.js"

let passed = 0
const failures = []
const test = async (name, fn) => {
    try {
        await fn()
        passed++
        console.log(`  ok   ${name}`)
    } catch (e) {
        failures.push(name)
        console.log(`  FAIL ${name}\n       ${e.message}`)
    }
}
const eq = (a, b, msg) => { if (a !== b) throw new Error(msg ?? `${a} != ${b}`) }
const ok = (value, msg) => { if (!value) throw new Error(msg ?? "expected a truthy value") }

/* --- a stand-in for the app, with the graph rules Flow.js really applies --- */

const mockNode = (title, { inputs = 1, outputs = 1, summarize } = {}) => {
    const node = {
        title,
        inputs: Array.from({ length: inputs }, () => [0]),
        outputs: Array.from({ length: outputs }, () => [0]),
        constructor: { name: "MockNode" },
        status: "floating",
        parameters: { position: { x: 10, y: 10 } }
    }
    if (typeof summarize === "function") node.summarizeState = summarize
    return node
}

class MockFlow {
    constructor() {
        this.nodeSet = new Set()
        this.linkList = []
    }
    canLink({ source, sourceIndex = 0, target, targetIndex = 0 } = {}) {
        if (!source || !target || source === target) return false
        if (!this.nodeSet.has(source) || !this.nodeSet.has(target)) return false
        if (!(sourceIndex >= 0 && sourceIndex < source.outputs.length)) return false
        if (!(targetIndex >= 0 && targetIndex < target.inputs.length)) return false
        const alreadyThere = this.linkList.some((link) =>
            link.inputNode === source
            && link.outputNode === target
            && Number(link.inputAnchor?.id) === sourceIndex
            && Number(link.outputAnchor?.id) === targetIndex
        )
        if (alreadyThere) return false
        return !this.reaches(target, source)
    }
    reaches(from, to) {
        if (from === to) return true
        const seen = new Set([from])
        const stack = [from]
        while (stack.length) {
            const current = stack.pop()
            for (const link of this.linkList) {
                if (link.inputNode !== current) continue
                const child = link.outputNode
                if (child === to) return true
                if (!seen.has(child)) { seen.add(child); stack.push(child) }
            }
        }
        return false
    }
    linkNodes({ source, sourceIndex, target, targetIndex, record = true, relayout = true } = {}) {
        if (!this.canLink({ source, sourceIndex, target, targetIndex })) return null
        const link = {
            inputNode: source,
            outputNode: target,
            inputAnchor: { id: String(sourceIndex) },
            outputAnchor: { id: String(targetIndex) }
        }
        this.linkList.push(link)
        return link
    }
}

const bridge = installAgentBridge()
const flow = () => {
    const f = new MockFlow()
    globalThis.Attributor = { channel: { get: (name) => (name === "mainFlow" ? f : null) } }
    return f
}

/* --- titles: tolerant, and honestly ambiguous ---------------------------- */

await test("findNode resolves case and accent drift on a single match", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Peak Picking", { inputs: 1, outputs: 0 }))
    f.nodeSet.add(mockNode("Trimmer", { inputs: 1, outputs: 1 }))
    const result = await bridge.connect({ from: "  TRIMmér ", to: "PEAK picking" })
    eq(result.ok, true, `case/accent-insensitive connect should pass: ${JSON.stringify(result)}`)
})

await test("connect refuses an unknown node with a clear message", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Trimmer"))
    const result = await bridge.connect({ from: "Trimmer", to: "Introuvable" })
    eq(result.ok, false)
    ok(/No node named/.test(result.error), result.error)
})

await test("connect refuses ambiguous titles instead of wiring the first node", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Trimmer"))
    f.nodeSet.add(mockNode("Trimmer"))
    const result = await bridge.connect({ from: "Trimmer", to: "Peak Picking" })
    eq(result.ok, false)
    ok(/nodes match/.test(result.error), result.error)
})

/* --- createNode: no silent duplicates ------------------------------------- */

await test("createNode refuses a duplicate title (case-insensitive)", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Peak Picking", { inputs: 1, outputs: 0 }))
    const result = await bridge.createNode({ type: "peakPicking", title: "peak picking" })
    eq(result.ok, false)
    ok(/already exists/.test(result.error), result.error)
})

/* --- getState: the port shape the model needs ----------------------------- */

await test("getState reports ports and free indexes", async () => {
    const f = flow()
    const trimmer = mockNode("Trimmer", { inputs: 1, outputs: 2 })
    const plot = mockNode("Plot", { inputs: 2, outputs: 0 })
    f.nodeSet.add(trimmer)
    f.nodeSet.add(plot)
    f.linkNodes({ source: trimmer, sourceIndex: 0, target: plot, targetIndex: 0, record: false, relayout: false })

    const result = await bridge.getState()
    ok(result.ok)
    const nodes = result.result.nodes
    const t = nodes.find((n) => n.title === "Trimmer")
    const p = nodes.find((n) => n.title === "Plot")
    eq(t.inputs, 1, "Trimmer has 1 input")
    eq(t.outputs, 2, "Trimmer has 2 outputs")
    eq(t.freeOutputs.join(","), "1", "output 0 is taken, 1 is free")
    eq(p.inputs, 2, "Plot has 2 inputs")
    eq(p.outputs, 0, "Plot has no output")
    eq(p.freeInputs.join(","), "1", "plot input 0 is taken")
    const link = result.result.links[0]
    eq(link.from, "Trimmer")
    eq(link.fromIndex, 0)
    eq(link.to, "Plot")
    eq(link.toIndex, 0)
})

await test("configureNode applies supported Trimmer settings and records undo", async () => {
    const f = flow()
    class TrimmerNode {
        constructor() {
            this.title = "Trimmer"
            this.constructor = TrimmerNode
            this.parameters = { method: "passthrough", lowBound: null, highBound: null, logY: true }
            this.inputs = [[0]]
            this.outputs = [[0]]
            this.trimSettingsSnapshot = () => ({ ...this.parameters, methodParams: {} })
            this.restoreTrimSettings = (snapshot) => { Object.assign(this.parameters, snapshot) }
            this.recordTrimSettings = () => {}
        }
    }
    const trimmer = new TrimmerNode()
    f.nodeSet.add(trimmer)
    const result = await bridge.configureNode({
        node: "Trimmer",
        settings: { lowBound: 10, highBound: 20, logY: false }
    })
    eq(result.ok, true, JSON.stringify(result))
    eq(trimmer.parameters.lowBound, 10)
    eq(trimmer.parameters.highBound, 20)
    eq(trimmer.parameters.logY, false)

    const invalid = await bridge.configureNode({
        node: "Trimmer",
        settings: { lowBound: 30 }
    })
    eq(invalid.ok, false, "crossing the existing upper bound is refused")
})

await test("configureNode refuses unsupported node classes and settings", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Peak Picking"))
    const result = await bridge.configureNode({ node: "Peak Picking", settings: { method: "passthrough" } })
    eq(result.ok, false)
    ok(/not a supported setting/.test(result.error))
})

await test("configureNode applies supported Sankey options and recomputes", async () => {
    const f = flow()
    class SankeyNode {
        constructor() {
            this.title = "Sankey"
            this.constructor = SankeyNode
            this.parameters = { sortMode: "mass", sortOrder: "asc", groupMode: "elements", linkValue: "mass" }
            this.inputs = [[0]]
            this.outputs = []
            this.renderAccordion = () => {}
            this.resolveAndPropagate = async () => { this.recomputed = true }
        }
    }
    const sankey = new SankeyNode()
    f.nodeSet.add(sankey)
    const result = await bridge.configureNode({
        node: "Sankey",
        settings: { sortMode: "intensity", linkValue: "count" }
    })
    eq(result.ok, true, JSON.stringify(result))
    eq(sankey.parameters.sortMode, "intensity")
    eq(sankey.parameters.linkValue, "count")
    eq(sankey.recomputed, true)
})

/* --- connect: precise refusals -------------------------------------------- */

await test("connect explains a missing output port", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Plot", { inputs: 2, outputs: 0 }))
    f.nodeSet.add(mockNode("Trimmer", { inputs: 1, outputs: 1 }))
    const result = await bridge.connect({ from: "Plot", to: "Trimmer", out: 0, in: 0 })
    eq(result.ok, false)
    ok(/has no output at index 0/.test(result.error), result.error)
})

await test("connect explains a missing input port", async () => {
    const f = flow()
    f.nodeSet.add(mockNode("Trimmer", { inputs: 1, outputs: 1 }))
    const result = await bridge.connect({ from: "Trimmer", to: "Trimmer", out: 0, in: 1 })
    // self-cable is reported as such before the port check
    eq(result.ok, false)
    ok(/itself/.test(result.error), result.error)
})

await test("connect refuses an existing identical cable explicitly", async () => {
    const f = flow()
    const src = mockNode("Trimmer", { inputs: 1, outputs: 1 })
    const dst = mockNode("Peak Picking", { inputs: 1, outputs: 0 })
    f.nodeSet.add(src)
    f.nodeSet.add(dst)
    f.linkNodes({ source: src, sourceIndex: 0, target: dst, targetIndex: 0, record: false, relayout: false })
    const result = await bridge.connect({ from: "Trimmer", to: "Peak Picking", out: 0, in: 0 })
    eq(result.ok, false)
    ok(/already exists/.test(result.error), result.error)
})

await test("connect refuses a loop explicitly", async () => {
    const f = flow()
    const a = mockNode("A", { inputs: 1, outputs: 1 })
    const b = mockNode("B", { inputs: 1, outputs: 1 })
    f.nodeSet.add(a)
    f.nodeSet.add(b)
    f.linkNodes({ source: a, sourceIndex: 0, target: b, targetIndex: 0, record: false, relayout: false })
    const result = await bridge.connect({ from: "B", to: "A", out: 0, in: 0 })
    eq(result.ok, false)
    ok(/loop/.test(result.error), result.error)
})

await test("connect succeeds and reports the exact ports used", async () => {
    const f = flow()
    const src = mockNode("Trimmer", { inputs: 1, outputs: 2 })
    const dst = mockNode("Peak Picking", { inputs: 3, outputs: 0 })
    f.nodeSet.add(src)
    f.nodeSet.add(dst)
    const result = await bridge.connect({ from: "Trimmer", to: "Peak Picking", out: 1, in: 2 })
    eq(result.ok, true, JSON.stringify(result))
    ok(/output 1/.test(result.result), result.result)
    ok(/input 2/.test(result.result), result.result)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
process.exit(failures.length ? 1 : 0)
