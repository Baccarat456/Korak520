## What are Apify Actors?

- Actors are serverless programs packaged as Docker images that accept JSON input, perform an action, and produce structured output.

GitHub Star-History Scraper notes
- API mode (preferred): set `useGitHubApi=true` and provide a GitHub Personal Access Token in `githubToken`. Use the Accept header `application/vnd.github.v3.star+json` to retrieve `starred_at` timestamps.
- Scrape mode (fallback): crawls `/stargazers` pages and parses HTML. This is less reliable and may miss entries for very large repos or if GitHub UI changes.
- Respect GitHub rate limits and Terms of Service. Use a token to increase rate limits and set `rateLimitMillis` to avoid throttling.
- For production or large-scale historic data consider:
  - Using GitHub Archive / GHTorrent, or
  - A dedicated event indexer (GH Archive, BigQuery), or
  - A paid data provider for historical star timelines.

Quick local setup
1) Create project dir and paste the files above into corresponding paths.
2) Install dependencies:
   - npm install
3) Run locally:
   - node src/main.js
   or
   - apify run

If you want, I can now:
- add GitHub API token validation and automatic handling of secondary rate-limits,
- stream star events into the Key-Value store / timeseries database and produce aggregated CSV per repo,
- implement incremental runs (only fetch stargazers since last timestamp saved),
- add Producer/consumer pattern to handle very large repos (thousands/millions of stargazers) through RequestQueue and batching.

Which next step should I implement now?