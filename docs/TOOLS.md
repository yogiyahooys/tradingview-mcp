# Tool catalog

129 tools. Generated from the code by `npm run docs`: do not edit by hand.

"Account" says whether the tool needs a connected TradingView account. Every argument is described in the tool's JSON schema, which MCP clients show.

## Account & connection

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_session_status` | Shows whether the server is connected to a TradingView account (and which one, its plan), where the session comes from, and whether it is read-only. Call this first if account tools fail. | no | read | – |
| `tv_set_session` | Connects the server to a TradingView account using the browser cookies "sessionid" and "sessionid_sign" (DevTools > Application > Cookies > tradingview.com). Overrides the server's environment session until tv_logout. Prefer setting TV_SESSIONID / TV_SESSIONID_SIGN on the server so cookies never pass through chat. | no | changes account | **sessionid**, sessionidSign |
| `tv_login` | Signs in to TradingView with a username/email and password and keeps the session. Fails when TradingView asks for a CAPTCHA or 2FA code: then use tv_set_session with browser cookies instead. Prefer the TV_USERNAME / TV_PASSWORD server settings so the password never passes through chat. | no | changes account | **username**, **password**, remember |
| `tv_logout` | Forgets a session set with tv_set_session / tv_login. A session configured in the server environment stays in use. | no | changes account | – |
| `tv_my_profile` | Your account: username, plan, followers, reputation, bio, social links, privacy settings. | **yes** | read | – |
| `tv_update_profile` | Edits your public profile (Settings > Public profile): bio, website and social links, online status visibility, private chat invites. | **yes** | changes account | bio, website, twitter, youtube, facebook, instagram, showOnlineStatus, blockPrivateChatInvites |
| `tv_notifications` | Your notifications (the bell): comments, mentions, boosts, new followers, script access — or "following": new posts from people you follow. Optionally marks them as read. | **yes** | read | feed, only, markRead, cursor |
| `tv_reputation_history` | Reputation points you received (or gave): who boosted which of your ideas/scripts/comments, by day. | **yes** | read | direction |

## Market data

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_search_symbols` | Search TradingView symbols (stocks, ETFs, crypto, forex, futures, indices, bonds, economic data, options) by ticker, name, ISIN or CUSIP, like the symbol search box. Returns exchange-qualified ids ("NASDAQ:AAPL") to use with every other tool. | no | read | **query**, type, exchange, country, limit, offset |
| `tv_get_quotes` | Current quote for one or more symbols from TradingView's live feed: last price, change, change %, bid/ask, day open/high/low, volume, previous close, market status, plus fundamentals the feed includes (market cap, P/E, EPS, dividend yield, beta, sector, industry). Data is real-time or delayed depending on the exchange and the account's data subscriptions. | optional | read | **symbols**, fields, extendedHours |
| `tv_get_candles` | Historical and latest OHLCV bars for any symbol and timeframe (seconds to months), exactly as the chart shows them. Supports Heikin Ashi, Renko, Line Break, Kagi, Point & Figure and Range chart types, extended hours, dividend adjustment, currency conversion and back-adjusted continuous futures. Use count for the most recent bars or from/to for a date range. | optional | read | **symbol**, timeframe, count, from, to, chartType, chartInputs, extendedHours, adjustment, backAdjustment, currency, timezone, format |
| `tv_get_symbol_info` | Full metadata of a symbol as the chart resolves it: name, description, exchange, type, currency, timezone, trading session hours, tick size (pricescale/minmov), sector/industry, ISIN, available timeframes, data delay and more. | optional | read | **symbol** |
| `tv_get_technical_ratings` | TradingView's Technicals gauge for a symbol: the summary, moving-averages and oscillators ratings (STRONG_BUY…STRONG_SELL) on every timeframe, plus the underlying indicator values (RSI, Stochastic, CCI, ADX, AO, Momentum, MACD, Williams %R, Ultimate Oscillator, EMA/SMA 10-200, Ichimoku, VWMA, Hull MA) and classic pivot points. | no | read | **symbol**, timeframes, details |
| `tv_get_fundamentals` | Fundamental data shown on TradingView symbol pages, grouped: overview (sector, employees, website), valuation (P/E, P/S, P/B, EV/EBITDA), income, margins, returns (ROE/ROA/ROIC), balance sheet, cash flow, dividends, earnings (EPS/revenue actual vs estimate, next date), analyst ratings and price targets, performance, and up to 20 years of annual/quarterly history. Works for many symbols at once. | no | read | **symbols**, groups, extraColumns |
| `tv_compare_symbols` | Side-by-side comparison of several symbols (any asset class): price, change, performance over 1W…All-time, volatility, volume, market cap, valuation and technical rating — like adding comparison symbols to a chart. | no | read | **symbols**, columns |
| `tv_get_options_chain` | Options chain of an underlying (US equities/ETFs/indices via OPRA and other supported markets): strikes, expirations, calls/puts, bid/ask, last, volume, implied volatility and Greeks (delta, gamma, theta, vega, rho), theoretical price. Without expiration it lists the available expirations first. | no | read | **underlying**, expiration, type, minStrike, maxStrike, limit |
| `tv_get_futures_contracts` | All listed contract months of a futures root (e.g. "CME_MINI:ES1!" or "NYMEX:CL1!"), with expiration details, as in the chart's contract switcher. | no | read | **symbol** |
| `tv_macro_indicator` | Economic indicator values for every country (the Macro maps / economics pages): e.g. GDP, IRYY (inflation YoY), INTR (interest rate), UR (unemployment rate), GDG (government debt to GDP), GDPYY, GDPPC, CPI, BOT, CA, POP, M2, etc. Latest values ranked, or a history for some countries. For a single country's full series use tv_get_candles on "ECONOMICS:<CC><CODE>" (e.g. "ECONOMICS:USIRYY"). | no | read | **indicator**, countries, history, limit |

