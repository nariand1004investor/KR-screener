"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  formatAxisKrw,
  formatExactKrw,
  formatKrwAmount,
} from "@/lib/format";
import type { MetricPoint } from "@/types/screener";

interface MetricHistoryChartProps {
  history: MetricPoint[];
  color: string;
  negativeColor?: string;
}

interface ChartDatum extends MetricPoint {
  prevValue: number | null;
}

interface TooltipPayloadItem {
  payload?: ChartDatum;
  value?: number;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  color: string;
  negativeColor?: string;
}

function getYoYDisplay(
  current: number,
  prev: number | null
): { text: string; className: string } | null {
  if (prev === null) return null;
  if (prev <= 0 && current > 0) {
    return { text: "흑자전환", className: "font-medium text-emerald-600" };
  }
  if (prev > 0 && current < 0) {
    return { text: "적자전환", className: "font-medium text-red-600" };
  }
  if (prev <= 0 && current <= 0) {
    return { text: "적자지속", className: "font-medium text-red-600" };
  }
  const pct = ((current - prev) / prev) * 100;
  return {
    text: `전년 대비 ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`,
    className:
      pct >= 0
        ? "font-medium text-emerald-600"
        : "font-medium text-rose-600",
  };
}

function CustomBarTooltip({
  active,
  payload,
  color,
  negativeColor,
}: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  if (!item) return null;

  const yoy = getYoYDisplay(item.value, item.prevValue);
  const valueColor =
    item.value < 0 && negativeColor ? negativeColor : color;

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
      <div className="flex items-center justify-between gap-4">
        <span className="font-semibold text-slate-800">{item.year}년</span>
        {yoy && <span className={yoy.className}>{yoy.text}</span>}
      </div>
      <div
        className="mt-1 font-bold tabular-nums"
        style={{ color: valueColor }}
      >
        {formatKrwAmount(item.value)}
      </div>
      <div className="text-[11px] text-slate-500 tabular-nums">
        {formatExactKrw(item.value)}
      </div>
    </div>
  );
}

interface ReferenceLabelProps {
  viewBox?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  };
  badgeText: string;
  fillColor: string;
}

function estimateBadgeWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[^\u0000-\u007f]/.test(ch) ? 11.2 : 6.6;
  }
  return Math.max(58, Math.min(82, Math.ceil(width + 12)));
}

function LatestValueBadge({
  viewBox,
  badgeText,
  fillColor,
}: ReferenceLabelProps) {
  if (!viewBox) return null;
  const x = viewBox.x ?? 0;
  const y = viewBox.y ?? 0;
  const width = viewBox.width ?? 0;

  const badgeWidth = estimateBadgeWidth(badgeText);
  const badgeHeight = 20;
  const badgeX = x + width + 4;
  const clampedCenterY = Math.max(badgeHeight / 2 + 2, Math.min(172, y));
  const badgeY = clampedCenterY - badgeHeight / 2;

  return (
    <g>
      <rect
        x={badgeX}
        y={badgeY}
        width={badgeWidth}
        height={badgeHeight}
        rx={4}
        fill={fillColor}
      />
      <text
        x={badgeX + badgeWidth / 2}
        y={clampedCenterY + 3.5}
        textAnchor="middle"
        fill="#ffffff"
        fontSize={11}
        fontWeight={700}
      >
        {badgeText}
      </text>
    </g>
  );
}

export default function MetricHistoryChart({
  history,
  color,
  negativeColor,
}: MetricHistoryChartProps) {
  const chartData: ChartDatum[] = history.map((point, index) => ({
    ...point,
    prevValue: index > 0 ? history[index - 1].value : null,
  }));

  const hasNegative = history.some((d) => d.value < 0);
  const minVal = Math.min(...history.map((d) => d.value), 0);
  const maxVal = Math.max(...history.map((d) => d.value), 0);
  const domainMin = minVal < 0 ? Math.floor(minVal * 1.15) : 0;
  const domainMax =
    maxVal > 0
      ? Math.ceil(maxVal * 1.15)
      : minVal < 0
      ? Math.ceil(Math.abs(minVal) * 0.1)
      : 1;

  const latestPoint = chartData[chartData.length - 1];
  const latestLabel = latestPoint ? formatKrwAmount(latestPoint.value) : "";
  const latestFillColor =
    latestPoint && latestPoint.value < 0 && negativeColor
      ? negativeColor
      : color;

  return (
    <div className="mt-2 select-none">
      <BarChart
        width={430}
        height={212}
        data={chartData}
        margin={{ top: 14, right: 6, left: 2, bottom: 2 }}
        barCategoryGap="22%"
      >
        <CartesianGrid vertical={false} stroke="#eef2f6" />
        <XAxis
          dataKey="year"
          tick={{ fill: "#64748b", fontSize: 11 }}
          tickLine={false}
          axisLine={{ stroke: "#e2e8f0" }}
          interval={history.length > 8 ? 1 : 0}
        />
        <YAxis
          orientation="right"
          width={84}
          axisLine={false}
          tickLine={false}
          tick={{ fill: "#64748b", fontSize: 11 }}
          tickFormatter={(val: number) => formatAxisKrw(val)}
          domain={[domainMin, domainMax]}
        />
        {hasNegative && (
          <ReferenceLine y={0} stroke="#94a3b8" strokeWidth={1.2} />
        )}
        <Tooltip
          cursor={{ fill: "rgba(15, 23, 42, 0.05)" }}
          content={
            <CustomBarTooltip color={color} negativeColor={negativeColor} />
          }
        />
        <Bar
          dataKey="value"
          radius={hasNegative ? 2 : [2, 2, 0, 0]}
          maxBarSize={28}
          isAnimationActive={false}
        >
          {chartData.map((entry) => (
            <Cell
              key={entry.year}
              fill={
                entry.value < 0 && negativeColor ? negativeColor : color
              }
            />
          ))}
        </Bar>
        {latestPoint && (
          <ReferenceLine
            y={latestPoint.value}
            stroke={latestFillColor}
            strokeDasharray="2 2"
            strokeOpacity={0.35}
            label={(props) => (
              <LatestValueBadge
                viewBox={props.viewBox}
                badgeText={latestLabel}
                fillColor={latestFillColor}
              />
            )}
          />
        )}
      </BarChart>
    </div>
  );
}
