/** Regenerates docs/TOOLS.md from the tool registry: `npm run docs`. */
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { allTools } from '../src/tools/index.js';

const SECTIONS: Record<string, string> = {
  account: 'Account & connection',
  'market-data': 'Market data',
  screener: 'Screeners',
  calendars: 'Calendars',
  news: 'News',
  indicators: 'Indicators & backtesting',
  pine: 'Pine Script',
  alerts: 'Alerts',
  watchlists: 'Watchlists',
  charts: 'Chart layouts, drawings & templates',
  community: 'Community: ideas, Minds, scripts, people, chats',
  portfolios: 'Portfolios',
  'paper-trading': 'Paper trading',
};
const ACCESS = { read: 'read', write: 'changes account', destructive: 'deletes / overwrites (needs `confirm`)' };
const AUTH = { none: 'no', optional: 'optional', required: '**yes**' };

const lines = [
  '# Tool catalog',
  '',
  `${allTools.length} tools. Generated from the code by \`npm run docs\`: do not edit by hand.`,
  '',
  '"Account" says whether the tool needs a connected TradingView account. Every argument is described in the tool\'s JSON schema, which MCP clients show.',
  '',
];
for (const [category, title] of Object.entries(SECTIONS)) {
  const tools = allTools.filter((t) => t.category === category);
  if (!tools.length) continue;
  lines.push(`## ${title}`, '', '| Tool | What it does | Account | Access | Arguments |', '|---|---|---|---|---|');
  for (const tool of tools) {
    const schema = z.toJSONSchema(z.object(tool.input), { io: 'input' }) as { properties?: Record<string, unknown>; required?: string[] };
    const args = Object.keys(schema.properties ?? {}).map((k) => (schema.required?.includes(k) ? `**${k}**` : k)).join(', ') || '–';
    const description = tool.description.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
    lines.push(`| \`${tool.name}\` | ${description} | ${AUTH[tool.auth]} | ${ACCESS[tool.access]} | ${args} |`);
  }
  lines.push('');
}
lines.push('Bold arguments are required.', '');
writeFileSync(new URL('../docs/TOOLS.md', import.meta.url), lines.join('\n'));
console.log(`docs/TOOLS.md: ${allTools.length} tools`);
