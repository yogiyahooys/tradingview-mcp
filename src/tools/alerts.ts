import { z } from 'zod';
import { TvError } from '../tv/errors.js';
import { pineFacade } from '../tv/pine.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const ALERTS_URL = 'https://pricealerts.tradingview.com';

interface AlertsResponse<T> {
  s: 'ok' | 'error';
  id?: string;
  r: T;
  errmsg?: string;
  err?: { code: string };
}

const ERROR_HINTS: Record<string, string> = {
  active_alerts_count_exceeded: 'Your plan\'s limit of active alerts is reached: stop or delete some alerts, or upgrade.',
  total_alerts_count_exceeded: 'Your plan\'s total alert limit is reached: delete some alerts.',
  max_primitive_alerts_count_exceeded: 'Your plan\'s limit of price alerts is reached.',
  max_complex_alerts_count_exceeded: 'Your plan\'s limit of indicator/drawing alerts is reached.',
  webhook_requires_2fa: 'Webhook alerts need two-factor authentication enabled on the TradingView account.',
  no_permissions: 'Your plan does not allow this alert (e.g. seconds timeframes, webhooks or watchlist alerts).',
  unauthorized: 'TradingView rejected the session: update TV_SESSIONID / TV_SESSIONID_SIGN or call tv_login.',
  not_exist: 'No alert with that id.',
  no_watchlist_alert_permissions: 'Watchlist alerts need a paid plan.',
};

/** Calls the price-alerts facade (the API behind the Alerts panel). */
export async function alertsApi<T = unknown>(ctx: ToolContext, endpoint: string, payload?: unknown): Promise<T> {
  const credentials = await ctx.session.requireCredentials();
  const user = await ctx.session.requireUser();
  const isList = endpoint === 'list_alerts' && payload === undefined;
  const response = await ctx.http.request<AlertsResponse<T>>(`${ALERTS_URL}/${endpoint}`, {
    method: isList ? 'GET' : 'POST',
    query: isList ? { log_username: user.username, user_id: user.id } : { log_username: user.username },
    json: isList ? undefined : { payload: payload ?? {} },
    credentials,
    allowErrorStatus: true,
  });
  const data = response.data;
  if (!data || typeof data !== 'object') {
    throw new TvError('HTTP_ERROR', `Alerts service answered HTTP ${response.status}: ${response.text.slice(0, 200)}`);
  }
  if (data.s === 'error' || data.err) {
    const code = data.err?.code ?? 'error';
    throw new TvError(code === 'unauthorized' ? 'AUTH_ERROR' : 'HTTP_ERROR', `${code}: ${ERROR_HINTS[code] ?? data.errmsg ?? 'alert request failed'}`, { details: data });
  }
  return data.r;
}

const FREQUENCIES = {
  only_once: { frequency: 'on_first_fire', auto_deactivate: true },
  once_per_bar: { frequency: 'on_first_fire', auto_deactivate: false },
  once_per_bar_close: { frequency: 'on_bar_close', auto_deactivate: false },
  once_per_minute: { frequency: '60', auto_deactivate: false },
} as const;

const CONDITIONS = {
  crossing: 'cross',
  crossing_up: 'cross_up',
  crossing_down: 'cross_down',
  greater_than: 'greater',
  less_than: 'less',
  entering_channel: 'enter_channel',
  exiting_channel: 'exit_channel',
  inside_channel: 'inside_channel',
  outside_channel: 'outside_channel',
  moving_up: 'moving_up',
  moving_down: 'moving_down',
  moving_up_percent: 'moving_up_percents',
  moving_down_percent: 'moving_down_percents',
} as const;

type ConditionName = keyof typeof CONDITIONS;

const notificationInput = {
  message: z.string().max(4000).optional().describe('Alert message. Supports placeholders like {{ticker}}, {{close}}, {{time}}, {{plot_0}}.'),
  name: z.string().max(200).optional().describe('Alert name shown in the Alerts list.'),
  trigger: z
    .enum(['only_once', 'once_per_bar', 'once_per_bar_close', 'once_per_minute'])
    .default('only_once')
    .describe('How often it can fire, like the "Trigger" option.'),
  expiration: z.string().optional().describe('Expiration date/time (ISO). Default: the plan maximum (open-ended on paid plans).'),
  popup: z.boolean().default(true).describe('Show a pop-up in TradingView.'),
  email: z.boolean().default(false).describe('Send an email.'),
  mobilePush: z.boolean().default(true).describe('Send a push notification to the TradingView mobile app.'),
  sound: z.string().optional().describe('Sound file name, e.g. "alert/fired" (default sound when popup is on).'),
  soundDuration: z.number().int().min(0).max(60).default(0),
  smsOverEmail: z.boolean().default(false),
  webhookUrl: z.string().url().optional().describe('Webhook URL to POST the message to (needs 2FA on the account).'),
};

