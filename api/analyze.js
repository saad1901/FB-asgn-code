const PROVIDERS = {
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', key: 'GROQ_API_KEY', model: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b' },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', key: 'OPENROUTER_API_KEY', model: process.env.OPENROUTER_VISION_MODEL || 'google/gemini-2.0-flash-001' }
};
module.exports = async (req, res) => {
 try {
  if (req.method === 'GET') return res.status(200).json({ ok: true, runtime: process.version, providers: { groq: Boolean(process.env.GROQ_API_KEY), openrouter: Boolean(process.env.OPENROUTER_API_KEY) } });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  let body = req.body || {}; if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Request body must be valid JSON.' }); } }
  const { image, description, provider = process.env.VISION_PROVIDER || 'groq', timestamp, telemetry } = body;
  const cfg = PROVIDERS[provider];
  if (!cfg) return res.status(400).json({ error: 'Provider must be groq or openrouter.' });
  if (!process.env[cfg.key]) return res.status(503).json({ error: `Set ${cfg.key} in Vercel Project Settings → Environment Variables, then redeploy.` });
  if (image && (typeof image !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > 3_800_000)) return res.status(400).json({ error: 'Provide a JPEG, PNG, or WebP image smaller than 2.8 MB.' });
  if (!image && !description) return res.status(400).json({ error: 'Provide an image or a text frame description.' });
  const prompt = `Analyze this drone security input. Return ONLY valid JSON with keys: summary (one concise sentence), objects (array of {label, color, count, location, confidence}; confidence 0..1), activity (short description), risk (none|low|medium|high), alert (boolean), alert_reason (string or empty). Describe only evidence given; never infer identity, intent, or exact make/model. Treat time and telemetry as context. Raise alert only when a rule is met: person at restricted gate between 22:00 and 05:00, or visible immediate safety hazard. Context: timestamp ${timestamp || 'unknown'}; telemetry ${JSON.stringify(telemetry || {})}. ${description ? `Frame description: ${description}` : 'Analyze the attached frame image.'}`;
  try {
    const content = [{ type: 'text', text: prompt }]; if (image) content.push({ type: 'image_url', image_url: { url: image, detail: 'high' } });
    const upstream = await fetch(cfg.url, { method: 'POST', headers: { Authorization: `Bearer ${process.env[cfg.key]}`, 'Content-Type': 'application/json', ...(provider === 'openrouter' ? { 'HTTP-Referer': 'https://sentinel-drone-security.vercel.app', 'X-Title': 'Sentinel Drone Analyst' } : {}) }, body: JSON.stringify({ model: cfg.model, temperature: 0.1, max_tokens: 700, response_format: { type: 'json_object' }, messages: [{ role: 'user', content }] }) });
    const data = await upstream.json();
    if (!upstream.ok) return res.status(upstream.status >= 500 ? 502 : upstream.status).json({ error: data.error?.message || 'Vision provider request failed.' });
    const raw = data.choices?.[0]?.message?.content;
    if (!raw) return res.status(502).json({ error: 'Vision model returned an empty response.' });
    let result; try { result = JSON.parse(raw); } catch { return res.status(502).json({ error: 'Vision model returned invalid JSON.' }); }
    return res.status(200).json({ ...result, provider, model: cfg.model, timestamp: timestamp || new Date().toISOString() });
  } catch (error) { console.error('Sentinel vision API error:', error); return res.status(502).json({ error: error.message || 'Could not reach vision provider.' }); }
 } catch (error) { console.error('Sentinel handler error:', error); return res.status(500).json({ error: 'The analysis function failed. Check Vercel Function Logs for details.' }); }
};
