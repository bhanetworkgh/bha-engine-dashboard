// Media Twin render service. POST /render (x-render-key) -> { url, ... }; GET /files/<id>.mp4 serves the clip.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";

const KEY = process.env.RENDER_SERVICE_KEY;
const PORT = Number(process.env.PORT || 3000);
const PUBLIC = (process.env.PUBLIC_URL || "").replace(/\/$/, "");
const OUT = path.join(os.tmpdir(), "mt-renders");
const here = path.dirname(fileURLToPath(import.meta.url));
const browserExecutable = process.env.BROWSER_EXECUTABLE || undefined;
if (!KEY) { console.error("RENDER_SERVICE_KEY is not set; refusing to start"); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });

let serveUrl;
const pre = path.join(here, "bundle");
const ready = fs.existsSync(pre) ? Promise.resolve().then(() => { serveUrl = pre; console.log("prebundle ready"); }) : bundle({ entryPoint: path.join(here, "src/index.ts") }).then((u) => { serveUrl = u; console.log("bundle ready"); });
let busy = Promise.resolve();
const jobs = new Map();

const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

async function render(p) {
  await ready;
  const id = "mt-" + crypto.randomBytes(12).toString("hex");
  const format = p.format === "square" ? "Square" : "Vertical";
  const inputProps = { kicker: clip(p.kicker, 60), headline: clip(p.headline, 140), sub: clip(p.sub, 220), foot: clip(p.foot, 90) };
  if (!inputProps.headline) throw Object.assign(new Error("headline is required"), { code: 422 });
  const chromiumOptions = { disableWebSecurity: false, gl: "swangle" };
  const composition = await selectComposition({ serveUrl, id: format, inputProps, browserExecutable, chromiumOptions });
  const file = path.join(OUT, id + ".mp4");
  const t0 = Date.now();
  // low-memory render (512 MB plan): 35% size jpeg frames, then upscale to full size with ffmpeg
  const small = file + ".small.mp4";
  await renderMedia({ composition, serveUrl, codec: "h264", outputLocation: small, inputProps, browserExecutable, chromiumOptions, concurrency: 1, scale: 0.35, imageFormat: "jpeg", jpegQuality: 85, offthreadVideoCacheSizeInBytes: 32 * 1024 * 1024 });
  await new Promise((ok, no) => execFile("nice", ["-n", "5", "ffmpeg", "-y", "-i", small, "-vf", `scale=${composition.width}:${composition.height}:flags=lanczos`, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-crf", "22", "-movflags", "+faststart", file], (e) => (e ? no(e) : ok())));
  fs.rmSync(small, { force: true });
  return { id, format, ms: Date.now() - t0, bytes: fs.statSync(file).size, path: `/files/${id}.mp4` };
}

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://x");
    if (req.method === "GET" && u.pathname === "/health") return json(res, 200, { ok: true, bundled: !!serveUrl });
    const m = u.pathname.match(/^\/files\/(mt-[a-f0-9]{24})\.mp4$/);
    if (req.method === "GET" && m) {
      const f = path.join(OUT, m[1] + ".mp4");
      if (!fs.existsSync(f)) return json(res, 404, { ok: false, error: "gone" });
      res.writeHead(200, { "content-type": "video/mp4", "content-length": fs.statSync(f).size });
      return fs.createReadStream(f).pipe(res);
    }
    if (req.method === "POST" && u.pathname === "/render") {
      if (req.headers["x-render-key"] !== KEY) return json(res, 401, { ok: false, error: "bad key" });
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 20000) return json(res, 413, { ok: false, error: "too large" }); }
      const body = JSON.parse(raw || "{}");
      // async job: answer at once with a job id, the caller polls GET /jobs/<id> (a long render would hit the proxy timeout)
      const jid = "j-" + crypto.randomBytes(8).toString("hex");
      const base = PUBLIC || `https://${req.headers.host}`;
      jobs.set(jid, { status: "queued", at: Date.now() });
      const job = busy.then(() => { jobs.set(jid, { status: "running", at: Date.now() }); return render(body); });
      busy = job.then(() => {}, () => {});
      job.then((r) => jobs.set(jid, { status: "done", at: Date.now(), result: { ...r, url: base + r.path } }), (e) => jobs.set(jid, { status: "failed", at: Date.now(), error: String(e.message || e) }));
      return json(res, 202, { ok: true, job: jid, poll: `/jobs/${jid}` });
    }
    const jm = u.pathname.match(/^\/jobs\/(j-[a-f0-9]{16})$/);
    if (req.method === "GET" && jm) {
      if (req.headers["x-render-key"] !== KEY) return json(res, 401, { ok: false, error: "bad key" });
      const j = jobs.get(jm[1]);
      return j ? json(res, 200, { ok: j.status !== "failed", ...j }) : json(res, 404, { ok: false, error: "unknown job" });
    }
    json(res, 404, { ok: false, error: "not found" });
  } catch (e) {
    console.error(e);
    json(res, e.code === 422 ? 422 : 500, { ok: false, error: String(e.message || e) });
  }
}).listen(PORT, () => console.log("media-render on " + PORT));

// keep the disk small: clips older than 24 hours go
setInterval(() => { for (const f of fs.readdirSync(OUT)) { const p = path.join(OUT, f); if (Date.now() - fs.statSync(p).mtimeMs > 864e5) fs.unlinkSync(p); } }, 36e5).unref();
