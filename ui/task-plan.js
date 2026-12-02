/* ═══════════════════════════════════════════════════════════════════════════
   CanAgent — Live Task Plan parser & view-model helper (pure UMD module)
   Consumes the existing `plan` tool state ({ objective, files, nextStep,
   openIssue }) with zero extra LLM overhead — model-agnostic across all
   markdown/list/dash/checkbox/array formats.
   Author: CanAgent
   ═══════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CanTaskPlan = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  const KNOWN_EXTENSIONLESS =
    /^(?:makefile|dockerfile|procfile|license|readme|gemfile|rakefile|vagrantfile|jenkinsfile|caddyfile|cmakelists|justfile|taskfile|brewfile|pipfile|authors|notice|changelog)$/i;

  const HEADER_WORDS =
    /^(?:project|root|dir|directory|folder|workspace|package|files|structure|layout|module|app|repo|repository|tree)$/i;

  function stripWorkspacePrefix(filePath, workspace) {
    let norm = String(filePath || "")
      .trim()
      .replace(/^[│├└─┬┼┌┐┘┴\s]+/, "")
      .replace(/^[-*•+]+(?:\s+|$)/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/^\[[^\]]*\]\s*/, "")
      .replace(/^(?:\*\*|__|[*`"'])+|(?:\*\*|__|[*`"'])+$/g, "")
      .trim()
      .replace(/\\/g, "/");
    if (!norm || /^[-*•.,:;_\s]+$/.test(norm)) return "";
    if (workspace) {
      const ws = String(workspace).trim().replace(/\\/g, "/").replace(/\/+$/, "");
      if (ws && norm.toLowerCase().startsWith(ws.toLowerCase() + "/")) {
        norm = norm.slice(ws.length + 1);
      }
    }
    return norm.replace(/^\.\//, "").trim();
  }

  function normalizeOpenIssue(raw) {
    const s = String(raw || "").trim();
    if (
      !s ||
      /^(?:none(?:\s+yet|\s+so\s+far|\s+currently)?|n\/a|null|nil|no(?:\s+(?:open\s+|blocking\s+|current\s+)?issues?(?:\s+yet)?)?|nothing(?:\s+yet)?|empty|-+|—+|لا\s*يوجد(?:\s+حالياً|\s+حاليًا|\s+بعد)?|لا)\.?\s*$/i.test(
        s,
      )
    ) {
      return "";
    }
    return s;
  }

  function isRealIssueText(s) {
    if (!s) return false;
    return /(?:error|exception|fail(?:ed|ing|ure)?|traceback|crash|broken|blocked|refused|denied|timeout|missing|invalid|cannot|can't|unable|syntax|assert|bug|conflict|خطأ|فشل|مشكلة|معطل|تعذر)/i.test(
      s,
    );
  }

  function splitPathAndRest(chunk) {
    const s = String(chunk || "").trim();
    let bestIdx = -1;
    let bestLen = 0;

    for (let i = 2; i < s.length; i++) {
      if (s[i] === ":") {
        const next = s[i + 1] || "";
        if (next !== "\\" && next !== "/") {
          bestIdx = i;
          bestLen = 1;
          break;
        }
      }
    }

    const dashMatch = /\s+(?:—|–|-|\|)\s+/.exec(s);
    if (dashMatch && dashMatch.index > 1 && (bestIdx < 0 || dashMatch.index < bestIdx)) {
      bestIdx = dashMatch.index;
      bestLen = dashMatch[0].length;
    }

    const parenMatch = /\s+\(([^)]*)\)\s*$/.exec(s);
    if (parenMatch && parenMatch.index > 1 && (bestIdx < 0 || parenMatch.index < bestIdx)) {
      return {
        rawPath: s.slice(0, parenMatch.index).trim(),
        rest: parenMatch[1].trim(),
      };
    }

    if (bestIdx > 1) {
      return {
        rawPath: s.slice(0, bestIdx).trim(),
        rest: s.slice(bestIdx + bestLen).trim(),
      };
    }
    return { rawPath: s, rest: "" };
  }

  function isLikelyFilePath(cleanPath, rest) {
    if (!cleanPath || cleanPath.endsWith("/")) return false;
    if (/\s/.test(cleanPath) && !cleanPath.includes("/") && !/\.[a-z0-9]{1,8}$/i.test(cleanPath)) return false;
    if (HEADER_WORDS.test(cleanPath) && (String(rest || "").endsWith("/") || !cleanPath.includes("."))) return false;
    const base = cleanPath.split("/").pop() || "";
    if (!base || /^\d+(?:\.\d+)+$/.test(base)) return false;
    return base.includes(".") || KNOWN_EXTENSIONLESS.test(base);
  }

  function looksLikePlanItemStart(segment, workspace) {
    const stripped = String(segment || "")
      .trim()
      .replace(/^[│├└─┬┼┌┐┘┴\s]+/, "")
      .replace(/^[-*•+]+\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/^\[[^\]]*\]\s*/, "")
      .trim();
    if (!stripped || /^[-*•.,:;_\s]+$/.test(stripped)) return false;
    const { rawPath, rest } = splitPathAndRest(stripped);
    const clean = stripWorkspacePrefix(rawPath, workspace);
    return isLikelyFilePath(clean, rest);
  }

  function expandCommaEntries(chunk, workspace) {
    if (!chunk.includes(",")) return [chunk];
    const rawParts = chunk.split(",").map((p) => p.trim()).filter(Boolean);
    if (rawParts.length <= 1 || !looksLikePlanItemStart(rawParts[0], workspace)) return [chunk];
    const merged = [rawParts[0]];
    let splitCount = 0;
    for (let i = 1; i < rawParts.length; i++) {
      if (looksLikePlanItemStart(rawParts[i], workspace)) {
        merged.push(rawParts[i]);
        splitCount++;
      } else {
        merged[merged.length - 1] += ", " + rawParts[i];
      }
    }
    return splitCount > 0 ? merged : [chunk];
  }

  function classifyStatus(rawStatus, checkboxDone) {
    const s = String(rawStatus || "").trim().toLowerCase();
    if (/(?:fail|red|error|broken|blocked)/i.test(s)) {
      return { state: "error", key: "error" };
    }
    if (checkboxDone || /^(?:verified|done|pass(?:ed)?|complete(?:d)?|finished)\b/i.test(s)) {
      return { state: "done", key: "verified" };
    }
    if (/^(?:in[_ -]?progress|working|editing|writing|running|active|fixing)\b/i.test(s)) {
      return { state: "active", key: "active" };
    }
    if (/^(?:created|edited|updated|modified|added|written)\b/i.test(s)) {
      return { state: "written", key: s.includes("creat") || s.includes("add") ? "created" : "edited" };
    }
    return { state: "pending", key: "pending" };
  }

  /** Parse the compact `plan.files` string (or array) into structured,
   *  deduplicated items for the Top-Right Task Plan UI. */
  function parseTaskPlan(state, workspace) {
    if (!state || typeof state !== "object") return null;
    const objective = String(state.objective || "").trim();
    const filesRaw = Array.isArray(state.files)
      ? state.files.map((x) => String(x || "").trim()).filter(Boolean).join("\n")
      : String(state.files || "").trim();
    const nextStep = String(state.nextStep || state.next_step || "").trim();
    const openIssue = normalizeOpenIssue(state.openIssue || state.open_issue || "");
    if (!objective && !filesRaw && !nextStep) return null;

    const items = [];
    const byFile = new Map();
    if (filesRaw) {
      const rawChunks = filesRaw.split(/[;\n]+/).map((c) => c.trim()).filter(Boolean);
      const chunks = [];
      for (const ch of rawChunks) {
        chunks.push(...expandCommaEntries(ch, workspace));
      }

      for (const chunk of chunks) {
        const strippedLead = chunk
          .replace(/^[│├└─┬┼┌┐┘┴\s]+/, "")
          .replace(/^[-*•+]+\s+/, "")
          .replace(/^\d+[.)]\s+/, "");
        const checkboxDone = /^\[([xX✓✔])\]\s*/.test(strippedLead);
        const withoutCb = strippedLead.replace(/^\[[^\]]*\]\s*/, "").trim();
        if (!withoutCb || /^[-*•.,:;_\s]+$/.test(withoutCb)) continue;

        const { rawPath, rest } = splitPathAndRest(withoutCb);
        const file = stripWorkspacePrefix(rawPath, workspace);
        if (!isLikelyFilePath(file, rest)) continue;

        const cls = classifyStatus(rest, checkboxDone);
        const item = {
          file,
          rawStatus: rest.trim() || (checkboxDone ? "done" : "pending"),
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
    // Honest progress (P1, RCA 2026-11-30 + Package 22-C): `done` counts ONLY
    // genuinely verified items (`state === "done"`). `written` counts ALL files
    // written on disk — including `error` (`test-RED`) files — while `red` tracks
    // failing files separately so red tests never falsely reduce `written`.
    const done = items.filter((it) => it.state === "done").length;
    const red = items.filter((it) => it.state === "error").length;
    const written = items.filter(
      (it) => it.state === "done" || it.state === "written" || it.state === "error",
    ).length;
    const openIssueIsError = Boolean(openIssue) && isRealIssueText(openIssue);
    const hasError = red > 0 || openIssueIsError;
    const isDone = total > 0 && done === total && !hasError;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    return {
      objective,
      nextStep,
      openIssue,
      openIssueIsError,
      items,
      total,
      done,
      written,
      red,
      pct,
      hasError,
      isDone,
    };
  }

  /** Format the Task Plan popover counter (e.g. `0 / 30 · 30 written · 2 red`). */
  function formatTaskPlanCount(vm, lang) {
    const isAr = String(lang || "").toLowerCase().startsWith("ar");
    if (!vm || !vm.total) return vm && vm.isDone ? "✓" : "…";
    const parts = [`${vm.done} / ${vm.total}`];
    if (vm.done === 0 && vm.written > 0) {
      parts.push(isAr ? `${vm.written} مكتوب` : `${vm.written} written`);
    }
    if (vm.red > 0) {
      parts.push(isAr ? `${vm.red} أحمر` : `${vm.red} red`);
    }
    return parts.join(" · ");
  }

  return { parseTaskPlan, classifyStatus, stripWorkspacePrefix, formatTaskPlanCount };
});
