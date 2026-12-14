import { z } from 'zod';
import { astToText, publicationUid, tvApi, tvJson } from '../tv/api.js';
import { TvError } from '../tv/errors.js';
import { TV_ORIGIN } from '../tv/http.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const IDEA_SORTS = ['week_popular', 'recent', 'trending', 'latest_popular', 'picked_time', 'suggested'] as const;
const DIRECTION: Record<number, string> = { 1: 'long', 2: 'short' };

function summarizePublication(p: any) {
  return {
    id: p.image_url ?? p.uuid,
    numericId: p.id,
    title: p.name,
    author: p.user?.username,
    symbol: p.symbol?.name ?? p.symbol?.full_name,
    interval: p.symbol?.interval ?? p.interval,
    direction: DIRECTION[p.symbol?.direction ?? p.direction] ?? 'neutral',
    created: p.created_at,
    likes: p.likes_count,
    comments: p.comments_count,
    views: p.views_count || undefined,
    isEducation: p.is_education || undefined,
    isVideo: p.is_video || undefined,
    isScript: p.is_script || undefined,
    scriptType: p.script_type ?? undefined,
    scriptId: p.script_id_part ?? undefined,
    isPicked: p.is_picked || undefined,
    description: typeof p.description === 'string' ? p.description.slice(0, 400) : undefined,
    url: p.chart_url,
  };
}

function listEnvelope(data: any, page: number) {
  return {
    total: data?.count,
    page,
    pageCount: data?.page_count,
    hasMore: Boolean(data?.next),
    results: (data?.results ?? []).map(summarizePublication),
  };
}

export const ideasList = defineTool({
  name: 'tv_ideas_list',
  title: 'Browse trading ideas',
  description:
    'Community trading ideas, like the Ideas pages: popular, recent, trending or editors\' picks; filter by symbol, author, market, '
    + 'country, education vs trade ideas, videos, or full-text search.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: {
    feed: z.enum(['all', 'editors_picks']).default('all'),
    sort: z.enum(IDEA_SORTS).default('week_popular'),
    symbol: z.string().optional().describe('e.g. "NASDAQ:AAPL".'),
    author: z.string().optional().describe('Username.'),
    search: z.string().optional(),
    type: z.enum(['all', 'trade', 'education']).default('all'),
    market: z.string().optional().describe('e.g. "crypto", "stock", "forex", "futures", "index", "bond".'),
    country: z.string().optional().describe('Stock country code, e.g. "us".'),
    videoOnly: z.boolean().optional(),
    language: z.string().default('en').describe('Locale: en, de_DE, fr, es, it, pl, tr, ru, br, ja, kr, zh_CN, …'),
    page: z.number().int().min(1).default(1),
    perPage: schemas.limit(20, 100),
  },
  async run(args, ctx) {
    const path = args.feed === 'editors_picks' ? '/api/v1/ideas/picked' : '/api/v1/ideas/';
    const data = await tvJson(ctx, path, {
      auth: 'optional',
      query: {
        page: args.page,
        per_page: args.perPage,
        sort: args.sort,
        symbol: args.symbol,
        by: args.author,
        q: args.search,
        type: args.type,
        market: args.market,
        stock_country: args.country?.toLowerCase(),
        is_video: args.videoOnly,
        locale: args.language,
      },
    });
    return listEnvelope(data, args.page);
  },
});

const publicationInput = z.string().describe('Idea or script id (8 characters, e.g. "nHyBLRUD") or its URL.');

