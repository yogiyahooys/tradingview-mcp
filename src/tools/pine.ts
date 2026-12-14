import { PinePermissionManager } from '@mathieuc/tradingview';
import { z } from 'zod';
import { astToText, publicationUid, tvJson } from '../tv/api.js';
import { TvError } from '../tv/errors.js';
import { TV_ORIGIN } from '../tv/http.js';
import { describeMetaInfo, formatMessages, pineFacade, pineMessages } from '../tv/pine.js';
import { defineTool, schemas } from './types.js';

const scriptId = z
  .string()
  .min(3)
  .describe('Script id, e.g. "USER;1a2b3c…" (your scripts), "PUB;…" (published), "STD;RSI" (built-in). Get yours from tv_pine_list_scripts.');

export const pineCompile = defineTool({
  name: 'tv_pine_compile',
  title: 'Compile / check Pine code',
  description:
    'Compiles Pine Script on TradingView\'s server without saving or running it, like the Pine Editor: returns whether it compiles, '
    + 'every error and warning with line/column, and the script\'s kind, inputs and plots. Works without an account.',
  category: 'pine',
  access: 'read',
  auth: 'none',
  input: { source: z.string().min(1).describe('Pine Script source code.') },
  async run({ source }, { http, session }) {
    const credentials = await session.credentials();
    const light = await pineFacade(http, 'translate_light', {
      method: 'POST',
      query: { user_name: 'Guest', v: 3 },
      data: { source },
      credentials,
    });
    const lightMessages = pineMessages(light.data);
    if (!light.data?.success || lightMessages.errors.length) {
      return { compiles: false, errors: lightMessages.errors, warnings: lightMessages.warnings, summary: formatMessages(lightMessages.errors) };
    }
    const full = await pineFacade(http, 'translate_source/new', {
      method: 'POST',
      data: { source, inputs: '{}' },
      credentials,
    });
    const messages = pineMessages(full.data);
    if (!full.data?.success) {
      return { compiles: false, errors: messages.errors, warnings: messages.warnings, summary: formatMessages(messages.errors) };
    }
    return { compiles: true, errors: [], warnings: messages.warnings, script: describeMetaInfo(full.data.result?.metaInfo) };
  },
});

export const pineConvert = defineTool({
  name: 'tv_pine_convert_version',
  title: 'Convert Pine to a newer version',
  description: 'Converts Pine Script source to a newer language version (e.g. v4/v5 → v6) with TradingView\'s official converter, like the editor\'s "Convert code" action.',
  category: 'pine',
  access: 'read',
  auth: 'required',
  input: {
    source: z.string().min(1),
    toVersion: z.enum(['5', '6']).default('6'),
  },
  async run({ source, toVersion }, { http, session }) {
    const { data } = await pineFacade(http, 'convert', {
      method: 'POST',
      data: { source, version_to: toVersion },
      credentials: await session.requireCredentials(),
    });
    if (!data?.success) return { converted: false, ...pineMessages(data) };
    const result = data.result ?? {};
    return { converted: true, source: result.source ?? result.converted ?? result, warnings: pineMessages(data).warnings };
  },
});

export const pineListScripts = defineTool({
  name: 'tv_pine_list_scripts',
  title: 'List my Pine scripts',
  description: 'Lists the Pine scripts saved in your account (Pine Editor > Open > My scripts): id, name, version, kind, last modified.',
  category: 'pine',
  access: 'read',
  auth: 'required',
  input: {
    search: z.string().optional().describe('Filter by name (case-insensitive).'),
    includeSource: z.boolean().default(false),
  },
  async run({ search, includeSource }, { http, session }) {
    const credentials = await session.requireCredentials();
    const { data } = await pineFacade(http, 'list', { query: { filter: 'saved' }, credentials });
    if (!Array.isArray(data)) throw new TvError('AUTH_ERROR', 'Could not list saved scripts (session expired?).');
    const needle = search?.toLowerCase();
    return data
      .filter((s: any) => !needle || String(s.scriptName ?? '').toLowerCase().includes(needle))
      .map((s: any) => ({
        id: s.scriptIdPart,
        name: s.scriptName,
        title: s.scriptTitle,
        version: s.version,
        kind: s.extra?.kind,
        access: s.scriptAccess,
        modified: typeof s.modified === 'number' ? new Date(s.modified * 1000).toISOString() : s.modified,
        source: includeSource ? s.scriptSource : undefined,
      }));
  },
});

export const pineListBuiltins = defineTool({
  name: 'tv_pine_list_builtins',
  title: 'List built-in indicators',
  description: 'Lists TradingView\'s built-in Pine indicators and strategies (Indicators dialog > Technicals), with their ids. Filter by kind or name.',
  category: 'pine',
  access: 'read',
  auth: 'none',
  input: {
    kind: z.enum(['study', 'strategy', 'all']).default('all'),
    category: z.enum(['standard', 'candlestick', 'fundamental']).default('standard'),
    search: z.string().optional(),
  },
  async run({ kind, category, search }, { http }) {
    const { data } = await pineFacade(http, 'list', { query: { filter: category } });
    const needle = search?.toLowerCase();
    return (Array.isArray(data) ? data : [])
      .filter((s: any) => kind === 'all' || s.extra?.kind === kind)
      .filter((s: any) => !needle || `${s.scriptName} ${s.extra?.shortDescription ?? ''}`.toLowerCase().includes(needle))
      .map((s: any) => ({ id: s.scriptIdPart, name: s.scriptName, short: s.extra?.shortDescription, kind: s.extra?.kind, version: s.version }));
  },
});

