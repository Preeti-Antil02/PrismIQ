import * as echarts from "echarts/core";
import {
  EffectScatterChart,
  ScatterChart,
  HeatmapChart,
  ThemeRiverChart,
  RadarChart,
  BarChart,
  LineChart,
} from "echarts/charts";
import {
  TooltipComponent,
  GridComponent,
  LegendComponent,
  VisualMapComponent,
  SingleAxisComponent,
  ToolboxComponent,
  RadarComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkPointComponent,
} from "echarts/components";
import { UniversalTransition } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";

let registered = false;

export function ensureEChartsRegistered(): typeof echarts {
  if (!registered) {
    echarts.use([
      EffectScatterChart,
      ScatterChart,
      HeatmapChart,
      ThemeRiverChart,
      RadarChart,
      BarChart,
      LineChart,
      TooltipComponent,
      GridComponent,
      LegendComponent,
      VisualMapComponent,
      SingleAxisComponent,
      ToolboxComponent,
      RadarComponent,
      DataZoomComponent,
      MarkLineComponent,
      MarkPointComponent,
      UniversalTransition,
      CanvasRenderer,
    ]);
    registered = true;
  }
  return echarts;
}

export { echarts };