export const ideaGet = defineTool({
  name: 'tv_idea_get',
  title: 'Read an idea or script page',
  description: 'Full idea (or published script) page: title, author, symbol, direction, full description, tags, updates, likes, comments count, related ideas. Optionally its comments.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: { id: publicationInput, includeComments: z.boolean().default(false), commentsSort: z.enum(['newest', 'top']).default('top') },
  async run({ id, includeComments, commentsSort }, ctx) {
    const uid = publicationUid(id);
    const data = await tvJson(ctx, `/chart/-/${uid}/json/`, { auth: 'optional' });
    const result: Record<string, unknown> = {
      id: uid,
      numericId: data.id,
      title: data.name,
      author: data.user?.username,
      symbol: data.symbol?.pro_symbol ?? data.symbol?.resolved_symbol ?? data.symbol?.name,
      interval: data.interval,
      direction: DIRECTION[data.direction] ?? 'neutral',
      created: data.created_at,
      isScript: data.is_script,
      script: data.script,
      likes: data.likes_count,
      comments: data.comments_count,
      views: data.views,
      tags: (data.tags ?? []).map((t: any) => t.name ?? t),
      flags: data.flags,
      description: data.description_ast ? astToText(data.description_ast) : data.description,
      updates: (data.updates ?? []).map((u: any) => ({ created: u.created_at, text: u.description_ast ? astToText(u.description_ast) : u.description })),
      related: (data.related ?? []).slice(0, 10).map((r: any) => ({ id: r.image_url ?? r.uuid, title: r.name, url: r.chart_url })),
      url: data.chart_url,
    };
    if (includeComments) result.commentList = await loadComments(ctx, uid, commentsSort === 'top');
    return result;
  },
});

async function loadComments(ctx: ToolContext, uid: string, byRating: boolean) {
  const data = await tvJson(ctx, `/api/v1/ideas/${uid}/comments/tree/`, { auth: 'optional', query: { offset: 0, sort_by_rating: byRating } });
  const items: any[] = Array.isArray(data) ? data : data?.results ?? [];
  return items.map((c) => ({
    id: c.id,
    parentId: c.parent_id ?? undefined,
    depth: c.depth,
    author: c.user?.username,
    created: c.created_at,
    likes: c.likes_count,
    likedByMe: c.user_vote === 1 || undefined,
    text: c.comment_ast ? astToText(c.comment_ast) : c.comment,
  }));
}

export const ideaComments = defineTool({
  name: 'tv_idea_comments',
  title: 'Idea / script comments',
  description: 'Comments on an idea or published script (threaded: parentId/depth).',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: { id: publicationInput, sort: z.enum(['top', 'newest']).default('top') },
  async run({ id, sort }, ctx) {
    const uid = publicationUid(id);
    return loadComments(ctx, uid, sort === 'top');
  },
});

export const ideaInteract = defineTool({
  name: 'tv_idea_interact',
  title: 'Boost / favorite an idea or script',
  description: 'Boosts (likes) or un-boosts an idea or published script, or adds it to / removes it from your favorites.',
  category: 'community',
  access: 'write',
  auth: 'required',
  input: { id: publicationInput, action: z.enum(['boost', 'unboost', 'favorite', 'unfavorite']) },
  async run({ id, action }, ctx) {
    const uid = publicationUid(id);
    if (action === 'boost' || action === 'unboost') {
      const data = await tvJson(ctx, `/api/v1/ideas/${uid}/like/`, { method: 'POST', json: { value: action === 'boost' ? 1 : 0 } });
      return { id: uid, boosted: data?.result === 'like', boosts: data?.score };
    }
    await tvJson(ctx, action === 'favorite' ? '/add-to-favorites/' : '/remove-from-favorites/', { method: 'POST', multipart: { uid } });
    return { id: uid, favorite: action === 'favorite' };
  },
});

