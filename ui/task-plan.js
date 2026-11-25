/* ═══════════════════════════════════════════════════════════════════════════
   CanAgent — Live Task Plan parser & view-model helper (pure UMD module)
   Consumes the existing `plan` tool state ({ objective, files, nextStep,
   openIssue }) with zero extra LLM overhead.
   Author: CanAgent
   ═══════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CanTaskPlan = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  function stripWorkspacePrefix(filePath, workspace) {
    let norm = String(filePath || "")
      .trim()
      .replace(/^[-*•]+(?:\s+|$)/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/^[`"']+|[`"']+$/g, "")
      .trim()
      .replace(/\\/g, "/");
    if (!norm || /^[-*•.,:;_\s]+$/.test(norm)) return "";
    if (workspace) {
      const ws = String(workspace).trim().replace(/\\/g, "/").replace(/\/+$/, "");
      if (ws && norm.toLowerCase().startsWith(ws.toLowerCase() + "/")) {
        norm = norm.slice(ws.length + 1);
      }
    }
    return norm.replace(/^\.\//, "");
  }

  function normalizeOpenIssue(raw) {
    const s = String(raw || "").trim();
    if (!s || /^(?:none|n\/a|null|nil|no|empty|-+|—+|لا\s*يوجد|لا)\.?\s*$/i.test(s)) return "";
    return s;
  }

  function classifyStatus(rawStatus) {
    const s = String(rawStatus || "").trim().toLowerCase();
    if (!s || /^(pending|todo|queued|planned|waiting)$/.test(s)) {
      return { state: "pending", key: "pending" };
    }
    if (/(?:fail|red|error|broken|blocked)/i.test(s)) {
      return { state: "error", key: "error" };
    }
    if (/(?:in[_ -]?progress|working|editing|writing|running|active|fixing)/i.test(s)) {
      return { state: "active", key: "active" };
    }
    if (/(?:verified|done|pass|complete|finished)/i.test(s)) {
      return { state: "done", key: "verified" };
    }
    if (/(?:created|edited|updated|modified|added|written)/i.test(s)) {
      return { state: "done", key: s.includes("creat") || s.includes("add") ? "created" : "edited" };
    }
    return { state: "pending", key: "pending" };
  }

  /** Parse the compact `plan.files` string ("a.py: pending; b.py: verified")
   *  into structured, deduplicated items for the Top-Right Task Plan UI. */
  function parseTaskPlan(state, workspace) {
    if (!state || typeof state !== "object") return null;
    const objective = String(state.objective || "").trim();
    const filesRaw = String(state.files || "").trim();
    const nextStep = String(state.nextStep || state.next_step || "").trim();
    const openIssue = normalizeOpenIssue(state.openIssue || state.open_issue || "");
    if (!objective && !filesRaw && !nextStep) return null;

    const items = [];
    const byFile = new Map();
    if (filesRaw) {
      const chunks = filesRaw.split(/[;\n]+/).map((c) => c.trim()).filter(Boolean);
      for (const chunk of chunks) {
        const idx = chunk.lastIndexOf(":");
        let rawFile = chunk;
        let rawStatus = "pending";
        if (idx > 0) {
          // Guard against Windows drive letters like C:\foo\bar.py (colon at index 1)
          const after = chunk.slice(idx + 1).trim();
          if (idx > 1 && after && !after.startsWith("\\") && !after.startsWith("/")) {
            rawFile = chunk.slice(0, idx).trim();
            rawStatus = after;
          }
        }
        const file = stripWorkspacePrefix(rawFile, workspace);
        if (!file) continue;
        const cls = classifyStatus(rawStatus);
        const item = {
          file,
          rawStatus: rawStatus.trim() || "pending",
          state: cls.state,
          key: cls.key,
        };
        const dedupKey = file.toLowerCase();
        if (byFile.has(dedupKey)) {
          items[byFile.get(dedupKey)] = item;
        } else {
          byFile.set(dedupKey, items.length);
          items.push(item);
        }
      }
    }

    const total = items.length;
    const done = items.filter((it) => it.state === "done").length;
    const hasError = items.some((it) => it.state === "error") || Boolean(openIssue);
    const isDone = total > 0 && done === total && !hasError;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    return {
      objective,
      nextStep,
      openIssue,
      items,
      total,
      done,
      pct,
      hasError,
      isDone,
    };
  }

  return { parseTaskPlan, classifyStatus, stripWorkspacePrefix };
});