type NotificationArgs = {
  message?: string;
  name?: string;
  trigger: keyof typeof FREQUENCIES;
  expiration?: string;
  popup: boolean;
  email: boolean;
  mobilePush: boolean;
  sound?: string;
  soundDuration: number;
  smsOverEmail: boolean;
  webhookUrl?: string;
};

function notificationFields(args: NotificationArgs, defaultMessage: string) {
  let expiration: string | null = null;
  if (args.expiration) {
    const date = new Date(args.expiration);
    if (Number.isNaN(date.getTime())) throw new TvError('INVALID_ARGUMENT', `Invalid expiration "${args.expiration}"`);
    expiration = date.toISOString();
  }
  return {
    message: args.message ?? defaultMessage,
    name: args.name ?? null,
    auto_deactivate: FREQUENCIES[args.trigger].auto_deactivate,
    expiration,
    popup: args.popup,
    email: args.email,
    mobile_push: args.mobilePush,
    sms_over_email: args.smsOverEmail,
    sound_file: args.sound ?? (args.popup ? 'alert/fired' : null),
    sound_duration: args.soundDuration,
    web_hook: args.webhookUrl ?? null,
  };
}

function buildCondition(
  condition: ConditionName,
  left: Record<string, unknown>,
  args: { value?: number; upperValue?: number; barsCount?: number; trigger: keyof typeof FREQUENCIES; resolution: string; rightSeries?: Record<string, unknown> },
) {
  const type = CONDITIONS[condition];
  const frequency = FREQUENCIES[args.trigger].frequency;
  const base = { type, frequency, resolution: args.resolution };
  if (type.startsWith('moving')) {
    if (args.value === undefined || !args.barsCount) throw new TvError('INVALID_ARGUMENT', `${condition} needs value and barsCount`);
    return { ...base, bars_count: args.barsCount, value: args.value, series: [left] };
  }
  if (type.includes('channel')) {
    if (args.value === undefined || args.upperValue === undefined) {
      throw new TvError('INVALID_ARGUMENT', `${condition} needs value (lower bound) and upperValue (upper bound)`);
    }
    return { ...base, series: [left, { type: 'value', value: args.upperValue }, { type: 'value', value: args.value }] };
  }
  const right = args.rightSeries ?? (args.value !== undefined ? { type: 'value', value: args.value } : undefined);
  if (!right) throw new TvError('INVALID_ARGUMENT', `${condition} needs a value`);
  return { ...base, cross_interval: left.type === 'barset', series: [left, right] };
}

const conditionInput = z
  .enum(Object.keys(CONDITIONS) as [ConditionName, ...ConditionName[]])
  .describe('Condition, as in the Create Alert dialog.');

function summarize(alert: any) {
  return {
    id: alert.alert_id,
    name: alert.name,
    symbol: alert.symbol,
    proSymbol: alert.pro_symbol,
    type: alert.type,
    kinds: alert.kinds,
    active: alert.active,
    resolution: alert.resolution,
    message: alert.message,
    conditions: alert.conditions,
    created: alert.create_time,
    lastFired: alert.last_fire_time,
    expiration: alert.expiration,
    lastStopReason: alert.last_stop_reason,
    lastError: alert.last_error,
    notifications: {
      popup: alert.popup,
      email: alert.email,
      mobilePush: alert.mobile_push,
      webhook: alert.web_hook ? true : false,
      sound: alert.sound_file,
    },
  };
}

export const alertList = defineTool({
  name: 'tv_alert_list',
  title: 'List alerts',
  description: 'Lists every alert in your account (the Alerts panel): id, symbol, condition, status (active/stopped), message, notifications, last fired, expiration.',
  category: 'alerts',
  access: 'read',
  auth: 'required',
  input: {
    status: z.enum(['all', 'active', 'stopped']).default('all'),
    symbol: z.string().optional().describe('Only alerts on this symbol (substring match).'),
  },
  async run({ status, symbol }, ctx) {
    const alerts = (await alertsApi<any[]>(ctx, 'list_alerts')) ?? [];
    return alerts
      .filter((a) => status === 'all' || (status === 'active' ? a.active : !a.active))
      .filter((a) => !symbol || `${a.symbol} ${a.pro_symbol}`.toUpperCase().includes(symbol.toUpperCase()))
      .map(summarize);
  },
});

