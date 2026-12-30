// A股 + 纳斯达克 + 黄金综合行情站。
// 数据源（均已实测）：新浪财经行情/K线/行业板块/快讯、东方财富数据中心龙虎榜。
// 快照整包存 snapshot 单行，刷新失败保留旧数据并记录状态，绝不编造数字。

import {
  defineAction,
  refreshData,
  refreshStatus,
  refreshStatusSchema,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { asc, eq } from "drizzle-orm";
import * as schema from "./schema";

const REFRESH_KEY = "market";
// 实时行情：快照超过45秒即刷新（客户端每30秒轮询），低频数据走下方TTL缓存防限流。
const STALE_MS = 45 * 1000;
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";

const quoteSchema = z.object({
  code: z.string(),
  name: z.string(),
  group: z.enum(["cn", "us", "gold"]),
  price: z.number().nullable(),
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  unit: z.string(),
});
type Quote = z.infer<typeof quoteSchema>;

const pointSchema = z.object({ date: z.string(), close: z.number() });

const billboardRowSchema = z.object({
  code: z.string(),
  name: z.string(),
  close: z.number().nullable(),
  changePct: z.number().nullable(),
  net: z.number(),
  buy: z.number(),
  sell: z.number(),
});

const sectorSchema = z.object({
  name: z.string(),
  changePct: z.number(),
  leader: z.string(),
  leaderPct: z.number().nullable(),
});

const newsSchema = z.object({
  title: z.string(),
  url: z.string(),
  time: z.string(),
});

// 美债：美国财政部每日票面收益率曲线（日频，非实时）
const treasurySchema = z.object({
  date: z.string(),
  points: z.array(
    z.object({
      label: z.string(),
      yieldPct: z.number(),
      changeBp: z.number().nullable(),
    }),
  ),
  spread10y2yBp: z.number().nullable(),
  history: z.array(
    z.object({ date: z.string(), y2: z.number().nullable(), y10: z.number().nullable() }),
  ),
});

// 机构持股：东方财富机构持仓（季度报告期披露，非实时）
const orgHoldRowSchema = z.object({
  code: z.string(),
  name: z.string(),
  holders: z.number().nullable(),
  value: z.number(),
  freeRatio: z.number().nullable(),
  changeShares: z.number().nullable(),
});
const orgHoldSchema = z.object({
  reportDate: z.string(),
  totalTop: z.array(orgHoldRowSchema),
  fundTop: z.array(orgHoldRowSchema),
});

// 机构席位动向：龙虎榜「机构专用」席位买卖（盘后披露）
const instSeatRowSchema = z.object({
  code: z.string(),
  name: z.string(),
  net: z.number(),
  buy: z.number(),
  sell: z.number(),
  close: z.number().nullable(),
  changePct: z.number().nullable(),
});
const instSeatsSchema = z.object({
  date: z.string().nullable(),
  buy: z.array(instSeatRowSchema),
  sell: z.array(instSeatRowSchema),
});

const payloadSchema = z.object({
  quotes: z.array(quoteSchema),
  history: z.array(
    z.object({ code: z.string(), name: z.string(), points: z.array(pointSchema) }),
  ),
  billboardDate: z.string().nullable(),
  billboardBuy: z.array(billboardRowSchema),
  billboardSell: z.array(billboardRowSchema),
  sectorsUp: z.array(sectorSchema),
  sectorsDown: z.array(sectorSchema),
  news: z.array(newsSchema),
  treasury: treasurySchema.nullable().optional(),
  orgHold: orgHoldSchema.nullable().optional(),
  instSeats: instSeatsSchema.nullable().optional(),
  summary: z
    .object({
      date: z.string(),
      lines: z.array(z.object({ title: z.string(), text: z.string() })),
    })
    .optional(),
});
type Payload = z.infer<typeof payloadSchema>;

const watchQuoteSchema = z.object({
  id: z.number(),
  code: z.string(),
  name: z.string(),
  price: z.number().nullable(),
  changePct: z.number().nullable(),
});

const marketResponse = z.object({
  data: payloadSchema.nullable(),
  fetchedAt: z.string().nullable(),
  // 快照已过期、后台正在/需要刷新时为 true；页面先显示旧行情不等待
  stale: z.boolean(),
  watch: z.array(watchQuoteSchema),
  status: refreshStatusSchema,
});

// 预置品种：sina 代码 -> 展示名/分组/单位
const INSTRUMENTS: { code: string; name: string; group: Quote["group"]; unit: string }[] = [
  { code: "s_sh000001", name: "上证指数", group: "cn", unit: "点" },
  { code: "s_sz399001", name: "深证成指", group: "cn", unit: "点" },
  { code: "s_sz399006", name: "创业板指", group: "cn", unit: "点" },
  { code: "s_sh000300", name: "沪深300", group: "cn", unit: "点" },
  { code: "s_sh000688", name: "科创50", group: "cn", unit: "点" },
  { code: "s_sh000016", name: "上证50", group: "cn", unit: "点" },
  { code: "int_nasdaq", name: "纳斯达克指数", group: "us", unit: "点" },
  { code: "gb_qqq", name: "纳指100 ETF · QQQ", group: "us", unit: "美元" },
  { code: "gb_spy", name: "标普500 ETF · SPY", group: "us", unit: "美元" },
  { code: "gb_nvda", name: "英伟达 NVDA", group: "us", unit: "美元" },
  { code: "gb_aapl", name: "苹果 AAPL", group: "us", unit: "美元" },
  { code: "gb_msft", name: "微软 MSFT", group: "us", unit: "美元" },
  { code: "gb_amzn", name: "亚马逊 AMZN", group: "us", unit: "美元" },
  { code: "gb_googl", name: "谷歌 GOOGL", group: "us", unit: "美元" },
  { code: "gb_meta", name: "Meta META", group: "us", unit: "美元" },
  { code: "gb_tsla", name: "特斯拉 TSLA", group: "us", unit: "美元" },
  { code: "hf_GC", name: "纽约黄金", group: "gold", unit: "美元/盎司" },
  { code: "hf_XAU", name: "伦敦金现货", group: "gold", unit: "美元/盎司" },
  { code: "nf_AU0", name: "沪金主力", group: "gold", unit: "元/克" },
  { code: "nf_AG0", name: "沪银主力", group: "gold", unit: "元/千克" },
  { code: "hf_SI", name: "纽约白银", group: "gold", unit: "美元/盎司" },
  { code: "hf_CL", name: "纽约原油", group: "gold", unit: "美元/桶" },
  { code: "fx_susdcny", name: "美元/人民币", group: "gold", unit: "" },
];

const HISTORY_SERIES: { code: string; name: string; kind: "cn" | "us" | "gc"; symbol: string }[] = [
  { code: "s_sh000001", name: "上证指数", kind: "cn", symbol: "sh000001" },
  { code: "s_sz399006", name: "创业板指", kind: "cn", symbol: "sz399006" },
  { code: "s_sh000300", name: "沪深300", kind: "cn", symbol: "sh000300" },
  { code: "gb_qqq", name: "纳指100 QQQ", kind: "us", symbol: "QQQ" },
  { code: "gb_spy", name: "标普500 SPY", kind: "us", symbol: "SPY" },
  { code: "gb_nvda", name: "英伟达 NVDA", kind: "us", symbol: "NVDA" },
  { code: "hf_GC", name: "纽约黄金", kind: "gc", symbol: "GC" },
];

function num(v: string | undefined): number | null {
  if (v === undefined || v === "" || v === "--") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function fetchText(url: string, signal: AbortSignal, gbk = false): Promise<string> {
  const res = await fetch(url, {
    signal,
    headers: { "User-Agent": UA, Referer: "https://finance.sina.com.cn/" },
  });
  if (!res.ok) throw new Error(`行情源返回 ${res.status}`);
  if (gbk) return new TextDecoder("gbk").decode(await res.arrayBuffer());
  return res.text();
}

// 解析 hq.sinajs.cn 返回：var hq_str_<code>="a,b,c";
function parseSinaQuotes(text: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const m of text.matchAll(/hq_str_([A-Za-z0-9_]+)="([^"]*)"/g)) {
    const code = m[1];
    const body = m[2];
    if (code && body) map.set(code, body.split(","));
  }
  return map;
}