export const ideaComment = defineTool({
  name: 'tv_idea_comment',
  title: 'Comment on an idea or script',
  description:
    'Posts, edits or likes a comment on an idea / published script. Note: TradingView may require a browser CAPTCHA for new comments; '
    + 'if so the tool says so and the comment has to be posted on the website.',
  category: 'community',
  access: 'write',
  auth: 'required',
  input: {
    id: publicationInput,
    action: z.enum(['post', 'edit', 'like']).default('post'),
    text: z.string().max(5000).optional(),
    replyTo: z.number().int().optional().describe('Comment id to reply to (post).'),
    commentId: z.number().int().optional().describe('Comment to edit or like.'),
  },
  async run({ id, action, text, replyTo, commentId }, ctx) {
    const uid = publicationUid(id);
    if (action === 'like') {
      if (!commentId) throw new TvError('INVALID_ARGUMENT', 'commentId is required');
      const data = await tvJson(ctx, `/api/v1/ideas/${uid}/comments/${commentId}/like/`, { method: 'POST', json: {} });
      return { commentId, liked: data?.result === 'like', likes: data?.score };
    }
    if (!text) throw new TvError('INVALID_ARGUMENT', 'text is required');
    if (action === 'edit') {
      if (!commentId) throw new TvError('INVALID_ARGUMENT', 'commentId is required');
      const data = await tvJson(ctx, `/api/v1/ideas/${uid}/comments/${commentId}/`, { method: 'PUT', json: { comment: text } });
      return { edited: true, commentId, comment: data };
    }
    const data = await tvJson(ctx, `/api/v1/ideas/${uid}/comments/`, { method: 'POST', json: { comment: text, parent_id: replyTo ?? null } });
    if (data?.rc_v2_required || data?.rc_fail) {
      throw new TvError('HTTP_ERROR', 'TradingView requires a CAPTCHA to post this comment; post it on tradingview.com instead.');
    }
    return { posted: true, commentId: data?.id, url: `${TV_ORIGIN}/chart/-/${uid}/` };
  },
});

export const ideaDelete = defineTool({
  name: 'tv_idea_delete',
  title: 'Delete one of your ideas',
  description: 'Deletes an idea you published. Confirm with the user first.',
  category: 'community',
  access: 'destructive',
  auth: 'required',
  input: { id: publicationInput, confirm: schemas.confirm },
  async run({ id }, ctx) {
    const uid = publicationUid(id);
    await tvJson(ctx, '/idea-delete/', { method: 'POST', multipart: { image_url: uid } });
    return { deleted: uid };
  },
});

// ------------------------------------------------------------------- minds

function summarizeMind(m: any) {
  return {
    id: m.uid,
    author: m.author?.username,
    created: m.created,
    modified: m.modified !== m.created ? m.modified : undefined,
    text: astToText(m.text_ast) || m.text,
    symbols: m.symbols ? Object.values(m.symbols) : undefined,
    likes: m.total_likes,
    comments: m.total_comments,
    likedByMe: m.like_status === 'like' || undefined,
    access: m.access,
    hidden: m.hidden || undefined,
    url: m.url,
  };
}

function cursorOf(next: string | null | undefined) {
  if (!next) return undefined;
  try {
    return new URL(next, TV_ORIGIN).searchParams.get('c') ?? undefined;
  } catch {
    return undefined;
  }
}

export const mindsList = defineTool({
  name: 'tv_minds_list',
  title: 'Minds (community posts)',
  description: 'Short community posts ("Minds") about a symbol, or by a user. Use cursor from the previous result for the next page.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: {
    symbol: z.string().optional().describe('e.g. "NASDAQ:AAPL".'),
    author: z.string().optional().describe('Username (instead of symbol).'),
    language: z.string().default('en'),
    limit: schemas.limit(20, 50),
    cursor: z.string().optional(),
  },
  async run({ symbol, author, language, limit, cursor }, ctx) {
    if (!symbol && !author) throw new TvError('INVALID_ARGUMENT', 'Pass symbol or author');
    const data = await tvJson(ctx, '/api/v2/minds/', {
      auth: 'optional',
      query: author ? { f: 'user', user: author, locale: language, limit, c: cursor } : { symbol, limit, c: cursor },
    });
    return { results: (data?.results ?? []).map(summarizeMind), nextCursor: cursorOf(data?.next) };
  },
});

