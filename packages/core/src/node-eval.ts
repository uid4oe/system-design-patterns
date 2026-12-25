import { readFileSync } from "node:fs";
import { parseDataset } from "./eval/datasets.js";
import type { DatasetParseOptions, EvalDataset } from "./eval/datasets.js";

export interface LoadDatasetOptions extends DatasetParseOptions {
  sourceLabel?: string;
}

/** Load and validate an eval dataset from a JSON file on disk (Node.js only). */
export function loadDataset(
  filePath: string,
  options?: LoadDatasetOptions,
): EvalDataset {
  const raw = readFileSync(filePath, "utf-8");
  const data: unknown = JSON.parse(raw);
  return parseDataset(data, options?.sourceLabel ?? filePath, options);
}
