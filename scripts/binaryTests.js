/* Generic binary-test views, shared by the Matching center and, later, by
   any node that wants to cut a set of items (formulas, peaks, spectra) by a
   list of yes/no questions.

   The module is pure. Items are opaque objects with an `id` and a `label`;
   tests are objects with `{id, label, group, test(item) -> boolean}`. */

export function buildBinaryMatrix(items, tests) {
    const list = [...(items ?? [])]
    const columns = [...(tests ?? [])]
    const rows = []
    for (const item of list) {
        const values = new Uint8Array(columns.length)
        let count = 0
        for (let index = 0; index < columns.length; index++) {
            const value = columns[index].test(item) ? 1 : 0
            values[index] = value
            count += value
        }
        rows.push({ item, values, count })
    }
    const presentCounts = new Map(columns.map(column => [column.id, 0]))
    for (const row of rows) {
        for (let index = 0; index < columns.length; index++) {
            if (row.values[index]) presentCounts.set(columns[index].id, presentCounts.get(columns[index].id) + 1)
        }
    }
    return { tests: columns, items: list, rows, presentCounts }
}

export function groupBinaryPatterns(matrix, { maxPatterns = 400 } = {}) {
    const groups = new Map()
    for (const row of matrix.rows) {
        const key = Array.from(row.values).join("")
        let group = groups.get(key)
        if (!group) {
            group = { key, values: row.values, count: 0, items: [] }
            groups.set(key, group)
        }
        group.count++
        group.items.push(row.item)
    }
    const patterns = [...groups.values()].sort((a, b) => b.count - a.count)
    if (patterns.length <= maxPatterns) {
        return { patterns, truncated: false, totalPatterns: patterns.length, totalItems: matrix.rows.length }
    }
    return {
        patterns: patterns.slice(0, maxPatterns),
        truncated: true,
        totalPatterns: patterns.length,
        totalItems: matrix.rows.length
    }
}

function hammingDistance(a, b) {
    const length = Math.min(a.length, b.length)
    let differing = 0
    for (let index = 0; index < length; index++) if (a[index] !== b[index]) differing++
    return length ? differing / length : 0
}

function jaccardDistance(a, b) {
    let intersection = 0
    let union = 0
    const length = Math.min(a.length, b.length)
    for (let index = 0; index < length; index++) {
        const left = !!a[index]
        const right = !!b[index]
        if (left && right) intersection++
        if (left || right) union++
    }
    if (!union) return 0
    return 1 - intersection / union
}

export function distanceMetric(name) {
    return name === "jaccard" ? jaccardDistance : hammingDistance
}

