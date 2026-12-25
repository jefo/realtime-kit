import { createParser } from "@openuidev/lang-core";
import { libraryJsonSchema } from "../src/lib/prompt";

const parser = createParser(libraryJsonSchema, "Dashboard");

/**
 * Stored and generated programs must parse cleanly against the same library the
 * browser renders: a Dashboard root, no parse errors, nothing unresolved or
 * dropped as an orphan.
 */
export function checkProgram(program: string): { ok: boolean; problems: string[] } {
  const result = parser.parse(program);
  const problems: string[] = [];
  if (result.root === null) problems.push("the program has no Dashboard root");
  if (result.meta.incomplete) problems.push("the program is incomplete");
  for (const error of result.meta.errors) problems.push(`${error.code}: ${error.message}`);
  for (const name of result.meta.unresolved) problems.push(`unresolved reference: ${name}`);
  for (const name of result.meta.orphaned) problems.push(`unused statement: ${name}`);
  return { ok: problems.length === 0, problems };
}

export function truncateText(value: string, max: number): string {
  const single = value.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, Math.max(1, max - 1))}…` : single;
}

/** First string argument of the root `Dashboard(...)` call, or a fallback. */
export function extractProgramTitle(program: string, fallback: string): string {
  const match = program.match(/\bDashboard\(\s*("(?:[^"\\]|\\.)*")/);
  if (match) {
    try {
      const title = JSON.parse(match[1]) as unknown;
      if (typeof title === "string" && title.trim()) return truncateText(title, 120);
    } catch {
      // fall through to the fallback
    }
  }
  return truncateText(fallback, 120);
}
