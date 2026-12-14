import { z } from 'zod';
import { tvJson } from '../tv/api.js';
import { describeError, TvError } from '../tv/errors.js';
import { defineTool } from './types.js';

const STORE_LABELS = {
  kv: 'persistent (Cloudflare KV)',
  redis: 'persistent (Redis)',
  memory: 'in-memory (a session set at runtime is lost when the server restarts)',
} as const;

const PLAN_NAMES: Record<string, string> = {
  '': 'Basic (free)',
  pro: 'Essential',
  pro_plus: 'Plus',
  pro_premium: 'Premium',
  pro_expert: 'Expert',
  pro_ultimate: 'Ultimate',
  pro_realtime: 'Pro real-time',
};

export const sessionStatus = defineTool({
  name: 'tv_session_status',
  title: 'Account connection status',
  description:
    'Shows whether the server is connected to a TradingView account (and which one, its plan), where the session comes from, '
    + 'and whether it is read-only. Call this first if account tools fail.',
  category: 'account',
  access: 'read',
  auth: 'none',
  input: {},
  async run(_args, ctx) {
    const source = await ctx.session.source();
    const base = {
      readOnly: ctx.config.readOnly,
      sessionStore: STORE_LABELS[ctx.session.storeKind],
    };
    if (source === 'none' && !ctx.config.username) {
      return { signedIn: false, ...base, howToConnect: 'Set the TV_SESSIONID and TV_SESSIONID_SIGN secrets on the server, or call tv_set_session / tv_login.' };
    }
    try {
      const user = await ctx.session.user({ refresh: true });
      if (!user) return { signedIn: false, source, ...base };
      return {
        signedIn: true,
        source,
        username: user.username,
        userId: user.id,
        plan: PLAN_NAMES[user.plan] ?? user.plan,
        isPaid: user.isPro,
        ...base,
      };
    } catch (error) {
      return { signedIn: false, source, error: describeError(error), ...base };
    }
  },
});

export const setSession = defineTool({
  name: 'tv_set_session',
  title: 'Connect with session cookies',
  description:
    'Connects the server to a TradingView account using the browser cookies "sessionid" and "sessionid_sign" (DevTools > Application > Cookies > tradingview.com). '
    + 'Overrides the server\'s environment session until tv_logout. Prefer setting TV_SESSIONID / TV_SESSIONID_SIGN on the server so cookies never pass through chat.',
  category: 'account',
  access: 'write',
  auth: 'none',
  input: {
    sessionid: z.string().min(10).describe('Value of the "sessionid" cookie.'),
    sessionidSign: z.string().min(5).optional().describe('Value of the "sessionid_sign" cookie.'),
  },
  async run({ sessionid, sessionidSign }, ctx) {
    await ctx.session.setSession({ sessionid: sessionid.trim(), sessionidSign: sessionidSign?.trim() });
    try {
      const user = await ctx.session.user({ refresh: true });
      return { connected: true, username: user?.username, plan: PLAN_NAMES[user?.plan ?? ''] ?? user?.plan };
    } catch (error) {
      await ctx.session.clearSession();
      throw new TvError('AUTH_ERROR', `Those cookies were not accepted by TradingView, so they were not saved: ${describeError(error)}`);
    }
  },
});

export const login = defineTool({
  name: 'tv_login',
  title: 'Sign in with username & password',
  description:
    'Signs in to TradingView with a username/email and password and keeps the session. Fails when TradingView asks for a CAPTCHA or 2FA code: '
    + 'then use tv_set_session with browser cookies instead. Prefer the TV_USERNAME / TV_PASSWORD server settings so the password never passes through chat.',
  category: 'account',
  access: 'write',
  auth: 'none',
  input: { username: z.string().min(1), password: z.string().min(1), remember: z.boolean().default(true) },
  async run({ username, password, remember }, ctx) {
    const result = await ctx.session.login(username, password, remember);
    const user = await ctx.session.user({ refresh: true }).catch(() => null);
    return { connected: true, username: user?.username ?? result.user?.username ?? username, plan: PLAN_NAMES[user?.plan ?? ''] ?? user?.plan };
  },
});

export const logout = defineTool({
  name: 'tv_logout',
  title: 'Disconnect runtime session',
  description: 'Forgets a session set with tv_set_session / tv_login. A session configured in the server environment stays in use.',
  category: 'account',
  access: 'write',
  auth: 'none',
  input: {},
  async run(_args, ctx) {
    await ctx.session.clearSession();
    return { cleared: true, nowUsing: await ctx.session.source() };
  },
});

