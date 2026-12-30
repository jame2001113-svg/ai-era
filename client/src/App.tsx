import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Market = ApiResponse<typeof api, "getMarket">;
type Quote = NonNullable<Market["data"]>["quotes"][number];

function fmt(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtSigned(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${fmt(v, digits)}`;
}

function fmtPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

// 红涨绿跌（中国习惯）
function tone(v: number | null): string {
  if (v === null || v === 0) return "text-[var(--dim)]";
  return v > 0 ? "text-[var(--up)]" : "text-[var(--down)]";
}

function fmtMoney(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(v / 1e4).toFixed(0)}万`;
  return v.toFixed(0);
}

function fmtShares(v: number | null): string {
  if (v === null) return "—";
  const sign = v > 0 ? "+" : "";
  const abs = Math.abs(v);
  if (abs >= 1e8) return `${sign}${(v / 1e8).toFixed(2)}亿股`;
  if (abs >= 1e4) return `${sign}${(v / 1e4).toFixed(0)}万股`;
  return `${sign}${v.toFixed(0)}股`;
}

function fmtValue(v: number): string {
  if (Math.abs(v) >= 1e12) return `${(v / 1e12).toFixed(2)}万亿`;
  return `${(v / 1e8).toFixed(0)}亿`;
}

function fmtClock(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

// 按交易时段判断（不含节假日历，休市日显示最新收盘）
function marketStatus(): { cn: string; us: string } {
  const parts = (tz: string) => {
    const p = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
    return {
      weekday: get("weekday"),
      mins: Number(get("hour")) * 60 + Number(get("minute")),
    };
  };
  const cn = parts("Asia/Shanghai");
  const us = parts("America/New_York");
  const weekday = (d: string) => !["Sat", "Sun"].includes(d);
  const cnOpen =
    weekday(cn.weekday) &&
    ((cn.mins >= 570 && cn.mins < 690) || (cn.mins >= 780 && cn.mins < 900));
  const usOpen = weekday(us.weekday) && us.mins >= 570 && us.mins < 960;
  return {
    cn: cnOpen ? "A股交易中" : "A股休市 · 最新收盘",
    us: usOpen ? "美股交易中" : "美股休市 · 最新收盘",
  };
}

function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

function SectionTitle({ children, extra }: { children: string; extra?: string }) {
  return (
    <div className="mb-2 mt-7 flex items-baseline justify-between px-1">
      <h2 className="text-base font-bold text-[var(--text)]">{children}</h2>
      {extra ? <span className="text-xs text-[var(--dim)]">{extra}</span> : null}
    </div>
  );
}

function QuoteRow({ q }: { q: Quote }) {
  return (
    <div className="flex items-center gap-3 border-b border-[var(--border)] px-3 py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-[var(--text)]">{q.name}</div>
        <div className="text-xs text-[var(--dim)]">
          {q.high !== null && q.low !== null
            ? `高 ${fmt(q.high)} · 低 ${fmt(q.low)}`
            : q.unit || " "}
        </div>
      </div>
      <div className="text-right">
        <div className={`num text-base font-semibold ${tone(q.changePct)}`}>{fmt(q.price)}</div>
        <div className={`num text-xs ${tone(q.changePct)}`}>
          {fmtSigned(q.change)} · {fmtPct(q.changePct)}
        </div>
      </div>
    </div>
  );
}

const RANGES = [
  { label: "1月", days: 22 },
  { label: "3月", days: 66 },
  { label: "半年", days: 132 },
  { label: "1年", days: 250 },
] as const;

export function App() {
  const queryClient = useQueryClient();
  const market = useQuery({
    queryKey: ["market"],
    queryFn: () => api.getMarket({}),
    // 实时更新：每30秒轮询，服务端快照超过45秒重抓行情
    refetchInterval: 30_000,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["market"] });
  const refresh = useMutation({
    mutationFn: () => api.refreshMarket({}),
    onError: () => {},
    onSettled: invalidate,
  });

  // 快照过期时后台刷新（先看旧行情，不空白等待）；失败时最多每60秒重试一次
  const lastAutoRefresh = useRef(0);
  const isStale = market.data?.stale ?? false;
  const refreshPending = refresh.isPending;
  useEffect(() => {
    if (!isStale || refreshPending) return;
    if (Date.now() - lastAutoRefresh.current < 60_000) return;
    lastAutoRefresh.current = Date.now();
    refresh.mutate();
    // refresh 对象每次渲染都变，只跟随过期/进行中状态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStale, refreshPending, market.data?.fetchedAt]);

  const [chartCode, setChartCode] = useState("s_sh000001");
  const [rangeDays, setRangeDays] = useState<number>(66);
  const [watchInput, setWatchInput] = useState("");
  const [watchMsg, setWatchMsg] = useState("");
  const addWatch = useMutation({
    mutationFn: (input: string) => api.addWatch({ input }),
    onSuccess: (r) => {
      setWatchMsg(r.message);
      if (r.ok) setWatchInput("");
    },
    onError: () => setWatchMsg("添加失败，请稍后重试"),
    onSettled: invalidate,
  });
  const removeWatch = useMutation({
    mutationFn: (id: number) => api.removeWatch({ id }),
    onError: () => {},
    onSettled: invalidate,
  });

  const data = market.data?.data ?? null;
  const quotes = useMemo(() => data?.quotes ?? [], [data]);
  const byCode = useMemo(() => new Map(quotes.map((q) => [q.code, q])), [quotes]);
  const hero = ["s_sh000001", "int_nasdaq", "hf_GC"]
    .map((c) => byCode.get(c))
    .filter((q): q is Quote => Boolean(q));
  const cn = quotes.filter((q) => q.group === "cn");
  const us = quotes.filter((q) => q.group === "us");
  const gold = quotes.filter((q) => q.group === "gold");

  const series = data?.history.find((h) => h.code === chartCode);
  const chartPoints = useMemo(() => {
    const pts = (series?.points ?? []).slice(-rangeDays);
    return pts.map((p) => ({ date: p.date.slice(5), close: p.close }));
  }, [series, rangeDays]);
  const chartQuote = byCode.get(chartCode);
  const chartUp = (chartQuote?.changePct ?? 0) >= 0;
  const chartColor = chartUp ? "var(--up)" : "var(--down)";

  const onAddWatch = (e: FormEvent) => {
    e.preventDefault();
    const v = watchInput.trim();
    if (!v) {
      setWatchMsg("先输入代码，如 600519 或 NVDA");
      return;
    }
    addWatch.mutate(v);
  };

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-3xl px-3 pb-10">
        {/* 顶部状态行 */}
        <div className="flex items-center justify-between pt-3">
          <div className="text-xs text-[var(--dim)]">
            A股 · 纳斯达克 · 黄金
          </div>
          <button
            type="button"
            aria-label="刷新行情"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending}
            className="rounded-full bg-[var(--surface2)] px-4 text-sm font-medium text-[var(--text)] disabled:opacity-50"
          >
            {refresh.isPending ? "刷新中…" : "↻ 刷新"}
          </button>
        </div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-[var(--dim)]" role="status">
          <span>
            <span aria-hidden="true" className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--down)] align-middle" />
            {refresh.isPending
              ? data
                ? "后台更新中，先看上次行情 · "
                : "正在抓取最新行情…"
              : refresh.isError
                ? "刷新失败，显示上次数据 · "
                : isStale && data
                  ? "行情已过期，后台更新中 · "
                  : "实时更新中 · "}
            最后更新 {fmtClock(market.data?.fetchedAt ?? null)}（北京时间）
          </span>
          <span>{marketStatus().cn}</span>
          <span>{marketStatus().us}</span>
        </div>

        {market.isPending ? (
          <p className="py-16 text-center text-sm text-[var(--dim)]">正在抓取行情…</p>
        ) : !data ? (
          <div className="py-16 text-center">
            <p className="text-sm text-[var(--dim)]">行情源暂时没返回数据。</p>
            <button
              type="button"
              onClick={() => refresh.mutate()}
              className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--on-accent)]"
            >
              重新抓取
            </button>
          </div>
        ) : (
          <>
            {/* 三市场总览 */}
            <section aria-label="三市场总览" className="mt-3 grid grid-cols-3 gap-2">
              {hero.map((q) => (
                <button
                  key={q.code}
                  type="button"
                  aria-label={`查看${q.name}走势`}
                  onClick={() =>
                    setChartCode(q.code === "int_nasdaq" ? "gb_qqq" : q.code)
                  }
                  className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-3 text-left"
                >
                  <div className="truncate text-xs text-[var(--dim)]">{q.name}</div>
                  <div className={`num mt-1 whitespace-nowrap text-base font-bold leading-tight sm:text-xl ${tone(q.changePct)}`}>
                    {fmt(q.price)}
                  </div>
                  <div className={`num whitespace-nowrap text-xs ${tone(q.changePct)}`}>
                    {fmtSigned(q.change)} {fmtPct(q.changePct)}
                  </div>
                </button>
              ))}
            </section>

            {/* 每日汇总 */}
            {data.summary ? (
              <>
                <SectionTitle extra={`${data.summary.date} · 每早自动更新`}>每日汇总</SectionTitle>
                <section className="rounded-[var(--radius)] bg-[var(--surface)] p-3">
                  {data.summary.lines.map((line) => (
                    <div
                      key={line.title}
                      className="flex gap-3 border-b border-[var(--border)] py-2.5 last:border-b-0"
                    >
                      <div className="w-16 shrink-0 text-sm font-bold text-[var(--gold)]">
                        {line.title}
                      </div>
                      <p className="text-sm leading-relaxed text-[var(--text)]">{line.text}</p>
                    </div>
                  ))}
                </section>
              </>
            ) : null}

            {/* 走势图 */}
            <SectionTitle extra="日K收盘价">走势图</SectionTitle>
            <section className="rounded-[var(--radius)] bg-[var(--surface)] p-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="选择走势品种">
                {(data.history ?? []).map((h) => (
                  <button
                    key={h.code}
                    type="button"
                    aria-pressed={chartCode === h.code}
                    onClick={() => setChartCode(h.code)}
                    className={`rounded-full px-3 py-1 text-xs font-medium ${
                      chartCode === h.code
                        ? "bg-[var(--accent)] text-[var(--on-accent)]"
                        : "bg-[var(--surface2)] text-[var(--dim)]"
                    }`}
                  >
                    {h.name}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <div className="text-sm font-semibold text-[var(--text)]">
                  {series?.name ?? ""}
                  {chartQuote ? (
                    <span className={`num ml-2 ${tone(chartQuote.changePct)}`}>
                      {fmt(chartQuote.price)} {fmtPct(chartQuote.changePct)}
                    </span>
                  ) : null}
                </div>
                <div className="flex gap-1" role="group" aria-label="选择时间范围">
                  {RANGES.map((r) => (
                    <button
                      key={r.label}
                      type="button"
                      aria-pressed={rangeDays === r.days}
                      onClick={() => setRangeDays(r.days)}
                      className={`whitespace-nowrap rounded-md px-2 py-1 text-xs ${
                        rangeDays === r.days
                          ? "bg-[var(--surface2)] font-bold text-[var(--text)]"
                          : "text-[var(--dim)]"
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>
              {chartPoints.length > 1 ? (
                <div className="mt-1 h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartPoints} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
                      <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="date"
                        tick={{ fontSize: 11, fill: "var(--dim)" }}
                        tickLine={false}
                        axisLine={false}
                        minTickGap={40}
                      />
                      <YAxis
                        domain={["auto", "auto"]}
                        tick={{ fontSize: 11, fill: "var(--dim)" }}
                        tickLine={false}
                        axisLine={false}
                        width={52}
                        tickFormatter={(v: number) => fmt(v, v >= 1000 ? 0 : 2)}
                      />
                      <Tooltip
                        formatter={(v) => [fmt(typeof v === "number" ? v : null), "收盘"]}
                        contentStyle={{
                          background: "var(--surface2)",
                          border: "1px solid var(--border)",
                          borderRadius: 8,
                          color: "var(--text)",
                          fontSize: 12,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="close"
                        stroke={chartColor}
                        strokeWidth={2}
                        fill={chartColor}
                        fillOpacity={0.12}
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="py-10 text-center text-sm text-[var(--dim)]">该品种历史数据暂缺</p>
              )}
            </section>

            {/* A股 */}
            <SectionTitle extra="新浪财经">A股指数</SectionTitle>
            <section className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
              {cn.map((q) => (
                <QuoteRow key={q.code} q={q} />
              ))}
            </section>

            {/* 纳斯达克/美股 */}
            <SectionTitle extra="美东最近交易时段">纳斯达克 · 美股</SectionTitle>
            <section className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
              {us.map((q) => (
                <QuoteRow key={q.code} q={q} />
              ))}
            </section>

            {/* 黄金 */}
            <SectionTitle extra="含沪金主力与汇率">黄金 · 商品</SectionTitle>
            <section className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
              {gold.map((q) => (
                <QuoteRow key={q.code} q={q} />
              ))}
            </section>

            {/* 美债收益率（日频） */}
            <SectionTitle
              extra={
                data.treasury
                  ? `${data.treasury.date} · 美国财政部 · 日频`
                  : "美国财政部 · 日频"
              }
            >
              美债收益率
            </SectionTitle>
            {!data.treasury ? (
              <section className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-6 text-center text-sm text-[var(--dim)]">
                美债数据暂缺，刷新后重试
              </section>
            ) : (
              <section className="rounded-[var(--radius)] bg-[var(--surface)] p-3">
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                  {["2年", "10年", "30年"].map((label) => {
                    const pt = data.treasury?.points.find((x) => x.label === label);
                    return pt ? (
                      <span key={label} className="text-[var(--dim)]">
                        {label}期{" "}
                        <span className="num font-bold text-[var(--text)]">
                          {pt.yieldPct.toFixed(2)}%
                        </span>{" "}
                        <span className={`num text-xs ${tone(pt.changeBp)}`}>
                          {pt.changeBp === null
                            ? ""
                            : `${pt.changeBp > 0 ? "+" : ""}${pt.changeBp}bp`}
                        </span>
                      </span>
                    ) : null;
                  })}
                  {data.treasury.spread10y2yBp !== null ? (
                    <span className="text-[var(--dim)]">
                      10Y-2Y利差{" "}
                      <span className="num font-bold text-[var(--gold)]">
                        {data.treasury.spread10y2yBp}bp
                      </span>
                    </span>
                  ) : null}
                </div>
                <div className="mt-2 h-40">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={data.treasury.points}
                      margin={{ top: 8, right: 8, bottom: 0, left: 4 }}
                    >
                      <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: "var(--dim)" }}
                        tickLine={false}
                        axisLine={false}
                        interval={0}
                        angle={-30}
                        textAnchor="end"
                        height={36}
                      />
                      <YAxis
                        domain={["auto", "auto"]}
                        tick={{ fontSize: 11, fill: "var(--dim)" }}
                        tickLine={false}
                        axisLine={false}
                        width={44}
                        tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                      />
                      <Tooltip
                        formatter={(v) => [
                          `${typeof v === "number" ? v.toFixed(2) : "—"}%`,
                          "收益率",
                        ]}
                        contentStyle={{
                          background: "var(--surface2)",
                          border: "1px solid var(--border)",
                          borderRadius: 8,
                          color: "var(--text)",
                          fontSize: 12,
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="yieldPct"
                        stroke="var(--gold)"
                        strokeWidth={2}
                        dot={{ r: 2.5 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-1 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
                  {data.treasury.points.map((pt) => (
                    <div
                      key={pt.label}
                      className="flex items-baseline justify-between border-b border-[var(--border)] py-1.5 last:border-b-0"
                    >
                      <span className="text-xs text-[var(--dim)]">{pt.label}期</span>
                      <span className="num text-sm font-semibold text-[var(--text)]">
                        {pt.yieldPct.toFixed(2)}%
                        <span className={`ml-1.5 text-xs ${tone(pt.changeBp)}`}>
                          {pt.changeBp === null
                            ? ""
                            : `${pt.changeBp > 0 ? "+" : ""}${pt.changeBp}bp`}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-xs text-[var(--dim)]">
                  每日票面收益率曲线，日变化为与上一交易日之差；非实时数据。
                </p>
              </section>
            )}

            {/* 机构持股（季度披露） */}
            <SectionTitle
              extra={
                data.orgHold
                  ? `${data.orgHold.reportDate} 报告期 · 东方财富 · 季度披露`
                  : "东方财富 · 季度披露"
              }
            >
              A股机构持股
            </SectionTitle>
            {!data.orgHold ? (
              <section className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-6 text-center text-sm text-[var(--dim)]">
                机构持股数据暂缺，刷新后重试
              </section>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    { title: "机构汇总持股市值前十", rows: data.orgHold.totalTop },
                    { title: "基金持股市值前十", rows: data.orgHold.fundTop },
                  ] as const
                ).map((col) => (
                  <section key={col.title} className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
                    <div className="px-3 pb-1 pt-2 text-xs font-bold text-[var(--dim)]">
                      {col.title}
                    </div>
                    {col.rows.map((r) => (
                      <div
                        key={r.code}
                        className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2 last:border-b-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-[var(--text)]">
                            {r.name}
                            <span className="num ml-1.5 text-xs text-[var(--dim)]">{r.code}</span>
                          </div>
                          <div className="num text-xs text-[var(--dim)]">
                            {r.holders ?? "—"}家 · 占流通 {fmt(r.freeRatio)}% · 较上期{" "}
                            <span className={tone(r.changeShares)}>{fmtShares(r.changeShares)}</span>
                          </div>
                        </div>
                        <div className="num shrink-0 text-sm font-semibold text-[var(--text)]">
                          {fmtValue(r.value)}
                        </div>
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )}

            {/* 机构席位动向（盘后） */}
            {data.instSeats &&
            (data.instSeats.buy.length > 0 || data.instSeats.sell.length > 0) ? (
              <>
                <SectionTitle
                  extra={`${data.instSeats.date ?? ""} · 龙虎榜机构专用席位 · 盘后披露`}
                >
                  机构席位动向
                </SectionTitle>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      { title: "机构净买入前五", rows: data.instSeats.buy },
                      { title: "机构净卖出前五", rows: data.instSeats.sell },
                    ] as const
                  ).map((col) => (
                    <section key={col.title} className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
                      <div className="px-3 pb-1 pt-2 text-xs font-bold text-[var(--dim)]">
                        {col.title}
                      </div>
                      {col.rows.map((r) => (
                        <div
                          key={r.code}
                          className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2 last:border-b-0"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-[var(--text)]">
                              {r.name}
                              {r.name !== r.code ? (
                                <span className="num ml-1.5 text-xs text-[var(--dim)]">{r.code}</span>
                              ) : null}
                            </div>
                            <div className="num text-xs text-[var(--dim)]">
                              收 {fmt(r.close)} ·{" "}
                              <span className={tone(r.changePct)}>{fmtPct(r.changePct)}</span>
                            </div>
                          </div>
                          <div className={`num shrink-0 text-sm font-semibold ${tone(r.net)}`}>
                            {r.net > 0 ? "+" : ""}
                            {fmtMoney(r.net)}
                          </div>
                        </div>
                      ))}
                    </section>
                  ))}
                </div>
              </>
            ) : null}

            {/* 龙虎榜 */}
            <SectionTitle
              extra={data.billboardDate ? `${data.billboardDate} · 东方财富` : "东方财富"}
            >
              A股龙虎榜净买额
            </SectionTitle>
            {data.billboardBuy.length === 0 && data.billboardSell.length === 0 ? (
              <section className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-6 text-center text-sm text-[var(--dim)]">
                龙虎榜数据暂缺，刷新后重试
              </section>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    { title: "净买入前十", rows: data.billboardBuy },
                    { title: "净卖出前十", rows: data.billboardSell },
                  ] as const
                ).map((col) => (
                  <section key={col.title} className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
                    <div className="px-3 pb-1 pt-2 text-xs font-bold text-[var(--dim)]">
                      {col.title}
                    </div>
                    {col.rows.map((r) => (
                      <div
                        key={r.code}
                        className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2 last:border-b-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-[var(--text)]">
                            {r.name}
                            <span className="num ml-1.5 text-xs text-[var(--dim)]">{r.code}</span>
                          </div>
                          <div className="num text-xs text-[var(--dim)]">
                            收 {fmt(r.close)} · <span className={tone(r.changePct)}>{fmtPct(r.changePct)}</span>
                          </div>
                        </div>
                        <div className={`num text-sm font-semibold ${tone(r.net)}`}>
                          {r.net > 0 ? "+" : ""}
                          {fmtMoney(r.net)}
                        </div>
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )}

            {/* 行业板块 */}
            <SectionTitle extra="新浪行业分类">A股行业板块涨跌</SectionTitle>
            {data.sectorsUp.length === 0 ? (
              <section className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-6 text-center text-sm text-[var(--dim)]">
                板块数据暂缺，刷新后重试
              </section>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    { title: "涨幅前八", rows: data.sectorsUp },
                    { title: "跌幅前八", rows: data.sectorsDown },
                  ] as const
                ).map((col) => (
                  <section key={col.title} className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
                    <div className="px-3 pb-1 pt-2 text-xs font-bold text-[var(--dim)]">
                      {col.title}
                    </div>
                    {col.rows.map((s) => (
                      <div
                        key={s.name}
                        className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2 last:border-b-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-[var(--text)]">{s.name}</div>
                          <div className="truncate text-xs text-[var(--dim)]">
                            领涨 {s.leader} {fmtPct(s.leaderPct)}
                          </div>
                        </div>
                        <div className={`num text-sm font-semibold ${tone(s.changePct)}`}>
                          {fmtPct(s.changePct)}
                        </div>
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )}

            {/* 自选 */}
            <SectionTitle extra="A股6位代码 / 美股字母代码">我的自选</SectionTitle>
            <section className="rounded-[var(--radius)] bg-[var(--surface)] p-3">
              <form onSubmit={onAddWatch} className="flex gap-2">
                <input
                  {...FIELDS.addWatch.input}
                  aria-label="自选代码"
                  value={watchInput}
                  onChange={(e) => setWatchInput(e.target.value)}
                  placeholder="如 600519 或 NVDA"
                  className="min-w-0 flex-1 rounded-lg bg-[var(--surface2)] px-3 text-sm text-[var(--text)] outline-none"
                />
                <button
                  type="submit"
                  disabled={addWatch.isPending}
                  className="shrink-0 rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
                >
                  {addWatch.isPending ? "查询中…" : "添加"}
                </button>
              </form>
              {watchMsg ? (
                <p role="status" className="mt-2 text-xs text-[var(--dim)]">
                  {watchMsg}
                </p>
              ) : null}
              {(market.data?.watch ?? []).length === 0 ? (
                <p className="py-4 text-center text-sm text-[var(--dim)]">
                  还没有自选，添加后这里盯盘
                </p>
              ) : (
                <div className="mt-2">
                  {(market.data?.watch ?? []).map((w) => (
                    <div
                      key={w.id}
                      className="flex items-center gap-2 border-b border-[var(--border)] py-2.5 last:border-b-0"
                    >
                      <div className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text)]">
                        {w.name}
                      </div>
                      <div className={`num text-sm font-semibold ${tone(w.changePct)}`}>
                        {fmt(w.price)}
                      </div>
                      <div className={`num w-16 text-right text-xs ${tone(w.changePct)}`}>
                        {fmtPct(w.changePct)}
                      </div>
                      <button
                        type="button"
                        aria-label={`移除自选 ${w.name}`}
                        onClick={() => removeWatch.mutate(w.id)}
                        className="px-2 text-base text-[var(--dim)]"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 快讯 */}
            <SectionTitle extra="新浪财经">财经快讯</SectionTitle>
            <section className="rounded-[var(--radius)] bg-[var(--surface)] py-1">
              {data.news.length === 0 ? (
                <p className="px-3 py-6 text-center text-sm text-[var(--dim)]">快讯暂缺，刷新后重试</p>
              ) : (
                data.news.map((n) => (
                  <a
                    key={n.url}
                    href={n.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block border-b border-[var(--border)] px-3 py-2.5 last:border-b-0"
                  >
                    <div className="text-sm leading-snug text-[var(--text)]">{n.title}</div>
                    <div className="mt-0.5 text-xs text-[var(--dim)]">{fmtTime(n.time || null)}</div>
                  </a>
                ))
              )}
            </section>

            <footer className="mt-8 px-1 text-center text-xs leading-relaxed text-[var(--dim)]">
              数据来源：新浪财经、东方财富数据中心、美国财政部。行情打开时自动更新（约每分钟），可能有延迟；美债为日频、机构持股为季度披露、龙虎榜与机构席位为盘后披露，均已标日期。
              <br />
              本站只整理行情研究，不荐股、不给买卖点、不承诺收益，不构成投资建议。
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
