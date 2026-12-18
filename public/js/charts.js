import { weightToDisplay, weightUnit } from "./units.js";

const chartInstances = new Map();
let resizeObserver = null;

function ensureObserver() {
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const inst = chartInstances.get(entry.target.id);
        if (inst) {
          requestAnimationFrame(() => inst.resize());
        }
      }
    });
  }
  return resizeObserver;
}

function getThemeColors() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  return {
    text: isLight ? "#0f172a" : "#e2e8f0",
    muted: isLight ? "#64748b" : "#94a3b8",
    grid: isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(148, 163, 184, 0.12)",
    tooltipBg: isLight ? "#ffffff" : "#0f172a",
    tooltipBorder: isLight ? "rgba(15,23,42,0.12)" : "rgba(148,163,184,0.25)",
    accent: isLight ? "#0d9488" : "#14b8a6",
    blue: isLight ? "#0284c7" : "#38bdf8",
    amber: isLight ? "#d97706" : "#fbbf24",
    coral: isLight ? "#e11d48" : "#fb7185",
    green: isLight ? "#16a34a" : "#4ade80",
  };
}

function getChart(elId) {
  const el = document.getElementById(elId);
  if (!el) return null;
  if (!window.echarts) {
    el.innerHTML = `<div class="muted small" style="display:grid;place-items:center;height:100%">Charts library unavailable offline.</div>`;
    return null;
  }
  let inst = chartInstances.get(elId);
  if (!inst) {
    inst = window.echarts.init(el);
    chartInstances.set(elId, inst);
    ensureObserver().observe(el);
  }
  return inst;
}

export function renderWeightChart(dashboard, unitSystem, rangeMode = "full") {
  const chart = getChart("chart-weight");
  if (!chart || !dashboard) return;
  const c = getThemeColors();
  const unit = weightUnit(unitSystem);

  let pts = dashboard.weight_series || [];
  if (rangeMode !== "full") {
    const days = Number(rangeMode);
    const todayIdx = pts.findIndex((p) => p.date >= dashboard.today);
    const endIdx = todayIdx === -1 ? pts.length : Math.min(pts.length, todayIdx + 14);
    const startIdx = Math.max(0, (todayIdx === -1 ? pts.length : todayIdx) - days);
    pts = pts.slice(startIdx, endIdx);
  }

  const dates = pts.map((p) => p.date);
  const actual = pts.map((p) => weightToDisplay(p.actual_kg, unitSystem));
  const avg7 = pts.map((p) => weightToDisplay(p.moving_avg_7d, unitSystem));
  const ideal = pts.map((p) => weightToDisplay(p.ideal_kg, unitSystem));
  const projected = pts.map((p) => weightToDisplay(p.projected_kg, unitSystem));
  const goalDisp = weightToDisplay(dashboard.goal_weight_kg, unitSystem);

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.text },
      },
      legend: {
        top: 0,
        type: "scroll",
        textStyle: { color: c.muted, fontSize: 12 },
      },
      grid: { left: 48, right: 28, top: 66, bottom: 30 },
      xAxis: {
        type: "category",
        data: dates,
        axisLabel: { color: c.muted, fontSize: 11 },
        axisLine: { lineStyle: { color: c.grid } },
      },
      yAxis: {
        type: "value",
        scale: true,
        name: unit,
        nameGap: 10,
        nameTextStyle: { color: c.muted },
        axisLabel: { color: c.muted, fontSize: 11 },
        splitLine: { lineStyle: { color: c.grid } },
      },
      series: [
        {
          name: "Actual Weigh-in",
          type: "scatter",
          symbolSize: 7,
          itemStyle: { color: c.blue },
          data: actual,
        },
        {
          name: "7-Day Trend",
          type: "line",
          smooth: true,
          connectNulls: true,
          showSymbol: false,
          lineStyle: { width: 3, color: c.accent },
          areaStyle: {
            color: {
              type: "linear",
              x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: "rgba(20, 184, 166, 0.28)" },
                { offset: 1, color: "rgba(20, 184, 166, 0.0)" },
              ],
            },
          },
          data: avg7,
        },
        {
          name: "Ideal Pace",
          type: "line",
          showSymbol: false,
          connectNulls: true,
          lineStyle: { width: 2, type: "dashed", color: c.muted },
          data: ideal,
        },
        {
          name: "Projected Path",
          type: "line",
          showSymbol: false,
          connectNulls: true,
          lineStyle: { width: 2.5, type: "dotted", color: c.amber },
          data: projected,
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: c.green, type: "dashed" },
            label: {
              position: "insideEndTop",
              formatter: `Goal ${goalDisp} ${unit}`,
              color: c.green,
            },
            data: [{ yAxis: goalDisp }],
          },
        },
      ],
    },
    true
  );
}

export function renderProgressTimeChart(dashboard) {
  const chart = getChart("chart-progress-time");
  if (!chart || !dashboard) return;
  const c = getThemeColors();
  const pts = dashboard.progress_vs_time || [];

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.text },
        valueFormatter: (v) => `${v}%`,
      },
      legend: { top: 0, type: "scroll", textStyle: { color: c.muted, fontSize: 12 } },
      grid: { left: 46, right: 16, top: 48, bottom: 28 },
      xAxis: {
        type: "category",
        data: pts.map((p) => p.date),
        axisLabel: { color: c.muted, fontSize: 11 },
        axisLine: { lineStyle: { color: c.grid } },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 110,
        axisLabel: { color: c.muted, formatter: "{value}%" },
        splitLine: { lineStyle: { color: c.grid } },
      },
      series: [
        {
          name: "Goal Achieved %",
          type: "line",
          smooth: true,
          lineStyle: { width: 3, color: c.accent },
          itemStyle: { color: c.accent },
          data: pts.map((p) => p.progress_pct),
        },
        {
          name: "Time Elapsed %",
          type: "line",
          lineStyle: { width: 2, type: "dashed", color: c.muted },
          itemStyle: { color: c.muted },
          data: pts.map((p) => p.time_elapsed_pct),
        },
      ],
    },
    true
  );
}