export const alertGet = defineTool({
  name: 'tv_alert_get',
  title: 'Get alerts by id',
  description: 'Full definition of one or more alerts (conditions, series, notification settings).',
  category: 'alerts',
  access: 'read',
  auth: 'required',
  input: { alertIds: z.array(z.number().int()).min(1).max(200) },
  async run({ alertIds }, ctx) {
    return alertsApi(ctx, 'get_alerts', { alert_ids: alertIds });
  },
});

export const alertCreatePrice = defineTool({
  name: 'tv_alert_create_price',
  title: 'Create price alert',
  description:
    'Creates a price alert like the Create Alert dialog: price crossing / crossing up / crossing down / greater than / less than a value, '
    + 'entering / exiting / inside / outside a channel, or moving up/down by an amount or percent within N bars. '
    + 'Notifications: pop-up, sound, email, mobile push, webhook.',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: {
    symbol: schemas.symbol,
    condition: conditionInput,
    value: z.number().optional().describe('Price level (or lower channel bound, or move amount/percent).'),
    upperValue: z.number().optional().describe('Upper channel bound (channel conditions).'),
    barsCount: z.number().int().min(1).optional().describe('Bars window for moving conditions.'),
    timeframe: z.string().default('1').describe('Alert resolution, e.g. "1", "60", "1D" (matters for bar-close triggers).'),
    ...notificationInput,
  },
  async run(args, ctx) {
    const condition = buildCondition(args.condition, { type: 'barset' }, { ...args, resolution: args.timeframe });
    const payload = {
      symbol: args.symbol,
      resolution: args.timeframe,
      conditions: [condition],
      ...notificationFields(args, `${args.symbol} ${args.condition.replace(/_/g, ' ')} ${args.value ?? ''}`.trim()),
    };
    return summarize(await alertsApi(ctx, 'create_alert', payload));
  },
});

async function studySeries(ctx: ToolContext, indicator: string, inputs: Record<string, unknown> | undefined, plot: string | undefined) {
  const { data } = await pineFacade(ctx.http, `translate/${indicator}/last`, { credentials: await ctx.session.credentials() });
  if (!data?.success) throw new TvError('NOT_FOUND', `Indicator ${indicator} not found: ${data?.reason ?? ''}`);
  const meta = data.result.metaInfo;
  const isStrategy = Boolean(meta?.isStrategy ?? meta?.is_strategy) || meta?.defaults?.inputs?.strategy !== undefined;
  const resolvedInputs: Record<string, unknown> = {};
  for (const input of meta.inputs ?? []) {
    if (['text', 'pineId', 'pineVersion', 'pineFeatures', '__profile'].includes(input.id)) continue;
    resolvedInputs[input.id] = input.defval;
  }
  for (const [key, value] of Object.entries(inputs ?? {})) {
    const match = (meta.inputs ?? []).find((i: any) => i.id === key || i.name === key || i.inline === key || i.internalID === key);
    resolvedInputs[match?.id ?? key] = value;
  }
  const plots: Array<{ id: string; title: string }> = (meta.plots ?? [])
    .filter((p: any) => p.type === 'line' || p.type === 'shapes' || p.type === 'chars' || p.type === 'arrows')
    .map((p: any) => ({ id: p.id, title: meta.styles?.[p.id]?.title ?? p.id }));
  const chosen = plot ? plots.find((p) => p.id === plot || p.title.toLowerCase() === plot.toLowerCase()) : plots[0];
  return {
    meta,
    isStrategy,
    plots,
    alertConditions: (meta.plots ?? []).filter((p: any) => p.type === 'alertcondition').map((p: any) => ({ id: p.id, title: meta.styles?.[p.id]?.title })),
    series: {
      type: 'study',
      study: isStrategy ? 'StrategyScript@tv-scripting-101' : 'Script@tv-scripting-101',
      pine_id: meta.scriptIdPart || indicator,
      pine_version: String(meta.pine?.version ?? '1.0'),
      inputs: resolvedInputs,
      plot_id: chosen?.id,
    },
  };
}

