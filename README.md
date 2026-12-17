# GitGram

Explore a public GitHub network. See who follows whom, find mutual circles and discover projects people have starred together.

![GitGram showing Kush Choudhary’s network, top connections and shared repositories](docs/network.png)

## Run locally

Use Node.js 24 with npm.

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). The app opens with a saved sample of [@searchformyusername’s public network](https://github.com/searchformyusername). No token is needed to explore it. Enter a personal GitHub username to run a live search.

- Select a portrait to inspect connections. Drag to move it or switch to **List**.
- Filter by relationship using the colored keys beneath the map.
- Select a circle, a similarity score or the shared followers under an introduction to see the evidence.
- **Share** copies the search URL. Live results can change over time.

[Mobile view](docs/mobile.png) · [Dark mode and circles](docs/circles.png) · [How the analysis works](docs/method.md)

## Live searches

GitGram samples up to 10 neighbors without a token and 30 with one. For the larger sample, add a public read-only GitHub personal access token as `GITHUB_TOKEN` in `.env.local` and restart the server. Keep it server-side. Never use a `VITE_` prefix for secrets.

GitHub [limits API requests](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). A new search can make up to 24 anonymous requests or 65 calls with a token configured. Results are cached. The interface flags missing lists and shows the snapshot date. Follows and stars alone cannot prove collaboration.

## Deploy on Vercel

Import the repository with the **Vite** preset and Node.js 24. Leave the root directory at the project root. The build produces `dist/` and Vercel serves [the Node function](api/network.ts) at `/api/network`. Add the optional token in the project's environment settings and redeploy. Static hosting alone only supports the saved example.

For a local Docker preview, run

```sh
docker build -t gitgram .
docker run --rm -p 127.0.0.1:4173:4173 gitgram
```

Open [localhost:4173](http://localhost:4173).

## Verify

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
npm run bench
```

The five analyses ran **4.1× faster** on the local 30-neighbor fixture. [Benchmark setup and limitations](docs/method.md#performance)

Run `npm run screenshots` to capture the built UI. Run `npm run example` to refresh the saved network for `searchformyusername` or `npm run example -- USERNAME` for a different account. Export the optional token in your shell first for a larger sample. Review the public data before committing it.
