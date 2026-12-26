/* Browser client for the server-side Attributor documentation search. */
export function createKnowledgeClient({
  searchUrl = "/api/knowledge/search",
  fetchImpl = globalThis.fetch
} = {}) {
  async function retrieve(question) {
    const response = await fetchImpl(searchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question })
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      /* Preserve the HTTP status if the server response is not JSON. */
    }
    if (!response.ok) {
      throw new Error(data?.error || `Documentation search failed (HTTP ${response.status}).`);
    }
    if (typeof data?.context !== "string" && data?.context !== null) {
      throw new Error("Documentation search returned an invalid response.");
    }
    return {
      context: data.context,
      sources: Array.isArray(data.sources) ? data.sources : [],
      attributorSpecific: Boolean(data.attributorSpecific)
    };
  }
  return { retrieve };
}