function quoteFromFields(
  inst: (typeof INSTRUMENTS)[number],
  f: string[] | undefined,
): Quote {
  const base: Quote = {
    code: inst.code,
    name: inst.name,
    group: inst.group,
    price: null,
    change: null,
    changePct: null,
    high: null,
    low: null,
    unit: inst.unit,
  };
  if (!f || f.length < 2) return base;
  const pct = (price: number | null, prev: number | null) =>
    price !== null && prev !== null && prev !== 0 ? ((price - prev) / prev) * 100 : null;
  const diff = (price: number | null, prev: number | null) =>
    price !== null && prev !== null ? price - prev : null;

  if (inst.code.startsWith("s_")) {
    // 名称,现价,涨跌额,涨跌幅%,成交量,成交额
    base.price = num(f[1]);
    base.change = num(f[2]);
    base.changePct = num(f[3]);
  } else if (inst.code.startsWith("int_")) {
    // 名称,现价,涨跌额,涨跌幅%
    base.price = num(f[1]);
    base.change = num(f[2]);
    base.changePct = num(f[3]);
  } else if (inst.code.startsWith("hf_")) {
    // 现价,,买价,卖价,最高,最低,时间,昨收,昨结,...
    base.price = num(f[0]);
    base.high = num(f[4]);
    base.low = num(f[5]);
    const prev = num(f[7]);
    base.change = diff(base.price, prev);
    base.changePct = pct(base.price, prev);
  } else if (inst.code.startsWith("nf_")) {
    // 名称,时间,开盘,最高,最低,,买价,卖价,最新价,,昨结,...
    base.price = num(f[8]);
    base.high = num(f[3]);
    base.low = num(f[4]);
    const prev = num(f[10]);
    base.change = diff(base.price, prev);
    base.changePct = pct(base.price, prev);
  } else if (inst.code.startsWith("gb_")) {
    // 名称,现价,涨跌幅%,时间,涨跌额,开盘,最高,最低,...,昨收(idx26)
    base.price = num(f[1]);
    base.changePct = num(f[2]);
    base.change = num(f[4]);
    base.high = num(f[6]);
    base.low = num(f[7]);
  } else if (inst.code.startsWith("fx_")) {
    // 时间,买价,卖价,现价,...,昨收(idx5)
    base.price = num(f[3]) ?? num(f[1]);
    const prev = num(f[5]);
    base.change = diff(base.price, prev);
    base.changePct = pct(base.price, prev);
  }
  return base;
}