export const mindGet = defineTool({
  name: 'tv_mind_get',
  title: 'Read a Mind with comments',
  description: 'One Mind post and its comments.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: { id: z.string().describe('Mind uid (from tv_minds_list or the ?mind= part of its URL).'), sort: z.enum(['popular', 'newest']).default('popular') },
  async run({ id, sort }, ctx) {
    const uid = /[?&]mind=([\w-]+)/.exec(id)?.[1] ?? id;
    const [mind, comments] = await Promise.all([
      tvJson(ctx, `/api/v2/minds/${uid}/`, { auth: 'optional' }),
      tvJson(ctx, `/api/v2/minds/${uid}/comments/`, { auth: 'optional', query: { sort } }).catch(() => []),
    ]);
    const flatten = (items: any[] = [], depth = 0): any[] => items.flatMap((c) => [
      { id: c.uid, depth, author: c.author?.username, created: c.created, likes: c.total_likes, text: astToText(c.text_ast) || c.text },
      ...flatten(c.children, depth + 1),
    ]);
    return { ...summarizeMind(mind), commentList: flatten(Array.isArray(comments) ? comments : comments?.results) };
  },
});

/** Builds a Minds text AST from plain text; "$AAPL"-style or "EXCH:TICKER" tokens of the given symbols become symbol tags. */
export function mindAst(text: string, symbols: string[]) {
  const byTicker = new Map(symbols.map((s) => [s.split(':').pop()!.toUpperCase(), s]));
  const token = /\$([A-Za-z0-9.!_]+)|\b([A-Z0-9_]+:[A-Z0-9.!_]+)\b/g;
  const paragraphs = text.split(/\n{2,}/).map((para) => {
    const children: unknown[] = [];
    let last = 0;
    for (const m of para.matchAll(token)) {
      const full = m[2] ?? byTicker.get(m[1].toUpperCase());
      if (!full) continue;
      if (m.index! > last) children.push(para.slice(last, m.index));
      children.push({ type: 'symbol', params: { text: full.split(':').pop(), symbol: full } });
      last = m.index! + m[0].length;
    }
    if (last < para.length) children.push(para.slice(last));
    return { type: 'p', children };
  });
  return { type: 'root', children: paragraphs };
}

export const mindPost = defineTool({
  name: 'tv_mind_post',
  title: 'Post / edit / delete a Mind',
  description:
    'Publishes a Mind (short post) tagged with symbols, edits or deletes one of yours, hides it, likes/unlikes any Mind, or comments on one. '
    + 'In text, write "$AAPL" (or "NASDAQ:AAPL") to tag a symbol listed in symbols.',
  category: 'community',
  access: 'destructive',
  auth: 'required',
  input: {
    action: z.enum(['post', 'edit', 'delete', 'hide', 'unhide', 'like', 'unlike', 'comment']).default('post'),
    id: z.string().optional().describe('Mind uid (all actions except post).'),
    text: z.string().max(5000).optional(),
    symbols: z.array(z.string()).default([]).describe('Symbols to tag, e.g. ["NASDAQ:AAPL"].'),
    access: z.enum(['public', 'followers_only', 'subscribers_only', 'private']).default('public'),
    replyToComment: z.string().optional().describe('Comment uid to reply to (comment).'),
    confirm: z.boolean().default(false).describe('Must be true to delete.'),
  },
  async run({ action, id, text, symbols, access, replyToComment, confirm }, ctx) {
    if (action !== 'post' && !id) throw new TvError('INVALID_ARGUMENT', 'id is required');
    const symbolMap = Object.fromEntries(symbols.map((s) => [s.split(':').pop()!, s]));
    switch (action) {
      case 'post':
      case 'edit': {
        if (!text) throw new TvError('INVALID_ARGUMENT', 'text is required');
        const body = { text, text_ast: mindAst(text, symbols), symbols: symbolMap, ...(action === 'post' ? { access } : {}) };
        const data = action === 'post'
          ? await tvJson(ctx, '/api/v2/minds/', { method: 'POST', json: body })
          : await tvJson(ctx, `/api/v2/minds/${id}/`, { method: 'PUT', json: body });
        return { [action === 'post' ? 'posted' : 'edited']: true, ...summarizeMind(data ?? {}) };
      }
      case 'delete':
        if (!confirm) throw new TvError('INVALID_ARGUMENT', 'Set confirm: true to delete (ask the user first).');
        await tvJson(ctx, `/api/v2/minds/${id}/`, { method: 'DELETE', headers: { 'content-type': 'application/json' } });
        return { deleted: id };
      case 'hide':
      case 'unhide':
        await tvJson(ctx, `/api/v2/minds/${id}/hide/`, { method: 'POST', json: { hide: action === 'hide' } });
        return { id, hidden: action === 'hide' };
      case 'like':
      case 'unlike': {
        const data = await tvJson(ctx, `/api/v1/minds/${id}/like/`, { method: 'POST', json: { like: action === 'like' } });
        return { id, liked: data?.like_status === 'like', likes: data?.total_likes };
      }
      case 'comment': {
        if (!text) throw new TvError('INVALID_ARGUMENT', 'text is required');
        const data = await tvJson(ctx, `/api/v2/minds/${id}/comments/`, { method: 'POST', json: { text, root: replyToComment } });
        return { commented: true, commentId: data?.uid };
      }
    }
  },
});