## Screeners

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_screener_scan` | TradingView Stock / ETF / Crypto / Forex / Futures / Bond / CFD screener with any filters, columns and sorting — the full power of the screener page. Markets: a country (america, uk, india, germany… see tv_screener_markets) or an asset class (crypto, coin, forex, futures, bond, cfd, options, economics2). Columns and filters use scanner field names (≈3,800 per market: price, performance, technicals on any timeframe like "RSI\|60", fundamentals, dividends, earnings, analyst ratings — find them with tv_screener_fields). Example filters: [{"left":"market_cap_basic","operation":"greater","right":1e10},{"left":"RSI","operation":"less","right":30},{"left":"sector","operation":"equal","right":"Technology"},{"left":"type","operation":"equal","right":"stock"}]. Timeframe suffixes: "RSI\|15", "change\|60", "Recommend.All\|1W". | optional | read | market, columns, filters, filter2, sortBy, sortOrder, symbols, types, preset, limit, offset |
| `tv_screener_fields` | Lists the fields (columns/filters) available in a screener market, with their type (number, percent, price, text, bool, time…) and allowed values for text fields. Search by substring, e.g. "dividend", "RSI", "revenue", "Perf.", "earnings". | no | read | market, search, type, limit |
| `tv_screener_markets` | Lists the screener markets: asset-class screeners (crypto, coin, forex, futures, bond, cfd, options, economics2) and every country stock market. | no | read | – |
| `tv_market_movers` | Ranked lists like TradingView's "Markets" pages: top gainers, losers, most active, unusual volume, most volatile, gap up/down, 52-week / all-time highs and lows, pre-market and after-hours movers, largest companies, overbought/oversold (RSI), high dividend — for stocks of any country, ETFs, or crypto. | no | read | **kind**, market, assetType, minMarketCap, minPrice, minVolume, limit |
| `tv_sector_performance` | Stock heatmap data: market-cap-weighted performance of every sector or industry of a market over a period (today, week, month, 3M, 6M, YTD, year), with the biggest constituents of each group. | no | read | market, groupBy, period, universe, topConstituents |
| `tv_screener_saved_screens` | Your saved screener screens (the screen menu of the Stock/ETF/Crypto/Forex/Bond screeners) with their filters, markets and sort. Run a screen's conditions with tv_screener_scan. | **yes** | read | screener, id |
| `tv_screener_screen_manage` | Manages saved screener screens: create a screen from a full definition (same shape tv_screener_saved_screens returns with an id), update its filters, rename, copy, share by link, favorite, or delete (confirm: true). | **yes** | deletes / overwrites (needs `confirm`) | **action**, screener, id, title, filters, markets, sortColumn, sortDirection, confirm |
| `tv_pine_screener` | Runs the Pine Screener: computes an indicator (one of your saved/favorite scripts, or a community/built-in one) on every symbol of an index or one of your watchlists, and filters on its plot values (e.g. RSI below 30, an alertcondition that fired). Needs a plan that includes Pine Screener. | **yes** | read | **indicator**, inputs, timeframe, universe, filters, sortBy, sortOrder, limit |

## Calendars

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_earnings_calendar` | Upcoming and recent earnings reports (the Earnings calendar): date, time of day (before open / after close), EPS estimate vs reported, surprise %, revenue estimate vs reported, market cap. Filter by date range, market and size, or by symbols. | no | read | from, to, markets, symbols, minMarketCap, limit |
| `tv_dividends_calendar` | Upcoming dividends (the Dividends calendar): ex-dividend date, payment date, amount, yield, frequency. Filter by date range, market, size or symbols. | no | read | from, to, market, symbols, minMarketCap, minYield, limit |
| `tv_ipo_calendar` | Upcoming and recent IPOs (the IPO calendar): offer date, price range, offer price, shares offered, deal size, market cap, performance since IPO. | no | read | from, to, market, limit |
| `tv_economic_calendar` | Macro events (the Economic calendar): GDP, CPI, jobs, central bank rates, PMIs… with actual, forecast and previous values, importance, country and period. Filter by date range, countries and minimum importance. | no | read | from, to, countries, minImportance, limit |

