# Data Plan

## Context provenance
- `做一个金融网站` / `A股+纳斯达克+黄金综合站` (verbatim request; 三大板块结构)
- `明天把A股纳斯达克黄金的行情每天发一个报告给我发邮箱` (parent conversation; 每日早间刷新)
- 参考站 https://guanlan-stock-82167.determinedghost5.chatgpt.site 借鉴信息架构（龙虎榜/板块/快讯），不抄文案代码；其数据为2026-12-18历史快照，本站每日自动更新、注明日期来源；只整理行情研究，不荐股、不给买卖点、不承诺收益 (build input handoff)

## Tested sources
### 新浪行情 hq.sinajs.cn (fetch + Referer, GBK解码)
**Used by**: refreshMarket/getMarket/addWatch
**Test command**: `curl -s 'https://hq.sinajs.cn/list=s_sh000001,s_sz399001,s_sz399006,hf_GC,hf_XAU,int_nasdaq' -H 'Referer: https://finance.sina.com.cn'`
**Sample output**: 上证3562.5017 +0.25%、深证10317.81 +0.42%、创业板2199.48 +0.23%、纽约金3563.785(昨收3603.1)、伦敦金3551.15、纳指22484.07 +0.44%；另测沪深300/科创50/上证50、白银/原油、gb_qqq/gb_spy/gb_nvda/gb_aapl、fx_susdcny 6.671、nf_AU0沪金主力765.70(昨结776.02)、nf_AG0沪银9816 全部真实返回。
**Processing**: 按前缀 s_/hf_/gb_/int_/fx_/nf_ 解析字段；涨跌幅用现价与昨收/昨结计算。

### 新浪K线
**Used by**: refreshMarket 走势图
**Test command**: `curl -s 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=5'`
**Sample output**: [{day:2026-12-29,open:3554.258,high:3568.846,low:3547.257,close:3562.502}]
**Processing**: A股指数 datalen=250；美股 stock.finance.sina.com.cn US_MinKService.getDailyK 截近250条；黄金 stock2.finance.sina.com.cn GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=GC 截近250条；剥JSONP包装。

### 东方财富数据中心 龙虎榜 datacenter-web.eastmoney.com
**Used by**: refreshMarket 龙虎榜板块
**Test command**: `curl -s 'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_DAILYBILLBOARD_DETAILSNEW&columns=SECURITY_CODE,SECURITY_NAME_ABBR,TRADE_DATE,CLOSE_PRICE,CHANGE_RATE,BILLBOARD_NET_AMT,BILLBOARD_BUY_AMT,BILLBOARD_SELL_AMT&sortColumns=TRADE_DATE,SECURITY_CODE&sortTypes=-1,1&pageSize=5&pageNumber=1&source=WEB&client=WEB'`
**Sample output**: 2026-12-29 中国长城 净买390499753.9、深深房A 净卖-17409918.46 等真实行
**Processing**: 拉最新交易日多页(约300行)按代码聚合净买额，取净买前10/净卖前10，标注交易日期与来源。非实时，盘后数据。

### 新浪行业板块 vip.stock.finance.sina.com.cn/q/view/newSinaHy.php
**Used by**: refreshMarket 板块涨跌
**Test command**: `curl -s 'https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php'`
**Sample output**: 玻璃行业 -0.46%、船舶制造 +0.66%、传媒娱乐 +0.48% 含领涨股字段
**Processing**: 解析全部行业，涨幅前8/跌幅前8，含领涨股名与涨幅。

### 新浪财经滚动新闻 feed.mix.sina.com.cn
**Used by**: refreshMarket 快讯
**Test command**: `curl -s 'https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&num=5&page=1'`
**Sample output**: result.status.code=0, data含title/url/ctime
**Processing**: 前12条标题+时间+原链接。

### 美国财政部每日票面收益率曲线 home.treasury.gov yield.xml
**Used by**: refreshMarket 美债板块（6小时缓存，日频非实时）
**Test command**: `curl -sL 'https://home.treasury.gov/sites/default/files/interest-rates/yield.xml'`
**Sample output**: 2026-12-01 1月4.30%、2年4.84%、10年5.06%、30年5.41%；当月全部交易日，含MARKET CLOSED行需跳过。
**Processing**: 解析NEW_DATE与BC_*期限字段，最新日曲线+与上一交易日bp变化+10Y-2Y利差，标日期。

### 东方财富机构持仓 RPT_MAIN_ORGHOLD
**Used by**: refreshMarket 机构持股板块（12小时缓存，季度披露非实时）
**Test command**: datacenter-web.eastmoney.com reportName=RPT_MAIN_ORGHOLD filter=(ORG_TYPE="00") sortColumns=REPORT_DATE,HOLD_VALUE
**Sample output**: 2026-09-30报告期 机构汇总: 工商银行452家 市值2.12万亿 占流通94.88%；基金(01): 中际旭创2429家 1710亿。
**Processing**: 机构汇总与基金各取持股市值前十，含家数/占流通比/较上期增减股数，标报告期。

### 东方财富龙虎榜机构席位 RPT_BILLBOARD_DAILYDETAILSBUY/SELL
**Used by**: refreshMarket 机构席位动向（30分钟缓存，盘后披露）
**Test command**: 同上 filter=(OPERATEDEPT_NAME="机构专用") sortColumns=TRADE_DATE,NET
**Sample output**: 2026-12-29 机构净买入居前000837 +8810万；净卖出居前688561 -8323万。
**Processing**: 最新交易日去重(同股同额重复行)后按股聚合，净买/净卖前五，股票名由龙虎榜名单补。

## Rejected approaches
- ctx.tool.finance_ticker 查A股指数: matched=none；^IXIC/GC=F被拒。新浪一站覆盖三市场。
- 东财 push2.eastmoney.com: 实测502。
- 美债收益率(东财RPTA_WEB_TREASURYYIELD): 字段为EMG编码、期限映射无法确证，改用美国财政部官方日频曲线（见上）。
- 纳斯达克官网 institutional-holdings API: 实测超时，机构持股改用东财A股机构持仓+机构席位（见上）。

## Long-term data behavior
- **Refresh policy**: 实时更新——页面打开每30秒轮询；先显旧快照、后台刷新（stale-while-revalidate，2026-12-31修卡顿：此前快照>45秒时getMarket同步等全部数据源冷抓约8-9秒首屏空白）：getMarket有快照立即返回并标stale，过期时服务端后台触发+页面调refreshMarket（并发去重、失败60秒节流），只有从未抓到才等待首抓；低频源2.5秒预算超时先用旧快照值、后台继续填充缓存；自选报价15秒缓存+3秒限时。显示最后更新时间与A股/美股交易状态（按时段判断，休市显示最新收盘）；低频数据内存缓存防限流（K线10分钟、快讯5分钟、龙虎榜/机构席位30分钟、美债6小时、机构持股12小时）并标日期，不假装实时；手动刷新；每日早间Asia/Shanghai定时刷新。失败保留旧快照+状态行，绝不编造。
- **Growth**: snapshot单行JSON(行情+K线+龙虎榜+板块+快讯)覆盖更新；watchlist用户自选行。
- **Ordering**: 板块内预置顺序；龙虎榜按净买额；自选按添加顺序。
- **Time semantics**: 显示抓取时间(Asia/Shanghai)、龙虎榜交易日期、数据来源与延迟提示；页脚注明只整理行情、不构成投资建议。

## Imagery
无图片槽位：行情终端以数字与走势图为核心。