// ---------------------------------------------------------------- scripts

export const communityScripts = defineTool({
  name: 'tv_community_scripts',
  title: 'Browse community scripts',
  description:
    'Community scripts (Indicators & Strategies pages): top, trending, editors\' picks or recent; filter by type (indicators, strategies, libraries), '
    + 'access (open source, protected, invite-only, paid), author, or search text. Use tv_get_indicator_info / tv_get_indicator_values with the returned scriptId.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: {
    sort: z.enum(['week_popular', 'trending', 'recent', 'picked_time', 'latest_popular']).default('week_popular'),
    type: z.array(z.enum(['indicators', 'strategies', 'libraries'])).optional(),
    access: z.enum(['all', 'open', 'protected', 'invite_only', 'paid']).default('all'),
    author: z.string().optional(),
    search: z.string().optional(),
    page: z.number().int().min(1).default(1),
    perPage: schemas.limit(20, 100),
  },
  async run(args, ctx) {
    const data = await tvJson(ctx, '/api/v1/scripts/', {
      auth: 'optional',
      query: {
        page: args.page,
        per_page: args.perPage,
        sort: args.sort,
        script_type: args.type?.length ? args.type.join(',') : 'all',
        script_access: args.access === 'paid' ? 'all' : args.access,
        is_in_script_package: args.access === 'paid' ? true : undefined,
        by: args.author,
        q: args.search,
      },
    });
    return listEnvelope(data, args.page);
  },
});

export const myScriptAccess = defineTool({
  name: 'tv_scripts_with_access',
  title: 'Invite-only scripts I can use',
  description: 'Invite-only / paid community scripts other authors have granted you access to.',
  category: 'community',
  access: 'read',
  auth: 'required',
  input: {},
  async run(_args, ctx) {
    const data = await tvJson(ctx, '/pubscripts-get/personal-access/');
    const items: any[] = Array.isArray(data) ? data : data?.results ?? [];
    return items.map((s) => ({ scriptId: s.scriptIdPart, title: s.scriptName ?? s.title, author: s.author?.username, version: s.version, url: s.chartUrl ?? s.imageUrl }));
  },
});

