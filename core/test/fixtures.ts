import * as path from "node:path";

/** Repo-level fixtures, one folder per Libero version (plan: test/fixtures/<libero-version>/). */
export const FIXTURES = path.resolve(__dirname, "..", "..", "test", "fixtures");
export const fixture = (...parts: string[]) => path.join(FIXTURES, ...parts);