async function fetchHistory(
  s: (typeof HISTORY_SERIES)[number],
  signal: AbortSignal,
): Promise<{ code: string; name: string; points: { date: string; close: number }[] }> {
  let points: { date: string; close: number }[] = [];
  try {
    if (s.kind === "cn") {
      const text = await fetchText(
        `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${s.symbol}&scale=240&ma=no&datalen=250`,
        signal,
      );
      const rows = JSON.parse(text) as { day: string; close: string }[];
      points = rows
        .map((r) => ({ date: r.day, close: Number(r.close) }))
        .filter((p) => Number.isFinite(p.close));
    } else if (s.kind === "us") {
      const text = await fetchText(
        `https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20x=/US_MinKService.getDailyK?symbol=${s.symbol}`,
        signal,
      );
      const json = text.slice(text.indexOf("([" ) + 1, text.lastIndexOf("])") + 1);
      const rows = JSON.parse(json) as { d: string; c: string }[];
      points = rows
        .map((r) => ({ date: r.d, close: Number(r.c) }))
        .filter((p) => Number.isFinite(p.close))
        .slice(-250);
    } else {
      const text = await fetchText(
        `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20x=/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=${s.symbol}`,
        signal,
      );
      const json = text.slice(text.indexOf("([" ) + 1, text.lastIndexOf("])") + 1);
      const rows = JSON.parse(json) as { date: string; close: string }[];
      points = rows
        .map((r) => ({ date: r.date, close: Number(r.close) }))
        .filter((p) => Number.isFinite(p.close) && p.close > 0)
        .slice(-250);
    }
  } catch {
    points = [];
  }
  return { code: s.code, name: s.name, points };
}

async function fetchBillboard(signal: AbortSignal) {
  const url =
    "https://datacenter-web.eastmoney.com/api/data/v1/get?sortColumns=TRADE_DATE%2CBILLBOARD_NET_AMT&sortTypes=-1%2C-1&pageSize=500&pageNumber=1&reportName=RPT_DAILYBILLBOARD_DETAILSNEW&columns=SECURITY_CODE%2CSECURITY_NAME_ABBR%2CTRADE_DATE%2CCLOSE_PRICE%2CCHANGE_RATE%2CBILLBOARD_NET_AMT%2CBILLBOARD_BUY_AMT%2CBILLBOARD_SELL_AMT&source=WEB&client=WEB";
  const res = await fetch(url, {
    signal,
    headers: { "User-Agent": UA, Referer: "https://data.eastmoney.com/" },
  });
  if (!res.ok) throw new Error(`龙虎榜源返回 ${res.status}`);
  const json = (await res.json()) as {
    result?: {
      data?: {
        SECURITY_CODE: string;
        SECURITY_NAME_ABBR: string;
        TRADE_DATE: string;
        CLOSE_PRICE: number | null;
        CHANGE_RATE: number | null;
        BILLBOARD_NET_AMT: number | null;
        BILLBOARD_BUY_AMT: number | null;
        BILLBOARD_SELL_AMT: number | null;
      }[];
    };
  };
  const rows = json.result?.data ?? [];
  const latest = rows[0]?.TRADE_DATE?.slice(0, 10) ?? null;
  const byCode = new Map<string, z.infer<typeof billboardRowSchema>>();
  for (const r of rows) {
    if (!latest || r.TRADE_DATE.slice(0, 10) !== latest) continue;
    const cur = byCode.get(r.SECURITY_CODE) ?? {
      code: r.SECURITY_CODE,
      name: r.SECURITY_NAME_ABBR,
      close: r.CLOSE_PRICE,
      changePct: r.CHANGE_RATE,
      net: 0,
      buy: 0,
      sell: 0,
    };
    cur.net += r.BILLBOARD_NET_AMT ?? 0;
    cur.buy += r.BILLBOARD_BUY_AMT ?? 0;
    cur.sell += r.BILLBOARD_SELL_AMT ?? 0;
    byCode.set(r.SECURITY_CODE, cur);
  }
  const all = [...byCode.values()].sort((a, b) => b.net - a.net);
  return {
    date: latest,
    buy: all.filter((r) => r.net > 0).slice(0, 10),
    sell: all.filter((r) => r.net < 0).slice(-10).reverse(),
    names: Object.fromEntries(all.map((r) => [r.code, r.name])) as Record<string, string>,
  };
}