export const myProfile = defineTool({
  name: 'tv_my_profile',
  title: 'My profile & settings',
  description: 'Your account: username, plan, followers, reputation, bio, social links, privacy settings.',
  category: 'account',
  access: 'read',
  auth: 'required',
  input: {},
  async run(_args, ctx) {
    const user = await ctx.session.requireUser();
    const [profile, settings] = await Promise.all([
      tvJson(ctx, `/api/v1/user/profile/${encodeURIComponent(user.username)}/`, { query: { by: 'username' } }).catch(() => null),
      tvJson(ctx, '/api/v1/user/profile/settings/').catch(() => null),
    ]);
    return {
      username: user.username,
      userId: user.id,
      plan: PLAN_NAMES[user.plan] ?? user.plan,
      isPaid: user.isPro,
      email: user.email,
      joined: user.dateJoined ?? profile?.date_joined,
      reputation: user.reputation,
      followers: profile?.followers_count ?? user.followers,
      following: profile?.following_count ?? user.following,
      publications: profile?.publications,
      badges: (profile?.badges ?? []).map((b: any) => b.verbose_name ?? b.name),
      bio: settings?.signature ?? profile?.signature,
      website: settings?.website || undefined,
      twitter: settings?.twitter_username || undefined,
      youtube: settings?.youtube_channel || undefined,
      facebook: settings?.facebook_username || undefined,
      instagram: settings?.instagram_username || undefined,
      onlineStatusVisible: settings?.online_tracking,
      blockPrivateChatInvites: settings?.disallow_adding_to_private_chats,
      url: `https://www.tradingview.com/u/${user.username}/`,
    };
  },
});

export const updateProfile = defineTool({
  name: 'tv_update_profile',
  title: 'Edit profile',
  description: 'Edits your public profile (Settings > Public profile): bio, website and social links, online status visibility, private chat invites.',
  category: 'account',
  access: 'write',
  auth: 'required',
  input: {
    bio: z.string().max(1000).optional(),
    website: z.string().optional(),
    twitter: z.string().optional(),
    youtube: z.string().optional(),
    facebook: z.string().optional(),
    instagram: z.string().optional(),
    showOnlineStatus: z.boolean().optional(),
    blockPrivateChatInvites: z.boolean().optional(),
  },
  async run(args, ctx) {
    const fields = {
      signature: args.bio,
      website: args.website,
      twitter_username: args.twitter,
      youtube_channel: args.youtube,
      facebook_username: args.facebook,
      instagram_username: args.instagram,
      online_tracking: args.showOnlineStatus,
      disallow_adding_to_private_chats: args.blockPrivateChatInvites,
    };
    const changed = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    if (!Object.keys(changed).length) throw new TvError('INVALID_ARGUMENT', 'Pass at least one field to change');
    await tvJson(ctx, '/api/v1/user/profile/settings/', { method: 'POST', multipart: changed });
    return { updated: Object.keys(changed) };
  },
});

const SUBTYPE_GROUPS: Record<string, string[]> = {
  comments: ['comment', 'comment_pine', 'mind_commented', 'mind_subscribers_only_commented', 'mention_in_ideas_comment', 'mind_mentioned_in_comment', 'mention_in_script_comment', 'mention_in_chat'],
  boosts: ['vote', 'vote_pine'],
  follows: ['follow_user'],
  script_access: ['access_to_script', 'scripts_purchase'],
  reviews: ['broker_review', 'broker_review_update', 'broker_reply'],
};

export const notifications = defineTool({
  name: 'tv_notifications',
  title: 'Notifications',
  description:
    'Your notifications (the bell): comments, mentions, boosts, new followers, script access — or "following": new posts from people you follow. '
    + 'Optionally marks them as read.',
  category: 'account',
  access: 'read',
  auth: 'required',
  input: {
    feed: z.enum(['me', 'following']).default('me'),
    only: z.enum(['all', 'comments', 'boosts', 'follows', 'script_access', 'reviews']).default('all'),
    markRead: z.boolean().default(false),
    cursor: z.string().optional().describe('next cursor from the previous call.'),
  },
  async run({ feed, only, markRead, cursor }, ctx) {
    const type = feed === 'me' ? 'user' : 'following';
    const subtypes = only === 'all' ? undefined : SUBTYPE_GROUPS[only].join(',');
    const path = feed === 'me' ? '/api/v1/user/onsite_notifications/v2/' : '/api/v2/user/onsite_notifications/';
    const data = await tvJson(ctx, path, { query: { type, subtypes, c: cursor } });
    if (markRead) {
      await tvJson(ctx, '/api/v1/user/onsite_notifications/reset/', { method: 'POST', query: { type, subtypes } }).catch(() => null);
    }
    let next: string | undefined;
    try {
      next = data?.next ? new URL(data.next, 'https://www.tradingview.com').searchParams.get('c') ?? undefined : undefined;
    } catch {
      next = undefined;
    }
    return { feed, results: data?.results ?? [], nextCursor: next, markedRead: markRead };
  },
});

export const reputation = defineTool({
  name: 'tv_reputation_history',
  title: 'Reputation history',
  description: 'Reputation points you received (or gave): who boosted which of your ideas/scripts/comments, by day.',
  category: 'account',
  access: 'read',
  auth: 'required',
  input: { direction: z.enum(['received', 'given']).default('received') },
  async run({ direction }, ctx) {
    const user = await ctx.session.requireUser();
    const data = await tvJson(ctx, '/api/v1/users/reputation/', { query: direction === 'received' ? { user_id: user.id } : { from_user_id: user.id } });
    return (data?.results ?? []).map((day: any) => ({
      date: day.date,
      records: (day.records ?? []).map((r: any) => ({ type: r.type, from: r.initiator_username, to: r.target_username, url: r.entity_url })),
    }));
  },
});

export const accountTools = [sessionStatus, setSession, login, logout, myProfile, updateProfile, notifications, reputation];
