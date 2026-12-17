# GitGram

[Explore a public GitHub network](https://gitgram-network.vercel.app/). See who follows whom, find mutual circles and discover projects people have starred together.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/focus.png">
  <img src="docs/network-hover.gif" alt="A pointer moves between four portraits. Each hover highlights that person’s connections and fades the rest of the map.">
</picture>

## Run locally

With Node.js 24 and npm installed, run

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). The saved example shows all 242 public connections of [@searchformyusername](https://github.com/searchformyusername) and 1,073 observed follows. It loads without a token or a live GitHub API call. Enter a GitHub username to run a live search.

## Explore the map

Expand the map and hover over a portrait to highlight its connections. Select the portrait to see who follows whom.

![Kush Choudhary’s GitGram dashboard with 242 connections, top accounts and shared projects](docs/network.png)

- Zoom in for portraits on small screens. Switch to **List** for keyboard navigation.
- Use the colored keys to filter mutuals, following or followers.
- Select a circle, a similarity score or an introduction to see the evidence.
- **Share** copies the search URL. Live results can change.

[Full-size close-up](docs/focus.png) · [Mobile view](docs/mobile.png) · [Dark mode and circles](docs/circles.png) · [How the analysis works](docs/method.md)

## Live searches

GitGram maps up to **500 unique connections** with or without a token. Large searches can take a few minutes. When GitHub limits requests, GitGram respects the retry time and can show a recent result for the same account.

For more complete insights, add a public read-only GitHub token as `GITHUB_TOKEN` in `.env.local` and restart the server. Keep it server-side. GitHub [limits anonymous requests](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), so follows and stars can be incomplete.

## Deploy on Vercel

Import the repository with the **Vite** preset and Node.js 24. Use the repository root and enable Fluid compute. Add the optional token in the project's environment settings and redeploy. Live searches require [the Node function](api/network.ts).

For a local Docker preview at [localhost:4173](http://localhost:4173), run

```sh
docker build -t gitgram .
docker run --rm -p 127.0.0.1:4173:4173 gitgram
```

## Verify

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
npm run bench -- 500
```

[Benchmarks and limitations](docs/method.md#performance) · [Refresh the saved example and screenshots](docs/method.md#refresh-the-example)