export const scriptAccessManage = defineTool({
  name: 'tv_script_access_manage',
  title: 'Manage invite-only script access',
  description: 'For your invite-only scripts: grant a user access (optionally until a date), change their expiration, or revoke access. List users with tv_pine_access_list.',
  category: 'community',
  access: 'destructive',
  auth: 'required',
  input: {
    scriptId: z.string().regex(/^PUB;/).describe('PUB;… id of your invite-only script.'),
    username: z.string(),
    action: z.enum(['grant', 'set_expiration', 'revoke']),
    expiration: z.string().optional().describe('ISO date access ends (grant/set_expiration). Omit for no expiration.'),
    confirm: z.boolean().default(false).describe('Must be true to revoke access.'),
  },
  async run({ scriptId, username, action, expiration, confirm }, ctx) {
    if (action === 'revoke' && !confirm) throw new TvError('INVALID_ARGUMENT', `Set confirm: true to revoke ${username}'s access (ask the user first).`);
    const exp = expiration ? new Date(expiration).toISOString() : undefined;
    const path = action === 'grant' ? '/pine_perm/add/' : action === 'revoke' ? '/pine_perm/remove/' : '/pine_perm/modify_user_expiration/';
    const data = await tvJson(ctx, path, { method: 'POST', form: { pine_id: scriptId, username_recip: username, expiration: exp } });
    return { scriptId, username, action, expiration: exp ?? null, status: data?.status ?? 'ok' };
  },
});

// ------------------------------------------------------------------ people

function summarizeUser(u: any) {
  return {
    username: u.username,
    url: u.uri ? `${TV_ORIGIN}${u.uri}` : `${TV_ORIGIN}/u/${u.username}/`,
    bio: u.signature ?? u.bio ?? u.status,
    plan: u.pro_plan,
    badges: (u.badges ?? []).map((b: any) => b.verbose_name ?? b.name),
    followers: u.followers_count ?? u.followers,
    following: u.following_count,
    posts: u.posts,
    reputation: u.reputation,
    joined: u.date_joined,
    lastVisit: u.last_visit ?? u.last_login,
    online: u.is_online,
    youFollow: u.follow_status === 'follow' || u.follow_status === true || undefined,
    isBroker: u.is_broker || undefined,
    publications: u.publications,
    website: u.website || undefined,
    twitter: u.twitter_username || undefined,
    youtube: u.youtube_channel || undefined,
  };
}

export const userProfile = defineTool({
  name: 'tv_user_profile',
  title: 'User profile',
  description: 'A TradingView user\'s public profile: bio, plan, badges, followers, following, reputation, ideas/scripts counts, social links.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: { username: z.string().min(1) },
  async run({ username }, ctx) {
    const data = await tvJson(ctx, `/api/v1/user/profile/${encodeURIComponent(username)}/`, { auth: 'optional', query: { by: 'username' } });
    return summarizeUser(data);
  },
});

export const userSearch = defineTool({
  name: 'tv_user_search',
  title: 'Search users',
  description: 'Finds TradingView users (authors) by name prefix.',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: { query: z.string().min(1), includeBrokers: z.boolean().default(false), limit: schemas.limit(20, 50) },
  async run({ query, includeBrokers, limit }, ctx) {
    const data = await tvJson(ctx, '/username_hint/', { auth: 'optional', query: { s: query, show_brokers: includeBrokers || undefined } });
    return (Array.isArray(data) ? data : []).slice(0, limit).map((u: any) => ({ username: u.username, inactive: u.inactive || undefined, url: `${TV_ORIGIN}/u/${u.username}/` }));
  },
});

export const userConnections = defineTool({
  name: 'tv_user_connections',
  title: 'Followers / following',
  description: 'Who follows a user, or who they follow (omit username for your own account).',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: {
    username: z.string().optional(),
    list: z.enum(['followers', 'following']).default('followers'),
    limit: schemas.limit(50, 200),
    cursor: z.string().optional(),
  },
  async run({ username, list, limit, cursor }, ctx) {
    const name = username ?? (await ctx.session.requireUser()).username;
    const data = await tvJson(ctx, `/api/v2/users/${encodeURIComponent(name)}/${list}/`, { auth: 'optional', query: { limit, c: cursor } });
    return { username: name, list, total: data?.meta?.total, results: (data?.results ?? []).map(summarizeUser), nextCursor: cursorOf(data?.next) };
  },
});