## News

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_news_headlines` | News flow headlines, like the News page / a symbol's News tab: filter by symbols, market, country, provider, sector, corporate activity (earnings, dividends, IPO…), economic category and priority (flash, important, top stories). Use tv_news_story to read one. | no | read | symbols, market, country, provider, priority, corporateActivity, economicCategory, sector, language, search, limit |
| `tv_news_story` | Full text of a news story by id (from tv_news_headlines) or its tradingview.com/news/… URL. | no | read | **id**, language |
| `tv_news_top_stories` | The top stories / key-facts feed TradingView shows on a symbol's overview page. | no | read | **symbol**, language, limit |
| `tv_news_filters` | The values tv_news_headlines accepts for each filter (providers, markets, countries, sectors, corporate activities, economic categories, priorities, languages). | no | read | language |

## Indicators & backtesting

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_search_indicators` | Search the Indicators dialog: TradingView built-ins (RSI, MACD, Bollinger Bands, Volume Profile…), and community scripts (indicators and strategies). Returns script ids (STD;…, PUB;…) for tv_get_indicator_values, tv_run_strategy_backtest and tv_pine_get_source. | no | read | **query**, limit |
| `tv_get_indicator_info` | Describes an indicator or strategy (built-in STD;…, community PUB;…, or your USER;… script): its inputs with defaults/options, plots, overlay flag and kind. | optional | read | **indicator**, version |
| `tv_get_indicator_values` | Computes any indicator on TradingView's servers exactly as it appears on the chart, and returns its plot values per bar. Works with built-ins by name ("RSI", "MACD", "Bollinger", "VWAP", "Supertrend"…) or id ("STD;RSI"), community scripts (PUB;…), your own saved scripts (USER;…), and basic studies ("Volume@tv-basicstudies-241"). Pine scripts need a connected account. | optional | read | **indicator**, version, **symbol**, timeframe, count, inputs, to, lastValues, includeDrawings |
| `tv_run_strategy_backtest` | Runs a Pine strategy on TradingView's servers — like the Strategy Tester tab — and returns the performance summary (net profit, win rate, profit factor, max drawdown, Sharpe/Sortino…), the list of trades and the equity curve. Accepts a strategy id (built-in "STD;Supertrend%Strategy", community PUB;…, your USER;…) with input overrides. To backtest your own code without saving it, use tv_pine_run. Needs a connected account. | **yes** | read | **strategy**, version, **symbol**, timeframe, count, inputs, to, tradesLimit |