async function fetchSectors(signal: AbortSignal) {
  const text = await fetchText(
    "https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php",
    signal,
    true,
  );
  const jsonText = text.slice(text.indexOf("{"));
  const obj = JSON.parse(jsonText) as Record<string, string>;
  const sectors = Object.values(obj)
    .map((v) => v.split(","))
    .map((f) => ({
      name: f[1] ?? "",
      changePct: num(f[5]) ?? NaN,
      leader: f[12] ?? "",
      leaderPct: num(f[9]),
    }))
    .filter((s) => s.name && Number.isFinite(s.changePct))
    .sort((a, b) => b.changePct - a.changePct);
  return { up: sectors.slice(0, 8), down: sectors.slice(-8).reverse() };
}

async function fetchNews(signal: AbortSignal) {
  const text = await fetchText(
    "https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&k=&num=12&page=1",
    signal,
  );
  const json = JSON.parse(text) as {
    result?: { data?: { title?: string; url?: string; ctime?: string }[] };
  };
  return (json.result?.data ?? [])
    .filter((n) => n.title && n.url)
    .map((n) => ({
      title: n.title as string,
      url: n.url as string,
      time: n.ctime ? new Date(Number(n.ctime) * 1000).toISOString() : "",
    }));
}

// 低频数据内存缓存：实时刷新只重抓行情，防东财/财政部限流。进程重启后自然重抓。
const lowFreqCache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>, fallback: T): Promise<T> {
  const hit = lowFreqCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  try {
    const value = await fn();
    lowFreqCache.set(key, { at: Date.now(), value });
    return value;
  } catch {
    return hit ? (hit.value as T) : fallback;
  }
}

const TREASURY_TERMS: { tag: string; label: string }[] = [
  { tag: "BC_1MONTH", label: "1个月" },
  { tag: "BC_3MONTH", label: "3个月" },
  { tag: "BC_6MONTH", label: "6个月" },
  { tag: "BC_1YEAR", label: "1年" },
  { tag: "BC_2YEAR", label: "2年" },
  { tag: "BC_3YEAR", label: "3年" },
  { tag: "BC_5YEAR", label: "5年" },
  { tag: "BC_7YEAR", label: "7年" },
  { tag: "BC_10YEAR", label: "10年" },
  { tag: "BC_20YEAR", label: "20年" },
  { tag: "BC_30YEAR", label: "30年" },
];

// 美国财政部每日票面收益率曲线 XML（当月全部交易日）
async function fetchTreasury(signal: AbortSignal): Promise<z.infer<typeof treasurySchema> | null> {
  const res = await fetch("https://home.treasury.gov/sites/default/files/interest-rates/yield.xml", {
    signal,
    headers: { "User-Agent": UA },
  });
  if (!res.ok) throw new Error(`财政部源返回 ${res.status}`);
  const xml = await res.text();
  type Day = { date: string; yields: Map<string, number> };
  const days: Day[] = [];
  for (const m of xml.matchAll(/<G_NEW_DATE>([\s\S]*?)<\/G_NEW_DATE>/g)) {
    const block = m[1] ?? "";
    const dateRaw = block.match(/<NEW_DATE>([^<]+)<\/NEW_DATE>/)?.[1]?.trim() ?? "";
    const dm = dateRaw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (!dm) continue; // 跳过 MARKET CLOSED 等非交易日
    const yields = new Map<string, number>();
    for (const t of TREASURY_TERMS) {
      const v = num(block.match(new RegExp(`<${t.tag}>([^<]*)</${t.tag}>`))?.[1]);
      if (v !== null) yields.set(t.label, v);
    }
    if (yields.size > 0) days.push({ date: `${dm[3]}-${dm[1]}-${dm[2]}`, yields });
  }
  const latest = days[days.length - 1];
  if (!latest) return null;
  const prev = days[days.length - 2];
  const points = TREASURY_TERMS.filter((t) => latest.yields.has(t.label)).map((t) => {
    const y = latest.yields.get(t.label) as number;
    const py = prev?.yields.get(t.label);
    return {
      label: t.label,
      yieldPct: y,
      changeBp: py !== undefined ? Math.round((y - py) * 100) : null,
    };
  });
  const y2 = latest.yields.get("2年");
  const y10 = latest.yields.get("10年");
  return {
    date: latest.date,
    points,
    spread10y2yBp:
      y2 !== undefined && y10 !== undefined ? Math.round((y10 - y2) * 100) : null,
    history: days.map((d) => ({
      date: d.date,
      y2: d.yields.get("2年") ?? null,
      y10: d.yields.get("10年") ?? null,
    })),
  };
}