export function agglomerativeDendrogram(patterns, {
    metric = "hamming",
    linkage = "average"
} = {}) {
    if (!patterns?.length) return null
    const distance = distanceMetric(metric)
    let nextId = 0
    const leaves = patterns.map(pattern => ({
        id: `L${nextId++}`,
        leaf: true,
        height: 0,
        pattern,
        size: pattern.count ?? 1,
        members: [pattern],
        children: null
    }))
    if (leaves.length === 1) return leaves[0]

    const distances = new Map()
    const pairKey = (a, b) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`)
    const setDistance = (a, b, value) => distances.set(pairKey(a, b), value)
    const getDistance = (a, b) => distances.get(pairKey(a, b))

    for (let i = 0; i < leaves.length; i++) {
        for (let j = i + 1; j < leaves.length; j++) {
            setDistance(leaves[i], leaves[j], distance(leaves[i].pattern.values, leaves[j].pattern.values))
        }
    }

    let active = leaves.slice()
    while (active.length > 1) {
        let best = null
        for (let i = 0; i < active.length; i++) {
            for (let j = i + 1; j < active.length; j++) {
                const value = getDistance(active[i], active[j])
                if (!best || value < best.value) best = { i, j, value }
            }
        }
        const left = active[best.i]
        const right = active[best.j]
        const node = {
            id: `N${nextId++}`,
            leaf: false,
            height: best.value,
            size: left.size + right.size,
            members: [...left.members, ...right.members],
            pattern: null,
            children: [left, right]
        }
        for (const other of active) {
            if (other === left || other === right) continue
            const dl = getDistance(left, other)
            const dr = getDistance(right, other)
            let value
            if (linkage === "single") value = Math.min(dl, dr)
            else if (linkage === "complete") value = Math.max(dl, dr)
            else {
                const nl = left.members.length
                const nr = right.members.length
                value = (dl * nl + dr * nr) / (nl + nr)
            }
            setDistance(node, other, value)
        }
        active = active.filter(cluster => cluster !== left && cluster !== right)
        active.push(node)
    }
    return active[0]
}

export function layoutDendrogram(tree, { width = 620, leafGap = 16 } = {}) {
    if (!tree) return { leaves: [], nodes: [], links: [], width, height: 0, maxHeight: 0 }
    const leaves = []
    const collect = node => {
        if (!node) return
        if (node.leaf) { leaves.push(node); return }
        for (const child of node.children) collect(child)
    }
    collect(tree)
    const order = new Map(leaves.map((leaf, index) => [leaf, index]))
    let maxHeight = 0
    const measure = node => {
        if (!node || node.leaf) return
        maxHeight = Math.max(maxHeight, node.height)
        for (const child of node.children) measure(child)
    }
    measure(tree)
    const denominator = maxHeight > 0 ? maxHeight : 1
    const xOf = node => (node.height / denominator) * width
    const yOf = new Map()
    const assign = node => {
        if (node.leaf) {
            const y = ((order.get(node) ?? 0) + 0.5) * leafGap
            yOf.set(node, y)
            return y
        }
        const ys = node.children.map(assign)
        const y = ys.reduce((sum, value) => sum + value, 0) / ys.length
        yOf.set(node, y)
        return y
    }
    assign(tree)
    const nodes = []
    const links = []
    const walk = node => {
        nodes.push({
            id: node.id,
            x: xOf(node),
            y: yOf.get(node),
            leaf: node.leaf,
            height: node.height,
            size: node.size,
            pattern: node.pattern ?? null
        })
        if (node.leaf) return
        const px = xOf(node)
        const py = yOf.get(node)
        for (const child of node.children) {
            const cx = xOf(child)
            const cy = yOf.get(child)
            links.push({ x1: px, y1: py, x2: cx, y2: cy })
            walk(child)
        }
    }
    walk(tree)
    return {
        leaves: leaves.map((leaf, index) => ({
            id: leaf.id,
            x: 0,
            y: (index + 0.5) * leafGap,
            pattern: leaf.pattern,
            size: leaf.size
        })),
        nodes,
        links,
        width,
        height: Math.max(1, leaves.length) * leafGap,
        maxHeight
    }
}

export function vennRegions(sets) {
    const list = (sets ?? []).slice(0, 3).map((set, index) => ({
        id: set.id ?? `S${index + 1}`,
        label: set.label ?? `Set ${index + 1}`,
        members: set.members instanceof Set ? set.members : new Set(set.members ?? [])
    }))
    const counts = new Map()
    const universe = new Set()
    for (const set of list) for (const member of set.members) universe.add(member)
    for (const member of universe) {
        let mask = 0
        for (let index = 0; index < list.length; index++) {
            if (list[index].members.has(member)) mask |= 1 << index
        }
        counts.set(mask, (counts.get(mask) ?? 0) + 1)
    }
    const regions = []
    for (let mask = 0; mask < (1 << list.length); mask++) {
        regions.push({
            mask,
            count: counts.get(mask) ?? 0,
            in: list.filter((_, index) => mask & (1 << index)).map(set => set.id)
        })
    }
    return {
        sets: list.map(set => ({ id: set.id, label: set.label, size: set.members.size })),
        regions,
        universeSize: universe.size
    }
}

export function patternLabel(pattern, tests, { maxTests = 3 } = {}) {
    const parts = []
    for (let index = 0; index < tests.length && parts.length < maxTests; index++) {
        if (!pattern.values[index]) continue
        parts.push(tests[index].label)
    }
    if (!parts.length) return "none"
    const remaining = pattern.values.reduce((sum, value, index) =>
        sum + (value && !parts.includes(tests[index].label) ? 1 : 0), 0)
    return remaining ? `${parts.join(" · ")} +${remaining}` : parts.join(" · ")
}