export function renderCalorieChart(dashboard) {
  const chart = getChart("chart-calories");
  if (!chart || !dashboard) return;
  const c = getThemeColors();
  const pts = dashboard.calorie_series || [];

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.text },
      },
      legend: { top: 0, type: "scroll", textStyle: { color: c.muted, fontSize: 12 } },
      grid: { left: 50, right: 16, top: 48, bottom: 28 },
      xAxis: {
        type: "category",
        data: pts.map((p) => p.date.slice(5)),
        axisLabel: { color: c.muted, fontSize: 11 },
        axisLine: { lineStyle: { color: c.grid } },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: c.muted, fontSize: 11 },
        splitLine: { lineStyle: { color: c.grid } },
      },
      series: [
        {
          name: "Net Intake",
          type: "bar",
          barMaxWidth: 16,
          data: pts.map((p) => ({
            value: p.net,
            itemStyle: {
              color: p.net === 0 ? "rgba(148,163,184,0.2)" : p.net <= p.target ? c.accent : c.coral,
              borderRadius: [4, 4, 0, 0],
            },
          })),
        },
        {
          name: "Target Budget",
          type: "line",
          showSymbol: false,
          lineStyle: { width: 2, type: "dashed", color: c.green },
          data: pts.map((p) => p.target),
        },
        {
          name: "TDEE",
          type: "line",
          showSymbol: false,
          lineStyle: { width: 1.5, type: "dotted", color: c.amber },
          data: pts.map((p) => p.tdee),
        },
      ],
    },
    true
  );
}

export function renderLifestyleChart(dashboard, metric = "water") {
  const chart = getChart("chart-lifestyle");
  if (!chart || !dashboard) return;
  const c = getThemeColors();
  const pts = dashboard.lifestyle_series || [];
  const dates = pts.map((p) => p.date.slice(5));

  let series = [];
  let yName = "";
  if (metric === "water") {
    yName = "L";
    series = [{ name: "Water (L)", type: "bar", itemStyle: { color: c.blue, borderRadius: [4, 4, 0, 0] }, data: pts.map((p) => p.water_l) }];
  } else if (metric === "sleep") {
    yName = "hrs";
    series = [{ name: "Sleep (hrs)", type: "line", smooth: true, connectNulls: true, itemStyle: { color: c.accent }, data: pts.map((p) => p.sleep_hours) }];
  } else if (metric === "steps") {
    yName = "steps";
    series = [{ name: "Steps", type: "bar", itemStyle: { color: c.green, borderRadius: [4, 4, 0, 0] }, data: pts.map((p) => p.steps) }];
  } else if (metric === "waist") {
    yName = "cm";
    series = [{ name: "Waist (cm)", type: "line", smooth: true, connectNulls: true, itemStyle: { color: c.amber }, data: pts.map((p) => p.waist_cm) }];
  } else {
    yName = "1-5";
    series = [
      { name: "Mood", type: "line", connectNulls: true, itemStyle: { color: c.accent }, data: pts.map((p) => p.mood_score) },
      { name: "Energy", type: "line", connectNulls: true, itemStyle: { color: c.blue }, data: pts.map((p) => p.energy_score) },
    ];
  }

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, textStyle: { color: c.text } },
      legend: { top: 0, type: "scroll", textStyle: { color: c.muted, fontSize: 12 } },
      grid: { left: 48, right: 16, top: 52, bottom: 28 },
      xAxis: { type: "category", data: dates, axisLabel: { color: c.muted, fontSize: 11 } },
      yAxis: { type: "value", name: yName, nameTextStyle: { color: c.muted }, axisLabel: { color: c.muted }, splitLine: { lineStyle: { color: c.grid } } },
      series,
    },
    true
  );
}

export function renderHeatmapChart(dashboard) {
  const chart = getChart("chart-heatmap");
  if (!chart || !dashboard) return;
  const c = getThemeColors();
  const data = dashboard.activity_heatmap || [];
  if (data.length === 0) return;

  const startDate = data[0][0];
  const endDate = data[data.length - 1][0];

  chart.setOption(
    {
      backgroundColor: "transparent",
      tooltip: {
        position: "top",
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.text },
        formatter: (p) => `${p.value[0]}: ${p.value[1]} log(s)`,
      },
      visualMap: {
        min: 0,
        max: 6,
        show: false,
        inRange: {
          color: [c.grid, "#0f766e", "#14b8a6", "#2dd4bf"],
        },
      },
      calendar: {
        top: 26,
        left: 28,
        right: 12,
        bottom: 12,
        range: [startDate, endDate],
        cellSize: ["auto", 15],
        splitLine: { show: false },
        itemStyle: { borderWidth: 2, borderColor: "transparent", color: c.grid },
        yearLabel: { show: false },
        dayLabel: { color: c.muted, fontSize: 10 },
        monthLabel: { color: c.muted, fontSize: 11 },
      },
      series: [{ type: "heatmap", coordinateSystem: "calendar", data }],
    },
    true
  );
}
