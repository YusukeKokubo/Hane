// route: ページの通信を止める・決めた中身で答える。CDP の Fetch で頼みを途中で止めて決める。
// 決まりがある間だけ CDP を付け、すべての通信を本体へ回すので、unroute で外せば元の速さに戻る。
import type { WebContents } from 'electron';
import { ControlError } from './args.ts';
import { Cdp } from './cdp.ts';

const holder = 'route';

export interface Route {
  pattern: string;
  /** undefined なら止める。 */
  reply?: { status: number; body: string; contentType: string };
  hits: number;
}

/** * を含めば glob（* は何でも）、含まなければ部分一致。大文字と小文字は区別しない。 */
export function matchesPattern(pattern: string, url: string): boolean {
  const p = pattern.toLowerCase();
  const u = url.toLowerCase();
  if (!p.includes('*')) return u.includes(p);
  const regex = new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return regex.test(u);
}

export function guessContentType(body: string): string {
  const head = body.trimStart()[0];
  if (head === '{' || head === '[') return 'application/json';
  if (head === '<') return 'text/html; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

interface Routing {
  routes: Route[];
  cdp: Cdp;
  off: () => void;
}

const routings = new WeakMap<WebContents, Routing>();

/** DevTools を開いたときなどに外から外されていたら、決まりも消えている。 */
function live(wc: WebContents): Routing | undefined {
  const routing = routings.get(wc);
  if (routing && !routing.cdp.isHeld(holder)) {
    routing.off();
    routings.delete(wc);
    return undefined;
  }
  return routing;
}

async function enable(cdp: Cdp, session: string): Promise<void> {
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, session).catch(() => {});
}

export async function addRoute(wc: WebContents, route: Route): Promise<void> {
  let routing = live(wc);
  if (!routing) {
    const cdp = await Cdp.open(wc, holder);
    const routes: Route[] = [];
    const off = [
      cdp.on('Fetch.requestPaused', (params, session) => void answer(cdp, routes, params, session)),
      cdp.on('Target.attachedToTarget', (params) => void enable(cdp, params.sessionId)),
    ];
    routing = { routes, cdp, off: () => off.forEach((f) => f()) };
    routings.set(wc, routing);
    await Promise.all(cdp.sessions().map((s) => enable(cdp, s)));
  }
  // 同じパターンは置き換える。後から足したものが先に当たる。
  routing.routes.splice(0, routing.routes.length, route, ...routing.routes.filter((r) => r.pattern !== route.pattern));
}

/** 頼みを止めて決める。決まりに当たらなければ、そのまま通す。 */
async function answer(cdp: Cdp, routes: Route[], params: any, session: string): Promise<void> {
  const route = routes.find((r) => matchesPattern(r.pattern, params.request.url));
  const requestId = params.requestId;
  try {
    if (!route) return await cdp.send('Fetch.continueRequest', { requestId }, session);
    route.hits++;
    if (!route.reply) return await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, session);
    await cdp.send(
      'Fetch.fulfillRequest',
      {
        requestId,
        responseCode: route.reply.status,
        responseHeaders: [
          { name: 'content-type', value: route.reply.contentType },
          // 差し替えた中身をほかのオリジンの fetch からも読めるように。
          { name: 'access-control-allow-origin', value: '*' },
        ],
        body: Buffer.from(route.reply.body).toString('base64'),
      },
      session,
    );
  } catch {
    // ページが移って頼みが消えたときなど。
  }
}

/** pattern を省くとすべて外す。外した数を返す。 */
export async function removeRoutes(wc: WebContents, pattern?: string): Promise<number> {
  const routing = live(wc);
  if (!routing) return 0;
  const before = routing.routes.length;
  const kept = pattern === undefined ? [] : routing.routes.filter((r) => r.pattern !== pattern);
  routing.routes.splice(0, routing.routes.length, ...kept);
  if (kept.length === 0) {
    routings.delete(wc);
    routing.off();
    await Promise.all(routing.cdp.sessions().map((s) => routing.cdp.send('Fetch.disable', {}, s).catch(() => {})));
    routing.cdp.release(holder);
  }
  return before - kept.length;
}

export function routesText(wc: WebContents): string {
  const routes = live(wc)?.routes ?? [];
  if (routes.length === 0) return '（決まりはない）';
  return routes
    .map((r) => `${r.pattern}  ${r.reply ? `${r.reply.status} で答える（${r.reply.contentType}、${Buffer.byteLength(r.reply.body)} バイト）` : '止める'}  当たった ${r.hits} 回`)
    .join('\n');
}

export function requireRoutePattern(pattern: string | undefined): string {
  if (!pattern) throw new ControlError('パターンがない。例: route "*.png" --abort、route /api/user --body \'{"name":"x"}\'');
  return pattern;
}