export const userFollow = defineTool({
  name: 'tv_user_follow',
  title: 'Follow / unfollow / ignore a user',
  description: 'Follows or unfollows a user, or adds/removes them from your ignore list (hides their content and messages).',
  category: 'community',
  access: 'write',
  auth: 'required',
  input: { username: z.string().min(1), action: z.enum(['follow', 'unfollow', 'ignore', 'unignore']) },
  async run({ username, action }, ctx) {
    if (action === 'follow' || action === 'unfollow') {
      const data = await tvJson(ctx, `/api/v1/users/${encodeURIComponent(username)}/follow/`, { method: action === 'follow' ? 'PUT' : 'DELETE' });
      return { username, following: action === 'follow', followers: data?.followers };
    }
    await tvJson(ctx, `/api/v1/user/privacy/ignore_list/${action === 'ignore' ? 'add' : 'remove'}/`, { method: 'POST', multipart: { username } });
    return { username, ignored: action === 'ignore' };
  },
});

export const ignoreList = defineTool({
  name: 'tv_ignore_list',
  title: 'Ignored users',
  description: 'Users on your ignore list (their ideas, comments and messages are hidden from you).',
  category: 'community',
  access: 'read',
  auth: 'required',
  input: {},
  async run(_args, ctx) {
    const data = await tvJson(ctx, '/api/v1/user/privacy/ignore_list/', { query: { exclude_userpic: true } });
    return (Array.isArray(data) ? data : data?.results ?? []).map((u: any) => ({ id: u.id, username: u.username }));
  },
});

export const userFeed = defineTool({
  name: 'tv_user_posts',
  title: 'A user\'s posts',
  description: 'A user\'s recent ideas, scripts and Minds in one feed (their profile page).',
  category: 'community',
  access: 'read',
  auth: 'optional',
  input: {
    username: z.string().min(1),
    types: z.array(z.enum(['idea', 'mind', 'script'])).default(['idea', 'mind', 'script']),
    cursor: z.string().optional(),
  },
  async run({ username, types, cursor }, ctx) {
    const data = await tvJson(ctx, `/api/v2/users/${encodeURIComponent(username)}/posts/`, { auth: 'optional', query: { types, c: cursor } });
    return {
      username,
      results: (data?.results ?? []).map((p: any) => ({ type: p.type, ...(p.type === 'mind' ? summarizeMind(p.data) : summarizePublication(p.data)) })),
      nextCursor: cursorOf(data?.next),
    };
  },
});

// ------------------------------------------------------------------- chats

export const chatList = defineTool({
  name: 'tv_chat_list',
  title: 'Private chats',
  description: 'Your private chats / messages: rooms with their members, last message and unread count.',
  category: 'community',
  access: 'read',
  auth: 'required',
  input: { limit: schemas.limit(30, 200) },
  async run({ limit }, ctx) {
    const data = await tvJson(ctx, '/chats/get/', { query: { limit } });
    return (Array.isArray(data) ? data : data?.results ?? []).map((r: any) => ({
      roomId: r.room_id,
      title: r.title,
      members: r.members_count,
      membersPreview: (r.first_members_info ?? []).map((m: any) => m.username),
      lastMessage: r.last_message,
      updated: r.updated,
      unread: r.new_msgs,
    }));
  },
});

export const chatMessages = defineTool({
  name: 'tv_chat_messages',
  title: 'Read chat messages',
  description: 'Messages of a private chat room (newest page first; increase offset for older ones).',
  category: 'community',
  access: 'read',
  auth: 'required',
  input: { roomId: z.string().min(1), offset: schemas.offset },
  async run({ roomId, offset }, ctx) {
    const data = await tvJson(ctx, '/conversation-status/', { query: { room_id: roomId, offset } });
    return (data?.messages ?? []).map((m: any) => ({ id: m.id, time: m.time, from: m.username, text: m.text, type: m.type, meta: m.meta || undefined }));
  },
});

