// Fanoos e Ilm — Voice Bridge (Node runtime flavour)
// Same service as main.ts, implemented for Node.js so it can run on
// Netlify / Vercel / any Node host, and locally for verification.
//
//   GET  /?text=<urdu text>&voice=<voice|seat>
//   POST /  JSON body: {"text": "...", "voice": "..."}
// Voices (allowlist ONLY) — v20 (2026-11-08): the exact set Abu
// picked by ear from samples, every voice at the approved -20%
// pace. Urdu seats: Uzma (girl primary), Gul (girl option +
// child), Asad (man). English seats: Jenny + Sonia (girl), Guy
// (man), Ana + Maisie (child). Arabic stitch sources for the
// sacred phrases: Salma (woman), Hamed (man), Fatima (child).
// Seat names girl/man/child still resolve to the Urdu primaries.
// Response: audio/mpeg (MP3, 24 kHz, 48 kbit/s, mono)
// No secrets, no API keys.

import { createServer } from "node:http";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { HttpsProxyAgent } from "https-proxy-agent";

const MAX_TEXT_CHARS = 600;
const SYNTH_TIMEOUT_MS = 45_000;

const VOICES = {
  "ur-PK-UzmaNeural": { voice: "ur-PK-UzmaNeural", rate: "-20%" }, // girl primary
  "ur-IN-GulNeural": { voice: "ur-IN-GulNeural", rate: "-20%" }, // girl option + child
  "ur-PK-AsadNeural": { voice: "ur-PK-AsadNeural", rate: "-20%" }, // man
  "en-US-JennyNeural": { voice: "en-US-JennyNeural", rate: "-20%" }, // girl
  "en-GB-SoniaNeural": { voice: "en-GB-SoniaNeural", rate: "-20%" }, // girl
  "en-US-GuyNeural": { voice: "en-US-GuyNeural", rate: "-20%" }, // man
  "en-US-AnaNeural": { voice: "en-US-AnaNeural", rate: "-20%" }, // child
  "en-GB-MaisieNeural": { voice: "en-GB-MaisieNeural", rate: "-20%" }, // child
  "ar-EG-SalmaNeural": { voice: "ar-EG-SalmaNeural", rate: "-20%" }, // woman (stitch)
  "ar-SA-HamedNeural": { voice: "ar-SA-HamedNeural", rate: "-20%" }, // man (stitch)
  "ar-AE-FatimaNeural": { voice: "ar-AE-FatimaNeural", rate: "-20%" }, // young (stitch)
};

const SEAT_ALIASES = {
  girl: "ur-PK-UzmaNeural",
  man: "ur-PK-AsadNeural",
  child: "ur-IN-GulNeural",
};

function resolveVoice(raw) {
  if (!raw) return null;
  const name = SEAT_ALIASES[raw] ?? raw;
  return VOICES[name] ?? null;
}

// If an egress proxy is configured in the environment, route the Edge
// WebSocket through it. On a normal host there is no such variable and
// the connection goes direct.
function proxyAgent() {
  const url = process.env.HTTPS_PROXY ?? process.env.https_proxy ??
    process.env.ALL_PROXY ?? process.env.all_proxy;
  if (!url) return undefined;
  try {
    return new HttpsProxyAgent(url);
  } catch {
    return undefined;
  }
}

async function synthesise(spec, text) {
  const agent = proxyAgent();
  const tts = new MsEdgeTTS(agent ? { agent } : undefined);
  try {
    await tts.setMetadata(
      spec.voice,
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
    );
    const { audioStream } = spec.rate
      ? tts.toStream(text, { rate: spec.rate })
      : tts.toStream(text);

    const chunks = [];
    let total = 0;
    const collect = (async () => {
      for await (const chunk of audioStream) {
        const u8 = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        chunks.push(u8);
        total += u8.length;
      }
    })();
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("synthesis timed out")), SYNTH_TIMEOUT_MS)
    );
    await Promise.race([collect, timeout]);

    const out = Buffer.concat(chunks, total);
    if (out.length === 0) throw new Error("empty audio from TTS");
    return out;
  } finally {
    try {
      tts.close();
    } catch {
      // already closed
    }
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonError(res, status, message) {
  const body = JSON.stringify({ error: message });
  res.writeHead(status, { ...CORS, "Content-Type": "application/json" });
  res.end(body);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    let text = null;
    let voiceRaw = null;

    if (req.method === "GET") {
      const url = new URL(req.url, "http://localhost");
      text = url.searchParams.get("text");
      voiceRaw = url.searchParams.get("voice");
      if (!text && !voiceRaw) {
        res.writeHead(200, {
          ...CORS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end(
          "Fanoos voice bridge is running. Use GET ?text=...&voice=... or POST JSON {text, voice}.",
        );
        return;
      }
    } else if (req.method === "POST") {
      const raw = await new Promise((resolve, reject) => {
        const parts = [];
        req.on("data", (c) => parts.push(c));
        req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
        req.on("error", reject);
      });
      try {
        const body = JSON.parse(raw);
        text = typeof body?.text === "string" ? body.text : null;
        voiceRaw = typeof body?.voice === "string" ? body.voice : null;
      } catch {
        jsonError(res, 400, "invalid JSON body");
        return;
      }
    } else {
      jsonError(res, 405, "method not allowed");
      return;
    }

    text = (text ?? "").trim();
    if (!text) {
      jsonError(res, 400, "missing text");
      return;
    }
    if (text.length > MAX_TEXT_CHARS) {
      jsonError(res, 413, `text too long (max ${MAX_TEXT_CHARS} chars)`);
      return;
    }
    const spec = resolveVoice(voiceRaw);
    if (!spec) {
      jsonError(
        res,
        400,
        "unknown voice (allowed: ur-PK-UzmaNeural, ur-IN-GulNeural, ur-PK-AsadNeural, en-US-JennyNeural, en-GB-SoniaNeural, en-US-GuyNeural, en-US-AnaNeural, en-GB-MaisieNeural, ar-EG-SalmaNeural, ar-SA-HamedNeural, ar-AE-FatimaNeural, or seats girl/man/child)",
      );
      return;
    }

    const mp3 = await synthesise(spec, text);
    res.writeHead(200, {
      ...CORS,
      "Content-Type": "audio/mpeg",
      "Content-Length": String(mp3.length),
      "Cache-Control": "public, max-age=86400",
    });
    res.end(mp3);
  } catch (err) {
    console.error("synthesis failed:", err);
    if (!res.headersSent) jsonError(res, 502, "speech synthesis failed");
    else res.end();
  }
});

const port = Number(process.env.PORT ?? 8000);
server.listen(port, () => {
  console.log(`Fanoos voice bridge listening on http://localhost:${port}`);
});