export const pineGetSource = defineTool({
  name: 'tv_pine_get_source',
  title: 'Get Pine source code',
  description:
    'Reads the Pine source of a script: your own scripts (any version) and open-source community scripts. Protected and invite-only scripts return an error.',
  category: 'pine',
  access: 'read',
  auth: 'optional',
  input: { id: scriptId, version: z.string().default('last').describe('Version number like "3.0", or "last".') },
  async run({ id, version }, { http, session }) {
    const { data } = await pineFacade(http, `get/${id}/${version}`, { credentials: await session.credentials() });
    if (!data || (data.success === false && !data.source)) throw new TvError('NOT_FOUND', `No source for ${id}: ${data?.reason ?? 'not accessible'}`);
    return {
      id: data.scriptIdPart ?? id,
      name: data.scriptName,
      title: data.scriptTitle,
      version: data.version,
      created: data.created,
      updated: data.updated,
      source: data.source,
    };
  },
});

export const pineVersions = defineTool({
  name: 'tv_pine_versions',
  title: 'Pine script version history',
  description: 'Lists the saved versions of one of your Pine scripts (Pine Editor > Version history).',
  category: 'pine',
  access: 'read',
  auth: 'required',
  input: { id: scriptId, limit: schemas.limit(50, 500) },
  async run({ id, limit }, { http, session }) {
    const { data } = await pineFacade(http, `versions/${id}`, { query: { limit }, credentials: await session.requireCredentials() });
    return data;
  },
});

function saveResult(data: any) {
  const messages = pineMessages(data);
  const meta = data?.result?.metaInfo;
  return {
    saved: Boolean(data?.success),
    id: meta?.scriptIdPart ?? data?.result?.scriptIdPart,
    version: meta?.pine?.version ?? data?.result?.version,
    name: meta?.description,
    errors: messages.errors,
    warnings: messages.warnings,
    summary: data?.success ? undefined : formatMessages(messages.errors),
  };
}

export const pineSaveNew = defineTool({
  name: 'tv_pine_save_new',
  title: 'Save new Pine script',
  description:
    'Saves Pine source as a new script in your account (Pine Editor > Save). The script name comes from indicator()/strategy() unless "name" is given. '
    + 'Returns the new USER;… id. Fails with compile errors if the code does not compile.',
  category: 'pine',
  access: 'write',
  auth: 'required',
  input: {
    source: z.string().min(1),
    name: z.string().max(128).optional(),
    allowOverwrite: z.boolean().default(false).describe('Overwrite an existing script with the same name.'),
  },
  async run({ source, name, allowOverwrite }, { http, session }) {
    const credentials = await session.requireCredentials();
    let title = name;
    if (!title) {
      const parsed = await pineFacade(http, 'parse_title', { method: 'POST', data: { source }, credentials });
      title = typeof parsed.data?.result === 'string' ? parsed.data.result : 'My script';
    }
    const { data } = await pineFacade(http, 'save/new', {
      method: 'POST',
      query: { name: String(title), allow_overwrite: allowOverwrite || undefined },
      data: { source },
      credentials,
    });
    return saveResult(data);
  },
});

export const pineUpdate = defineTool({
  name: 'tv_pine_update',
  title: 'Update a Pine script',
  description: 'Saves a new version of one of your scripts with new source code (Pine Editor > Save on an existing script). Previous versions stay in the version history.',
  category: 'pine',
  access: 'write',
  auth: 'required',
  input: {
    id: scriptId,
    source: z.string().min(1),
    name: z.string().max(128).optional().describe('Also rename the script.'),
  },
  async run({ id, source, name }, { http, session }) {
    const { data } = await pineFacade(http, `save/next/${id}`, {
      method: 'POST',
      query: { allow_create_new: false, name },
      data: { source },
      credentials: await session.requireCredentials(),
    });
    return saveResult(data);
  },
});

export const pineRename = defineTool({
  name: 'tv_pine_rename',
  title: 'Rename a Pine script',
  description: 'Renames one of your saved Pine scripts.',
  category: 'pine',
  access: 'write',
  auth: 'required',
  input: { id: scriptId, name: z.string().min(1).max(128) },
  async run({ id, name }, { http, session }) {
    const { data } = await pineFacade(http, `rename/${id}`, {
      method: 'POST',
      query: { name, force: false },
      credentials: await session.requireCredentials(),
    });
    return { renamed: data?.success !== false, response: data };
  },
});

