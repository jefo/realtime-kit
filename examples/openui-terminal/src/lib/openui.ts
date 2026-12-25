import { createLibrary, defineComponent } from "@openuidev/svelte-lang";
import {
  componentContracts,
  DashboardSchema,
  FundingMatrixTableSchema,
  FundingTableSchema,
  LiquidationChartSchema,
  LiquidationSymbolsSchema,
  LiquidationTableSchema,
  MetricSchema,
  NoteSchema,
  RegimeScatterSchema,
  RegimeTableSchema,
  RowSchema,
} from "./contracts";
import Dashboard from "./components/Dashboard.svelte";
import FundingMatrixTable from "./components/FundingMatrixTable.svelte";
import FundingTable from "./components/FundingTable.svelte";
import LiquidationChart from "./components/LiquidationChart.svelte";
import LiquidationSymbols from "./components/LiquidationSymbols.svelte";
import LiquidationTable from "./components/LiquidationTable.svelte";
import Metric from "./components/Metric.svelte";
import Note from "./components/Note.svelte";
import RegimeScatter from "./components/RegimeScatter.svelte";
import RegimeTable from "./components/RegimeTable.svelte";
import Row from "./components/Row.svelte";

/**
 * Browser-side library. The component names, prop order, Zod schemas and
 * descriptions are the same contracts the server prompt is generated from
 * (`prompt.ts`), so the model is taught exactly what the renderer can draw.
 * Built once at module scope: every message shares the schema cache.
 */
export const library = createLibrary({
  id: "rtk-terminal",
  root: "Dashboard",
  components: [
    defineComponent({
      name: "Note",
      description: componentContracts.Note.description,
      props: NoteSchema,
      component: Note,
    }),
    defineComponent({
      name: "Metric",
      description: componentContracts.Metric.description,
      props: MetricSchema,
      component: Metric,
    }),
    defineComponent({
      name: "FundingTable",
      description: componentContracts.FundingTable.description,
      props: FundingTableSchema,
      component: FundingTable,
    }),
    defineComponent({
      name: "FundingMatrixTable",
      description: componentContracts.FundingMatrixTable.description,
      props: FundingMatrixTableSchema,
      component: FundingMatrixTable,
    }),
    defineComponent({
      name: "LiquidationChart",
      description: componentContracts.LiquidationChart.description,
      props: LiquidationChartSchema,
      component: LiquidationChart,
    }),
    defineComponent({
      name: "LiquidationTable",
      description: componentContracts.LiquidationTable.description,
      props: LiquidationTableSchema,
      component: LiquidationTable,
    }),
    defineComponent({
      name: "LiquidationSymbols",
      description: componentContracts.LiquidationSymbols.description,
      props: LiquidationSymbolsSchema,
      component: LiquidationSymbols,
    }),
    defineComponent({
      name: "RegimeScatter",
      description: componentContracts.RegimeScatter.description,
      props: RegimeScatterSchema,
      component: RegimeScatter,
    }),
    defineComponent({
      name: "RegimeTable",
      description: componentContracts.RegimeTable.description,
      props: RegimeTableSchema,
      component: RegimeTable,
    }),
    defineComponent({
      name: "Row",
      description: componentContracts.Row.description,
      props: RowSchema,
      component: Row,
    }),
    defineComponent({
      name: "Dashboard",
      description: componentContracts.Dashboard.description,
      props: DashboardSchema,
      component: Dashboard,
    }),
  ],
});
