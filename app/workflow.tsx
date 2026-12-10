"use client";

import { ArrowRight, Braces, Check, Database, FileText, LoaderCircle, Search, ShieldCheck, Sparkles, UploadCloud } from "lucide-react";
import { useState } from "react";
import type { Stage } from "../shared/progress";

const icons = {
  input: UploadCloud, extract: FileText, index: Database, search: Search,
  model: Sparkles, verify: ShieldCheck, stop: Braces,
};

export function Workflow({ stages, running = false }: { stages: Stage[]; running?: boolean }) {
  const [selection, setSelection] = useState<string>();
  const current = stages.find(stage => stage.label === selection) ?? stages.at(-1);
  if (!current) return null;
  return <div className="workflow">
    <ol className="workflow-canvas" aria-label="Workflow stages">
      {stages.map((stage, i) => {
        const Icon = icons[stage.kind ?? "input"];
        const working = running && i === stages.length - 1;
        return <li key={stage.label}>
          {i > 0 && <span className="workflow-edge" aria-hidden="true"><ArrowRight size={13} /></span>}
          <button type="button" className="workflow-node" data-kind={stage.kind} aria-pressed={current === stage}
            aria-current={working ? "step" : undefined} onClick={() => setSelection(stage.label)}>
            <span className="workflow-icon"><Icon size={20} />{working
              ? <LoaderCircle className="spin workflow-status" size={13} />
              : stage.kind !== "stop" && <Check className="workflow-status" size={13} />}</span>
            <span>{stage.label}</span>
          </button>
        </li>;
      })}
    </ol>
    <section className="workflow-inspector" aria-live="polite" aria-label="Selected stage">
      <strong>{current.label}</strong>
      <p>{current.detail}</p>
      {current.facts?.length ? <dl className="workflow-facts">
        {current.facts.map(fact => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
      </dl> : null}
      {current.passages?.map(item => <details className="workflow-passage" key={item.source}>
        <summary>{item.source} · {item.name} · Page {item.page}</summary>
        <dl className="workflow-facts">
          <div><dt>Cosine similarity</dt><dd>{item.similarity.toFixed(3)}</dd></div>
          <div><dt>Matched keywords</dt><dd>{item.keywords.join(", ") || "None"}</dd></div>
          <div><dt>Selection</dt><dd>{{ ranked: "Ranked match", nearby: "Nearby context", overview: "Overview sample" }[item.selection]}</dd></div>
        </dl>
        <pre>{item.excerpt}</pre>
      </details>)}
    </section>
  </div>;
}
