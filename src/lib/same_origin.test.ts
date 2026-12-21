import { describe, expect, it } from 'vitest';
import { isSameOriginRequest, sameOriginOnly } from './same_origin';

const req = (headers: Record<string, string>, url = 'https://krida.example.org/api/trpc/x') =>
  new Request(url, { method: 'POST', headers });

describe('isSameOriginRequest', () => {
  it('trusts Sec-Fetch-Site when present', () => {
    expect(isSameOriginRequest(req({ 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(isSameOriginRequest(req({ 'sec-fetch-site': 'same-site' }))).toBe(false);
    expect(isSameOriginRequest(req({ 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(
      isSameOriginRequest(
        req({ 'sec-fetch-site': 'cross-site', origin: 'https://krida.example.org' })
      )
    ).toBe(false);
  });

  it('falls back to Origin', () => {
    expect(isSameOriginRequest(req({ origin: 'https://krida.example.org' }))).toBe(true);
    expect(isSameOriginRequest(req({ origin: 'https://evil.example.org' }))).toBe(false);
    expect(
      isSameOriginRequest(
        req({ origin: 'https://krida.example.org' }, 'http://internal:3000/api/trpc/x'),
        'https://krida.example.org/'
      )
    ).toBe(true);
  });

  it('allows non-browser requests with neither header', () => {
    expect(isSameOriginRequest(req({}))).toBe(true);
  });
});

describe('sameOriginOnly', () => {
  const site = 'https://akshara.example.org';
  const handler = sameOriginOnly(() => new Response('ok'), site);
  const post = (headers: Record<string, string>, body?: BodyInit, url = `${site}/api/trpc/x`) =>
    handler(new Request(url, { method: 'POST', headers, body }));

  it("answers the site's own pages, older browsers behind a proxy and server calls", async () => {
    // fetch from the admin's open tab (tRPC client, relative /api/trpc)
    expect((await post({ 'sec-fetch-site': 'same-origin', origin: site })).status).toBe(200);
    // a browser without Sec-Fetch-Site, served through a proxy with an internal URL
    expect(
      (await post({ origin: site }, undefined, 'http://internal:3000/api/trpc/x')).status
    ).toBe(200);
    // no browser headers at all (curl, server-to-server)
    expect((await post({})).status).toBe(200);
  });

  it('refuses a form another site submits with the admin cookie', async () => {
    const form = new FormData();
    form.set('batch_id', '1');
    const response = await post(
      { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example', cookie: 'session=admin' },
      form
    );
    expect(response.status).toBe(403);
    // a sibling subdomain is not this site either
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
  });
});
