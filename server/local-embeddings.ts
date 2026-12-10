import { join } from "node:path";
import type { FeatureExtractionPipeline } from "@huggingface/transformers";
import { HttpError } from "./errors";

export const localEmbeddingModel = "Xenova/all-MiniLM-L6-v2";
let loading: Promise<FeatureExtractionPipeline> | undefined;

function load() {
  return loading ??= import("@huggingface/transformers").then(({ env, pipeline }) => {
    env.cacheDir = join(process.env.DATA_DIR || "data", "models");
    env.allowLocalModels = false;
    return pipeline("feature-extraction", localEmbeddingModel, { device: "cpu", dtype: "q8" });
  }).catch(error => {
    loading = undefined;
    console.error("Local embedding model load failed", error.name);
    throw new HttpError(503, "The local embedding model could not load. Check access to Hugging Face and try again.");
  });
}

export async function localEmbeddings(input: string[]) {
  const embed = await load();
  const result: number[][] = [];
  for (let start = 0; start < input.length; start += 16) {
    const output = await embed(input.slice(start, start + 16), { pooling: "mean", normalize: true });
    result.push(...output.tolist() as number[][]);
  }
  if (result.length !== input.length || result.some(item => item.length !== 384 || !item.every(Number.isFinite))) {
    throw new Error("Invalid local embedding output");
  }
  return result;
}
