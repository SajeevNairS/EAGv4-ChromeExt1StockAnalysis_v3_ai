// src/agent/trace.js — records every step of an agent run as Markdown, so a
// completed run can be downloaded and inspected exactly as the model saw it.
// Pure and synchronous: no I/O, no chrome, no fetch.

function jsonBlock(value) {
  return "```json\n" + JSON.stringify(value ?? null, null, 2) + "\n```";
}

export function createTrace(question) {
  const steps = [];
  let finalText = null;
  return {
    add(step) {
      steps.push({
        index: step?.index ?? steps.length + 1,
        thought: typeof step?.thought === "string" ? step.thought : "",
        tool: typeof step?.tool === "string" ? step.tool : null,
        args: step?.args ?? null,
        result: step?.result ?? null,
        error: typeof step?.error === "string" ? step.error : null,
        cached: Boolean(step?.cached),
        at: new Date().toISOString(),
      });
    },
    finalize(text) {
      finalText = typeof text === "string" && text !== "" ? text : null;
    },
    toMarkdown() {
      const lines = ["# Agent trace", "", `Question: ${question ?? ""}`, ""];
      if (steps.length === 0) {
        lines.push("(No steps yet.)", "");
      }
      for (const step of steps) {
        lines.push(`## Step ${step.index} — ${step.tool ?? "unknown tool"}${step.cached ? " (cached)" : ""}`, "");
        if (step.thought) lines.push(`*${step.thought}*`, "");
        lines.push("Args:", "", jsonBlock(step.args), "");
        if (step.error) {
          lines.push("Error:", "", "```text", step.error, "```", "");
        } else {
          lines.push("Result:", "", jsonBlock(step.result), "");
        }
      }
      if (finalText !== null) {
        lines.push("## Final answer", "", finalText, "");
      }
      return lines.join("\n");
    },
  };
}
