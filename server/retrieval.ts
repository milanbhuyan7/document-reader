import type { DraftAnswer } from "./ai";
import type { SearchPassage } from "./store";

const stop = new Set("a an the what when where why which how if all about from with was were this that these those and are for can could should his her their your you our does did has have had into".split(" "));

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter(word => !stop.has(word)));
}

function cosine(a: number[], b: number[]) {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let lengthA = 0;
  let lengthB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    lengthA += a[i] ** 2;
    lengthB += b[i] ** 2;
  }
  return dot / (Math.sqrt(lengthA * lengthB) || 1);
}

export function retrieve(passages: SearchPassage[], vector: number[], query: string) {
  const queryTerms = [...terms(query)];
  const vocabulary = passages.map(passage => terms(passage.name + " " + passage.text));
  const weights = queryTerms.map(term => Math.log(1 + passages.length /
    (1 + vocabulary.filter(words => words.has(term)).length)));
  const scored = passages.map((passage, index) => ({
    passage,
    semantic: cosine(vector, passage.vector),
    lexical: queryTerms.reduce((score, term, i) => score + (vocabulary[index].has(term) ? weights[i] : 0), 0),
  }));
  const semantic = scored.filter(item => item.semantic > 0.18).sort((a, b) => b.semantic - a.semantic);
  const lexical = scored.filter(item => item.lexical > 0).sort((a, b) => b.lexical - a.lexical);
  const scores = new Map<SearchPassage, number>();
  for (const ranking of [semantic, lexical]) {
    ranking.slice(0, 25).forEach(({ passage }, rank) => {
      scores.set(passage, (scores.get(passage) ?? 0) + 1 / (15 + rank));
    });
  }
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([passage]) => passage);
}

export function verify(draft: DraftAnswer | null, matches: SearchPassage[]) {
  if (draft?.status !== "answered" || !draft.claims.length || draft.claims.length > 8) return [];
  const indexed = new Map(matches.map((passage, i) => [`S${i + 1}`, passage]));
  const claims = [];
  for (const claim of draft.claims) {
    if (!claim.text.trim() || claim.text.length > 1400 || !claim.evidence.length || claim.evidence.length > 4) return [];
    const citations = [];
    for (const { source, quote } of claim.evidence) {
      const passage = indexed.get(source);
      const excerpt = quote.trim();
      if (!passage || excerpt.length < 4 || !passage.text.includes(excerpt)) return [];
      citations.push({
        source, quote: excerpt, documentId: passage.documentId, name: passage.name,
        page: passage.page, kind: passage.kind, version: passage.version,
      });
    }
    claims.push({ text: claim.text, citations });
  }
  return claims;
}
