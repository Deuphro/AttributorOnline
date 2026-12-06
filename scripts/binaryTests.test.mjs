import {
    buildBinaryMatrix,
    groupBinaryPatterns,
    agglomerativeDendrogram,
    layoutDendrogram,
    vennRegions,
    patternLabel,
    distanceMetric
} from "./binaryTests.js"

let passed = 0
const failures = []

function ok(condition, message) {
    if (!condition) throw new Error(message)
}

async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ok   ${name}`) }
    catch (error) { failures.push(name); console.log(`  FAIL ${name}\n       ${error.message}`) }
}

const items = [
    { id: "a", label: "C6H12O6", carbon: true, isotope: false, sourceOne: true },
    { id: "b", label: "C6H12O6 13C1", carbon: true, isotope: true, sourceOne: true },
    { id: "c", label: "H2O", carbon: false, isotope: false, sourceOne: false },
    { id: "d", label: "H2O 2H1", carbon: false, isotope: true, sourceOne: false },
    { id: "e", label: "C2H6O", carbon: true, isotope: false, sourceOne: true }
]

const tests = [
    { id: "carbon", label: "contains C", group: "element", test: item => item.carbon },
    { id: "isotope", label: "isotopically enriched", group: "isotope", test: item => item.isotope },
    { id: "sourceOne", label: "in source 1", group: "source", test: item => item.sourceOne }
]

console.log("binary tests — matrix, patterns, dendrogram, Venn")

await test("the matrix records every item against every selected test", () => {
    const matrix = buildBinaryMatrix(items, tests)
    ok(matrix.rows.length === items.length, "row count")
    ok(matrix.rows[0].values.length === tests.length, "column count")
    ok(matrix.rows[0].values[0] === 1, "first row carbon")
    ok(matrix.rows[2].values[0] === 0, "water has no carbon")
    ok(matrix.presentCounts.get("carbon") === 3, "three carbon items")
    ok(matrix.presentCounts.get("isotope") === 2, "two enriched items")
})

await test("identical binary patterns are grouped with their count", () => {
    const matrix = buildBinaryMatrix(items, tests)
    const grouped = groupBinaryPatterns(matrix)
    const total = grouped.patterns.reduce((sum, pattern) => sum + pattern.count, 0)
    ok(total === items.length, `counted ${total}`)
    const enriched = grouped.patterns.find(pattern => pattern.key === "010")
    ok(enriched && enriched.count === 1, "water enriched pattern")
    ok(grouped.patterns[0].count >= grouped.patterns[grouped.patterns.length - 1].count, "sorted by count")
    ok(grouped.patterns.every(pattern => pattern.items.length === pattern.count),
        "every ensemble keeps all its formulas for extraction")
})

await test("distance metrics agree with their definitions", () => {
    const hamming = distanceMetric("hamming")
    const jaccard = distanceMetric("jaccard")
    ok(hamming([1, 0, 1], [1, 0, 1]) === 0, "hamming identical")
    ok(hamming([1, 0, 1], [0, 0, 1]) === 1 / 3, "hamming one of three")
    ok(jaccard([1, 0, 1], [1, 0, 1]) === 0, "jaccard identical")
    ok(Math.abs(jaccard([1, 1, 0], [1, 0, 0]) - 0.5) < 1e-12, "jaccard one shared of two")
})

await test("agglomerative clustering merges identical patterns first", () => {
    const patterns = [
        { key: "10", values: new Uint8Array([1, 0]), count: 2, items: [] },
        { key: "10", values: new Uint8Array([1, 0]), count: 1, items: [] },
        { key: "01", values: new Uint8Array([0, 1]), count: 3, items: [] }
    ]
    const tree = agglomerativeDendrogram(patterns, { metric: "hamming", linkage: "average" })
    ok(tree && !tree.leaf, "root is internal")
    const firstMerge = tree.children.find(child => !child.leaf)
    ok(firstMerge && firstMerge.height === 0, "zero-height merge")
    ok(firstMerge.size === 3, "merged size carries the two identical patterns")
})

await test("dendrogram layout emits one leaf per pattern and linked nodes", () => {
    const patterns = [
        { key: "00", values: new Uint8Array([0, 0]), count: 1, items: [] },
        { key: "11", values: new Uint8Array([1, 1]), count: 1, items: [] },
        { key: "10", values: new Uint8Array([1, 0]), count: 1, items: [] }
    ]
    const tree = agglomerativeDendrogram(patterns)
    const layout = layoutDendrogram(tree, { width: 200, leafGap: 10 })
    ok(layout.leaves.length === 3, "three leaves")
    ok(layout.links.length === 4, `four links, got ${layout.links.length}`)
    ok(layout.height === 30, "height follows leaf gap")
    ok(layout.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y)), "finite coordinates")
})

await test("Venn regions count every intersection of up to three sets", () => {
    const A = new Set(["1", "2", "3"])
    const B = new Set(["2", "3", "4"])
    const C = new Set(["3", "4", "5"])
    const venn = vennRegions([{ id: "A", label: "A", members: A }, { id: "B", members: B }, { id: "C", members: C }])
    const byMask = new Map(venn.regions.map(region => [region.mask, region.count]))
    ok(venn.universeSize === 5, "universe size")
    ok(byMask.get(0b001) === 1, "only A")
    ok(byMask.get(0b011) === 1, "A and B only")
    ok(byMask.get(0b111) === 1, "all three")
    ok(byMask.get(0b000) === 0, "no outside items")
})

await test("a pattern label summarises the tests it satisfies", () => {
    const pattern = { values: new Uint8Array([1, 1, 1]) }
    const label = patternLabel(pattern, tests, { maxTests: 2 })
    ok(label.startsWith("contains C"), label)
    ok(label.includes("+1"), "remaining test counted")
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exitCode = 1