async function eastmoneyReport(
  signal: AbortSignal,
  params: Record<string, string>,
): Promise<Record<string, unknown>[]> {
  const qs = new URLSearchParams({ ...params, source: "WEB", client: "WEB" });
  const res = await fetch(`https://datacenter-web.eastmoney.com/api/data/v1/get?${qs}`, {
    signal,
    headers: { "User-Agent": UA, Referer: "https://data.eastmoney.com/" },
  });
  if (!res.ok) throw new Error(`东财源返回 ${res.status}`);
  const json = (await res.json()) as { result?: { data?: Record<string, unknown>[] } };
  return json.result?.data ?? [];
}

const asNum = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

// 机构持股（季度）：机构汇总(00)与基金(01)持股市值前十，最新报告期
async function fetchOrgHold(signal: AbortSignal): Promise<z.infer<typeof orgHoldSchema> | null> {
  const cols =
    "SECURITY_CODE,SECURITY_NAME_ABBR,REPORT_DATE,HOULD_NUM,HOLD_VALUE,FREESHARES_RATIO,HOLDCHA_NUM";
  const query = (orgType: string) =>
    eastmoneyReport(signal, {
      reportName: "RPT_MAIN_ORGHOLD",
      columns: cols,
      filter: `(ORG_TYPE="${orgType}")`,
      sortColumns: "REPORT_DATE,HOLD_VALUE",
      sortTypes: "-1,-1",
      pageSize: "10",
      pageNumber: "1",
    });
  const [total, fund] = await Promise.all([query("00"), query("01")]);
  const mapRows = (rows: Record<string, unknown>[]) =>
    rows
      .filter((r) => asNum(r.HOLD_VALUE) !== null)
      .map((r) => ({
        code: String(r.SECURITY_CODE ?? ""),
        name: String(r.SECURITY_NAME_ABBR ?? ""),
        holders: asNum(r.HOULD_NUM),
        value: asNum(r.HOLD_VALUE) as number,
        freeRatio: asNum(r.FREESHARES_RATIO),
        changeShares: asNum(r.HOLDCHA_NUM),
      }));
  const reportDate = String(total[0]?.REPORT_DATE ?? fund[0]?.REPORT_DATE ?? "").slice(0, 10);
  if (!reportDate || total.length === 0) return null;
  return { reportDate, totalTop: mapRows(total), fundTop: mapRows(fund) };
}