## Pine Script

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_pine_run` | Compiles any Pine Script source (indicator or strategy, v4–v6) and runs it on a symbol on TradingView's servers, without saving it — like "Add to chart" from the Pine Editor. Returns plot values, drawings and, for strategies, the full backtest report. Compile errors come back with line numbers. Needs a connected account. | **yes** | read | **source**, **symbol**, timeframe, count, inputs, to, lastValues, includeDrawings, tradesLimit |
| `tv_pine_compile` | Compiles Pine Script on TradingView's server without saving or running it, like the Pine Editor: returns whether it compiles, every error and warning with line/column, and the script's kind, inputs and plots. Works without an account. | no | read | **source** |
| `tv_pine_convert_version` | Converts Pine Script source to a newer language version (e.g. v4/v5 → v6) with TradingView's official converter, like the editor's "Convert code" action. | **yes** | read | **source**, toVersion |
| `tv_pine_list_scripts` | Lists the Pine scripts saved in your account (Pine Editor > Open > My scripts): id, name, version, kind, last modified. | **yes** | read | search, includeSource |
| `tv_pine_list_builtins` | Lists TradingView's built-in Pine indicators and strategies (Indicators dialog > Technicals), with their ids. Filter by kind or name. | no | read | kind, category, search |
| `tv_pine_get_source` | Reads the Pine source of a script: your own scripts (any version) and open-source community scripts. Protected and invite-only scripts return an error. | optional | read | **id**, version |
| `tv_pine_versions` | Lists the saved versions of one of your Pine scripts (Pine Editor > Version history). | **yes** | read | **id**, limit |
| `tv_pine_save_new` | Saves Pine source as a new script in your account (Pine Editor > Save). The script name comes from indicator()/strategy() unless "name" is given. Returns the new USER;… id. Fails with compile errors if the code does not compile. | **yes** | changes account | **source**, name, allowOverwrite |
| `tv_pine_update` | Saves a new version of one of your scripts with new source code (Pine Editor > Save on an existing script). Previous versions stay in the version history. | **yes** | changes account | **id**, **source**, name |
| `tv_pine_rename` | Renames one of your saved Pine scripts. | **yes** | changes account | **id**, **name** |
| `tv_pine_delete` | Permanently deletes one of your saved Pine scripts with all its versions. Irreversible: confirm with the user first. | **yes** | deletes / overwrites (needs `confirm`) | **id**, **confirm** |
| `tv_pine_access_list` | Manages who can use one of your invite-only published scripts (Manage access): list authorized users, add a user (optionally until a date), change the expiration, or remove a user. | **yes** | changes account | **pineId**, **action**, username, expiration, limit |
| `tv_get_published_script` | Details of a published (community or built-in) script by its PUB;/STD; id, its 8-character page id or its URL: title, author, description, likes, access type, inputs and plots, and the Pine source when it is open-source. | optional | read | **id** |

## Alerts

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_alert_list` | Lists every alert in your account (the Alerts panel): id, symbol, condition, status (active/stopped), message, notifications, last fired, expiration. | **yes** | read | status, symbol |
| `tv_alert_get` | Full definition of one or more alerts (conditions, series, notification settings). | **yes** | read | **alertIds** |
| `tv_alert_create_price` | Creates a price alert like the Create Alert dialog: price crossing / crossing up / crossing down / greater than / less than a value, entering / exiting / inside / outside a channel, or moving up/down by an amount or percent within N bars. Notifications: pop-up, sound, email, mobile push, webhook. | **yes** | changes account | **symbol**, **condition**, value, upperValue, barsCount, timeframe, message, name, trigger, expiration, popup, email, mobilePush, sound, soundDuration, smsOverEmail, webhookUrl |
| `tv_alert_create_indicator` | Creates an alert on an indicator or strategy, like choosing it in the Create Alert dialog: "plot" mode compares one of its plots to a value or price (e.g. RSI crossing down 30); "alertcondition" fires one of the script's alertcondition() rules; "pine_alert" fires on any alert() call; "strategy" fires on the strategy's order fills. Works with built-ins (STD;…), community (PUB;…) and your scripts (USER;…). | **yes** | changes account | **symbol**, **indicator**, inputs, mode, plot, condition, value, upperValue, barsCount, comparePrice, alertConditionId, strategyMode, timeframe, message, name, trigger, expiration, popup, email, mobilePush, sound, soundDuration, smsOverEmail, webhookUrl |
| `tv_alert_create_advanced` | Creates any alert from a raw alert definition, for cases the other create tools do not cover: multi-condition alerts (several conditions AND-ed), drawing (trend line) alerts, watchlist alerts (symbol "WATCHLIST:<id>"), financial-report alerts. Condition format: {type, frequency, resolution, series:[{type:"barset"\|"value"\|"study"\|"line"…}, …]} — read an existing alert with tv_alert_get for examples. | **yes** | changes account | **symbol**, timeframe, **conditions**, message, name, trigger, expiration, popup, email, mobilePush, sound, soundDuration, smsOverEmail, webhookUrl |
| `tv_alert_modify` | Edits an existing alert and restarts it (like Edit alert > Save): change the message, name, level, trigger frequency, expiration or notifications. Only the fields you pass change. | **yes** | changes account | **alertId**, value, upperValue, message, name, trigger, expiration, popup, email, mobilePush, webhookUrl, conditions |
| `tv_alert_stop` | Stops one or more active alerts without deleting them. | **yes** | changes account | **alertIds** |
| `tv_alert_restart` | Restarts (re-activates) one or more stopped or expired alerts. | **yes** | changes account | **alertIds** |
| `tv_alert_clone` | Duplicates one or more alerts (the "Clone" action). | **yes** | changes account | **alertIds** |
| `tv_alert_delete` | Permanently deletes one or more alerts. Confirm with the user first. | **yes** | deletes / overwrites (needs `confirm`) | **alertIds**, **confirm** |
| `tv_alert_log` | The alerts Log: alerts that fired, newest first, with time, symbol, message and the alert that produced them. | **yes** | read | limit, alertId, symbol |
| `tv_alert_log_clear` | Deletes entries from the alerts Log: specific fire ids, or the whole log. | **yes** | deletes / overwrites (needs `confirm`) | fireIds, **confirm** |
| `tv_alert_offline_fires` | Alerts that fired while you were offline and have not been seen yet (the pop-ups you would get when opening TradingView). Optionally marks them as seen. | **yes** | read | markSeen, limit |

