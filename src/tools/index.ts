import { accountTools } from './account.js';
import { alertTools } from './alerts.js';
import { chartTools } from './charts.js';
import { communityTools } from './community.js';
import { indicatorTools } from './indicators.js';
import { marketTools } from './market.js';
import { newsTools } from './news.js';
import { paperTools } from './papertrading.js';
import { pineTools } from './pine.js';
import { portfolioTools } from './portfolios.js';
import { screenerTools } from './screener.js';
import { screenTools } from './screens.js';
import type { ToolDefinition } from './types.js';
import { watchlistTools } from './watchlists.js';

/** Every tool the server exposes, in the order clients list them. */
export const allTools: ToolDefinition<any>[] = [
  ...accountTools,
  ...marketTools,
  ...screenerTools,
  ...screenTools,
  ...newsTools,
  ...indicatorTools,
  ...pineTools,
  ...alertTools,
  ...watchlistTools,
  ...chartTools,
  ...communityTools,
  ...portfolioTools,
  ...paperTools,
];