export const alertCreateIndicator = defineTool({
  name: 'tv_alert_create_indicator',
  title: 'Create indicator / strategy alert',
  description:
    'Creates an alert on an indicator or strategy, like choosing it in the Create Alert dialog: '
    + '"plot" mode compares one of its plots to a value or price (e.g. RSI crossing down 30); '
    + '"alertcondition" fires one of the script\'s alertcondition() rules; "pine_alert" fires on any alert() call; '
    + '"strategy" fires on the strategy\'s order fills. Works with built-ins (STD;…), community (PUB;…) and your scripts (USER;…).',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: {
    symbol: schemas.symbol,
    indicator: z.string().describe('Script id, e.g. "STD;RSI", "STD;MACD", "PUB;…", "USER;…".'),
    inputs: z.record(z.string(), z.unknown()).optional().describe('Input overrides (by id "in_0" or input name).'),
    mode: z.enum(['plot', 'alertcondition', 'pine_alert', 'strategy']).default('plot'),
    plot: z.string().optional().describe('Plot id or title (plot mode). Default: the first plot.'),
    condition: conditionInput.optional().describe('Condition (plot mode).'),
    value: z.number().optional().describe('Value to compare the plot with (plot mode).'),
    upperValue: z.number().optional(),
    barsCount: z.number().int().optional(),
    comparePrice: z.boolean().default(false).describe('Compare the plot with the price instead of a value (plot mode).'),
    alertConditionId: z.string().optional().describe('alertcondition plot id (alertcondition mode). Default: the first one.'),
    strategyMode: z.enum(['strategy', 'alerts', 'strategy_and_alerts']).default('strategy').describe('Strategy mode: order fills, alert() calls, or both.'),
    timeframe: z.string().default('1D').describe('Timeframe the indicator is computed on.'),
    ...notificationInput,
  },
  async run(args, ctx) {
    const { series, alertConditions, plots, meta } = await studySeries(ctx, args.indicator, args.inputs, args.plot);
    const frequency = FREQUENCIES[args.trigger].frequency;
    let condition: Record<string, unknown>;
    if (args.mode === 'strategy') {
      condition = { type: 'strategy', strategy_mode: args.strategyMode, series: [series], resolution: args.timeframe };
    } else if (args.mode === 'pine_alert') {
      condition = { type: 'pine_alert', series: [series], resolution: args.timeframe };
    } else if (args.mode === 'alertcondition') {
      const id = args.alertConditionId ?? alertConditions[0]?.id;
      if (!id) throw new TvError('INVALID_ARGUMENT', `${args.indicator} has no alertcondition() rules.`);
      condition = { type: 'alert_cond', frequency, alert_cond_id: id, series: [series], resolution: args.timeframe };
    } else {
      if (!args.condition) throw new TvError('INVALID_ARGUMENT', 'condition is required in plot mode');
      if (!series.plot_id) throw new TvError('INVALID_ARGUMENT', `Plot not found. Available: ${plots.map((p) => `${p.id} (${p.title})`).join(', ')}`);
      condition = buildCondition(args.condition, series, {
        ...args,
        resolution: args.timeframe,
        rightSeries: args.comparePrice ? { type: 'barset' } : undefined,
      });
    }
    const payload = {
      symbol: args.symbol,
      resolution: args.timeframe,
      conditions: [condition],
      ...notificationFields(args, `${meta.shortDescription ?? args.indicator} alert on ${args.symbol}`),
    };
    return summarize(await alertsApi(ctx, 'create_alert', payload));
  },
});

export const alertCreateRaw = defineTool({
  name: 'tv_alert_create_advanced',
  title: 'Create alert (advanced / multi-condition)',
  description:
    'Creates any alert from a raw alert definition, for cases the other create tools do not cover: multi-condition alerts (several conditions AND-ed), '
    + 'drawing (trend line) alerts, watchlist alerts (symbol "WATCHLIST:<id>"), financial-report alerts. '
    + 'Condition format: {type, frequency, resolution, series:[{type:"barset"|"value"|"study"|"line"…}, …]} — read an existing alert with tv_alert_get for examples.',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: {
    symbol: z.string().describe('Symbol, or "WATCHLIST:<id>" for a watchlist alert.'),
    timeframe: z.string().default('1'),
    conditions: z.array(z.record(z.string(), z.unknown())).min(1),
    ...notificationInput,
  },
  async run(args, ctx) {
    const payload = {
      symbol: args.symbol,
      resolution: args.timeframe,
      conditions: args.conditions.map((c) => ({ resolution: args.timeframe, ...c })),
      ...notificationFields(args, `Alert on ${args.symbol}`),
    };
    return summarize(await alertsApi(ctx, 'create_alert', payload));
  },
});