## Watchlists

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_watchlist_list` | All your watchlists (custom lists and colored flag lists) with their ids, names, symbol counts and which one is active. | **yes** | read | includeSymbols |
| `tv_watchlist_get` | Symbols of one watchlist (grouped by section when it has sections). Omit the watchlist to get the active one. Add withQuotes for live prices. | **yes** | read | watchlist, flag, sharedId |
| `tv_watchlist_quotes` | A watchlist with price, change, change %, volume and rating for every symbol, like the watchlist panel columns. | **yes** | read | watchlist, flag |
| `tv_watchlist_create` | Creates a new watchlist, optionally with symbols and sections (a "###Section name" entry starts a section). | **yes** | changes account | **name**, symbols, makeActive |
| `tv_watchlist_add_symbols` | Appends symbols (and optional "###Section" separators) to the end of a watchlist. Symbols already in it are skipped. | **yes** | changes account | **watchlist**, **symbols** |
| `tv_watchlist_remove_symbols` | Removes symbols (or "###Section" separators) from a watchlist. | **yes** | changes account | **watchlist**, **symbols** |
| `tv_watchlist_set_symbols` | Replaces the full ordered contents of a watchlist: use it to reorder symbols, regroup sections or sort. Pass every symbol you want to keep. | **yes** | deletes / overwrites (needs `confirm`) | **watchlist**, **symbols**, **confirm** |
| `tv_watchlist_sort` | Sorts the symbols of a watchlist alphabetically (by ticker or by exchange:ticker), within each section. | **yes** | changes account | **watchlist**, by, descending |
| `tv_watchlist_rename` | Renames a watchlist, or a section inside it (pass section). | **yes** | changes account | **watchlist**, **newName**, section |
| `tv_watchlist_update` | Sets a watchlist's description and/or turns link sharing on or off (returns the share link). | **yes** | changes account | **watchlist**, description, shared |
| `tv_watchlist_set_active` | Makes a watchlist the active one (the one shown in the right-hand watchlist panel). | **yes** | changes account | **watchlist** |
| `tv_watchlist_flag` | Color-flags symbols (red, blue, green, orange, purple, cyan, pink), like the flag next to a symbol in the watchlist. A symbol has one flag at a time. Use action "unflag" to remove flags, or "clear_all" to remove every flag in the account. | **yes** | changes account | action, symbols, color |
| `tv_watchlist_delete` | Permanently deletes a watchlist. Confirm with the user first. | **yes** | deletes / overwrites (needs `confirm`) | **watchlist**, **confirm** |

## Chart layouts, drawings & templates

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_chart_list_layouts` | Your saved chart layouts (the "Load layout" list): id, name, symbol, interval, last modified, favorite. | **yes** | read | search, favoritesOnly |
| `tv_chart_get_layout` | What a saved layout contains: each chart's symbol, interval and style, its indicators (with inputs) and its drawings stored in the layout. Set includeRaw to get the full layout JSON (needed to edit it with tv_chart_save_layout). | optional | read | **layout**, includeRaw |
| `tv_chart_save_layout` | Saves a chart layout like "Save layout" / "Rename" / "Make a copy": without layout it creates a new layout (name, symbol, interval); with layout it renames it, changes its description, switches its main symbol and/or interval, or replaces its full content (content from tv_chart_get_layout includeRaw). | **yes** | changes account | layout, name, description, symbol, interval, chartIndex, content |
| `tv_chart_clone_layout` | Makes a copy of one of your layouts ("Make a copy"), or copies someone else's shared/published layout into your account ("Make it mine"). | **yes** | changes account | **layout**, name, fromOtherUser |
| `tv_chart_share_layout` | Turns link sharing of a layout on (anyone with the link can view a read-only copy) or off. | **yes** | changes account | **layout**, **shared** |
| `tv_chart_favorite_layout` | Stars or un-stars a layout in your layouts list. | **yes** | changes account | **layout**, favorite |
| `tv_chart_delete_layout` | Permanently deletes one or more saved chart layouts. Confirm with the user first. | **yes** | deletes / overwrites (needs `confirm`) | **layouts**, **confirm** |
| `tv_chart_get_drawings` | Drawings on a layout (trend lines, horizontal lines, rectangles, Fibonacci, text, …) for a symbol: type, points (time/price), text, color. Set includeRaw for the full objects (needed to edit or copy them with tv_chart_save_drawings). | optional | read | **layout**, symbol, chartId, includeRaw |
| `tv_chart_save_drawings` | Writes drawings to a layout: pass objects keyed by drawing id, in the format tv_chart_get_drawings returns with includeRaw. To edit a drawing, change its points/state and save it under the same id; to add one, copy an existing drawing of the same type under a new id. | **yes** | changes account | **layout**, chartId, **drawings** |
| `tv_chart_delete_drawings` | Removes drawings from a layout: specific drawing ids, or every drawing on a symbol. Confirm with the user first. | **yes** | deletes / overwrites (needs `confirm`) | **layout**, chartId, drawingIds, symbol, **confirm** |
| `tv_study_template_list` | Indicator templates (the "Indicator templates" menu): your own, TradingView's standard ones and fundamentals, with the indicators each applies. | optional | read | kind |
| `tv_study_template_get` | Full content of an indicator template (indicators with their inputs and styles). | optional | read | **id**, standard |
| `tv_study_template_save` | Creates an indicator template, or overwrites one (pass id). content is the template JSON, e.g. from tv_study_template_get. | **yes** | changes account | id, **name**, **content**, indicators, interval |
| `tv_study_template_manage` | Renames, favorites, un-favorites or deletes one of your indicator templates (favorite also works on standard ones). | **yes** | deletes / overwrites (needs `confirm`) | **id**, **action**, name, standard, confirm |
| `tv_drawing_template` | Lists, reads, saves or deletes drawing style templates (the "Template" menu of a drawing's settings) for one drawing tool. | **yes** | deletes / overwrites (needs `confirm`) | **tool**, action, name, content, confirm |

## Community: ideas, Minds, scripts, people, chats

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_ideas_list` | Community trading ideas, like the Ideas pages: popular, recent, trending or editors' picks; filter by symbol, author, market, country, education vs trade ideas, videos, or full-text search. | optional | read | feed, sort, symbol, author, search, type, market, country, videoOnly, language, page, perPage |
| `tv_idea_get` | Full idea (or published script) page: title, author, symbol, direction, full description, tags, updates, likes, comments count, related ideas. Optionally its comments. | optional | read | **id**, includeComments, commentsSort |
| `tv_idea_comments` | Comments on an idea or published script (threaded: parentId/depth). | optional | read | **id**, sort |
| `tv_idea_interact` | Boosts (likes) or un-boosts an idea or published script, or adds it to / removes it from your favorites. | **yes** | changes account | **id**, **action** |
| `tv_idea_comment` | Posts, edits or likes a comment on an idea / published script. Note: TradingView may require a browser CAPTCHA for new comments; if so the tool says so and the comment has to be posted on the website. | **yes** | changes account | **id**, action, text, replyTo, commentId |
| `tv_idea_delete` | Deletes an idea you published. Confirm with the user first. | **yes** | deletes / overwrites (needs `confirm`) | **id**, **confirm** |
| `tv_minds_list` | Short community posts ("Minds") about a symbol, or by a user. Use cursor from the previous result for the next page. | optional | read | symbol, author, language, limit, cursor |
| `tv_mind_get` | One Mind post and its comments. | optional | read | **id**, sort |
| `tv_mind_post` | Publishes a Mind (short post) tagged with symbols, edits or deletes one of yours, hides it, likes/unlikes any Mind, or comments on one. In text, write "$AAPL" (or "NASDAQ:AAPL") to tag a symbol listed in symbols. | **yes** | deletes / overwrites (needs `confirm`) | action, id, text, symbols, access, replyToComment, confirm |
| `tv_community_scripts` | Community scripts (Indicators & Strategies pages): top, trending, editors' picks or recent; filter by type (indicators, strategies, libraries), access (open source, protected, invite-only, paid), author, or search text. Use tv_get_indicator_info / tv_get_indicator_values with the returned scriptId. | optional | read | sort, type, access, author, search, page, perPage |
| `tv_scripts_with_access` | Invite-only / paid community scripts other authors have granted you access to. | **yes** | read | – |
| `tv_script_access_manage` | For your invite-only scripts: grant a user access (optionally until a date), change their expiration, or revoke access. List users with tv_pine_access_list. | **yes** | deletes / overwrites (needs `confirm`) | **scriptId**, **username**, **action**, expiration, confirm |
| `tv_user_profile` | A TradingView user's public profile: bio, plan, badges, followers, following, reputation, ideas/scripts counts, social links. | optional | read | **username** |
| `tv_user_search` | Finds TradingView users (authors) by name prefix. | optional | read | **query**, includeBrokers, limit |
| `tv_user_connections` | Who follows a user, or who they follow (omit username for your own account). | optional | read | username, list, limit, cursor |
| `tv_user_follow` | Follows or unfollows a user, or adds/removes them from your ignore list (hides their content and messages). | **yes** | changes account | **username**, **action** |
| `tv_ignore_list` | Users on your ignore list (their ideas, comments and messages are hidden from you). | **yes** | read | – |
| `tv_user_posts` | A user's recent ideas, scripts and Minds in one feed (their profile page). | optional | read | **username**, types, cursor |
| `tv_chat_list` | Your private chats / messages: rooms with their members, last message and unread count. | **yes** | read | limit |
| `tv_chat_messages` | Messages of a private chat room (newest page first; increase offset for older ones). | **yes** | read | **roomId**, offset |
| `tv_chat_send` | Sends a message in a private chat room, or starts a chat with users (pass usernames) and sends the first message. | **yes** | changes account | **text**, roomId, usernames, symbol |
| `tv_chat_manage` | Marks a chat read/unread, renames it, leaves it, or deletes messages you sent. | **yes** | deletes / overwrites (needs `confirm`) | **roomId**, **action**, title, messageIds, confirm |

## Portfolios

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_portfolio_list` | Your Portfolios (tracked holdings): id, title, currency, benchmark and value/return summary. | **yes** | read | – |
| `tv_portfolio_get` | A portfolio's holdings (open and closed positions, cash), value, gains, and optionally the performance analysis vs. its benchmark (returns by period, risk metrics). | **yes** | read | **portfolio**, include |
| `tv_portfolio_manage` | Creates a portfolio, edits its title, description, currency, benchmark, sharing or risk-free rate, recalculates it, or deletes it (confirm: true). | **yes** | deletes / overwrites (needs `confirm`) | **action**, portfolio, title, description, currency, benchmark, riskFreeRate, autoAdjustSplits, shared, confirm |
| `tv_portfolio_transactions` | Lists a portfolio's transactions of one kind: trades (buys/sells), cash (deposits, withdrawals, fees, income), dividends, splits, rewards or currency conversions. | **yes** | read | **portfolio**, kind, symbol, limit |
| `tv_portfolio_add_transaction` | Adds transactions to a portfolio, like "Add transaction": buy/sell trades (price optional: TradingView fills the historical price), cash deposits/withdrawals/fees/income, dividends, stock splits, rewards (staking/airdrops) and currency conversions. Several at once. | **yes** | changes account | **portfolio**, trades, cash, dividends, splits, rewards, conversions |
| `tv_portfolio_edit_transaction` | Edits one transaction (pass its full new fields as returned by tv_portfolio_transactions), deletes transactions by id, or removes whole holdings by symbol. | **yes** | deletes / overwrites (needs `confirm`) | **portfolio**, kind, **action**, transactionId, changes, transactionIds, symbols, confirm |

## Paper trading

| Tool | What it does | Account | Access | Arguments |
|---|---|---|---|---|
| `tv_paper_accounts` | Your Paper Trading accounts: id, name, balance, starting balance, profit, currency, commission and margin settings. | **yes** | read | – |
| `tv_paper_account` | The Account Manager of a paper account: balance, open positions (with live price and unrealized P&L), and working orders. Set includeHistory for filled/cancelled orders too. | **yes** | read | accountId, includeHistory, livePrices |
| `tv_paper_place_order` | Places an order in a Paper Trading account, like the order ticket: market, limit or stop; buy or sell; optional stop-loss / take-profit (as prices, or as distances in percent from the entry), time in force (GTC, day, week, month, or until a date), extended hours. | **yes** | changes account | accountId, **symbol**, **side**, **qty**, type, price, stopLoss, takeProfit, stopLossPercent, takeProfitPercent, duration, expiresAt, extendedHours |
| `tv_paper_modify_order` | Changes a working paper order: price, quantity, stop-loss or take-profit. | **yes** | changes account | accountId, **orderId**, qty, price, stopLoss, takeProfit |
| `tv_paper_cancel_order` | Cancels one working paper order, or all working orders (optionally only for one symbol). | **yes** | changes account | accountId, orderId, all, symbol |
| `tv_paper_position` | Closes a paper position (fully or partially), reverses it, or sets/changes its stop-loss and take-profit brackets. | **yes** | changes account | accountId, **symbol**, action, qty, stopLoss, takeProfit |
| `tv_paper_history` | History of a paper account: filled trades (executions), order history, balance history (realized P&L per close), or the trading journal log. | **yes** | read | accountId, kind, symbol, limit |
| `tv_paper_account_manage` | Creates a paper trading account (starting balance, currency, commissions, margin), resets one (deletes its history and sets a new balance), changes its settings (name, commissions, margin call), or deletes it. Reset and delete need confirm: true. | **yes** | deletes / overwrites (needs `confirm`) | **action**, accountId, name, balance, currency, commissionPercent, commissionPerContract, marginCallEnabled, marginRates, confirm |
| `tv_paper_margin_info` | Margin rate options per asset class (leverage choices), the margin for a specific symbol, and currencies a paper account can use. | **yes** | read | accountId, symbol |

Bold arguments are required.
