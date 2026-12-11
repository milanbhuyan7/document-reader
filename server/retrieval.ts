import type { DraftAnswer } from "./ai";
import type { SearchPassage } from "./store";

const stop = new Set("a an the what when where why which how if all about from with was were this that these those and are for can could should his her their your you our does did has have had into".split(" "));

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter(word => !stop.has(word)));
}

export function isOverview(question: string) {
  return /\b(summari[sz]e|summary|overview|main points|key points)\b/i.test(question);
}

export function retrieve(passages: SearchPassage[], query: string, question = query) {
  const queryTerms = [...terms(query)];
  const vocabulary = passages.map(passage => terms(passage.text));
  const weights = queryTerms.map(term => Math.log(1 + passages.length /
    (1 + vocabulary.filter(words => words.has(term)).length)));
  const scored = passages.map((passage, index) => ({
    passage,
    semantic: passage.similarity,
    keywords: queryTerms.filter(term => vocabulary[index].has(term)),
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
  const overview = isOverview(question);
  const ranked = [...scores].sort((a, b) => b[1] - a[1]).slice(0, overview ? 4 : 8).map(([passage]) => passage);
  const selected = new Map(ranked.map(passage => [passage, "ranked" as "ranked" | "nearby" | "overview"]));
  if (!overview && ranked.length && ranked.length < 4) {
    const nearby = scored.filter(({ passage }) => !selected.has(passage) && ranked.some(anchor =>
      anchor.documentId === passage.documentId && Math.abs(anchor.page - passage.page) <= 1))
      .sort((a, b) => b.semantic - a.semantic);
    for (const { passage } of nearby.slice(0, 4 - ranked.length)) selected.set(passage, "nearby");
  }
  if (overview) {
    const seen = new Set([...selected.keys()].map(item => item.documentId + ":" + item.page));
    const distinctPages = passages.filter(item => {
      const key = item.documentId + ":" + item.page;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const slots = Math.min(8 - selected.size, distinctPages.length);
    for (let i = 0; i < slots; i++) {
      selected.set(distinctPages[slots === 1 ? 0 : Math.round(i * (distinctPages.length - 1) / (slots - 1))], "overview");
    }
  }
  const byId = new Map(scored.map(item => [item.passage.id, item]));
  return [...selected].map(([passage, selection]) => ({ ...byId.get(passage.id)!, selection }));
}

function sourceQuote(text: string, quote: string) {
  const needle = quote.trim();
  if (needle.length < 4 || needle.length > text.length) return undefined;
  if (text.includes(needle)) return needle;

  // Match copied text across PDF line breaks while returning the original characters.
  const normalized = needle.replace(/\s+/g, " ");
  const offsets: number[] = [];
  let collapsed = "";
  for (const item of text.matchAll(/\s+|[^\s]/g)) {
    offsets.push(item.index);
    collapsed += item[0].trim() ? item[0] : " ";
  }
  const start = collapsed.indexOf(normalized);
  if (start < 0) return undefined;
  return text.slice(offsets[start], offsets[start + normalized.length] ?? text.length).trimEnd();
}

export function verify(draft: DraftAnswer | null, matches: SearchPassage[], allowPartial = false) {
  const failed = (reason: string) => ({ claims: [], reason, omitted: 0 });
  if (!draft) return failed("The model returned no usable structured response.");
  if (draft.status === "insufficient") {
    return failed("The model reported that the supplied passages did not support an answer.");
  }
  if (!draft.claims.length) {
    return failed("The model returned an invalid number of claims.");
  }
  draft = { ...draft, claims: draft.claims.slice(0, 8) };
  const indexed = new Map(matches.map((passage, i) => [`S${i + 1}`, passage]));
  const claims = [];
  let omitted = 0;
  const mismatch = "A citation pointed to an unknown source or its quote did not match that passage.";
  for (const claim of draft.claims) {
    if (!claim.text.trim() || claim.text.length > 1400 || !claim.evidence.length || claim.evidence.length > 4) {
      if (!allowPartial) return failed("A claim did not have a valid set of citations.");
      omitted++;
      continue;
    }
    const citations = claim.evidence.flatMap(({ source, quote }) => {
      const passage = indexed.get(source);
      if (!passage) return [];
      const excerpt = sourceQuote(passage.text, quote);
      if (!excerpt) return [];
      return [{
        source, quote: excerpt, documentId: passage.documentId, name: passage.name,
        page: passage.page, kind: passage.kind, version: passage.version,
      }];
    });
    if (citations.length !== claim.evidence.length) {
      if (!allowPartial) return failed(mismatch);
      omitted++;
      continue;
    }
    claims.push({ text: claim.text, citations });
  }
  return claims.length ? { claims, reason: undefined, omitted } : failed(mismatch);
}