const EDITABLE_FIELDS = ['symbol', 'resolution', 'conditions', 'message', 'name', 'auto_deactivate', 'expiration', 'popup', 'email', 'mobile_push', 'sms_over_email', 'sound_file', 'sound_duration', 'web_hook', 'notification_schedule'];

export const alertModify = defineTool({
  name: 'tv_alert_modify',
  title: 'Edit an alert',
  description:
    'Edits an existing alert and restarts it (like Edit alert > Save): change the message, name, level, trigger frequency, expiration or notifications. '
    + 'Only the fields you pass change.',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: {
    alertId: z.number().int(),
    value: z.number().optional().describe('New level: replaces the value of the first condition.'),
    upperValue: z.number().optional().describe('New upper channel bound.'),
    message: z.string().optional(),
    name: z.string().optional(),
    trigger: z.enum(['only_once', 'once_per_bar', 'once_per_bar_close', 'once_per_minute']).optional(),
    expiration: z.string().optional().describe('New expiration (ISO), or "never".'),
    popup: z.boolean().optional(),
    email: z.boolean().optional(),
    mobilePush: z.boolean().optional(),
    webhookUrl: z.string().optional().describe('New webhook URL, or "" to remove it.'),
    conditions: z.array(z.record(z.string(), z.unknown())).optional().describe('Replace all conditions (advanced).'),
  },
  async run(args, ctx) {
    const [current] = (await alertsApi<any[]>(ctx, 'get_alerts', { alert_ids: [args.alertId] })) ?? [];
    if (!current) throw new TvError('NOT_FOUND', `Alert ${args.alertId} not found`);
    const next: Record<string, any> = { alert_id: args.alertId };
    for (const field of EDITABLE_FIELDS) if (current[field] !== undefined) next[field] = current[field];
    next.conditions = (args.conditions ?? current.conditions ?? []).map((c: any) => ({ ...c }));
    const first = next.conditions[0];
    if (first && (args.value !== undefined || args.upperValue !== undefined)) {
      if (first.type?.startsWith('moving') && args.value !== undefined) first.value = args.value;
      const valueSeries = (first.series ?? []).filter((s: any) => s.type === 'value');
      if (first.type?.includes('channel')) {
        if (args.upperValue !== undefined && valueSeries[0]) valueSeries[0].value = args.upperValue;
        if (args.value !== undefined && valueSeries[1]) valueSeries[1].value = args.value;
      } else if (args.value !== undefined && valueSeries[0]) {
        valueSeries[0].value = args.value;
      }
    }
    if (args.trigger) {
      next.auto_deactivate = FREQUENCIES[args.trigger].auto_deactivate;
      for (const c of next.conditions) if ('frequency' in c || c.type !== 'strategy') c.frequency = FREQUENCIES[args.trigger].frequency;
    }
    if (args.message !== undefined) next.message = args.message;
    if (args.name !== undefined) next.name = args.name;
    if (args.expiration !== undefined) next.expiration = args.expiration === 'never' ? null : new Date(args.expiration).toISOString();
    if (args.popup !== undefined) next.popup = args.popup;
    if (args.email !== undefined) next.email = args.email;
    if (args.mobilePush !== undefined) next.mobile_push = args.mobilePush;
    if (args.webhookUrl !== undefined) next.web_hook = args.webhookUrl || null;
    return summarize(await alertsApi(ctx, 'modify_restart_alert', next));
  },
});

const idsInput = { alertIds: z.array(z.number().int()).min(1).max(500) };

export const alertStop = defineTool({
  name: 'tv_alert_stop',
  title: 'Stop (pause) alerts',
  description: 'Stops one or more active alerts without deleting them.',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: idsInput,
  async run({ alertIds }, ctx) {
    await alertsApi(ctx, 'stop_alerts', { alert_ids: alertIds });
    return { stopped: alertIds };
  },
});

