// GitHub Star-History Scraper Actor
import { Actor } from 'apify';
import { CheerioCrawler, Dataset } from 'crawlee';

// Initialize Actor
await Actor.init();

const input = (await Actor.getInput()) ?? {};
const {
  repos = [{ repo: 'vercel/next.js' }],
  useGitHubApi = true,
  githubToken = '',
  perRepoMaxStars = 1000,
  maxRequestsPerCrawl = 1000,
  rateLimitMillis = 300,
} = input;

// Basic helpers
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/**
 * GitHub API helpers
 */
async function ghFetch(path, token) {
  const headers = { Accept: 'application/vnd.github.v3+json' };
  if (token) headers.Authorization = `token ${token}`;
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`GitHub API ${res.status} ${res.statusText}: ${txt}`);
  }
  const json = await res.json();
  const link = res.headers.get('link');
  return { json, link };
}

function parseLinkHeader(linkHeader) {
  if (!linkHeader) return {};
  const parts = linkHeader.split(',');
  const map = {};
  parts.forEach((p) => {
    const m = p.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (m) map[m[2]] = m[1];
  });
  return map;
}

/**
 * API mode: uses the 'List stargazers' (with application/vnd.github.v3.star+json)
 * to get starred_at timestamps.
 */
async function fetchStargazersApi(owner, repo, token, perRepoLimit, delayMs, dataset, log) {
  const perPage = 100;
  let page = 1;
  let collected = 0;
  const events = [];

  // get repo metadata
  let repoMeta = null;
  try {
    const r = await ghFetch(`/repos/${owner}/${repo}`, token);
    repoMeta = r.json;
  } catch (e) {
    log.warning('Failed to fetch repo metadata', { repo: `${owner}/${repo}`, error: e.message });
  }

  while (collected < perRepoLimit) {
    const acceptHeaders = { Accept: 'application/vnd.github.v3.star+json' };
    const headers = acceptHeaders;
    if (token) headers.Authorization = `token ${token}`;

    const url = `https://api.github.com/repos/${owner}/${repo}/stargazers?per_page=${perPage}&page=${page}`;
    log.debug('GitHub API request', { url, page });
    const res = await fetch(url, { headers });
    if (res.status === 404) {
      log.warning('Repo or stargazers endpoint not found (404)', { repo: `${owner}/${repo}` });
      break;
    }
    if (res.status === 403) {
      const txt = await res.text().catch(() => '');
      throw new Error(`GitHub API rate limited or forbidden: ${txt}`);
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      log.warning('GitHub API request failed', { status: res.status, text: txt });
      break;
    }

    const body = await res.json();
    if (!Array.isArray(body) || body.length === 0) break;

    for (const item of body) {
      // item format when Accept: star+json => { starred_at, user: { login, id, url, html_url, ... } }
      const starred_at = item.starred_at || null;
      const user = item.user || item;
      events.push({
        repo: `${owner}/${repo}`,
        repo_url: `https://github.com/${owner}/${repo}`,
        user_login: user.login || '',
        user_url: user.html_url || user.url || '',
        starred_at,
      });
      collected++;
      if (collected >= perRepoLimit) break;
    }

    // pagination via Link header
    const link = res.headers.get('link');
    const parsed = parseLinkHeader(link);
    if (!parsed.next) break;
    page += 1;
    // be polite
    await sleep(delayMs);
  }

  // Save events in batch (or stream them)
  for (const e of events) {
    await dataset.pushData(e);
  }

  return { repoMeta, eventsCount: events.length };
}

/**
 * Scrape mode: fetch /stargazers HTML pages and parse visible timestamps (less reliable).
 * Note: GitHub's stargazers pages include <relative-time datetime="..."> elements.
 */