// 机构席位动向：龙虎榜「机构专用」席位最新交易日净买/净卖（去重后按股聚合）
async function fetchInstSeatsRaw(signal: AbortSignal) {
  const cols = "SECURITY_CODE,TRADE_DATE,BUY,SELL,NET,CLOSE_PRICE,CHANGE_RATE";
  const query = (reportName: string, sortTypes: string) =>
    eastmoneyReport(signal, {
      reportName,
      columns: cols,
      filter: '(OPERATEDEPT_NAME="机构专用")',
      sortColumns: "TRADE_DATE,NET",
      sortTypes,
      pageSize: "200",
      pageNumber: "1",
    });
  const [buyRows, sellRows] = await Promise.all([
    query("RPT_BILLBOARD_DAILYDETAILSBUY", "-1,-1"),
    query("RPT_BILLBOARD_DAILYDETAILSSELL", "-1,1"),
  ]);
  const date =
    String(buyRows[0]?.TRADE_DATE ?? sellRows[0]?.TRADE_DATE ?? "").slice(0, 10) || null;
  const aggregate = (rows: Record<string, unknown>[]) => {
    const seen = new Set<string>();
    const byCode = new Map<string, z.infer<typeof instSeatRowSchema>>();
    for (const r of rows) {
      if (!date || String(r.TRADE_DATE ?? "").slice(0, 10) !== date) continue;
      const code = String(r.SECURITY_CODE ?? "");
      const buy = asNum(r.BUY) ?? 0;
      const sell = asNum(r.SELL) ?? 0;
      const net = asNum(r.NET) ?? buy - sell;
      const dedupeKey = `${code}|${buy}|${sell}|${net}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const cur = byCode.get(code) ?? {
        code,
        name: code,
        net: 0,
        buy: 0,
        sell: 0,
        close: asNum(r.CLOSE_PRICE),
        changePct: asNum(r.CHANGE_RATE),
      };
      cur.net += net;
      cur.buy += buy;
      cur.sell += sell;
      byCode.set(code, cur);
    }
    return [...byCode.values()];
  };
  return {
    date,
    buy: aggregate(buyRows)
      .filter((r) => r.net > 0)
      .sort((a, b) => b.net - a.net)
      .slice(0, 5),
    sell: aggregate(sellRows)
      .filter((r) => r.net < 0)
      .sort((a, b) => a.net - b.net)
      .slice(0, 5),
  };
}

// 低频源给一个时间预算：超时就先用上一份快照里的值（抓取在后台继续并填充缓存，
// 下一轮刷新自然换上新值），不让慢源拖住整页行情。无旧值时不限时等它。
function withBudget<T>(p: Promise<T>, budgetMs: number, fallback: T): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), budgetMs)),
  ]);
}

async function fetchAll(signal: AbortSignal, prev: Payload | null): Promise<Payload> {
  const codes = INSTRUMENTS.map((i) => i.code).join(",");
  const HOUR = 60 * 60 * 1000;
  const BUDGET = 2500;
  const prevHistory =
    prev?.history ?? HISTORY_SERIES.map((s) => ({ code: s.code, name: s.name, points: [] }));
  const prevBillboard = {
    date: prev?.billboardDate ?? null,
    buy: prev?.billboardBuy ?? [],
    sell: prev?.billboardSell ?? ([] as z.infer<typeof billboardRowSchema>[]),
    names: Object.fromEntries(
      [...(prev?.billboardBuy ?? []), ...(prev?.billboardSell ?? [])].map((r) => [
        r.code,
        r.name,
      ]),
    ) as Record<string, string>,
  };
  const prevSectors = { up: prev?.sectorsUp ?? [], down: prev?.sectorsDown ?? [] };
  const prevNews = prev?.news ?? [];
  const prevTreasury = prev?.treasury ?? null;
  const prevOrgHold = prev?.orgHold ?? null;
  const prevInstSeats = prev?.instSeats ?? { date: null, buy: [], sell: [] };
  const [quoteText, history, billboard, sectors, news, treasury, orgHold, instSeatsRaw] =
    await Promise.all([
      fetchText(`https://hq.sinajs.cn/list=${codes}`, signal, true),
      withBudget(
        cached(
          "history",
          10 * 60 * 1000,
          () => Promise.all(HISTORY_SERIES.map((s) => fetchHistory(s, signal))),
          prevHistory,
        ),
        prev ? BUDGET : 60_000,
        prevHistory,
      ),
      withBudget(
        cached("billboard", 30 * 60 * 1000, () => fetchBillboard(signal), prevBillboard),
        prev ? BUDGET : 60_000,
        prevBillboard,
      ),
      withBudget(
        fetchSectors(signal).catch(() => prevSectors),
        prev ? BUDGET : 60_000,
        prevSectors,
      ),
      withBudget(
        cached("news", 5 * 60 * 1000, () => fetchNews(signal), prevNews),
        prev ? BUDGET : 60_000,
        prevNews,
      ),
      withBudget(
        cached("treasury", 6 * HOUR, () => fetchTreasury(signal), prevTreasury),
        prev ? BUDGET : 60_000,
        prevTreasury,
      ),
      withBudget(
        cached("orgHold", 12 * HOUR, () => fetchOrgHold(signal), prevOrgHold),
        prev ? BUDGET : 60_000,
        prevOrgHold,
      ),
      withBudget(
        cached("instSeats", 30 * 60 * 1000, () => fetchInstSeatsRaw(signal), prevInstSeats),
        prev ? BUDGET : 60_000,
        prevInstSeats,
      ),
    ]);
  // 机构席位只有代码，用龙虎榜名单补股票名
  const nameByCode = new Map(Object.entries(billboard.names));
  const withNames = (rows: z.infer<typeof instSeatRowSchema>[]) =>
    rows.map((r) => ({
      ...r,
      name: nameByCode.get(r.code) ?? (r.name !== r.code ? r.name : r.code),
    }));
  const instSeats = {
    date: instSeatsRaw.date,
    buy: withNames(instSeatsRaw.buy),
    sell: withNames(instSeatsRaw.sell),
  };
  const fields = parseSinaQuotes(quoteText);
  const quotes = INSTRUMENTS.map((inst) => quoteFromFields(inst, fields.get(inst.code)));
  if (!quotes.some((q) => q.price !== null)) {
    throw new Error("行情源未返回有效数据，请稍后重试");
  }
  return {
    quotes,
    history,
    billboardDate: billboard.date,
    billboardBuy: billboard.buy,
    billboardSell: billboard.sell,
    sectorsUp: sectors.up,
    sectorsDown: sectors.down,
    news,
    treasury,
    orgHold,
    instSeats,
    summary: buildSummary(quotes, billboard, sectors, treasury, orgHold),
  };
}

