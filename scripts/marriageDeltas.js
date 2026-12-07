/* Classification of how a matching-center resolve changed the marriage of each
   target peak relative to what the upstream node (Attribution, Isotopic mask or
   a Formula Collection) had published.

   A "delta" answers one question: did the resolved marriage — stable ranking
   plus Gale-Shapley, or a manual override — KEEP, REPLACE, CREATE or REMOVE the
   marriage of a target?

     manual   the user pinned a choice (candidate or "engaged only")
     changed  an automatic re-match: one string marriage replaced by another
     added    the peak had no marriage and the resolve found one
     removed  the peak was married and is left engaged-only (no marriage)
     same     nothing changed

   The module is pure: it works on the resolved-source shape produced by
   `resolveMatchingSource` (`entry.target.marriage` = incoming value, `entry.key`
   = resolved value, `entry.manual` = user override) and never touches the DOM. */

export const MARRIAGE_DELTA_ORDER = ["manual", "changed", "added", "removed", "same"]

export const MARRIAGE_DELTA_META = {
    manual: {label: "Manual choice", color: "#c678dd"},
    changed: {label: "Re-married", color: "#e5c07b"},
    added: {label: "Newly married", color: "#98c379"},
    removed: {label: "Engaged only", color: "#e06c75"},
    same: {label: "Unchanged", color: "#495162"}
}

export function classifyMarriageChange(original, resolved, manual = false) {
    if (manual === true) return "manual"
    const before = typeof original === "string" ? original : null
    const after = typeof resolved === "string" ? resolved : null
    if (before === after) return "same"
    if (before === null) return "added"
    if (after === null) return "removed"
    return "changed"
}

export function marriageDeltaForTarget(entry) {
    if (!entry || typeof entry !== "object") return "same"
    return classifyMarriageChange(
        entry?.target?.marriage,
        entry?.key,
        entry?.manual === true
    )
}

/* Summarise a resolved source over an optional target list (e.g. the filtered
   view the user is actually looking at). Returns per-category counts, a
   target-index -> delta lookup and the total of non-same categories. */
export function analyseMarriageDeltas(result, entries = null) {
    const list = entries ?? [...(result?.byTarget?.values?.() ?? [])]
    const counts = new Map()
    for (const id of MARRIAGE_DELTA_ORDER) counts.set(id, 0)
    const byTargetDelta = new Map()
    for (const entry of list) {
        const delta = marriageDeltaForTarget(entry)
        counts.set(delta, (counts.get(delta) ?? 0) + 1)
        byTargetDelta.set(entry?.target?.index, delta)
    }
    const modified = MARRIAGE_DELTA_ORDER
        .filter(id => id !== "same")
        .reduce((sum, id) => sum + (counts.get(id) ?? 0), 0)
    return {
        counts,
        byTargetDelta,
        modified,
        unchanged: counts.get("same") ?? 0,
        total: list.length
    }
}