export const alertRestart = defineTool({
  name: 'tv_alert_restart',
  title: 'Restart alerts',
  description: 'Restarts (re-activates) one or more stopped or expired alerts.',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: idsInput,
  async run({ alertIds }, ctx) {
    await alertsApi(ctx, 'restart_alerts', { alert_ids: alertIds });
    return { restarted: alertIds };
  },
});

export const alertClone = defineTool({
  name: 'tv_alert_clone',
  title: 'Clone alerts',
  description: 'Duplicates one or more alerts (the "Clone" action).',
  category: 'alerts',
  access: 'write',
  auth: 'required',
  input: idsInput,
  async run({ alertIds }, ctx) {
    return alertsApi(ctx, 'clone_alerts', { alert_ids: alertIds });
  },
});

export const alertDelete = defineTool({
  name: 'tv_alert_delete',
  title: 'Delete alerts',
  description: 'Permanently deletes one or more alerts. Confirm with the user first.',
  category: 'alerts',
  access: 'destructive',
  auth: 'required',
  input: { ...idsInput, confirm: schemas.confirm },
  async run({ alertIds }, ctx) {
    await alertsApi(ctx, 'delete_alerts', { alert_ids: alertIds });
    return { deleted: alertIds };
  },
});

export const alertLog = defineTool({
  name: 'tv_alert_log',
  title: 'Alert log (fired alerts)',
  description: 'The alerts Log: alerts that fired, newest first, with time, symbol, message and the alert that produced them.',
  category: 'alerts',
  access: 'read',
  auth: 'required',
  input: {
    limit: schemas.limit(50, 1000),
    alertId: z.number().int().optional().describe('Only fires of this alert.'),
    symbol: z.string().optional(),
  },
  async run({ limit, alertId, symbol }, ctx) {
    const payload: Record<string, unknown> = { limit };
    if (alertId !== undefined) payload.alert_id = alertId;
    const fires = (await alertsApi<any[]>(ctx, 'list_fires', payload)) ?? [];
    return fires
      .filter((f) => alertId === undefined || f.alert_id === alertId)
      .filter((f) => !symbol || `${f.symbol} ${f.pro_symbol}`.toUpperCase().includes(symbol.toUpperCase()))
      .slice(0, limit)
      .map((f) => ({ fireId: f.fire_id, alertId: f.alert_id, name: f.name, symbol: f.pro_symbol ?? f.symbol, resolution: f.resolution, message: f.message, fireTime: f.fire_time, barTime: f.bar_time }));
  },
});

export const alertLogClear = defineTool({
  name: 'tv_alert_log_clear',
  title: 'Clear alert log',
  description: 'Deletes entries from the alerts Log: specific fire ids, or the whole log.',
  category: 'alerts',
  access: 'destructive',
  auth: 'required',
  input: {
    fireIds: z.array(z.number().int()).optional().describe('Fire ids to delete. Omit to clear the whole log.'),
    confirm: schemas.confirm,
  },
  async run({ fireIds }, ctx) {
    if (fireIds?.length) {
      await alertsApi(ctx, 'delete_fires', { fire_ids: fireIds });
      return { deleted: fireIds };
    }
    await alertsApi(ctx, 'delete_all_fires');
    return { cleared: true };
  },
});

export const alertOfflineFires = defineTool({
  name: 'tv_alert_offline_fires',
  title: 'Unseen alert notifications',
  description: 'Alerts that fired while you were offline and have not been seen yet (the pop-ups you would get when opening TradingView). Optionally marks them as seen.',
  category: 'alerts',
  access: 'read',
  auth: 'required',
  input: { markSeen: z.boolean().default(false), limit: schemas.limit(100, 1000) },
  async run({ markSeen, limit }, ctx) {
    const fires = (await alertsApi<any[]>(ctx, 'get_offline_fires', { limit })) ?? [];
    if (markSeen && fires.length) {
      await alertsApi(ctx, 'clear_offline_fires', { fire_ids: fires.map((f) => f.fire_id) });
    }
    return { count: fires.length, fires, markedSeen: markSeen && fires.length > 0 };
  },
});

export const alertTools = [
  alertList,
  alertGet,
  alertCreatePrice,
  alertCreateIndicator,
  alertCreateRaw,
  alertModify,
  alertStop,
  alertRestart,
  alertClone,
  alertDelete,
  alertLog,
  alertLogClear,
  alertOfflineFires,
];
