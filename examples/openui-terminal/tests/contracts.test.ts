import { describe, expect, test } from "bun:test";
import { createParser } from "@openuidev/lang-core";
import {
  componentContracts,
  promptOptions,
  toolSchemas,
} from "../src/lib/contracts";
import { libraryJsonSchema, systemPrompt } from "../src/lib/prompt";
import { TOOL_NAMES } from "../src/lib/tools";

function toolNames(): string[] {
  return (promptOptions.tools ?? []).map((tool) =>
    typeof tool === "string" ? tool : tool.name,
  );
}

describe("OpenUI terminal contracts", () => {
  test("queried tools, prompt tools and the browser tool provider agree", () => {
    expect(Object.keys(toolSchemas).sort()).toEqual([...TOOL_NAMES].sort());
    expect(toolNames().sort()).toEqual([...TOOL_NAMES].sort());
  });

  test("the system prompt teaches every component and tool", () => {
    for (const name of Object.keys(componentContracts)) {
      expect(systemPrompt).toContain(`${name}(`);
    }
    for (const name of TOOL_NAMES) {
      expect(systemPrompt).toContain(name);
    }
    expect(systemPrompt).toContain("root");
  });

  test("every prompt example is a clean OpenUI Lang program", () => {
    const parser = createParser(libraryJsonSchema, "Dashboard");
    const examples = promptOptions.toolExamples ?? [];
    expect(examples.length).toBeGreaterThanOrEqual(3);

    for (const example of examples) {
      const result = parser.parse(example);
      expect(result.root).not.toBeNull();
      expect(result.meta.incomplete).toBe(false);
      expect(result.meta.errors).toEqual([]);
      expect(result.meta.unresolved).toEqual([]);
      expect(result.meta.orphaned).toEqual([]);
      // Every example should actually fetch live data and show a component.
      expect(example).toContain("Query(");
    }
  });

  test("an invented component is reported as unknown-component", () => {
    const parser = createParser(libraryJsonSchema, "Dashboard");
    const result = parser.parse(
      'root = Dashboard("Oops", null, [picker])\npicker = FormControl("Window", [])',
    );
    expect(result.meta.errors.map((error) => error.code)).toContain("unknown-component");
  });
});
