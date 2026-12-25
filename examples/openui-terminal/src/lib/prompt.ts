import {
  createLibrary,
  defineComponent,
  generateSystemPrompt,
} from "@openuidev/lang-core";
import { componentContracts, promptOptions } from "./contracts";

/**
 * Prompt-only library built from the shared contracts. The Svelte renderers
 * are irrelevant to the text prompt, so `component` stays null here and the
 * browser owns the real library (see `openui.ts`).
 */
const promptLibrary = createLibrary({
  id: "rtk-terminal",
  root: "Dashboard",
  components: [
    defineComponent({
      name: "Note",
      description: componentContracts.Note.description,
      props: componentContracts.Note.props,
      component: null,
    }),
    defineComponent({
      name: "Metric",
      description: componentContracts.Metric.description,
      props: componentContracts.Metric.props,
      component: null,
    }),
    defineComponent({
      name: "FundingTable",
      description: componentContracts.FundingTable.description,
      props: componentContracts.FundingTable.props,
      component: null,
    }),
    defineComponent({
      name: "FundingMatrixTable",
      description: componentContracts.FundingMatrixTable.description,
      props: componentContracts.FundingMatrixTable.props,
      component: null,
    }),
    defineComponent({
      name: "LiquidationChart",
      description: componentContracts.LiquidationChart.description,
      props: componentContracts.LiquidationChart.props,
      component: null,
    }),
    defineComponent({
      name: "LiquidationTable",
      description: componentContracts.LiquidationTable.description,
      props: componentContracts.LiquidationTable.props,
      component: null,
    }),
    defineComponent({
      name: "LiquidationSymbols",
      description: componentContracts.LiquidationSymbols.description,
      props: componentContracts.LiquidationSymbols.props,
      component: null,
    }),
    defineComponent({
      name: "RegimeScatter",
      description: componentContracts.RegimeScatter.description,
      props: componentContracts.RegimeScatter.props,
      component: null,
    }),
    defineComponent({
      name: "RegimeTable",
      description: componentContracts.RegimeTable.description,
      props: componentContracts.RegimeTable.props,
      component: null,
    }),
    defineComponent({
      name: "Row",
      description: componentContracts.Row.description,
      props: componentContracts.Row.props,
      component: null,
    }),
    defineComponent({
      name: "Dashboard",
      description: componentContracts.Dashboard.description,
      props: componentContracts.Dashboard.props,
      component: null,
    }),
  ],
});

export const systemPrompt: string = generateSystemPrompt({
  library: promptLibrary.toSpec(),
  promptOptions,
});

/** Raw JSON schema for diagnostics and the eval script. */
export const libraryJsonSchema = promptLibrary.toJSONSchema();