// 每日汇总：只用抓到的真实数字拼结论句，不荐股、不给买卖点。
function buildSummary(
  quotes: Quote[],
  billboard: { date: string | null; buy: z.infer<typeof billboardRowSchema>[] },
  sectors: { up: z.infer<typeof sectorSchema>[] },
  treasury: z.infer<typeof treasurySchema> | null,
  orgHold: z.infer<typeof orgHoldSchema> | null,
) {
  const q = (code: string) => quotes.find((x) => x.code === code);
  const f = (v: number | null | undefined, d = 2) =>
    v === null || v === undefined ? "—" : v.toFixed(d);
  const p = (v: number | null | undefined) =>
    v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
  const sh = q("s_sh000001");
  const sz = q("s_sz399001");
  const cy = q("s_sz399006");
  const ndx = q("int_nasdaq");
  const qqq = q("gb_qqq");
  const nvda = q("gb_nvda");
  const gc = q("hf_GC");
  const au = q("nf_AU0");
  const fx = q("fx_susdcny");
  const topSector = sectors.up[0];
  const topBillboard = billboard.buy[0];
  const date = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).format(new Date());
  return {
    date,
    lines: [
      {
        title: "A股",
        text: `上证指数 ${f(sh?.price)}（${p(sh?.changePct)}），深证成指 ${f(sz?.price)}（${p(sz?.changePct)}），创业板指 ${f(cy?.price)}（${p(cy?.changePct)}）。${
          topSector ? `行业板块领涨：${topSector.name} ${p(topSector.changePct)}。` : ""
        }${
          topBillboard
            ? `龙虎榜净买入居前：${topBillboard.name} ${(topBillboard.net / 1e8).toFixed(2)}亿元${billboard.date ? `（${billboard.date}）` : ""}。`
            : ""
        }`,
      },
      {
        title: "纳斯达克",
        text: `纳斯达克指数 ${f(ndx?.price)}（${p(ndx?.changePct)}），纳指100 ETF QQQ ${f(qqq?.price)} 美元（${p(qqq?.changePct)}），英伟达 ${f(nvda?.price)} 美元（${p(nvda?.changePct)}）。`,
      },
      {
        title: "黄金",
        text: `纽约黄金 ${f(gc?.price)} 美元/盎司（${p(gc?.changePct)}），沪金主力 ${f(au?.price)} 元/克（${p(au?.changePct)}），美元/人民币 ${f(fx?.price, 4)}。`,
      },
      ...(treasury
        ? [
            {
              title: "美债",
              text: `10年期收益率 ${f(treasury.points.find((x) => x.label === "10年")?.yieldPct)}%，2年期 ${f(treasury.points.find((x) => x.label === "2年")?.yieldPct)}%，10Y-2Y利差 ${treasury.spread10y2yBp ?? "—"}bp（美国财政部 ${treasury.date} 日频数据）。`,
            },
          ]
        : []),
      ...(orgHold?.fundTop[0]
        ? [
            {
              title: "机构持股",
              text: `${orgHold.reportDate} 报告期，基金持股市值居前：${orgHold.fundTop[0].name} ${(orgHold.fundTop[0].value / 1e8).toFixed(0)}亿元（${orgHold.fundTop[0].holders ?? "—"}家基金持有，季度披露）。`,
            },
          ]
        : []),
    ],
  };
}

// 并发刷新去重：页面轮询、手动刷新、后台触发撞在一起时只抓一份。
let refreshInFlight: Promise<unknown> | null = null;

function refreshMarketData(ctx: Ctx) {
  if (refreshInFlight) return refreshInFlight;
  const run = (async () => {
    const db = ctx.db<typeof schema>();
    const [row] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
    let prev: Payload | null = null;
    if (row) {
      try {
        prev = payloadSchema.parse(JSON.parse(row.payload));
      } catch {
        prev = null;
      }
    }
    return refreshData(ctx, REFRESH_KEY, {
      label: "行情",
      fetch: (signal) => fetchAll(signal, prev),
      save: async (payload) => {
        const now = new Date();
        await db
          .insert(schema.snapshot)
          .values({ id: 1, payload: JSON.stringify(payload), fetchedAt: now })
          .onConflictDoUpdate({
            target: schema.snapshot.id,
            set: { payload: JSON.stringify(payload), fetchedAt: now },
          });
      },
    });
  })();
  refreshInFlight = run;
  const clear = () => {
    if (refreshInFlight === run) refreshInFlight = null;
  };
  run.then(clear, clear);
  return run;
}