export const pineDelete = defineTool({
  name: 'tv_pine_delete',
  title: 'Delete a Pine script',
  description: 'Permanently deletes one of your saved Pine scripts with all its versions. Irreversible: confirm with the user first.',
  category: 'pine',
  access: 'destructive',
  auth: 'required',
  input: { id: scriptId, confirm: schemas.confirm },
  async run({ id }, { http, session }) {
    if (!id.startsWith('USER;')) throw new TvError('INVALID_ARGUMENT', 'Only your own scripts (USER;…) can be deleted.');
    const { data } = await pineFacade(http, `delete/${id}`, { method: 'POST', credentials: await session.requireCredentials() });
    return { deleted: data?.success !== false, response: data };
  },
});

export const pinePermissions = defineTool({
  name: 'tv_pine_access_list',
  title: 'Invite-only script access',
  description:
    'Manages who can use one of your invite-only published scripts (Manage access): list authorized users, add a user (optionally until a date), '
    + 'change the expiration, or remove a user.',
  category: 'pine',
  access: 'write',
  auth: 'required',
  input: {
    pineId: z.string().describe('Published script id, e.g. "PUB;abc123".'),
    action: z.enum(['list', 'add', 'modify_expiration', 'remove']),
    username: z.string().optional().describe('TradingView username (add/modify/remove).'),
    expiration: z.string().optional().describe('Access end date (ISO). Omit for unlimited.'),
    limit: schemas.limit(50, 500),
  },
  async run({ pineId, action, username, expiration, limit }, { session }) {
    const credentials = await session.requireCredentials();
    if (!credentials.sessionidSign) throw new TvError('AUTH_REQUIRED', 'This action needs the sessionid_sign cookie too (TV_SESSIONID_SIGN).');
    const manager = new PinePermissionManager(pineId, { credentials: { session: credentials.sessionid, signature: credentials.sessionidSign } });
    const date = expiration ? new Date(expiration) : undefined;
    if (date && Number.isNaN(date.getTime())) throw new TvError('INVALID_ARGUMENT', `Invalid expiration ${expiration}`);
    if (action === 'list') return manager.getUsers(limit);
    if (!username) throw new TvError('INVALID_ARGUMENT', 'username is required for this action');
    if (action === 'add') return { status: await manager.addUser(username, date) };
    if (action === 'modify_expiration') return { status: await manager.modifyExpiration(username, date) };
    return { status: await manager.removeUser(username) };
  },
});

export const getPublishedScript = defineTool({
  name: 'tv_get_published_script',
  title: 'Published script details',
  description: 'Details of a published (community or built-in) script by its PUB;/STD; id, its 8-character page id or its URL: title, author, description, likes, access type, inputs and plots, and the Pine source when it is open-source.',
  category: 'pine',
  access: 'read',
  auth: 'optional',
  input: { id: z.string().describe('PUB;… id, or the script URL / slug (tradingview.com/script/<slug>/).') },
  async run({ id }, ctx) {
    const { http, session } = ctx;
    const credentials = await session.credentials();
    let pineId = /^(PUB|STD|USER|INDIC);/.test(id) ? id : undefined;
    let page: any;
    if (!pineId) {
      const uid = publicationUid(id);
      page = await tvJson(ctx, `/chart/-/${uid}/json/`, { auth: 'optional' });
      pineId = page?.script?.script_id_part;
      if (!pineId) throw new TvError('NOT_FOUND', `${id} is not a published script (it may be an idea: use tv_idea_get).`);
    }
    const [listing, meta] = await Promise.all([
      pineId.startsWith('PUB;')
        ? tvJson(ctx, '/pubscripts-get/', { auth: 'optional', method: 'POST', form: { scriptIdPart: pineId, show_hidden: false } }).catch(() => [])
        : Promise.resolve([]),
      pineFacade(http, `translate/${encodeURIComponent(pineId)}/last`, { credentials }).catch(() => null),
    ]);
    const item: any = Array.isArray(listing) ? listing[0] : undefined;
    if (!item && !meta?.data?.success && !page) throw new TvError('NOT_FOUND', `Script ${pineId} not found or not accessible`);
    return {
      id: pineId,
      title: item?.scriptName ?? page?.name ?? meta?.data?.result?.metaInfo?.description,
      shortTitle: item?.shortTitle,
      author: item?.author?.username ?? page?.user?.username,
      type: item?.type ?? page?.script?.script_type,
      access: item?.access ?? page?.script?.access,
      version: item?.version ?? page?.script?.version_maj,
      likes: item?.agreeCount ?? page?.likes_count,
      youHaveAccess: item?.userHaveAccess ?? page?.script?.has_access,
      openSource: Boolean(item?.scriptSource),
      description: page?.description_ast ? astToText(page.description_ast) : page?.description,
      pageUrl: item?.imageUrl ? `${TV_ORIGIN}/script/${item.imageUrl}/` : page?.chart_url,
      script: meta?.data?.success ? describeMetaInfo(meta.data.result?.metaInfo) : undefined,
      source: item?.scriptSource || undefined,
    };
  },
});

export const pineTools = [
  pineCompile,
  pineConvert,
  pineListScripts,
  pineListBuiltins,
  pineGetSource,
  pineVersions,
  pineSaveNew,
  pineUpdate,
  pineRename,
  pineDelete,
  pinePermissions,
  getPublishedScript,
];
