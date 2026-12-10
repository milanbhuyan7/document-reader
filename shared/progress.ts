export type RankedPassage = {
  source: string;
  name: string;
  page: number;
  excerpt: string;
  similarity: number;
  keywords: string[];
  selection: "ranked" | "nearby" | "overview";
};

export type Stage = {
  label: string;
  detail: string;
  kind?: "input" | "extract" | "index" | "search" | "model" | "verify" | "stop";
  facts?: { label: string; value: string }[];
  passages?: RankedPassage[];
};