async function scrapeStargazersHtml(owner, repo, limitPerRepo, dataset, proxyConfiguration, log) {
  const repoUrl = `https://github.com/${owner}/${repo}/stargazers`;
  const crawler = new CheerioCrawler({
    proxyConfiguration,
    maxRequestsPerCrawl: 20,
    async requestHandler({ request, $, log: innerLog }) {
      const url = request.loadedUrl ?? request.url;
      innerLog.info('Parsing stargazers page', { url });
      // Each stargazer entry: find a list of users and relative-time
      // The exact markup may change, adapt heuristics as needed
      $('ol li').each(async (i, el) => {
        if (i >= limitPerRepo) return;
        const userEl = $(el).find('a[href^="/"]').first();
        const userHref = userEl.attr('href') || '';
        const userLogin = userHref.replace(/^\//, '');
        const timeEl = $(el).find('relative-time, time, .timestamp').first();
        const starred_at = timeEl.attr('datetime') || timeEl.text().trim() || '';
        await dataset.pushData({
          repo: `${owner}/${repo}`,
          repo_url: `https://github.com/${owner}/${repo}`,
          user_login: userLogin,
          user_url: userHref ? `https://github.com${userHref}` : '',
          starred_at,
        });
      });
    },
    // keep short timeout per page
    requestHandlerTimeoutSecs: 30,
  });

  await crawler.run([repoUrl]);
  // after crawling, estimate events count from dataset (not returned here)
  return {};
}

/**
 * Main runner
 */
const dataset = await Dataset.open();

const proxyConfiguration = await Actor.createProxyConfiguration();

let totalRequests = 0;
for (const r of repos) {
  const repoStr = (typeof r === 'string') ? r : r.repo || '';
  if (!repoStr || !repoStr.includes('/')) {
    console.warn('Skipping invalid repo entry', repoStr);
    continue;
  }
  const [owner, repo] = repoStr.split('/');
  const repoLabel = `${owner}/${repo}`;
  try {
    if (useGitHubApi) {
      // Use API mode
      console.log('Fetching via GitHub API', repoLabel);
      const { repoMeta, eventsCount } = await fetchStargazersApi(owner, repo, githubToken, perRepoMaxStars, rateLimitMillis, dataset, console);
      // push repo summary
      await dataset.pushData({
        summary: true,
        repo: repoLabel,
        repo_url: `https://github.com/${repoLabel}`,
        repo_stars: repoMeta ? repoMeta.stargazers_count : null,
        repo_forks: repoMeta ? repoMeta.forks_count : null,
        repo_watchers: repoMeta ? repoMeta.watchers_count : null,
        event_count: eventsCount,
        latest_star_at: null,
        extracted_at: new Date().toISOString(),
      });
    } else {
      // Scrape HTML stargazers pages
      console.log('Scraping stargazers HTML', repoLabel);
      await scrapeStargazersHtml(owner, repo, perRepoMaxStars, dataset, proxyConfiguration, console);
      // Optionally fetch repo metadata via unauthenticated API
      try {
        const rmeta = await ghFetch(`/repos/${owner}/${repo}`, githubToken);
        await dataset.pushData({
          summary: true,
          repo: repoLabel,
          repo_url: `https://github.com/${repoLabel}`,
          repo_stars: rmeta.json.stargazers_count,
          repo_forks: rmeta.json.forks_count,
          repo_watchers: rmeta.json.watchers_count,
          event_count: null,
          latest_star_at: null,
          extracted_at: new Date().toISOString(),
        });
      } catch (e) {
        // ignore repo meta failure
      }
    }
  } catch (err) {
    console.warn('Failed to collect for repo', repoLabel, err.message);
    await dataset.pushData({
      summary: true,
      repo: repoLabel,
      repo_url: `https://github.com/${repoLabel}`,
      error: err.message,
      extracted_at: new Date().toISOString(),
    });
  }
  // Check global request budget: basic heuristic (not exact)
  totalRequests += 1;
  if (totalRequests >= maxRequestsPerCrawl) {
    console.log('Reached maxRequestsPerCrawl budget, stopping.');
    break;
  }
}

// Exit cleanly
await Actor.exit();
