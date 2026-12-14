/** Stands in for https-proxy-agent in the Worker bundle: Workers never use an HTTP proxy. */
export class HttpsProxyAgent {
  constructor() {
    throw new Error('https-proxy-agent is not available on Cloudflare Workers.');
  }
}