async function readMarket(ctx: Ctx): Promise<z.infer<typeof marketResponse>> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
  const watchRows = await db
    .select()
    .from(schema.watchlist)
    .orderBy(asc(schema.watchlist.id));

  // 自选行情现查（不入快照），失败则价格为空、保留名称
  let watch: z.infer<typeof watchQuoteSchema>[] = watchRows.map((w) => ({
    id: w.id,
    code: w.code,
    name: w.name,
    price: null,
    changePct: null,
  }));
  if (watchRows.length > 0) {
    try {
      // 自选报价缓存15秒并限时3秒，不让它拖住整页返回
      const cacheKey = `watch:${watchRows.map((w) => w.code).join(",")}`;
      const text = await cached(
        cacheKey,
        15 * 1000,
        () =>
          fetchText(
            `https://hq.sinajs.cn/list=${watchRows.map((w) => w.code).join(",")}`,
            AbortSignal.timeout(3000),
            true,
          ),
        "",
      );
      if (!text) throw new Error("自选行情暂缺");
      const fields = parseSinaQuotes(text);
      watch = watchRows.map((w) => {
        const f = fields.get(w.code);
        let price: number | null = null;
        let changePct: number | null = null;
        if (f) {
          if (w.code.startsWith("gb_")) {
            price = num(f[1]);
            changePct = num(f[2]);
          } else {
            // A股全字段：名称,开盘,昨收,现价,最高,最低,...
            price = num(f[3]);
            const prev = num(f[2]);
            changePct =
              price !== null && prev !== null && prev !== 0
                ? ((price - prev) / prev) * 100
                : null;
          }
        }
        return { id: w.id, code: w.code, name: w.name, price, changePct };
      });
    } catch {
      // 保留空价格
    }
  }

  let data: Payload | null = null;
  if (row) {
    try {
      data = payloadSchema.parse(JSON.parse(row.payload));
    } catch {
      data = null;
    }
  }
  return {
    data,
    fetchedAt: row ? row.fetchedAt.toISOString() : null,
    stale: !row || Date.now() - row.fetchedAt.getTime() > STALE_MS,
    watch,
    status: await refreshStatus(ctx, REFRESH_KEY),
  };
}

export const Actions = {
  getMarket: defineAction({
    description:
      "读取A股、纳斯达克、黄金综合行情快照（含走势、龙虎榜、板块、美债收益率、机构持股、快讯与自选）；有旧快照时立即返回、过期则后台刷新不阻塞页面，低频数据按披露频率缓存。",
    request: z.object({}),
    response: marketResponse,
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      if (!row) {
        // 从没抓到过行情才等待首抓；之后永远先给旧快照、后台更新
        await refreshMarketData(ctx).catch(() => undefined);
      } else if (Date.now() - row.fetchedAt.getTime() > STALE_MS) {
        void refreshMarketData(ctx).catch(() => undefined);
      }
      return readMarket(ctx);
    },
  }),

  refreshMarket: defineAction({
    description: "立即重新抓取全部行情（新浪、东财、美国财政部）并更新快照。",
    request: z.object({}),
    response: marketResponse,
    async handler(ctx) {
      await refreshMarketData(ctx).catch(() => undefined);
      ctx.invalidateQueries();
      return readMarket(ctx);
    },
  }),

  addWatch: defineAction({
    description:
      "添加自选：输入6位A股代码（如600519）或美股代码（如NVDA），校验行情源有此品种后保存。",
    request: z.object({
      input: z.string().trim().min(1).max(12),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const raw = args.input.trim().toUpperCase();
      let code: string | null = null;
      if (/^\d{6}$/.test(raw)) {
        const head = raw[0];
        code = head === "6" || head === "9" ? `sh${raw}` : `sz${raw}`;
      } else if (/^[A-Z.]{1,6}$/.test(raw)) {
        code = `gb_${raw.toLowerCase()}`;
      }
      if (!code) {
        return { ok: false, message: "请输入6位A股代码或美股字母代码，如 600519 / NVDA" };
      }
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.watchlist)
        .where(eq(schema.watchlist.code, code));
      if (existing.length > 0) return { ok: false, message: "已在自选里了" };

      let name: string | null = null;
      try {
        const text = await fetchText(
          `https://hq.sinajs.cn/list=${code}`,
          AbortSignal.timeout(8000),
          true,
        );
        const f = parseSinaQuotes(text).get(code);
        if (f && f[0] && num(code.startsWith("gb_") ? f[1] : f[3]) !== null) {
          name = code.startsWith("gb_") ? `${f[0]} ${raw}` : `${f[0]} ${raw}`;
        }
      } catch {
        name = null;
      }
      if (!name) return { ok: false, message: `没查到 ${raw} 的行情，检查代码再试` };
      await db.insert(schema.watchlist).values({ code, name });
      ctx.invalidateQueries();
      return { ok: true, message: `已添加 ${name}` };
    },
  }),

  removeWatch: defineAction({
    description: "从自选中移除一个品种。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.watchlist).where(eq(schema.watchlist.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
