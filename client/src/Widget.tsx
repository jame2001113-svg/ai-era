import { useQuery } from "@tanstack/react-query";
import { widgetId } from "./spaceTarget";
import { Glance, List, WidgetFrame, useWidgetSize } from "./widget-kit";
import { api } from "./api";

function fmt(v: number | null): string {
  if (v === null) return "—";
  return v.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function pct(v: number | null): string {
  if (v === null) return "";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function WidgetBody() {
  const size = useWidgetSize();
  const market = useQuery({
    queryKey: ["market"],
    queryFn: () => api.getMarket({}),
  });
  const quotes = market.data?.data?.quotes ?? [];
  const pick = (code: string) => quotes.find((q) => q.code === code);
  const sh = pick("s_sh000001");
  const gold = pick("hf_GC");

  if (!sh) {
    return (
      <Glance label="行情" value="—" caption={market.isPending ? "抓取中…" : "暂无数据"} />
    );
  }
  if (size === "small" || size === "watch" || size === "watch_round") {
    return (
      <Glance
        label="上证指数"
        value={fmt(sh.price)}
        caption={`${pct(sh.changePct)} · 金 ${gold ? pct(gold.changePct) : "—"}`}
      />
    );
  }
  const rows = [
    { code: "s_sh000001", label: "上证指数" },
    { code: "int_nasdaq", label: "纳斯达克" },
    { code: "hf_GC", label: "纽约黄金" },
    { code: "s_sz399006", label: "创业板指" },
    { code: "gb_qqq", label: "纳指100 QQQ" },
  ]
    .map(({ code, label }) => {
      const q = pick(code);
      if (!q) return null;
      return { id: code, title: label, detail: `${fmt(q.price)} ${pct(q.changePct)}` };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  const y10 = market.data?.data?.treasury?.points.find((x) => x.label === "10年");
  if (y10 && size === "large") {
    rows.push({ id: "us10y", title: "美债10年期", detail: `${y10.yieldPct.toFixed(2)}%` });
  }
  return <List title="A股 · 纳指 · 黄金" items={rows} empty="暂无数据" />;
}

export function Widget() {
  return (
    <WidgetFrame>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        <WidgetBody />
      </div>
    </WidgetFrame>
  );
}