export const chatSend = defineTool({
  name: 'tv_chat_send',
  title: 'Send a private message',
  description: 'Sends a message in a private chat room, or starts a chat with users (pass usernames) and sends the first message.',
  category: 'community',
  access: 'write',
  auth: 'required',
  input: {
    text: z.string().min(1).max(5000),
    roomId: z.string().optional(),
    usernames: z.array(z.string()).optional().describe('Start (or reopen) a chat with these users.'),
    symbol: z.string().optional().describe('Symbol attached to the message.'),
  },
  async run({ text, roomId, usernames, symbol }, ctx) {
    let room = roomId;
    if (!room) {
      if (!usernames?.length) throw new TvError('INVALID_ARGUMENT', 'Pass roomId or usernames');
      const body = new URLSearchParams();
      for (const u of usernames) body.append('members_usernames[]', u);
      const created = await tvJson(ctx, '/chats/create/', { method: 'POST', body: body.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
      room = created?.room?.room_id;
      if (!room) throw new TvError('HTTP_ERROR', 'Could not open a chat with those users', { details: created });
    }
    const data = await tvJson(ctx, '/conversation-post/', {
      method: 'POST',
      form: { room_id: room, text, symbol: symbol ?? '', meta: JSON.stringify({ text: '' }), is_private: 1 },
      redirect: 'manual',
    });
    if (data?.warning) throw new TvError('HTTP_ERROR', `${data.errorTitle ?? 'Not sent'}: ${data.warning}`);
    return { sent: true, roomId: room };
  },
});

export const chatManage = defineTool({
  name: 'tv_chat_manage',
  title: 'Manage a chat',
  description: 'Marks a chat read/unread, renames it, leaves it, or deletes messages you sent.',
  category: 'community',
  access: 'destructive',
  auth: 'required',
  input: {
    roomId: z.string().min(1),
    action: z.enum(['mark_read', 'mark_unread', 'rename', 'leave', 'delete_messages']),
    title: z.string().optional(),
    messageIds: z.array(z.union([z.string(), z.number()])).optional(),
    confirm: z.boolean().default(false).describe('Must be true to leave or delete messages.'),
  },
  async run({ roomId, action, title, messageIds, confirm }, ctx) {
    if ((action === 'leave' || action === 'delete_messages') && !confirm) {
      throw new TvError('INVALID_ARGUMENT', 'Set confirm: true for this action (ask the user first).');
    }
    if (action === 'mark_read' || action === 'mark_unread') {
      await tvJson(ctx, '/chats/status/', { method: 'POST', form: { room_id: roomId, mark_as_unread: action === 'mark_unread' } });
    } else if (action === 'rename') {
      if (!title) throw new TvError('INVALID_ARGUMENT', 'title is required');
      await tvJson(ctx, '/chats/title/', { method: 'POST', form: { room_id: roomId, room_title: title } });
    } else if (action === 'leave') {
      await tvJson(ctx, '/chats/leave/', { method: 'POST', form: { room_id: roomId } });
    } else {
      if (!messageIds?.length) throw new TvError('INVALID_ARGUMENT', 'messageIds is required');
      const body = new URLSearchParams();
      for (const id of messageIds) body.append('ids[]', String(id));
      await tvApi(ctx, '/conversation-delete/', { method: 'POST', body: body.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
    }
    return { roomId, action, done: true };
  },
});

export const communityTools = [
  ideasList,
  ideaGet,
  ideaComments,
  ideaInteract,
  ideaComment,
  ideaDelete,
  mindsList,
  mindGet,
  mindPost,
  communityScripts,
  myScriptAccess,
  scriptAccessManage,
  userProfile,
  userSearch,
  userConnections,
  userFollow,
  ignoreList,
  userFeed,
  chatList,
  chatMessages,
  chatSend,
  chatManage,
];
