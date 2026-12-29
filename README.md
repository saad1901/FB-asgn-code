# Sentinel drone security prototype

Static, dependency-free Vercel app with one Node serverless function. `index.html` is the analyst dashboard; `camera.html` is a camera and vision analysis page.

## Deploy

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local` and add your `GROQ_API_KEY`.
4. Run `npm run dev`, then open the local URL printed by Vercel (usually `http://localhost:3000`).

The local server uses Vercel's runtime so `/api/analyze` works locally too. `.env.local`, `.vercel/`, and `node_modules/` are ignored by Git.

## Deploy

Push this project to GitHub and import the repository in Vercel, or deploy the repository from the Vercel dashboard. No build command or output directory is needed. Add `GROQ_API_KEY` or `OPENROUTER_API_KEY` in Vercel Project Settings → Environment Variables, then redeploy. Groq is the default provider. Optional model overrides: `GROQ_VISION_MODEL`, `OPENROUTER_VISION_MODEL`; optional provider default: `VISION_PROVIDER` (`groq` or `openrouter`). The dashboard and video player are both on `/`.

The two supplied CCTV clips are joined as `video/facility-surveillance-joined.mp4` and load by default on `/camera`. Press Start surveillance to loop playback and sample frames (default every four seconds) for the configured vision API. You can also choose a different local video; that file stays in the browser. Returned descriptions, objects, and alert decisions are forwarded to the open dashboard tab and indexed in browser local storage (up to 500 records). The app does not connect to a real drone or provide a real-time security service.
