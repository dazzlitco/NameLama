// POST /api/generate — AI name generation v8 (NameLama), MULTI-PROVIDER,
// PARALLEL + SOFT DEADLINES + FIT-AND-AVAILABLE RANKING + MODEL ROTATION.
//
// v8 (R-058): model rotation. AI_POOL env lists weighted models
// (`model@weight;provider:model@weight`, provider defaults to
// openrouter); unset -> STARTER_POOL via the existing OpenRouter key;
// "off" -> legacy single model. Each browser session is deterministically
// assigned one pool model (hash of the session id the frontend sends),
// so a session stays on one model across batches while different
// sessions spread across models for quality comparison. If every call
// on the picked model fails, the generation retries once on the next
// pool entry. Response tags provider+model actually used + fallback.
//
// v7 (R-057): first batch must be genuinely usable — strong fit AND
// available. Larger pool checked deeper within the same subrequest budget;
// tiered/quota ranking surfaces the best clean available names without
// promoting soup; suffix-soup and expanded trademark screens demote traps;
// root/tail diversity caps stop pattern repetition; phrase style must
// produce actual phrases. Speed/never-wedge architecture unchanged.
//
// v6 (R-056, user directive 2026-12-10): "Just name availability is not a
// required feature, the available name must be a perfect fit for that
// business too. It is most important." R-053's availability push produced
// meaningless letter-soup (Cyleazt, Kneadzy, Fazjour). Changes:
//   1. Prompt rebuilt around the brief: every candidate must visibly
//      connect to keywords/description/industry/customer feeling; coined
//      names built from meaningful morphemes (blends, truncations,
//      metaphors), pronounceable + spellable; letter-soup banned.
//      Availability is a bonus, never traded against fit.
//   2. Fit-aware ranking: composite = fitScore + availability bonus
//      (avail +6, unknown +2). Fit = model ordering + brief-morpheme
//      overlap + pronounceability + length. A high-fit taken name now
//      outranks an irrelevant available one.
//   3. Pronounceability quality gate rejects unpronounceable candidates.
//   Speed architecture (parallel calls, soft deadlines, names-only)
//   unchanged from v5.
//
// v4 (R-051) fixed the hang/slowness architecture: parallel calls, hard
// timeouts, no sequential top-up. v5 (R-053) tunes speed + availability
// yield against measured baselines (2026-12-10, live):
//   BEFORE: count=24 server ~4.5s; fitness app pool 1/39 .com-available,
//           coffee shop 8/39. First cards perceived 10–15s in Chrome.
// Changes:
//   1. Names-only model output (JSON array of strings). Per-name AI
//      feedback was ~40% of output tokens and the modal already falls
//      back to local feedback — dropping it roughly halves generation
//      time and funds a bigger candidate pool at the same latency.
//   2. Bigger pool: count=24 -> 3 calls x 16 = ~48 candidates; RDAP
//      checks capped at 41 so calls + checks <= 44 subrequests
//      (Cloudflare free-plan limit is 50).
//   3. Soft deadlines: proceed once >=2 model calls have landed and
//      2.5s have elapsed (never wait for the slowest straggler when we
//      already hold a full pool); RDAP stragglers past 1.6s report
//      "unknown" instead of blocking the response.
//   4. Availability-first prompt: ban keyword+generic-suffix builds and
//      dictionary compounds (almost always registered); require mostly
//      fully-invented roots with uncommon letter combinations, 6-10
//      letters. Near-duplicate suppression spends RDAP checks on
//      diverse candidates; scoring penalises keyword chunks and
//      generic suffixes when choosing which candidates to check.
//   5. Unchanged guarantees: 18s hard timeout per provider call, clean
//      fast JSON errors, no sequential rounds, handler never hangs.
//
// Providers / keys / env switches: see PROVIDERS below. AI_PROVIDER forces a
// provider, AI_MODEL overrides the model slug. No key -> 501 {source:"no-key"}
// and the frontend falls back to the local demo engine.
//
// Body: {keywords:[], description, style, randomness, exclude:[], maxLength,
//        count, liked:[], avoid:[], session}
// Returns: {names:[{name, feedback:"", domainStatus}], source:"ai", provider,
//           model, fallback, stats:{pool, available, taken, unknown, calls, ms}}
const STYLE_GUIDE = {
  auto: "a mix led by invented-but-suggestive brandable names (like Google, Zillow), with a few evocative or compound names — every name must still point at this business",
  brandable: "invented brandable names like Google, Zillow, Kodak — coined from meaningful roots of THIS brief (blend or truncate words from the keywords, description, industry or customer feeling), suggestive of the business, never random letters",
  evocative: "evocative names like RedBull, Virgin — a vivid metaphor or image drawn from this business's world: what it does, how it feels, what the customer gains. NEVER a plain dictionary word or trade term on its own (Sartorial, Selvage, Gabardine, Inseam are failures): distinctive two-word fusions or coined-evokative names only",
  phrase: "short phrases like Dollar Shave Club or Swoon & Marry — EXACTLY two or three separate real words in every name, forming a catchy phrase that says something true about this business or its customer; never one fused compound word",
  compound: "compound words like FedEx, Microsoft, Snapchat — exactly one fused word made from two meaningful parts, at least one part drawn from this brief's world and the other an unexpected image, benefit or sound (never the raw keyword plus a generic suffix, never a plain descriptive pair)",
  alternate: "alternate spellings like Lyft, Fiverr, Flickr — a real word connected to this business, respelled in a distinctive but still readable way",
  nonenglish: "names from a real foreign root like Toyota, Audi, Zara — an actual word or root from another language whose meaning or sound suits this business, not pseudo-foreign letter-soup",
  realwords: "real dictionary words like Apple, Amazon, Shell used as a brand name — chosen because their meaning or connotation fits this business, not at random",
};
const PROVIDERS = {
  openrouter: { keyEnv: "OPENROUTER_API_KEY", url: "https://openrouter.ai/api/v1/chat/completions", format: "openai", defModel: "openai/gpt-4o-mini" },
  openai:     { keyEnv: "OPENAI_API_KEY",     url: "https://api.openai.com/v1/chat/completions",    format: "openai", defModel: "gpt-4o-mini" },
  gemini:     { keyEnv: "GEMINI_API_KEY",     url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", format: "openai", defModel: "gemini-2.0-flash" },
  deepseek:   { keyEnv: "DEEPSEEK_API_KEY",   url: "https://api.deepseek.com/chat/completions",     format: "openai", defModel: "deepseek-chat" },
  anthropic:  { keyEnv: "ANTHROPIC_API_KEY",  url: "https://api.anthropic.com/v1/messages",         format: "anthropic", defModel: "claude-3-5-haiku-latest" },
  mistral:    { keyEnv: "MISTRAL_API_KEY",    url: "https://api.mistral.ai/v1/chat/completions",    format: "openai", defModel: "mistral-small-latest" },
  qwen:       { keyEnv: "QWEN_API_KEY",       url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions", format: "openai", defModel: "qwen-plus" },
  xai:        { keyEnv: "XAI_API_KEY",        url: "https://api.x.ai/v1/chat/completions",          format: "openai", defModel: "grok-3-mini" },
  llama:      { keyEnvs: ["GROQ_API_KEY", "LLAMA_API_KEY"], url: "https://api.groq.com/openai/v1/chat/completions", format: "openai", defModel: "llama-3.3-70b-versatile" },
};
function keyOf(env, p) { for (const k of p.keyEnvs || [p.keyEnv]) if (env[k]) return env[k]; return null; }
function pickProvider(env) {
  const forced = (env.AI_PROVIDER || "").toLowerCase();
  if (forced && PROVIDERS[forced]) { const key = keyOf(env, PROVIDERS[forced]); if (key) return { name: forced, ...PROVIDERS[forced], key }; }
  for (const [name, p] of Object.entries(PROVIDERS)) { const key = keyOf(env, p); if (key) return { name, ...p, key }; }
  return null;
}
// ---- Model rotation (R-058) ----
// AI_POOL env: semicolon-separated entries `model@weight` (provider
// defaults to openrouter) or `provider:model@weight` for direct
// providers. Model slugs contain slashes (openai/gpt-4o-mini) and may
// carry variant suffixes (:free, :batch) — a prefix only counts as a
// provider when it exactly matches a PROVIDERS key. Precedence:
// AI_POOL env ("off" or a single entry = no rotation) > starter pool
// below > legacy AI_PROVIDER/AI_MODEL single-model behaviour.
// Starter pool verified against the OpenRouter models API 2026-12-10
// (pricing per 1M tokens in/out): claude-sonnet-5.5 $2.00/$10.00,
// deepseek-chat $0.32/$0.89, gemini-3.6-flash $0.75/$3.75.
// R-079 (user decision 2026-12-13): Sonnet pinned primary (weight 3 =
// ~60% of sessions); gpt-4o-mini REMOVED from the starter pool — it was
// the relevance ceiling in every benchmark round — and kept only as a
// last-resort attempt if the whole pool fails (see attempts below).
// NOTE: prod AI_POOL env overrides this pool entirely. To make this
// govern production, delete AI_POOL in Cloudflare (recommended) or set
// it to: anthropic/claude-sonnet-5.5@3;deepseek/deepseek-chat@1;google/gemini-3.6-flash@1
const STARTER_POOL = [
  { provider: "openrouter", model: "anthropic/claude-sonnet-5.5", weight: 1 },
  // R-080: gemini-3.6-flash dropped — measured pools of 9-21 names.
  // R-085: DeepSeek dropped from the PICKED pool too — Chrome round 8
  // dental DeepSeek session 2/24 available, coffee DeepSeek 33% vs
  // Sonnet sessions consistently higher avail + relevance. Sonnet-only
  // picking; DeepSeek + mini remain fallback ATTEMPTS if Sonnet fails
  // entirely (see attempts below). Cost ~2.1c/fetch vs ~1.8c weighted.
];
const LAST_RESORT = { provider: "openrouter", model: "openai/gpt-4o-mini" };
function parsePool(raw) {
  if (raw == null) return null;              // unset -> starter pool
  const s = String(raw).trim();
  if (!s) return null;
  if (/^off$/i.test(s)) return [];           // rotation disabled -> legacy
  const out = [];
  for (const part of s.split(/[;,]/)) {
    const entry = part.trim();
    if (!entry) continue;
    let body = entry, weight = 1;
    const at = entry.lastIndexOf("@");
    if (at >= 0) {
      body = entry.slice(0, at).trim();
      weight = Number(entry.slice(at + 1).trim());
      if (!Number.isFinite(weight) || weight <= 0) continue; // malformed -> ignore entry
    }
    let provider = "openrouter", model = body;
    const colon = body.indexOf(":");
    if (colon > 0 && PROVIDERS[body.slice(0, colon).toLowerCase()]) {
      provider = body.slice(0, colon).toLowerCase();
      model = body.slice(colon + 1).trim();
    }
    if (!model || /\s/.test(model)) continue; // malformed -> ignore entry
    const dupe = out.find(e => e.provider === provider && e.model === model);
    if (dupe) dupe.weight += weight; else out.push({ provider, model, weight });
  }
  return out; // [] when every entry malformed -> legacy (safe default)
}
function hashSession(id) { // FNV-1a: same session id -> same pick, always
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) / 4294967296;
}
function pickFromPool(pool, sessionId) {
  const total = pool.reduce((a, e) => a + e.weight, 0);
  const valid = typeof sessionId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(sessionId);
  let r = (valid ? hashSession(sessionId) : Math.random()) * total;
  for (const e of pool) { r -= e.weight; if (r < 0) return e; }
  return pool[pool.length - 1];
}
function resolvePool(env) {
  // {entries:[{provider,model,weight}], source:"env"|"code"} or null (legacy).
  const parsed = parsePool(env.AI_POOL);
  let entries, source;
  if (parsed === null) {
    source = "code";
    // Starter pool only when it can actually run and the owner hasn't
    // forced a different provider; otherwise legacy behaviour.
    const forced = (env.AI_PROVIDER || "").toLowerCase();
    if (forced && forced !== "openrouter") return null;
    entries = STARTER_POOL;
  } else { entries = parsed; source = "env"; }
  const usable = [];
  for (const e of entries) {
    const p = PROVIDERS[e.provider];
    const key = p && keyOf(env, p);
    if (key) usable.push({ provider: { name: e.provider, ...p, key }, model: e.model, weight: e.weight });
  }
  return usable.length ? { entries: usable, source } : null;
}
const PROVIDER_TIMEOUT_MS = 18000; // hard cap per model call — never hang
// R-082 critique rerank: one extra call scoring top candidates.
// Compact output, low reasoning, 6s race; failure = heuristic ranking.
async function callCritique(provider, model, brief, attrLines, names) {
  const system = "You are a ruthless brand-name critic. Score honestly; most names are mediocre. Reply ONLY with a JSON array.";
  const prompt = [
    "Brief: " + brief,
    attrLines.length ? "Attributes that MUST be reflected (including second-clause ones): " + attrLines.join(" | ") : "",
    "Score each candidate 1-5: relevance to THIS brief (all attributes), attractiveness a founder would choose, pronounceability/spellability.",
    "Flag: 1=soup letter-soup/invented ending, 2=off-brief/attribute drift, 3=existing famous brand soundalike (incl. one-letter/phonetic soundalikes like Tendesk~Zendesk), 4=negative connotation (carrion, pain, tumor/-oma, decay, death, religious-identity terms like gentile, anti-premium words blank/plain/mute in a premium brief), 5=semantic drip / unwanted echo (roster=team list, crusty=stale/dirty, kettle unless the brief is tea/kettle, sycophant/sycophancy flattery echoes, any morpheme whose everyday meaning undercuts the brief), 0=clean. Second-clause attributes count double: a name carrying a second-clause attribute outranks one carrying only the category noun.",
    "A name that could suit an unrelated business gets r<=2. Long clunky compounds get a<=2. Existing-brand soundalikes get f='tm'.",
    "Candidates: " + names.map((n,i)=>i+":"+n).join(", "),
    "Reply ONLY compact tuples [index,relevance,attractiveness,pronounceability,flag] for every index: [[0,4,4,5,0],[1,2,3,4,1]]", 
  ].filter(Boolean).join("\n");
  const signal = AbortSignal.timeout(10000);
  let raw = "";
  if (provider.format === "anthropic") {
    const res = await fetch(provider.url, { method:"POST", signal, headers:{ "Content-Type":"application/json", "x-api-key":provider.key, "anthropic-version":"2023-06-01" },
      body: JSON.stringify({ model, max_tokens:420, temperature:0.2, system, messages:[{role:"user",content:prompt}] }) });
    if (!res.ok) throw new Error("critique " + res.status);
    const data = await res.json();
    raw = (data.content||[]).filter(x=>x.type==="text").map(x=>x.text).join("");
  } else {
    const headers = { "Content-Type":"application/json", Authorization:`Bearer ${provider.key}` };
    if (provider.name === "openrouter") headers["X-Title"] = "NameLama";
    const payload = { model, temperature:0.2, max_tokens:420, messages:[{role:"system",content:system},{role:"user",content:prompt}] };
    if (provider.name === "openrouter") payload.reasoning = { effort:"low", exclude:true };
    const res = await fetch(provider.url, { method:"POST", signal, headers, body: JSON.stringify(payload) });
    if (!res.ok) throw new Error("critique " + res.status);
    const data = await res.json();
    if (data && data.error) throw new Error("critique provider error");
    raw = data.choices?.[0]?.message?.content || "";
  }
  const text = String(raw).replace(/```json|```/g,"").trim();
  const a = text.indexOf("["), b = text.lastIndexOf("]");
  if (a < 0 || b <= a) throw new Error("critique no json");
  try { const arr = JSON.parse(text.slice(a, b+1)); if (Array.isArray(arr) && arr.length) return arr; } catch {}
  // Salvage compact tuples even with trailing prose (Sonnet appended text).
  const tuples = [...text.matchAll(/\[\s*(\d+)\s*,\s*([1-5])\s*,\s*([1-5])\s*,\s*([1-5])\s*,\s*([0-5])\s*\]/g)]
    .map(m => [+m[1], +m[2], +m[3], +m[4], +m[5]]);
  if (tuples.length >= 8) return tuples;
  throw new Error("critique empty");
}
async function callModel(provider, model, system, prompt, temperature, maxTokens) {
  const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  let res;
  if (provider.format === "anthropic") {
    res = await fetch(provider.url, { method: "POST", signal, headers: { "Content-Type": "application/json", "x-api-key": provider.key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system, messages: [{ role: "user", content: prompt }] }) });
  } else {
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${provider.key}` };
    if (provider.name === "openrouter") headers["X-Title"] = "NameLama";
    const payload = { model, temperature, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] };
    // R-080 ROOT CAUSE: Sonnet 5.5 (reasoning model) burned the whole
    // 584-token budget on reasoning and returned EMPTY content on every
    // call -> JSON.parse("") -> silent fallback to DeepSeek. Cap
    // reasoning effort and exclude it from the response; maxTokens is
    // also raised at the call site so reasoning + names both fit.
    if (provider.name === "openrouter") payload.reasoning = { effort: "low", exclude: true };
    res = await fetch(provider.url, { method: "POST", signal, headers, body: JSON.stringify(payload) });
  }
  if (!res.ok) {
    // Sanitized provider error detail for diagnostics (R-080): status +
    // provider error message only, truncated, never keys/headers.
    let detail = "";
    try { const e = await res.json(); detail = String(e?.error?.message || e?.message || "").replace(/https?:\/\/\S+/g, "[url]").replace(/[0-9a-f]{32,}/gi, "[id]").slice(0, 220); } catch {} // R-081: diag strips URLs/ids from provider errors
    const err = new Error("provider " + res.status + (detail ? ": " + detail : ""));
    err.status = res.status; throw err;
  }
  const data = await res.json();
  if (data && data.error) { // OpenRouter can return 200 with an error object
    const err = new Error("provider error: " + String(data.error.message || data.error.code || "").replace(/https?:\/\/\S+/g, "[url]").replace(/[0-9a-f]{32,}/gi, "[id]").slice(0, 220));
    err.status = data.error.code || 200; throw err;
  }
  const raw = provider.format === "anthropic"
    ? (data.content || []).filter(x => x.type === "text").map(x => x.text).join("")
    : (data.choices?.[0]?.message?.content || "");
  const parsed = parseNames(raw, data);
  if (!Array.isArray(parsed) || !parsed.length) throw new Error("provider returned no names (finish=" +
    (data.choices?.[0]?.finish_reason || "?") + ", contentLen=" + raw.length + ")");
  // Names-only output; tolerate {name} objects from older prompts/providers.
  return parsed.map(x => typeof x === "string" ? x.trim() : String(x?.name || "").trim()).filter(Boolean);
}
// Robust name-list parsing (R-080): models do not always obey
// "ONLY a JSON array" — DeepSeek prepends "Here are 28 names:" prose,
// Gemini leaks fragments, Sonnet returned empty (reasoning budget).
// Extract the JSON array substring when present; otherwise salvage
// quoted strings / list lines. Never throw on shape alone.
function parseNames(raw, data) {
  const text = String(raw || "").replace(/```json|```/g, "").trim();
  if (!text) return [];
  try { const v = JSON.parse(text); if (Array.isArray(v)) return v; } catch {}
  const a = text.indexOf("["), b = text.lastIndexOf("]");
  if (a >= 0 && b > a) {
    try { const v = JSON.parse(text.slice(a, b + 1)); if (Array.isArray(v)) return v; } catch {}
    // Truncated array: salvage complete quoted strings inside it.
    const quoted = [...text.slice(a, b + 1).matchAll(/"([^"\n]{2,40})"/g)].map(m => m[1]);
    if (quoted.length >= 4) return quoted;
  }
  const quoted = [...text.matchAll(/"([A-Za-z][A-Za-z&' -]{1,38})"/g)].map(m => m[1].trim());
  if (quoted.length >= 4) return quoted;
  // Numbered/bulleted list lines: "1. NameOne", "- NameTwo"
  const lines = text.split(/\n+/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(l => /^[A-Za-z][A-Za-z&' -]{1,38}$/.test(l) && l.split(/\s+/).length <= 3);
  return lines.length >= 4 ? lines : [];
}
function avoidPrompt(avoid) {
  const list = [...avoid];
  if (list.length <= 70) return `Do NOT repeat any of these already-shown names: ${list.join(", ")}.`;
  const roots = {}, tails = {};
  for (const n of list) { const c = n.replace(/[^a-z]/g, ""); if (c.length < 4) continue;
    roots[c.slice(0, 4)] = (roots[c.slice(0, 4)] || 0) + 1;
    tails[c.slice(-4)] = (tails[c.slice(-4)] || 0) + 1; }
  const top = o => Object.entries(o).sort((a, z) => z[1] - a[1]).slice(0, 14).map(([k, v]) => `${k}×${v}`).join(", ");
  return `Already shown ${list.length} names — do NOT repeat them or close variants. Most-used opening roots to avoid: ${top(roots)}. Most-used endings to avoid: ${top(tails)}. Most recent shown: ${list.slice(-60).join(", ")}.`;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function checkCom(label) {
  // R-093 RDAP cache (1h, avail/taken only): repeat briefs and
  // cross-session candidates cost no registry subrequest.
  let cacheReq = null;
  try {
    if (typeof caches !== "undefined") {
      cacheReq = new Request("https://cache.namelama.invalid/rdap/" + label + ".com");
      const hit = await caches.default.match(cacheReq);
      if (hit) { const st = (await hit.text()).trim(); if (st === "avail" || st === "taken") return st; }
    }
  } catch { cacheReq = null; }
  const work = (async () => {
    try {
      const r = await fetch(`https://rdap.verisign.com/com/v1/domain/${label}.com`, { signal: AbortSignal.timeout(2500), headers: { Accept: "application/rdap+json" } });
      const st = r.status === 404 ? "avail" : r.ok ? "taken" : "unknown";
      if (cacheReq && st !== "unknown") {
        try { await caches.default.put(cacheReq, new Response(st, { headers: { "Cache-Control": "public, max-age=3600" } })); } catch {}
      }
      return st;
    } catch { /* unknown */ }
    return "unknown";
  })();
  // Soft deadline: a slow registry answer must not block first cards.
  return Promise.race([work, sleep(1600).then(() => "unknown")]); // R-086 reveal latency
}
const GENERIC_SUFFIX = /(hub|ly|nest|pro|labs?|flow|wave|sync|base|spot|loop|forge|stack|wise|path|grid|lane|port|deck|hq|go|up|ify|ster)$/;
const STOPWORDS = new Set(["the","and","for","with","that","this","from","your","you","our","are","business","company","service","services","app","online","best","new","top","get","make","made","help","helps","using","use","used","all","any","per","via"]);
function briefWords(kwList, description) {
  const words = new Set();
  const add = t => String(t||"").toLowerCase().replace(/[^a-z\s]/g," ").split(/\s+/)
    .forEach(w => { if (w.length >= 4 && !STOPWORDS.has(w)) words.add(w); });
  kwList.forEach(add); add(description);
  return [...words];
}
// Pronounceability gate (R-056): reject letter-soup the model still emits.
// Plausible English clusters (str, thr, sch...) pass; implausible ones
// (zj, zk, zt, q-without-u, 4+ consonant runs) do not.
function pronounceable(clean) {
  if (!/[aeiouy]/.test(clean)) return false;
  const vowels = (clean.match(/[aeiouy]/g) || []).length;
  const ratio = vowels / clean.length;
  if (ratio < 0.2 || ratio > 0.72) return false;
  if (/[aeiou]{3,}|(aa|ii|uu)$/.test(clean)) return false;  // crazaa-style vowel runs/endings
  if (/q(?![u])/.test(clean)) return false;                  // q must carry its u
  if (/[bcdfghjklmnpqrstvwxz]{4,}/.test(clean)) return false; // 4+ consonant run
  if (/[zqxvj][bcdfgjklmnpqrstvwxz]/.test(clean)) return false; // zj/zk/zt/xc-style clusters
  if (/[bcdfghjklmnpqrstvwxz][zqxj]/.test(clean)) return false;
  if (/(.)\1\1/.test(clean)) return false;                  // triple letters
  if (/[vjq]$/.test(clean)) return false;                    // truncated-sounding endings (Fablev)
  return true;
}
// Nature-template words (R-078): Ember/Cove/Dew/Lark/Meadow/Nest/Aura/Hush
// contaminated clothing AND tech in round 2 — one template for every brief.
// Banned unless the brief itself is about nature/outdoors; reuse capped.
const TEMPLATE_WORDS = ["ember","cove","dew","lark","meadow","nest","aura","hush","fern","willow","birch","grove","haven","harbor","harbour","summit","ridge","valley","canyon","shore","coast","breeze","bloom","petal","acorn","maple","cedar","stone","river","ocean","cloud","storm","flame","spark","glow","leaf","root","branch","sage","mint","olive","velvet","marble","copper","quartz","onyx","atlas","beacon","trail","vine","plume","thread","loom","weave"];
function templateHits(clean){ return TEMPLATE_WORDS.filter(w=>clean.includes(w)); }
function briefIsNature(words){ return words.some(w=>/nature|garden|outdoor|forest|farm|park|trail|hiking|camp|flower|plant|landscape|eco|organic/.test(w)); }
// Brief attributes (R-078): extract audience/tone/values/differentiators
// from keywords+description into a structured prompt section, and derive
// cue roots so fit scoring credits names carrying those cues.
const ATTRIBUTE_CUES = [
  [/premium|luxury|luxe|upscale|high[- ]end/, "tone: premium — refined, restrained, confident; no cute, no folksy, no nature clichés", ["atelier","maison","noir","velour","sartor","tailor","couture","regal","sovereign","monogram","slate","graphite","obsidian","carbon","archive","ledger","pressed","mono","noir"]],
  [/minimalist|minimal|simple|clean|timeless|essential/, "tone: minimalist/timeless — short, clean, architectural names; one strong idea, no decoration", ["mono","line","form","pure","essence","staple","core","quiet","pared"]],
  [/young professional|professional|executive|urban|city/, "audience: young professionals — polished, city-ready, boardroom-safe", ["metro","urban","civic","atelier","tailor","sartor","dress","office","ledger","boardroom","axis","eleven","archive","carbon","graphite"]],
  [/gentle|painless|calm|soothing|anxiety|fear/, "values: gentle and painless — soft sounds, reassurance, no clinical harshness", ["gentle","soft","calm","ease","soothe","tender","mild","serene","comfort"]],
  [/bright|smile|whiten|healthy|fresh breath/, "outcome: bright healthy smiles — light, clarity, confidence", ["bright","lumen","gleam","pearl","shine","radiant","clear","smile","grin"]],
  [/modern|innovative|cutting|advanced|state[- ]of/, "tone: modern — current, precise, forward-looking", ["nova","prime","apex","modern","neo","vanta","kinetic","lumi","bright","clear","nuvo","lucid","beam","glim"]],
  [/artisan|handmade|craft|small[- ]batch|handcraft/, "values: artisan/handmade — craft roots, maker's pride, no factory feel", ["craft","hand","maker","atelier","hearth","kiln","oven","forge","knead"]],
  [/celebrat|\bcustom\b|bespoke|wedding|party|occasion/, "differentiator: custom/celebration — bespoke, festive, made-for-the-moment", ["bespoke","fete","gala","toast","candle","confetti","ribbon","occasion"]],
  [/warm|welcoming|cozy|cosy|friendly|neighbourhood|neighborhood|community/, "tone: warm and welcoming — hospitable, human, neighbourhood feel", ["warm","hearth","welcome","gather","table","corner","neighbour","kindred"]],
  [/independent|local|family[- ]owned|owner/, "values: independent/local — personal, not corporate-chain", ["local","corner","family","owner","independent","kindred","neigh","indie","solo","morrow","kettle"]],
  [/small business|smb|entrepreneur|freelancer|startup/, "audience: small businesses — approachable and empowering, never enterprise-cold", ["ally","partner","sidekick","crew","mate","helper","booster","champion","helm","hand","bell","wick","penny","solo","indie","owner","shop","local","small","crew","duo","trio"]],
  [/\bai\b|artificial intelligence|automat|machine learning/, "differentiator: AI/automation — intelligence and effortlessness, coined not literal 'AI' suffixes", ["mind","cogn","neuro","synth","auto","autom","agent","effortless","instant","resolve","answer","sentient","oracle","pilot","copilot","autopilot"]],
  [/support|help desk|customer service|ticket|chat/, "function: customer support — answers, resolution, relief for the customer", ["resolve","answer","reply","assist","help","care","relief","ticket","desk"]],
  [/espresso|roast|coffee|cafe|café|barista/, "product: coffee/espresso/roasts — roast, crema, pour, bean cues", ["brew","bean","roast","crema","pour","espresso","aroma","cafe","mokka"]],
  [/pastry|pastries|croissant|bakery|bread|sourdough|cake/, "product: bakery/pastries — crumb, crust, oven, golden cues", ["crumb","crust","oven","flour","dough","golden","knead","sourdough","croissant","butter"]],
  [/fresh|organic|natural|wholesome/, "values: fresh/natural — clean, honest, unprocessed", ["fresh","pure","honest","raw","verdant","garden","crisp","clean","bright","daily","morning","morrow"]],
  [/fast|quick|instant|speed|rapid/, "values: speed — velocity, immediacy", ["swift","rapid","velo","dash","instant","express"]],
  [/affordable|budget|value|cheap/, "values: affordable — friendly value, no premium signalling", ["value","saver","penny","thrift","budget"]],
  [/clothing|apparel|fashion|wardrobe|garment/, "product: clothing/wardrobe — garment, tailoring, fabric cues matched to tone", ["drape","tailor","sartor","garment","wardrobe","atelier","stitch","seam","hem"]],
  [/dental|dentist|clinic|teeth|tooth/, "industry: dental care — clinical trust plus the brief's tone", ["dent","molar","enamel","pearl","smile","clinic"]],
];
function extractAttributes(keywords, description){
  const kw=String(keywords||"").toLowerCase(), desc=String(description||"").toLowerCase();
  const text=kw+" "+desc;
  const lines=[], cueRoots=new Set(), groups=[];
  for(const [re,line,roots] of ATTRIBUTE_CUES) if(re.test(text)){
    // R-087 second-clause = attribute carried by the description but
    // not by the keywords (warm/pastry, bright smiles, AI/SMB,
    // premium/timeless/young-professional). These are the attributes
    // generation drops; they get quota + ranking weight below.
    const kwMatch = kw.match(re), descMatches = desc.match(new RegExp(re.source, "g")) || [];
    const second = descMatches.length > 0 && (!kwMatch || descMatches.some(m => m !== kwMatch[0]));
    lines.push(line); roots.forEach(r=>cueRoots.add(r)); groups.push({line,roots,second});
  }
  return { lines, cueRoots:[...cueRoots], groups };
}
// Plain dictionary / trade-term trap (R-081): Evocative batches served
// Sartorial/Selvage/Gabardine/Inseam — dictionary words, unownable,
// almost always registered, and menswear-skewed for a unisex brief.
const DICTIONARY_TRAP = new Set(["sartorial","selvage","selvedge","gabardine","inseam","hemline","lapel","pleat","pleats","twill","herringbone","seersucker","chambray","poplin","organza","tulle","sateen","jacquard","brocade","damask","tweed","flannel","corduroy","denim","khaki","linen","cotton","silk","wool","cashmere","velvet","satin","lace","leather","suede","canvas","wardrobe","garment","tailoring","couture","atelier","boutique","apparel","fashion","clothing","textile","fabric","thread","stitch","seam","drape","weave","loom","knit","woven","tailored","bespoke","menswear","womenswear","suiting","blazer","trouser","trousers","shirt","dress","gown","skirt","jacket","coat","vest","collar","cuff","button","zipper","pocket","sleeve","waistband","outseam","rise","yoke","dart","gusset","placket","vent","notch","peak","shawl","tuxedo","morningcoat","frock","haberdashery","millinery","hosiery","lingerie","corsetry","boning","interfacing","lining","facing","binding","piping","fringe","tassel","embroidery","applique","monogram","initials","crest","emblem","insignia","regalia","uniform","livery","costume","ensemble","outfit","attire","garb","raiment","vestment","robe","tunic","kaftan","kimono","sari","poncho","cape","cloak","mantle","shawlwrap"]);
function dictionaryTrap(clean, styleKey){
  if(DICTIONARY_TRAP.has(clean)) return true;
  // Single plain dictionary word in Evocative (no fusion, no twist).
  if(styleKey==="evocative" && COMMON_WORDS.has(clean)) return true;
  return false;
}
// Saturated dictionary filler (R-083): tech batches served Concierge /
// Madeline / Easeful — plain dictionary words and proper names, almost
// always registered, zero distinctiveness. In saturated categories a
// plain dictionary word, proper name, or plain two-common-word compound
// is a gate failure, not a candidate.
const SATURATED_FILLER = new Set(["concierge","madeline","madeleine","easeful","respite","serenity","tranquil","harmony","clarity","summit","beacon","harbor","harbour","haven","meadow","willow","ember","cove","lark","fern","atlas","orbit","nova","pulse","vertex","zenith","apex","onyx","quartz","velvet","marble","copper","silver","golden","crystal","diamond","emerald","ruby","pearl","ivory","amber","coral","jade","opal","flint","slate","granite","valley","canyon","peak","ridge","shore","coast","grove","field","stone","river","ocean","cloud","storm","breeze","flame","spark","glow","bloom","petal","leaf","root","branch","acorn","birch","maple","sage","mint","olive","lemon","peach","plum","berry","honey","sugar","spice","cream","helper","assistant","support","service","services","solution","solutions","system","systems","digital","global","premier","prime","elite","pinnacle","venture","capital","partners","consulting","advisory","management","technologies","technology","software","platform","network","connect","bridge","pathway","gateway","portal","core","edge","point","zone","space","place","works","studio","group","collective","company","enterprise","industries","international","eleanor","isabella","olivia","sophia","ava","mia","amelia","harper","evelyn","abigail","ella","scarlett","grace","chloe","victoria","riley","aria","lily","aubrey","zoey","penelope","hannah","nora","camila","madison","luna","savannah","brooklyn","bella","claire","skylar","lucy","paisley","everly","anna","caroline","nova","emilia","stella","maya","valentina","isla","eliana","quinn","nevaeh","ivy","sadie","piper","ruby","serenity","autumn","adeline","hailey","gianna","isabelle","eliana","valeria","kennedy","samantha","maya","willow","kinsley","naomi","aaliyah","elena","sarah","ariana","allison","gabriella","alice","madelyn","cora","ruby","eva","serenity","autumn","adeline","hailey","gianna","valentina","isla","eliana","quinn","nevaeh","ivy","sadie","piper","lydia","alexa","josephine","emery","julia","delilah","arianna","vivian","kaylee","sophie","brielle","madeline","peyton","rylee","clara","hadley","melanie","mackenzie","reagan","adalynn","liliana","aubree","jade","katherine","isabelle","natalia","raelynn","maria","athena","andrea","leilani","jasmine","lyla","margaret","alyssa","aryanna","norah","khloe","kaylee","eden","rose","ailani","lilliana","adelyn","arya","norah","khloe","kaylee","eden","rose"]);
const PLAIN_WORDS = new Set([...SATURATED_FILLER, ...["message","inbox","mail","send","receive","serve","service","resolve","support","assist","answer","reply","help","solve","ticket","agent","pilot","auto","instant","effortless","relief","customer","client","light","desk","bright","clear","calm","kind","warm","quick","fast","easy","simple","smart","bright","clear","calm","kind","warm","happy","glad","joy","cheer","smile","sunny","fresh","pure","true","real","good","best","great","super","mega","ultra","hyper","meta","omni","poly","micro","macro","nano","tech","soft","ware","data","code","byte","pixel","node","logic","vector","signal","circuit","quantum","cloud","stack","grid","loop","wave","flow","sync","base","spot","forge","path","lane","port","deck","hub","lab","labs","pro","go","up","ly","fy","ify","ster","wise","nest","haven","home","house","room","door","key","lock","shield","guard","safe","secure","trust","honest","loyal","royal","noble","grand","major","minor","alpha","beta","omega","delta","gamma","sigma","theta","lambda","zeta","kappa","iota","mu","nu","xi","pi","rho","tau","phi","chi","psi"]]);
function saturatedFiller(clean){
  if(SATURATED_FILLER.has(clean) || COMMON_WORDS.has(clean)) return true;
  // Obvious SaaS coinages (Assisto/Supporto/Customa/Instanta class):
  // short -a/-o endings and generic -mate/-wise/-ly tails are registered
  // filler in saturated namespaces — don't spend RDAP checks on them.
  if(clean.length<=10 && /(a|o)$/.test(clean)) return true;
  if(clean.length<=11 && /(mate|wise|ly)$/.test(clean)) return true;
  // R-090 generic tech class (Autoserve/Resolvee r12, tech 0/24 avail):
  // plain outcome-verb + plain tail, or verb + filler vowel ending.
  if(/^(auto|resolve|support|assist|answer|reply|help|solve|instant|smart|quick|easy|clear|calm|kind|serve|service|desk|chat|inbox|ticket|agent|pilot)(serve|service|support|desk|mate|wise|ly|ify|io|ai|hub|pro|go|ee|er|or|e)$/.test(clean)) return true;
  if(/^(auto|smart|quick|easy|instant)(serve|service|support|desk|solve|reply|answer|assist|help)/.test(clean)) return true;
  // Plain two-common-word compound (EasefulDesk, CalmSupport pattern):
  // both halves plain words = descriptive, registered, filler.
  for(let i=3;i<=clean.length-3;i++){
    if(PLAIN_WORDS.has(clean.slice(0,i)) && PLAIN_WORDS.has(clean.slice(i))) return true;
  }
  return false;
}
// Fit score (R-056): how well a name belongs to THIS brief. Model ordering
// is the strongest signal (it saw the brief); morpheme overlap, sound and
// length refine it. Range roughly 0..24; availability adds separately.
function fitScore(c, words, styleKey, attrs) {
  const s = c._clean;
  let score = Math.max(0, 12 - c._pos * 0.55);              // model's own ranking (metaphor fits score here)
  let overlap = 0;
  const sCons = s.replace(/[aeiou]/g, "");
  for (const w of words) {
    let i = 0; while (i < Math.min(w.length, s.length) && w[i] === s[i]) i++;
    if (i >= 4) overlap = Math.max(overlap, 4);              // keeps a brief root (brew~, groom~)
    else if (s.includes(w.slice(0, 5)) && w.length >= 5) overlap = Math.max(overlap, 3.5);
    else if (i >= 3) overlap = Math.max(overlap, 2);
    else {
      const wCons = w.replace(/[aeiou]/g, "");
      if (wCons.length >= 3 && sCons.includes(wCons.slice(0, 3))) overlap = Math.max(overlap, 2); // sound echo (caffiqa ~ coffee)
    }
  }
  score += overlap;
  const vowels = (s.match(/[aeiou]/g) || []).length;
  const ratio = vowels / Math.max(s.length, 1);
  if (ratio >= 0.32 && ratio <= 0.58) score += 3;            // easy to say
  else if (ratio >= 0.25 && ratio <= 0.65) score += 1;
  if (!/[bcdfghjklmnpqrstvwxz]{3,}/.test(s)) score += 1;     // no heavy clusters
  if (s.length >= 5 && s.length <= 9) score += 3;
  else if (s.length >= 4 && s.length <= 11) score += 1;
  if (GENERIC_SUFFIX.test(s) && overlap < 4) score -= 3;     // lazy keyword+suffix build
  // Literalism penalty (benchmark #2): fit is not literal. A name that is
  // just the keyword plus a generic tail (DentiCare, Chargestations,
  // ChatSpanish) is on-brief but unownable — demote it below coined fits.
  // Phrase/real-words styles get a smaller penalty: phrases are their point.
  const literal = words.some(w => w.length >= 4 && s.startsWith(w) && GENERIC_TAIL.test(s.slice(w.length)))
    || words.some(w => w.length >= 4 && s === w);
  if (literal) score -= (styleKey === "phrase" || styleKey === "realwords") ? 2 : 7;
  // Style shape is part of fit (R-057): a "short phrase" that arrives as
  // one fused compound, or a compound that arrives as a phrase, missed
  // the brief however relevant its roots are.
  const wordCount = String(c.name || "").trim().split(/\s+/).filter(Boolean).length;
  if (styleKey === "phrase") score += (wordCount >= 2 && wordCount <= 3) ? 4 : -12;
  else if (styleKey === "compound") score += wordCount === 1 ? 2 : -8;
  else if (styleKey === "realwords") score += wordCount <= 2 ? 1 : -5;
  else if (["brandable", "evocative", "alternate", "nonenglish"].includes(styleKey)) score += wordCount === 1 ? 1 : -5;
  // Truncated fragments (Clothin, Essent, Cloakd): a brief word with its
  // ending chopped off is not a coinage, it is a typo (R-076).
  if (words.some(w => w.length >= 6 && s.length >= 5 && s.length < w.length && w.startsWith(s))) score -= 16;
  if (/(kd|gd|bd|pt|tch|dge)$/.test(s) && !["watch","match","patch","catch","lodge","badge","bridge","edge","pledge"].includes(s)) score -= 6;
  // Single common dictionary words are almost always registered and
  // unownable as brands (R-076 taken-risk demotion).
  if (COMMON_WORDS.has(s)) score -= 8;
  if (dictionaryTrap(s, styleKey)) score -= 18; // R-081 plain dictionary/trade term
  if (/(oo[a-z]e|fulcloth|ansawell|sawell|fulfil[^l]|welcom[^e])/.test(s)) score -= 14; // spelling stumbles Softoothe/Fulcloth/Ansawell (R-081)
  if (/[bcdfghjklmnpqrstvwxz]y[bcdfghjklmnpqrstvwxz]$/.test(s) || /(isma|ismo|quell)$/.test(s)) score -= 18; // R-092 dropped-vowel misspelling (Unbusyd) + awkward suffix, however available
  if (/(.)\1[a-z]e$/.test(s) && !/(coffee|toffee|giraffe|committee|employee|referee|degree|agree|free|tree|see|bee|fee|knee|three|flee|glee|spree|twee|dundee|yankee|marquee|settee|soiree|entree|puree|fiancee|negligee|protegee|divorcee|matinee|jubilee|corvee|levee|razee|fusee|topee|rupee|warranty|guarantee)$/.test(s)) score -= 8;
  // Attribute-cue credit (R-078): names carrying brief-attribute cues
  // (gentle, premium, artisan, SMB-ally...) score as fit.
  if (attrs && attrs.cueRoots.some(r => r.length >= 4 && s.includes(r.slice(0, Math.min(r.length, 6))))) score += 3;
  // R-087 second-clause weighting: carrying a description-only
  // attribute (the clause generation drops) is worth more than
  // repeating the category noun.
  if (attrs && (attrs.groups||[]).some(gr => gr.second && gr.roots.some(r => r.length >= 4 && s.includes(r.slice(0, Math.min(r.length, 6)))))) score += 4;
  // Nature-template penalty (R-078): template words are off-brief unless
  // the brief is nature/outdoors; in Brandable they also break the style
  // contract (coined short names, not two-word nature compounds).
  // R-082 celebration drift: fete/hurrah/jubil/merry morphemes only
  // when the brief actually contains celebration.
  if (/(fete|hurrah|jubil|merry|fiesta|gala|confetti|toast)/.test(s) && !(attrs && attrs.celebrationBrief)) score -= 18;
  // R-086 anti-premium words in a premium brief (Blank/Plain/Mute class)
  if (attrs && attrs.lines.join(" ").includes("premium") && /(blank|plain|mute|dull|cheap|basic|generic|ordinary|drab|frumpy|thrift|budget|discount)/.test(s)) score -= 25;
  // R-086 clothing availability was inflated by long compounds — length
  // beyond a sign-able compound is a quality cost in every style.
  if (s.length > 13) score -= (s.length - 13) * 2;
  if (s.length > 15) score -= (s.length - 15) * 3;
  const tmpl = templateHits(s);
  if (tmpl.length && !(attrs && attrs.natureBrief)) score -= styleKey === "brandable" ? 12 : 7;
  if (tmpl.length >= 2) score -= 6;
  // Brandable length/compound penalty (R-078): long fused compounds are
  // Evocative/Compound territory, not coined brandables.
  if (styleKey === "brandable" && s.length > 10) score -= (s.length - 10) * 1.5;
  if (styleKey === "brandable" && s.length > 12) score -= (s.length - 12) * 4; // R-082 Perkandpastry/Jubilassist long compounds
  if (styleKey === "brandable" && /[a-z][A-Z]/.test(String(c.name||""))) score -= 6; // CamelCase two-word compound
  // Metaphor credit (R-076): semantic cue roots from the brief's world
  // count as fit even without lexical keyword overlap.
  if (overlap < 2 && CUE_ROOTS.some(c => words.some(w => w.startsWith(c[0])) && c[1].some(r => s.includes(r)))) score += 3;
  return Math.round(score * 10) / 10;
}
const COMMON_WORDS = new Set(["aether","clarity","summit","harbor","harbour","beacon","ember","willow","cedar","atlas","orbit","nova","pulse","vertex","zenith","apex","onyx","quartz","velvet","marble","copper","silver","golden","crystal","diamond","emerald","ruby","pearl","ivory","amber","coral","jade","opal","flint","slate","granite","meadow","valley","canyon","summit","peak","ridge","shore","coast","haven","grove","field","stone","river","ocean","cloud","storm","breeze","flame","spark","glow","bloom","petal","leaf","root","branch","acorn","birch","maple","oak","pine","sage","mint","basil","olive","lemon","peach","plum","berry","honey","sugar","spice","cream","milk","bread","cake","candy","coffee","tea","wine","beer","gold","iron","steel","pearl"]);
const CUE_ROOTS = [
  ["coffee",["brew","bean","roast","crema","pour","cup","cafe","espresso","aroma"]],
  ["dental",["smile","pearl","enamel","bright","gentle","care","tooth","grin"]],
  ["cloth",["thread","weave","linen","cotton","fabric","stitch","loom","drape","silk","wool"]],
  ["fashion",["thread","weave","linen","cotton","fabric","stitch","loom","drape","silk","velvet"]],
  ["bakery",["crumb","crust","oven","flour","dough","golden","rise","knead","sugar"]],
  ["tech",["circuit","pixel","node","byte","cloud","data","logic","quantum","vector","signal"]],
  ["software",["circuit","pixel","node","byte","cloud","logic","vector","signal","stack"]],
  ["fitness",["pulse","stride","forge","peak","summit","vigor","motion","lift"]],
  ["clean",["sparkle","fresh","pure","shine","crisp","tidy","gleam"]],
  ["beauty",["glow","petal","silk","velvet","bloom","radiant","luxe"]],
  ["salon",["glow","silk","shear","style","luxe","velvet"]],
  ["restaurant",["table","feast","flavor","savor","kitchen","fork","plate"]],
  ["food",["feast","flavor","savor","fork","plate","taste"]],
];
const GENERIC_TAIL = /(care|hub|stations?|planners?|clinic|center|centre|shop|store|labs?|pro|go|up|ly|nest|base|spot|loop|forge|flow|wave|sync|wise|path|grid|lane|port|deck|hq|ify|ster|wise)$/;
// Suffix-soup gate (R-057). R-056 still emitted Bookara / Readova /
// Voltaze / Spangine / Dentuvae: a real root with a fashionable invented
// ending tacked on. Those endings are heavily penalised unless the whole
// name is a recognisable natural word or the ending is part of a brief
// word itself. Penalty is large enough that soup never beats clean names
// when alternatives exist.
const SOUP_ENDINGS = ["ovia", "arae", "ara", "ova", "aze", "aza", "gine", "vae", "alis", "lora", "ique", "ora", "vivo", "vo", "ure", "ia", "elle", "ette", "vox", "vix", "ify", "va", "xa", "ixo", "less", "oro", "aire", "voir", "lume", "isma", "ismo", "quell"]; // R-081/R-092 awkward suffix caps (-isma/-quell, Chrome r14)
const SOUP_NATURAL = new Set([
  "sahara", "mascara", "camera", "nova", "supernova", "casanova", "volume", "perfume", "resume", "millionaire", "billionaire", "solitaire", "questionnaire", "reservoir", "repertoire", "abattoir", "boudoir", "toro", "moro", "coro",
  "blaze", "glaze", "engine", "imagine", "larvae", "flora",
  "boutique", "unique", "antique", "critique", "physique", "aurora", "flora", "fauna", "magnolia", "victoria", "gloria", "euphoria", "utopia", "silhouette", "gazelle", "pasture", "nature", "future", "venture", "texture", "couture", "aperture",
]);
// Truncated-fragment gate (R-077): Nourishp / SlateFabr / Emberift /
// Chromaet / Holistil / Supporai patterns — a real root with its final
// vowel/syllable chopped, or a vowel-digraph tail. Heavy penalty keeps
// them out of the top tranche even when the .com is available.
const TRUNC_NATURAL = new Set(["drift","lift","swift","shift","craft","draft","thrift","sculpt","prompt","attempt","corrupt","abrupt","bankrupt","disrupt","erupt","interrupt","triumph","nymph","glyph","sylph","lymph","dolphin","muffin","penguin","protein","caffein","sustain","domain","remain","contain","explain","complain","terrain","captain","mountain","fountain","curtain","certain","bargain","villain","porcelain","chaplain","sovereign","foreign"]);
function truncatedPenalty(clean) {
  if (TRUNC_NATURAL.has(clean) || clean.length < 6) return 0;
  let pen = 0;
  if (/(shp|chp|br|cr|dr|fr|gr|pr|tr|bl|cl|fl|gl|pl|tl)$/.test(clean)) pen += 30; // SlateFabr, Nourishp
  if (/(ae|ai|ei|oi|ao|eo)$/.test(clean)) pen += 26;                                // Supporai
  if (/ae/.test(clean)) pen += 22;                                                   // Chromaet
  if (/[bcdfghjklmnpqrstvwxz]{3,}$/.test(clean)) pen += 24;                          // consonant-final chop
  const lastVowel = Math.max(...["a","e","i","o","u"].map(v => clean.lastIndexOf(v)));
  if (clean.length - 1 - lastVowel >= 4) pen += 24;                                  // missing final vowel
  if (/(ift|istil|orp|urp|emb|omb)$/.test(clean)) pen += 20;                         // Emberift/Holistil shape
  if (/(yte|vish|vanta|essent)$/.test(clean) || clean.includes("essent")) pen += 28; // Whimsyte/Elanvish/Serevanta/CoveEssent (R-078)
  if (/ee[a-z]{0,3}ye$/.test(clean) || /(dreen|nye)$/.test(clean)) pen += 28;        // Dreenye (R-078)
  if (/y[bcdfghjklmnpqrstvwxz]e$/.test(clean) && !/(style|type|hype|lyte)$/.test(clean)) pen += 18;
  return pen;
}
function soupPenalty(clean, words) {
  if (SOUP_NATURAL.has(clean)) return 0;
  // R-082: -ovia/-ova/-ia stacking (Replyovia, Assistia pattern) and
  // double fashionable endings are soup however available.
  if (/(ovia|ova|avia|evia|ivia)$/.test(clean) && clean.length > 6) return 35;
  if (/(isma|ismo|quell)$/.test(clean) && clean.length > 6) return 35; // R-092 awkward suffix cap
  if (/ia$/.test(clean) && /(t|v|s|z|c)ia$/.test(clean) && clean.length > 7 && !/(magnolia|victoria|gloria|euphoria|utopia|silhouette)$/.test(clean)) return 28;
  for (const ending of SOUP_ENDINGS) {
    if (!clean.endsWith(ending) || clean.length <= ending.length + 2) continue;
    if (words.some(w => w.endsWith(ending) && clean.includes(w.slice(0, Math.max(4, w.length - ending.length))))) return 0;
    return 35;
  }
  return 0;
}
// Trademark-risk screen (R-056, expanded R-057 after NestleBite, WedVogue,
// Rapidash, ElectraV and Tomegle slipped through). Famous-brand tokens,
// publications and character/franchise names; some only risky inside their
// category. Flagged names are demoted below every clean alternative and
// carry a warning into the modal.
const BRAND_TOKENS = [
  ["theknot", ["wedd", "brid", "marri"]], ["knot", ["wedd", "brid", "marri"]],
  ["littlelibrary", ["book", "librar", "read"]],
  ["nestle", null], ["vogue", null], ["electra", null], ["elektra", null],
  ["google", null], ["amazon", null], ["netflix", null], ["spotify", null],
  ["airbnb", null], ["instagram", null], ["facebook", null], ["tiktok", null],
  ["disney", null], ["pixar", null], ["marvel", null], ["nike", null],
  ["adidas", null], ["lego", null], ["ikea", null], ["starbucks", null],
  ["mcdonald", null], ["pepsi", null], ["microsoft", null], ["samsung", null],
  ["shopify", null], ["paypal", null], ["venmo", null], ["snapchat", null],
  ["whatsapp", null], ["pinterest", null], ["linkedin", null], ["youtube", null],
  ["twitch", null], ["reddit", null], ["discord", null], ["pokemon", null],
  ["uber", ["ride", "taxi", "car", "charg", "ev"]], ["tesla", ["ev", "charg", "car", "electric"]],
  ["apple", ["tech", "app", "software", "phone"]], ["zoom", ["video", "meet", "call"]],
  ["slack", ["chat", "team", "work"]], ["notion", ["note", "productiv", "workspace"]],
  ["clarityn", null], ["tenable", null], ["ovenly", null], ["cinnabon", null], ["panera", null], ["chipotle", null], ["sweetgreen", null], ["dominos", null], ["crumbl", null], ["levain", ["bakery","bread","cookie","cafe","coffee"]], ["milkbar", null], ["momofuku", null], ["bluebottle", null], ["dutchbros", null], ["nothingbundt", null], ["insomniacookies", null], ["magnolia", ["bakery","cake","cupcake"]], ["shakeshack", null], ["pizzahut", null], ["pretamanger", null], ["greggs", ["bakery","food","cafe"]], ["timhortons", null], ["dunkin", null], ["krispykreme", null], ["vestiaire", null], ["vestaire", null], ["kindle", null], ["callaway", null], ["ansible", null], ["ansibly", null], ["tassimo", null], ["dentium", null], ["hearsay", null], ["luminar", null], ["threadtheory", null], ["thread theory", null], ["hubspot", null], ["salesforce", null], ["zendesk", null], ["intercom", null], ["freshdesk", null], ["helpscout", null], ["drift", ["chat","support","software"]], ["crisp", ["chat","support","software"]], ["tawk", null], ["livechat", null], ["olark", null], ["gorgias", null], ["kustomer", null], ["frontapp", null], ["missive", null], ["superhuman", null], ["linear", ["software","app","tech"]], ["vercel", null], ["netlify", null], ["supabase", null], ["firebase", null], ["mongodb", null], ["snowflake", null], ["datadog", null], ["sentry", ["software","app","tech"]], ["atlassian", null], ["asana", null], ["monday", ["work","project","software"]], ["clickup", null], ["airtable", null], ["webflow", null], ["framer", ["design","web","software"]], ["canva", null], ["figma", null], ["miro", ["board","collab","software"]], ["loom", ["video","record","software"]], ["calendly", null], ["typeform", null], ["stripe", ["pay","fintech","billing"]], ["square", ["pay","pos","fintech"]], ["adyen", null], ["plaid", null], ["brex", null], ["ramp", ["fintech","card","expense"]], ["mercury", ["bank","fintech"]], ["revolut", null], ["wise", ["money","transfer","fintech"]], ["n26", null], ["monzo", null], ["starling", ["bank","fintech"]], ["gucci", null], ["prada", null], ["chanel", null], ["rolex", null], ["cartier", null], ["balenciaga", null], ["givenchy", null], ["versace", null], ["armani", null], ["burberry", null], ["lululemon", null], ["patagonia", null], ["colgate", null], ["gillette", null], ["kleenex", null], ["xerox", null], ["nintendo", null], ["playstation", null], ["minecraft", null], ["fortnite", null], ["roblox", null], ["duolingo", null], ["headspace", null], ["doordash", null], ["grubhub", null], ["zillow", null], ["redfin", null], ["etsy", ["shop","store","market","handmade","craft"]], ["ebay", null], ["walmart", null], ["costco", null], ["ikea", null], ["lego", null], ["hermes", ["fashion","luxury","bag","clothing"]], ["zara", ["fashion","clothing","apparel"]], ["uniqlo", null], ["gap", ["clothing","fashion","apparel"]], ["jcrew", null], ["ralphlauren", null], ["tommyhilfiger", null], ["calvinklein", null], ["hugoboss", null], ["lacoste", null], ["puma", ["shoe","sport","athletic","clothing"]], ["reebok", null], ["newbalance", null], ["converse", ["shoe","sneaker","clothing"]], ["vans", ["shoe","sneaker","skate"]], ["aether", ["tech","app","software","cloud","data","ai"]],
  ["bazaar", ["wedd", "fashion", "brid"]], ["glamour", ["wedd", "fashion", "beauty"]],
  ["cosmopolitan", ["wedd", "fashion", "beauty"]],
];
// Character/franchise names that read as borrowed IP wherever they appear.
const CHARACTER_TOKENS = [
  "rapidash", "pikachu", "charizard", "bulbasaur", "squirtle", "eevee",
  "snorlax", "gengar", "mewtwo", "jigglypuff", "psyduck", "magikarp",
  "ponyta", "ninetales", "arcanine", "alakazam", "machamp", "gyarados",
  "dragonite", "tyranitar", "gardevoir", "flygon", "milotic", "salamence",
  "metagross", "rayquaza", "garchomp", "luxray", "roserade", "gallade",
  "darkrai", "shaymin", "arceus", "zoroark", "volcarona", "aegislash",
  "sylveon", "goodra", "decidueye", "incineroar", "primarina", "lucario",
  "greninja", "umbreon", "espeon", "vaporeon", "lapras", "onix",
];
const GLE_NATURAL = new Set(["giggle", "wiggle", "snuggle", "juggle", "struggle", "single", "jungle", "angle", "eagle", "beagle"]);
// R-086 semantic negative screen: names carrying death/decay/pain/
// disease/identity connotations are hard-demoted however available or
// on-root (StillCarrion #9 premium clothing, Painrise, Brightoma).
const NEGATIVE_RE = /(crematory|cremation|cremat|funeral|mortuary|undertaker|embalm|casket|coffin|graveyard|cemetery|burial|carrion|carcass|corpse|decay|rotten|vomit|fecal|sewage|tumor|tumour|cancer|disease|plague|morbid|gentile|death|deadly|kill|gore|wound|ache|hurt|sore|pain)/; // R-090 crematory/funeral class (Crematory in coffee top10 r12)
function negativeSemantic(clean, words) {
  const ctx = words.join(" ");
  // R-087 semantic drip: everyday-meaning echoes that undercut the
  // brief (roster=team list, crusty=stale/dirty, kettle, sycophant
  // flattery echoes) — demote unless the brief itself asks for them.
  if (/sycophan/.test(clean)) return "sycophant echo";
  if (/roster/.test(clean) && !/roster|team|sport|league|lineup/.test(ctx)) return "roster echo";
  if (/crusty/.test(clean) && !/crusty/.test(ctx)) return "crusty echo";
  if (/kettle/.test(clean) && !/kettle|tea/.test(ctx)) return "kettle echo";
  if (/oma$/.test(clean) && !/(aroma|diploma)$/.test(clean)) return "-oma disease suffix"; // Brightoma/melanoma class
  const m = clean.match(NEGATIVE_RE);
  if (!m) return null;
  if (/cremat|funeral|mortuary|undertaker|embalm|casket|coffin|graveyard|cemetery|burial/.test(m[1]) && /funeral|cremation|mortuary|burial|cemetery|death care|end.of.life/.test(ctx)) return null; // genuine funeral brief
  if (m[1] === "pain" && /\bpain\b/.test(ctx) && !/painless|dental|clinic/.test(ctx)) return null; // genuine pain-relief brief
  if ((m[1] === "sore" || m[1] === "ache") && /muscle|recovery|physio/.test(ctx)) return null;
  return m[1];
}
// R-086 soundalike trademark: one-letter / first-letter-swap variants of
// famous brands (Tendesk~Zendesk) evade substring screens.
const SOUNDALIKE_TOKENS = ["zendesk","hubspot","salesforce","intercom","freshdesk","helpscout","shopify","stripe","paypal","airbnb","netflix","spotify","dropbox","slack","notion","figma","canva","linear","vercel","supabase","datadog","snowflake","mongodb","atlassian","airtable","webflow","calendly","typeform","revolut","monzo","starling","gucci","prada","chanel","rolex","cartier","versace","armani","burberry","lululemon","patagonia","colgate","gillette","kleenex","nintendo","minecraft","fortnite","roblox","duolingo","doordash","grubhub","zillow","redfin","walmart","costco","uniqlo","lacoste","reebok","converse","kindle","callaway","vestiaire","tassimo","dentium","ovenly","cinnabon","chipotle","dominos","crumbl","momofuku","dunkin","clarityn","tenable","aether","ansible","hearsay","luminar","threadtheory","gorgias","kustomer","superhuman","netlify","firebase","sentry","asana","clickup","framer","adyen","plaid","brex","mercury","headspace"];
function soundalikeRisk(clean) {
  for (const t of SOUNDALIKE_TOKENS) {
    if (clean === t) continue; // exact handled by substring screen
    if (t.length >= 6 && clean.length >= 6 && Math.abs(clean.length - t.length) <= 1) {
      if (clean.slice(1) === t.slice(1)) return "soundalike:" + t;
      if (editDist(clean, t) <= 1) return "soundalike:" + t;
    }
    if (t.length >= 9 && clean.length >= 8 && editDist(clean, t) <= 2) return "soundalike:" + t;
  }
  return null;
}
function brandRisk(clean, words) {
  const ctx = words.join(" ");
  for (const token of CHARACTER_TOKENS) if (clean.includes(token)) return token;
  for (const [token, contexts] of BRAND_TOKENS) {
    if (!clean.includes(token)) continue;
    if (!contexts || contexts.some(c => ctx.includes(c))) return token;
  }
  const sl = soundalikeRisk(clean); if (sl) return sl; // R-086 Tendesk~Zendesk
  // Google-phonetic trap: coined -gle endings (Tomegle, Bookgle) borrow
  // Google's sound. Real English -gle words are exempt.
  if (/gle$/.test(clean) && clean.length >= 6 && !GLE_NATURAL.has(clean)) return "google-like -gle ending";
  if (/^(goo|gog|goog)/.test(clean) && /(gle|gly|glee)$/.test(clean)) return "google-like";
  return null;
}
// Pattern-diversity keys (R-057): cap repeated opening roots and closing
// tails per batch (Dent-/Gent-/Span-/Charge-, Haven/Nest/-ly/-fy...).
const TAIL_KEYS = ["haven", "nest", "ara", "ova", "aze", "gine", "vae", "alis", "lora", "ique", "hub", "labs", "lab", "flow", "wise", "path", "base", "spot", "loop", "forge", "wave", "sync", "grid", "lane", "port", "deck", "ster", "ify", "ora", "iva", "zen", "via", "ton", "lix", "vox", "vix", "ly", "fy", "ex", "ix", "ia", "io", "ai", "a"];
function rootKey(clean, words) {
  for (const w of words) {
    const stem = w.slice(0, Math.min(6, w.length));
    if (stem.length >= 4 && clean.startsWith(stem.slice(0, 4))) return stem.slice(0, 4);
  }
  return clean.slice(0, 4);
}
function tailKey(clean) {
  for (const t of TAIL_KEYS) if (clean.endsWith(t) && clean.length > t.length + 2) return t;
  return clean.slice(-4);
}
function diversityPenalty(c, counts) {
  const r = counts.roots.get(c._root) || 0;
  const t = counts.tails.get(c._tail) || 0;
  // R-087 morpheme monotony: 3-letter opening family cap 2/tranche
  // (Ans-x5 answer-family, Pale-x2 in Chrome round 10) — rootKey is
  // 4 letters and missed Ans* variants, so count the 3-letter family.
  const p3 = counts.prefix3 ? (counts.prefix3.get(c._clean.slice(0,3)) || 0) : 0;
  let pen = (r >= 2 ? (r - 1) * 16 : 0) + (t >= 2 ? (t - 1) * 14 : 0) + (p3 >= 2 ? (p3 - 1) * 60 : 0);
  for (const w of (c._tmpl || [])) { const n = counts.tmpl.get(w) || 0; if (n >= 1) pen += n * 18; } // template family cap (R-078)
  return pen;
}
function notePattern(c, counts) {
  if (!counts.prefix3) counts.prefix3 = new Map();
  counts.prefix3.set(c._clean.slice(0,3), (counts.prefix3.get(c._clean.slice(0,3)) || 0) + 1);
  counts.roots.set(c._root, (counts.roots.get(c._root) || 0) + 1);
  counts.tails.set(c._tail, (counts.tails.get(c._tail) || 0) + 1);
  for (const w of (c._tmpl || [])) counts.tmpl.set(w, (counts.tmpl.get(w) || 0) + 1);
}
// Availability bonus (R-057): +6 was too small against the fit spread, so
// strong available names (Zenmolar) buried below taken ones. +12 surfaces
// clean available names while a genuinely irrelevant available name
// (low fit) still loses to a strong-fit taken one.
const AVAIL_BONUS = { avail: 18, unknown: 5, taken: 0 }; // R-081: availability enters rank within fit bands // R-080: availability must not outrank fit (Painlume/Threfton/Supvizio led tranches) // R-078 fit bands: strong-fit taken may enter top 10, available still dominate tranche via quota+frontend loop
// R-093 deterministic brand score (0-10): say-it-once phonetics,
// vowel balance, cluster weight, length sweet spot, ending quality.
// Awkward coinages die by score, not prompt hope. Neutral = 5.
function brandScore(clean) {
  const s = String(clean || "");
  if (!s) return 0;
  let sc = 4.2;
  const vowels = (s.match(/[aeiou]/g) || []).length;
  const ratio = vowels / s.length;
  if (ratio >= 0.34 && ratio <= 0.52) sc += 1.2;
  else if (ratio >= 0.28 && ratio <= 0.6) sc += 0.5;
  else sc -= 1.6;
  const syl = (s.match(/[aeiouy]+/g) || []).length;
  if (syl === 2 || syl === 3) sc += 0.9;
  else if (syl === 1 && s.length >= 4) sc += 0.2;
  else if (syl >= 5) sc -= 1.4;
  if (s.length >= 5 && s.length <= 9) sc += 1;
  else if (s.length === 4 || s.length === 10) sc += 0.3;
  else if (s.length >= 13) sc -= 1.8;
  else sc -= 0.8;
  const runs = s.match(/[bcdfghjklmnpqrstvwxz]+/g) || [];
  const maxRun = runs.reduce((a, r) => Math.max(a, r.length), 0);
  if (maxRun <= 2) sc += 0.6; else if (maxRun === 3) sc -= 0.8; else sc -= 2.2;
  if (/[aeiou]{3,}/.test(s)) sc -= 1.2;
  if (/(.)\1/.test(s)) sc -= 0.8;                    // double letters drag (Kafferie)
  if (/(.)\1\1/.test(s)) sc -= 2;
  if (/[aeiou]$/.test(s)) sc += 0.3;
  if (/ie$/.test(s)) sc -= 0.9;                       // cutesy -ie ending
  if (/ly$/.test(s)) sc -= 1.1;                       // generic SaaS -ly (Auswerly)
  if (/[bcdfghjklmnpqrstvwxz]{2,}$/.test(s)) sc -= 0.9;
  if (/[zqxvj]/.test(s)) sc += 0.2;
  if (/[zqxvj][bcdfgjklmnpqrstvwxz]|[bcdfghjklmnpqrstvwxz][zqxj]/.test(s)) sc -= 1.4;
  if (/y[bcdfghjklmnpqrstvwxz]$/.test(s)) sc -= 3;    // Unbusyd dropped-vowel shape
  if (/(brake|tail|hand|error|fail|dead|pain|crusty|roster)/.test(s)) sc -= 2.2; // semantic drip morphemes (Celebrake/Crustail)
  return Math.max(0, Math.min(10, Math.round(sc * 10) / 10));
}
function baseScore(c) { return c._fit - c._qualityPenalty + (c._critAdj || 0) + (((c._brand != null ? c._brand : 5) - 5) * 0.8); } // R-082 critique + R-093 brand score folded in so frontend score inherits rerank
function composite(c) { return baseScore(c) + (AVAIL_BONUS[c._status] || 0) + Math.min(c._attrCount || 0, 3) * 1.5 + ((c._secondAttrGroups||[]).length ? 6 : 0); } // R-081 attribute credit + R-087 second-clause weight
// Tiered ranking (R-077): clean available names dominate the first
// tranche; unknown next; taken only fill. Soup/trademark/truncated
// names sink below every clean tier however available they are, and a
// genuinely irrelevant available name (fit < 5) does not lead.
const BLEED_SETS = [
  { brief: /coffee|cafe|espresso|bakery|restaurant|barista/, roots: ["brew","bean","caf","roast","espresso","barista","mocha","latte"] },
  { brief: /dental|dentist|clinic|medical|orthodont/, roots: ["dent","molar","smile","tooth","teeth","gum"] },
  { brief: /bakery|bread|cake|pastry/, roots: ["sourdough","croissant","dough","crumb","flour","bake"] },
  { brief: /clothing|fashion|apparel|wardrobe/, roots: ["loom","weave","linen","tailor","drape","stitch"] },
];
function foreignBleed(clean, words) {
  const ctx = words.join(" ");
  for (const set of BLEED_SETS) {
    if (set.brief.test(ctx)) continue;
    // Only strong industry roots (4+ letters, distinctive) count.
    if (set.roots.some(r => r.length >= 4 && clean.includes(r))) return true;
  }
  return false;
}
function rankTier(c) {
  // R-083 HARD availability tiers: critique adjustment (in composite)
  // can only order names WITHIN a tier — tier separation is 1000 points
  // in tieredScore, critique swing is capped far below that, so a taken
  // name can NEVER be critique-promoted above an available strong-fit
  // name. Round 6 regression: taken = 40% of top-10 slots, coffee top-4
  // all taken, because taken fit>=17 shared tier 1 with available names
  // and critique score overrode the availability bonus.
  if (c._critFlag || c._risk || c._negative) return 4; // critique/trademark/semantic-negative: hard demote (R-086)
  if (c._soup || c._trunc || c._dictTrap || c._satFiller || c._bleed) return 4;
  if (c._fit < 5) return 4; // weak-fit never leads, available or not
  if (c._status === "avail" && c._fit >= 8) return 0;   // available strong-fit
  if (c._status === "avail" && c._fit >= 6) return 1;   // available moderate-fit
  if (c._status === "unknown" && c._fit >= 13) return 1; // may resolve available
  if (c._status === "taken" && c._fit >= 18) return 2;   // exceptional taken: inspiration, below available
  if (c._status === "unknown" && c._fit >= 9) return 2;
  if (c._status === "avail") return 2;                   // available weak-fit still above taken filler
  return 3;
}
function tieredScore(c) { return -rankTier(c) * 1000 + composite(c); }
function greedyOrder(list, scoreFn) {
  const remaining = [...list];
  const counts = { roots: new Map(), tails: new Map(), tmpl: new Map(), prefix3: new Map() };
  const out = [];
  while (remaining.length) {
    let bestI = 0, bestScore = -Infinity;
    remaining.forEach((c, i) => {
      const sc = scoreFn(c) - diversityPenalty(c, counts);
      if (sc > bestScore || (sc === bestScore && c._fit > remaining[bestI]._fit)) { bestScore = sc; bestI = i; }
    });
    const [picked] = remaining.splice(bestI, 1);
    notePattern(picked, counts);
    out.push(picked);
  }
  return out;
}
function editDist(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const dp = Array.from({length: m + 1}, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    dp[i][j] = Math.min(dp[i-1][j] + 1, dp[i][j-1] + 1, dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return dp[m][n];
}
function nearDupe(a, b) {
  if (a === b) return true;
  const d = editDist(a, b);
  if (Math.min(a.length, b.length) >= 6 && d <= 1) return true;
  if (Math.min(a.length, b.length) >= 9 && d <= 2) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.startsWith(short) && long.length - short.length <= 2) return true;
  // Shared 5-letter prefix with similar length: variants of one idea.
  if (short.length >= 6 && a.slice(0, 5) === b.slice(0, 5) && Math.abs(a.length - b.length) <= 3) return true;
  if (short.length >= 7 && a.slice(0, 4) === b.slice(0, 4) && a.slice(-3) === b.slice(-3)) return true; // suffix-farm variants
  return false;
}
// Per-call creative angle so parallel calls don't converge — every angle is
// anchored to the brief (R-056); no angle may trade relevance for novelty.
const ANGLES = [ // R-093 structural v2: four naming angles, one per parallel call
  "Angle for this batch: METAPHOR — names drawn from imagery, feelings and outcomes in this business's world; a customer should sense what it does or how it feels, coined or fused distinctively.",
  "Angle for this batch: MORPHEME BLEND — blend or truncate meaningful words from the brief (keywords, description, industry terms, customer benefits) into fresh coined words with syllable overlap.",
  "Angle for this batch: EVOCATIVE — vivid image or feeling from the customer's world fused with one brief cue; premium/confident where the brief's tone asks for it, never a plain dictionary word alone.",
  "Angle for this batch: INVENTED SOUND — short coined names built for sound first (2-3 syllables, say-it-once, spellable after one hearing) with a subtle echo of a brief root or feeling; distinctive letter combination, never letter soup.",
];
const PHRASE_ANGLES = [
  "Angle for this batch: verb-led phrases — two or three separate words with energy, like Swoon & Marry or Dollar Shave Club.",
  "Angle for this batch: image-led phrases — two or three separate words pairing a vivid image with the customer outcome.",
  "Angle for this batch: promise-led phrases — two or three separate words that state the feeling or result this business sells.",
  "Angle for this batch: audience-led phrases — two or three separate words naming who it is for and what changes for them.",
];
const COMPOUND_ANGLES = [
  "Angle for this batch: benefit compounds — fuse a brief root with an unexpected benefit or image word into one word.",
  "Angle for this batch: metaphor compounds — fuse a brief root with a vivid metaphor word into one word.",
  "Angle for this batch: compressed compounds — truncate and fuse two meaningful brief words into one short ownable word.",
  "Angle for this batch: sound-led compounds — fuse a brief root with a word chosen for its sound and image, one ownable word.",
];
const SATURATED_RE = /\b(tech|software|saas|app|apps|ai|data|digital|platform|fintech|crypto|cloud|automation|analytics|cybersecurity|devtools|api|ml|machine learning|startup software)\b/i;
const FEWSHOT = { // R-093 curated exemplars per style: pattern standard, never copy these names
  brandable: "Exemplar standard (pattern only, do not copy): coined 6-10 letters from brief morphemes with syllable overlap — Spotify/Zillow/Kodak shape; dental: Mendenta, Molarine; coffee: Cremawell, Roastling; tech-support: distinctive compressions of resolve/answer/relief. Two-word compounds are style failures here.",
  evocative: "Exemplar standard (pattern only, do not copy): two real words fused unexpectedly or coined-evokative, instantly picturable, tone-matched — premium clothing: NomadGrey, QuietWardrobe, StillDrape; warm bakery: HearthCrumb, GoldenWhisk. Plain dictionary/trade terms (Sartorial/Selvage/Inseam) and invented suffixes (-vo/-ora/-ia/-elle/-lume) are failures.",
  compound: "Exemplar standard (pattern only, do not copy): FedEx/Microsoft/Snapchat shape — brief root + unexpected concrete image fused in one word, both halves meaningful, neither a generic suffix or nature-template word.",
  phrase: "Exemplar standard (pattern only, do not copy): Dollar Shave Club / Swoon & Marry shape — two or three real words carrying a promise or image, sayable in conversation.",
  alternate: "Exemplar standard (pattern only, do not copy): Lyft/Fiverr/Flickr shape — a brief-connected real word respelled distinctively but still readable at first glance; no dropped-vowel misspellings (Unbusyd shape).",
  nonenglish: "Exemplar standard (pattern only, do not copy): Toyota/Audi/Zara shape — a real foreign root whose meaning or sound suits the brief, pronounceable in English, not pseudo-foreign soup.",
  realwords: "Exemplar standard (pattern only, do not copy): Apple/Amazon/Shell shape — a real dictionary word whose connotation fits this brief sideways, not a descriptive trade term.",
  auto: "Exemplar standard (pattern only, do not copy): mostly short coined morpheme blends, some tone-matched evocative fusions, a few compounds — every name picturable, spellable after one hearing, mapped to a brief attribute.",
};
function angleFor(styleKey, i) {
  if (styleKey === "phrase") return PHRASE_ANGLES[i % PHRASE_ANGLES.length];
  if (styleKey === "compound") return COMPOUND_ANGLES[i % COMPOUND_ANGLES.length];
  return ANGLES[i % ANGLES.length];
}
const SATURATED_ANGLES = [
  "Angle for this batch: distinctive outcome coinages ONLY — compress the brief's outcome roots (resolve, answer, relief, assist, instant, effortless) with uncommon letter combinations, 7-11 letters, single coined word. NO nature words (no ember/cove/dew/lark/meadow/fern), NO two-word compounds, no tech vocabulary (task/work/flow/plan/sync/cloud/data/app/soft), no Latin endings.",
  "Angle for this batch: distinctive coinages ONLY — unusual morpheme blends 8-12 letters with uncommon letter combinations, rooted in the brief's customer outcome. Banned roots: task, work, flow, plan, sync, clear, smart, pro, hub. Banned endings: -ent, -ence, -ari, -ory, -lith, -lyt, -ify, -vox, -vix, -ora, -a.",
  "Angle for this batch: audience-metaphor coinages — coined names carrying the audience/values attributes (ally, sidekick, relief, calm) fused with one brief cue root, 7-11 letters, single word. Nature-template words banned. If another SaaS could plausibly already use it, discard it.",
  "Angle for this batch: invented-sound coinages — 7-10 letter coined names built for sound (2-3 syllables, uncommon letter combination) echoing delegation/relief/done-for-you without literal help/support/desk roots. Nature-template and dictionary words banned.",
];
export async function onRequestPost({ request, env }) {
  const t0 = Date.now();
  try {
    let b;
    try { b = await request.json(); } catch { return Response.json({ error: "bad json" }, { status: 400 }); }
    // Rotation (R-058): session-sticky weighted pick, next pool entry as
    // the single fallback. Legacy single-model when no pool resolves.
    const resolved = resolvePool(env);
    const pool = resolved ? resolved.entries : null;
    const diag = { poolSource: resolved ? resolved.source : "legacy",
      pool: pool ? pool.map(e => ({ model: e.model, weight: e.weight })) : [],
      picked: null, attempts: [] };
    let attempts;
    if (pool) {
      let picked = pickFromPool(pool, b.session);
      // R-083: saturated categories (tech/SaaS) always route to Sonnet
      // when available — DeepSeek tech sessions measured 4/24 available
      // with obvious taken coinages vs Sonnet 11/24 in the same run.
      const briefText0 = ((Array.isArray(b.keywords)?b.keywords:[b.keywords||""]).join(" ") + " " + (b.description||""));
      if (SATURATED_RE.test(briefText0) || /\b(dental|dentist|clinic|medical|health|orthodont|veterinar|pharmacy|therapy|wellness clinic)\b/i.test(briefText0)) { // R-085 dental/medical -> Sonnet (DeepSeek dental 2/24 Chrome r8)
        const sonnet = pool.find(e => /claude-sonnet/.test(e.model));
        if (sonnet) picked = sonnet;
      }
      diag.picked = picked.model; diag.architecture = 'v2-4angle-180pool';
      attempts = [picked, ...pool.filter(e => e !== picked)].slice(0, 3); // R-080: try whole pool before local fallback
      // R-079: when the code starter pool governs (AI_POOL unset), mini
      // is appended as a last-resort attempt only — reached solely if
      // both pool attempts fail entirely. Env-set pools are untouched.
      if (env.AI_POOL == null || String(env.AI_POOL).trim() === "") {
        // R-085 fallback chain: DeepSeek, then mini — only reached if
        // Sonnet fails entirely; never picked for a session.
        for (const fb of [{ provider: "openrouter", model: "deepseek/deepseek-chat" }, LAST_RESORT]) {
          const p = PROVIDERS[fb.provider];
          const key = p && keyOf(env, p);
          if (key && !attempts.some(e => e.model === fb.model))
            attempts.push({ provider: { name: fb.provider, ...p, key }, model: fb.model, weight: 0 });
        }
      }
    } else {
      const provider = pickProvider(env);
      if (!provider) return Response.json({ source: "no-key", names: [] }, { status: 501 });
      attempts = [{ provider, model: env.AI_MODEL || provider.defModel }];
    }
    const count = Math.min(Math.max(b.count || 24, 6), 36);
    const asArr = v => Array.isArray(v) ? v : (v == null ? [] : [v]); // tolerate scalar shapes — a string keywords crashed .join with an uncaught TypeError (CF 1101)
    const likedArr = asArr(b.liked), avoidArr = asArr(b.avoid);
    const kwList = asArr(b.keywords).slice(0, 8);
    const keywords = kwList.join(", ");
    const kwChunks = kwList.map(k => String(k).toLowerCase().replace(/[^a-z0-9]/g, "")).filter(k => k.length >= 3);
    const style = STYLE_GUIDE[b.style] || STYLE_GUIDE.auto;
    const randomness = { low: "Stay close to the keywords — direct and relevant.", medium: "Balance relevance with creativity — inventive, but always recognisably about this business.", high: "Be highly creative — surprising metaphors and bold coinages, but every name must still trace back to this brief." }[b.randomness] || "";
    const baseTemp = b.randomness === "high" ? 1.0 : b.randomness === "low" ? 0.6 : 0.8;
    const batchIndex = Math.max(0, Math.min(40, parseInt(b.batchIndex) || 0));
    const excl = asArr(b.exclude).map(e => String(e).toLowerCase());
    const attrs = extractAttributes(keywords, b.description);
    attrs.natureBrief = briefIsNature(briefWords(kwList, b.description));
    attrs.celebrationBrief = /celebrat|\bcustom\b|party|wedding|festive|occasion|birthday|gala/.test((keywords+" "+(b.description||"")).toLowerCase());
    const STYLE_CONTRACT = {
      brandable: "STYLE CONTRACT (strict, every model): Brandable = coined single words, 6-10 letters (prefer 7-10: shorter coinages are mostly registered), built from brief morphemes with an uncommon letter combination or unexpected syllable overlap. Two-word compounds, CamelCase pairs and nature-word names are failures. If it reads as two English words, discard it.",
      evocative: "STYLE CONTRACT (strict): Evocative = distinctive two-word fusions or coined-evokative names, TONE-MATCHED to the brief attributes below. BANNED: plain dictionary words and trade/tailoring terms standing alone (Sartorial, Selvage, Selvedge, Gabardine, Inseam, Hemline, Lapel, Pleat, Twill, Herringbone pattern) — unownable and registered. Premium/minimalist briefs get restraint, young-professional polish and timelessness, gender-neutral unless the brief specifies menswear/womenswear — no menswear skew, no suiting-shop vocabulary. Warm/artisan briefs get hearth/craft cues. DISTINCTIVENESS: plain descriptive pairs (FabricLine, TailorMark pattern) are registered — at least two thirds must pair words nobody pairs in this category or carry a coined twist, 8-13 letters.",
      compound: "STYLE CONTRACT (strict): one fused word, both halves meaningful and attribute-mapped.",
      phrase: "STYLE CONTRACT (strict): two or three separate real words, attribute-mapped.",
      auto: "STYLE CONTRACT: mostly short coined brandables; any evocative/compound names must be tone-matched to the attributes.",
    }[b.style] || "";
    const attrSection = attrs.lines.length ? `ATTRIBUTES (each name maps to ≥1, none contradicts): ${attrs.groups.map(gr=>gr.line+(gr.second?" [SECOND-CLAUSE: weight heavily]":"")).join("; ")}. Cover EVERY attribute ≥3 names; ≥1/3 of list and top-10 carry a second-clause attribute.` : "";
    const avoid = new Set([...avoidArr, ...likedArr].map(s => String(s).toLowerCase()));
    // R-089 brief cache: identical first-batch briefs (no liked/avoid)
    // served from Cloudflare Cache for 5 min — repeat/testing traffic
    // costs $0. Availability may be up to 5 min stale; frontend RDAP
    // resolution still re-checks unknowns before reveal.
    let cacheKey = null;
    if (batchIndex === 0 && count === 24 && !likedArr.length && !avoidArr.length && typeof caches !== "undefined") {
      try {
        const raw = JSON.stringify([keywords.toLowerCase(), (b.description||"").trim().toLowerCase(), b.style||"auto", b.randomness||"medium", b.maxLength||0, excl]);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
        const hex = [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
        cacheKey = new Request("https://cache.namelama.invalid/generate/" + hex);
        const hit = await caches.default.match(cacheKey);
        if (hit) { const j = await hit.json(); j.diag = { ...(j.diag||{}), cached: true }; return Response.json(j); }
      } catch (e) { cacheKey = null; }
    }

    // Parallel fan-out with a soft deadline: smaller concurrent asks finish
    // far sooner than one giant call, and we never wait for the slowest
    // straggler once a usable pool has landed. Pool capped so model calls
    // + RDAP checks stay inside the subrequest budget.
    const calls = 4; // R-093 structural v2: 4 angle calls (2 quality + 2 cheap volume)
    // Oversample (R-057): a bigger pool checked deeper is how the first
    // batch finds available names that also fit. RDAP budget below keeps
    // calls + checks <= 49 subrequests regardless of pool size.
    const lowSupply = SATURATED_RE.test(keywords + " " + (b.description || "")) || /coffee|cafe|café|espresso|bakery|restaurant|dental|dentist|orthodont|clothing|apparel|fashion|wardrobe/.test((keywords + " " + (b.description || "")).toLowerCase()); // R-094 clothing joins low-supply (gate clothing 4/24 reveal)
    const poolTarget = count <= 12 ? 80 : 128; // R-093 availability-first pool (180 target measured: models over-return, 4x45 output pushed tech server to 7.9s with 1/4 calls landed — 4x32 keeps reveal gate)
    const perCall = Math.ceil(poolTarget / calls);
    const maxTokens = perCall * 18 + 350; // R-093 output cap forces concise name lists (latency)
    const system = "You are a world-class brand naming expert. You invent short, brandable, original business names that fit the specific business in the brief — a name that could belong to any business is a failure, however clever it sounds.";
    // R-089 cost reset: concise prompt (~half the input tokens of R-088).
    // Every rule that measurably mattered is kept in short form; the
    // deterministic gates/ranking downstream enforce the long lists.
    const promptFor = i => [
      `Generate ${perCall} business names, best-fit first.`,
      keywords ? `Keywords: ${keywords}.` : "",
      b.description ? `Business: ${b.description}` : "",
      `Style: ${style}. ${STYLE_CONTRACT}`,
      attrSection,
      randomness,
      SATURATED_RE.test(keywords + " " + (b.description || "")) && b.style !== "phrase" ? SATURATED_ANGLES[(i + batchIndex) % SATURATED_ANGLES.length] : angleFor(b.style, i + batchIndex),
      b.maxLength ? `Max ${b.maxLength} letters each.` : "Prefer 6-11 letters.",
      excl.length ? `Never use: ${excl.join(", ")}.` : "",
      likedArr.length ? `Liked (similar spirit, no copies): ${likedArr.slice(0, 12).join(", ")}.` : "",
      avoid.size ? avoidPrompt(avoid) : "",
      `FIT FIRST: every name must visibly map to this brief (keywords, description, audience, tone, customer feeling) — if it could suit an unrelated business, discard it. Only this industry's vocabulary; no cross-industry roots. Weight the description and its second clause heavily.`,
      `COIN FROM REAL MORPHEMES: blend/truncate/echo meaningful brief words (Spotify, Zillow pattern). Say-it-once test: pronounceable first reading, spellable after one hearing, complete finished word — no random letter soup, no chopped fragments (Clothin/Essent), no spelling stumbles (Softoothe/Fulcloth). Awkward invented suffixes are failures: -ora/-ova/-ia/-vo/-elle/-oro/-aire/-voir/-lume/-ovia/-ara/-ique/-isma/-ismo/-quell and dropped-vowel respellings (Unbusyd pattern) and keyword+hub/ly/nest/pro/flow/wave/sync/forge builds. Endings must be real word parts or natural sounds.`,
      `AVAILABILITY WITHOUT LOSING FIT: plain dictionary compounds and obvious short coinages are registered. At least 70% distinctive: 7-11 letters, uncommon letter combination, syllable overlap, readable respelling, foreign/industry root, or unexpected attribute-mapped second element.`,
      `SAFETY: no negative morphemes (crematory/cremation, funeral, mortuary, carrion, decay, pain, ache, tumor/-oma, disease, death, gore, gentile; roster/crusty/kettle/sycophant echoes). Premium briefs: no blank/plain/mute/dull/cheap/basic. No famous-brand names, substrings or soundalikes (Kindlereply, Tendesk/Zendesk, Tassimo, Ovenly patterns).`,
      batchIndex >= 1 ? `LATER BATCH: obvious names already shown — 80% distinctive coinages, no dictionary/descriptive filler, still attribute-mapped.` : "",
      /clothing|apparel|fashion|wardrobe/.test((keywords + " " + (b.description || "")).toLowerCase()) && !/menswear|men's|for men|womenswear|women's|for women/.test((keywords + " " + (b.description || "")).toLowerCase()) ? `Clothing: gender-neutral, young-professional/timeless unless brief specifies otherwise.` : "",
      attrs.natureBrief ? "" : `No nature-template words (Ember/Cove/Dew/Lark/Meadow/Nest/Aura/Hush/Fern/Willow/Grove/Haven/Summit/Breeze/Bloom) — at most one name.`,
      attrs.celebrationBrief ? "" : `No celebration morphemes (fete/hurrah/jubil/merry/fiesta/gala/confetti/toast).`,
      FEWSHOT[b.style] || FEWSHOT.auto,
      `DIVERSITY: max 2 names share an opening root or first-3-letters, max 2 same tail, max 3 start with a keyword root; at least half approach sideways (metaphor/feeling/outcome), not keyword repetition.`,
      b.style === "phrase" ? `Every name exactly 2-3 separate words.` : "",
      SATURATED_RE.test(keywords + " " + (b.description || "")) ? `SATURATED TECH: 80% distinctive coined single words 8-12 letters from outcome/audience roots with uncommon twists; no dictionary words, proper names, plain compounds, nature words, or -a/-ora/-ify/-vox/-vix/-ix/-ex endings. At least half must NOT start with help/answer/reply/support/resolv/assist/chat/desk (registered namespace) — approach sideways via outcome, relief, delegation, calm, done-for-you or owner/crew roots. At least a third must carry AI/automation/SMB cues (autom/agent/synth/cogn/mind/pilot/instant or ally/crew/solo/indie/owner/shop) fused distinctively.` : "",
      /dental|dentist|orthodont/.test((keywords + " " + (b.description || "")).toLowerCase()) ? `DENTAL SATURATED: 70% distinctive 8-12 letter sideways coinages; at least half must NOT start with dent/tooth/teeth/smile/bright/gentle/calm/soft (registered namespace) — approach via enamel/pearl/lumen/ease/confidence/ritual roots fused sideways, still clearly dental. No -dent suffix farming (max 3).` : "",
      /bakery|baker|patisserie/.test((keywords + " " + (b.description || "")).toLowerCase()) ? `BAKERY SATURATED: 70% distinctive 8-12 letter sideways coinages; at least half must NOT start with bake/crumb/crust/cake/sweet/sugar/golden (registered namespace) — approach via hearth/knead/rise/morning/celebration/handmade roots fused sideways, still clearly bakery. No -bake suffix farming (max 3).` : "",
      /coffee|cafe|café|espresso/.test((keywords + " " + (b.description || "")).toLowerCase()) ? `COFFEE SATURATED: 70% distinctive 8-12 letter compressions/sideways warmth-pastry-ritual fusions; at least half must NOT start with brew/bean/caf/roast/cup/espresso (registered namespace) — use ritual, morning, neighbourhood, pastry, warmth and gathering roots fused sideways. No Italianate suffix soup (-ina/-etta/-olo/-ello) unless Italian brief.` : "",
      /clothing|apparel|fashion|wardrobe/.test((keywords + " " + (b.description || "")).toLowerCase()) ? `CLOTHING SATURATED: plain evocative pairs (SilentHem/CleanLine/Foldline pattern) are registered — at least 70% distinctive: coined fusions or unexpected word pairings nobody uses in fashion, 8-13 letters, still premium/minimalist/timeless. At most 2 plain adjective+noun garment pairs per batch.` : "",
      b.style === "compound" ? `Every name exactly one fused word with an unexpected second element.` : "",
      `No hyphens, numbers or accents. Reply ONLY a JSON array: ["NameOne","NameTwo"]`,
    ].filter(Boolean).join("\n");

    // Fan-out per attempt (R-058): all parallel calls use the session's
    // model. Partial success (>=1 call) never triggers fallback — no
    // double-spend. Only a total failure retries, once, on the next
    // pool entry. Soft deadlines per attempt; a dead attempt is
    // abandoned at 9s so fallback fits the frontend's 20s deadline, and
    // the whole generation fails fast by 16s to the local engine.
    let batches = [], usedEntry = attempts[0], fallback = false, callsMade = 0;
    for (let a = 0; a < attempts.length; a++) {
      const entry = attempts[a];
      const attemptStart = Date.now();
      const states = Array.from({ length: calls }, () => ({ done: false, ok: false, value: null }));
      const attemptDiag = { model: entry.model, calls: [] };
      diag.attempts.push(attemptDiag);
      const pending = states.map((st, i) => {
        const callStart = Date.now();
        // R-093 cheap volume: calls 3-4 (evocative/invented-sound
        // angles) run on DeepSeek via the same OpenRouter key;
        // calls 1-2 stay on the picked quality model (Sonnet).
        const callModelSlug = (i >= 2 && entry.provider.name === "openrouter" && !/deepseek/.test(entry.model))
          ? "deepseek/deepseek-chat" : entry.model;
        st.model = callModelSlug;
        return callModel(entry.provider, callModelSlug, system, promptFor(i),
          Math.min(1.15, Math.max(0.3, baseTemp + [0, 0.12, -0.08, 0.06][i % 4] + (batchIndex % 3) * 0.04)), maxTokens)
          .then(v => { st.done = true; st.ok = true; st.value = v;
                       attemptDiag.calls[i] = { ok: true, model: callModelSlug, names: v.length, ms: Date.now() - callStart }; },
                e => { st.done = true; st.ok = false;
                       attemptDiag.calls[i] = { ok: false, model: callModelSlug, ms: Date.now() - callStart,
                         error: String(e && e.message || e).slice(0, 240) }; });
      });
      callsMade += calls;
      for (;;) {
        const done = states.filter(s => s.done);
        const okCount = states.filter(s => s.ok).length;
        const attemptElapsed = Date.now() - attemptStart;
        if (done.length === calls) break;
        if (okCount >= calls) break;
        if (okCount >= 3 && attemptElapsed >= 2200) break; // R-093 three angle batches = usable pool; do not wait for straggler
        if (okCount >= 2 && attemptElapsed >= 3500) break;  // two batches beat a long wait (reveal <=8s gate)
        if (okCount >= 1 && attemptElapsed >= 5500) break;
        if (okCount === 0 && a < attempts.length - 1 && attemptElapsed >= 9000) break; // dead model -> fallback
        if (okCount === 0 && Date.now() - t0 >= 16000) break; // fail fast, never wedge
        await Promise.race([Promise.allSettled(pending), sleep(200)]);
      }
      batches = states.filter(s => s.ok).map(s => s.value);
      attemptDiag.ms = Date.now() - attemptStart;
      attemptDiag.okCalls = batches.length;
      if (batches.length) {
        usedEntry = entry; fallback = a > 0;
        // R-093 honest model tag: if only cheap-volume calls landed,
        // the names are DeepSeek's — say so, never label them Sonnet.
        const okModels = states.filter(s => s.ok).map(s => s.model);
        if (!okModels.includes(entry.model) && okModels.length) {
          usedEntry = { provider: entry.provider, model: okModels[0], weight: 0 };
          fallback = true;
        }
        diag.modelsUsed = [...new Set(okModels)];
        break;
      }
    }
    if (!batches.length) {
      return Response.json({ error: "ai provider error", provider: attempts[0].provider.name, model: attempts[0].model, fallback: attempts.length > 1, diag }, { status: 502 });
    }
    const provider = usedEntry.provider, model = usedEntry.model;
    // Merge + dedupe + filter.
    const words = briefWords(kwList, b.description);
    const seen = new Set();
    let candidates = [];
    for (const batch of batches) batch.forEach((name, pos) => {
      const k = name.toLowerCase();
      if (/[^\x00-\x7F]/.test(name)) return; // no accented letters (Cafévo)
      const cleanKey = k.replace(/[^a-z0-9]/g, "");
      if (seen.has(cleanKey) || avoid.has(k) || avoid.has(cleanKey) || excl.some(e => k.includes(e))) return;
      if (b.maxLength && name.replace(/\s/g, "").length > b.maxLength) return;
      const clean = k.replace(/[^a-z0-9]/g, "");
      const minLen = b.maxLength && b.maxLength < 4 ? 3 : 4; // no fragments ("App", "Ren")
      if (clean.length < minLen) return;
      if (["app","web","pro","hub","lab","name","brand","shop","store","online","site","tech","cloud","data","media","group","best","top","one","all","new","free","easy","fast","smart"].includes(clean)) return;
      if (kwChunks.includes(clean)) return; // never echo a keyword
      if (/(.)\1\1/.test(clean)) return; // no triple-letter oddities ("Wexxxo")
      if (!pronounceable(clean)) return; // letter-soup gate (R-056)
      seen.add(cleanKey); candidates.push({ name, feedback: "", _clean: clean, _pos: pos });
    });
    // Score every candidate, then spend RDAP checks deep into the pool:
    // best clean fit first, pattern-diverse, near-duplicates penalised so
    // checks cover genuinely different names (R-057).
    const rdapBudget = Math.max(10, 48 - callsMade - 1); // R-093: 4 calls + 43 RDAP + 1 critique <= 48 subrequests
    candidates.forEach(c => {
      c._fit = fitScore(c, words, b.style, attrs);
      c._tmpl = attrs.natureBrief ? [] : templateHits(c._clean);
      c._risk = brandRisk(c._clean, words);
      c._negative = negativeSemantic(c._clean, words); // R-086
      c._soup = soupPenalty(c._clean, words);
      c._trunc = truncatedPenalty(c._clean);
      c._qualityPenalty = c._soup + c._trunc + (c._risk ? 60 : 0) + (c._negative ? 80 : 0)
        + (SATURATED_RE.test(words.join(" ")) && /(a|ora|ify|vox|vix|ix|ex|is|us|ica|ytic|anta|elo|ero|ent|ence|ari|ory|lith|lyt|vire|exe)$/.test(c._clean) ? 18 : 0) // latin-SaaS trap, usually taken (R-076/R-077)
        + (SATURATED_RE.test(words.join(" ")) && /^(task|work|flow|plan|sync|clear|smart|stream|opti|celer|effi)/.test(c._clean) ? 14 : 0); // overused tech roots (R-077)
      c._dictTrap = dictionaryTrap(c._clean, b.style);
      // R-085 cross-brief bleed: coffee roots surfaced in a dental
      // session (Chrome r8). Foreign-industry roots absent from the
      // brief are penalised + demoted, never checked first.
      c._bleed = foreignBleed(c._clean, words);
      if (c._bleed) c._qualityPenalty += 30;
      // R-091 plain-compound segmentation: two plain English words
      // fused (help+desk, brew+bean) are registered in saturated
      // namespaces — demote so RDAP checks go to distinctive supply.
      c._plainCompound = (() => { const cl=c._clean; for(let i=3;i<=cl.length-3;i++){ if(PLAIN_WORDS.has(cl.slice(0,i)) && PLAIN_WORDS.has(cl.slice(i))) return true; } return false; })();
      c._satFiller = SATURATED_RE.test(words.join(" ")) && b.style !== "realwords" && b.style !== "phrase" && (saturatedFiller(c._clean) || c._plainCompound
        || /^(help|answer|support|assist|reply|ticket|calm|sidekick|ally|resolv|respond|chat|desk|care|owner|shop|crew|solo|pilot|auto|insta|mind|ease|solv)(mate|bot|well|able|er|ly|desk|pal|ally|meet|kicker|us|ix|ify|io|ko|ello|enly)?$/.test(c._clean) // R-094 Replyko/Ownerly/Answerly/Pilotly/Crewello gate class
        || /(mate|bot|well|able|meet|kicker)$/.test(c._clean) && c._clean.length <= 11); // R-085 English-compound SaaS filler (Sidekicker/Helpmeet/Unburden)
      c._attrGroups = (attrs.groups || []).map((g,gi)=>g.roots.some(r=>r.length>=4 && c._clean.includes(r.slice(0,Math.min(r.length,6))))?gi:-1).filter(gi=>gi>=0);
      c._attrCount = (attrs.groups || []).filter(g => g.roots.some(r => r.length >= 4 && c._clean.includes(r.slice(0, Math.min(r.length, 6))))).length;
      c._secondAttrGroups = (attrs.groups || []).map((g,gi)=>g.second && g.roots.some(r=>r.length>=4 && c._clean.includes(r.slice(0,Math.min(r.length,6))))?gi:-1).filter(gi=>gi>=0); // R-087
      c._brand = brandScore(c._clean); // R-093 deterministic brand score
      c._root = rootKey(c._clean, words);
      c._tail = tailKey(c._clean);
    });
    // Check selection balances fit with likely availability: literal
    // dictionary compounds score high on overlap but are usually taken,
    // so distinctive coined/metaphor candidates earn checks too.
    candidates.forEach(c => {
      const literal = words.some(w => w.length >= 4 && c._clean.startsWith(w));
      const kwRootHit = words.some(w => w.length >= 4 && c._clean.startsWith(w.slice(0, 4)));
      const saturated = SATURATED_RE.test(words.join(" "));
      c._checkScore = baseScore(c) + (c._brand || 5) * 0.7 // R-093 RDAP checks favour brandable sound
        + (literal ? -10 : 4)
        + (kwRootHit ? -6 : 2)
        + (saturated && c._clean.length >= 9 ? 5 : saturated && c._clean.length <= 7 ? -8 : 0)
        + (GENERIC_SUFFIX.test(c._clean) || GENERIC_TAIL.test(c._clean) ? -8 : 0)
        + (COMMON_WORDS.has(c._clean) ? -10 : 0)
        + (c._dictTrap ? -16 : 0) // R-081 don't spend RDAP checks on dictionary filler
        + (c._negative ? -40 : 0) // R-086 no RDAP spend on semantic negatives
        + (c._satFiller ? -40 : 0) // R-090 saturated generic filler: no RDAP spend (Autoserve/Resolvee class)
        + (saturated && !c._satFiller && c._clean.length>=8 && c._clean.length<=12 && /[zqxvj]/.test(c._clean) ? 6 : 0) // R-090 distinctive coined tech earns checks
        + (batchIndex >= 1 && COMMON_WORDS.has(c._clean) ? -8 : 0)
        + (c._clean.length >= 7 && c._clean.length <= 11 ? 4 : c._clean.length <= 6 ? -4 : 0)
        + (lowSupply && c._clean.length >= 8 && c._clean.length <= 12 ? 4 : 0) // R-084 spend checks on distinctive supply
        + (lowSupply && c._plainCompound ? -18 : 0) // R-091 plain compounds rarely available in coffee/tech
        + (lowSupply && !c._plainCompound && !literal && c._clean.length >= 8 ? 5 : 0) // R-091 sideways distinctive supply earns checks
        + (lowSupply && !kwRootHit && c._clean.length >= 8 && c._clean.length <= 12 ? 4 : 0) // R-092 sideways quota earns RDAP checks
        + ((c._secondAttrGroups||[]).length ? 4 : 0) // R-092 second-clause supply checked first
        + (lowSupply && c._clean.length >= 8 && c._clean.length <= 12 && /[zqxvj]/.test(c._clean) ? 3 : 0) // R-092 distinctive letter combination
        + (saturated && /(ly|mate|wise|hub|ify|io|ko|ello)$/.test(c._clean) ? -14 : 0) // R-094 generic SaaS tails: no RDAP spend, almost always taken
        + (saturated && /^(reply|answer|support|assist|help|resolv|auto|owner|shop|crew|pilot|insta)/.test(c._clean) && c._clean.length<=9 ? -12 : 0) // R-094 short generic-root tech coinages taken
        + (/[zqxvj]/.test(c._clean) ? 2 : 0);
    });
    const checkOrder = greedyOrder(candidates, c => c._checkScore);
    const toCheck = [], demoted = [];
    for (const c of checkOrder) {
      const dupePenalty = toCheck.some(t => nearDupe(t._clean, c._clean));
      if (toCheck.length < rdapBudget && !dupePenalty) toCheck.push(c);
      else demoted.push(c);
    }
    // Fill leftover check budget from demoted candidates in fit order —
    // checking deeper is how available fits are found, never waste a slot.
    demoted.sort((a, z) => z._checkScore - a._checkScore);
    while (toCheck.length < rdapBudget && demoted.length) toCheck.push(demoted.shift());
    const statuses = await Promise.all(toCheck.map(c => checkCom(c._clean)));
    toCheck.forEach((c, i) => c._status = statuses[i]);
    demoted.forEach(c => c._status = "unknown");
    candidates = [...toCheck, ...demoted];

    // R-082 critique rerank: score top ~36 heuristic candidates with
    // one extra call (same session model — cost follows session).
    // Latency guard 7s race; any failure keeps heuristic ranking.
    diag.critique = { attempted: false, ok: false };
    try {
      const critPool = [...candidates].filter(c=>c._status==="avail"&&!c._risk&&!c._negative&&!c._soup&&!c._trunc)
        .sort((x,z)=>tieredScore(z)-tieredScore(x)).slice(0,30); // R-093 critique ONLY available top-30, never promotes taken
      if (critPool.length >= 8 && Date.now() - t0 < 5000) { // R-093 always critique available supply (generation lands ~5s; 1.5s race keeps reveal gate)
        diag.critique.attempted = true;
        const critStart = Date.now();
        const critEntry = (provider.name === "openrouter")
          ? { provider, model: "anthropic/claude-sonnet-5.5" } : { provider, model }; // R-093 Sonnet critic, small output
        const scores = await Promise.race([
          callCritique(critEntry.provider, critEntry.model,
            [keywords, b.description||"", "style:"+(b.style||"auto")].filter(Boolean).join(" — "),
            attrs.lines, critPool.map(c=>c.name)),
          sleep(1200).then(()=>{ throw new Error("critique timeout"); }), // R-093 1.2s critique race inside reveal gate
        ]);
        let applied = 0;
        for (const s of scores) {
          const idx = Array.isArray(s) ? s[0] : s && s.i;
          const c = critPool[idx];
          if (!c) continue;
          const r = Math.min(5, Math.max(1, +(Array.isArray(s)?s[1]:s.r) || 3)), a2 = Math.min(5, Math.max(1, +(Array.isArray(s)?s[2]:s.a) || 3)), pp = Math.min(5, Math.max(1, +(Array.isArray(s)?s[3]:s.p) || 3));
          const flagRaw = Array.isArray(s) ? s[4] : s.f;
          c._crit = Math.round(((r*0.5 + a2*0.3 + pp*0.2)) * 10) / 10;
          c._critAdj = Math.max(-18, Math.min(10, Math.round((c._crit - 3) * 7 * 10) / 10)); // R-083 capped: orders WITHIN availability tier only
          if (flagRaw && (/soup|off|tm|neg|drip/.test(String(flagRaw)) || [1,2,3,4,5].includes(+flagRaw))) { c._critFlag = String(flagRaw); c._critAdj -= 25; if (+flagRaw === 3 || /tm/.test(String(flagRaw))) c._risk = c._risk || "critique-tm"; if (+flagRaw === 4 || /neg/.test(String(flagRaw))) c._negative = c._negative || "critique-negative"; if (+flagRaw === 5 || /drip/.test(String(flagRaw))) c._negative = c._negative || "critique-semantic-drip"; } // R-086/R-087 flag4 negative + flag5 semantic drip = hard demote
          if (r <= 2) c._critAdj -= 10; // off-brief however available
          applied++;
        }
        diag.critique = { attempted:true, ok:applied>0, applied, ms:Date.now()-critStart, model: critEntry.model };
      }
    } catch (e) {
      diag.critique = { attempted:true, ok:false, error:String(e && e.message || e).slice(0,160) };
    }

    // Tiered/quota ranking (R-057): order by fit x availability with
    // diversity caps, then guarantee the first batch surfaces the best
    // clean available names (target >=8 of 24) when the pool has them —
    // swapping in available fits above the fit floor, never soup, never
    // trademark risks, never irrelevant names.
    const ordered = greedyOrder(candidates, c => tieredScore(c));
    // R-083 HARD GUARANTEE: first tranche >=50% available and top-10
    // >=8 available whenever the checked pool can supply them. Swap-ins
    // are clean available names only (never soup/trademark/filler);
    // swap-outs are the lowest-ranked non-available names. Attribute
    // quota: every brief attribute >=3 names in the first tranche
    // where the pool allows (second-clause coverage, round 6: 2/5).
    const quota = Math.min(Math.ceil(count * 0.5), 12);
    const cleanAvail = c => c._status === "avail" && !c._risk && !c._negative && !c._soup && !c._trunc && !c._dictTrap && !c._satFiller && !c._bleed && !c._critFlag && c._fit >= 6;
    let selected = ordered.slice(0, count);
    const rest = ordered.slice(count);
    const availCount = list => list.filter(c => c._status === "avail").length;
    const swapInAvail = (target) => {
      let guard = 0;
      while (availCount(selected) < target && guard++ < 40) {
        const cand = rest.filter(cleanAvail).sort((a, z) => tieredScore(z) - tieredScore(a))[0];
        if (!cand) break;
        let replaceI = -1;
        for (let i = selected.length - 1; i >= 0; i--) {
          if (selected[i]._status !== "avail") { replaceI = i; break; }
        }
        if (replaceI < 0) break;
        rest.push(selected[replaceI]);
        selected[replaceI] = cand;
        rest.splice(rest.indexOf(cand), 1);
      }
    };
    swapInAvail(quota);
    // Attribute quota swaps (preserve availability quota).
    const attrCounts = () => {
      const m = new Map();
      for (const c of selected) for (const gi of (c._attrGroups || [])) m.set(gi, (m.get(gi) || 0) + 1);
      return m;
    };
    for (let gi = 0; gi < (attrs.groups || []).length; gi++) {
      let guard = 0;
      while ((attrCounts().get(gi) || 0) < 3 && guard++ < 6) {
        const cand = rest.filter(c => (c._attrGroups || []).includes(gi) && !c._risk && !c._critFlag && !c._satFiller)
          .sort((a, z) => (cleanAvail(z) - cleanAvail(a)) || tieredScore(z) - tieredScore(a))[0];
        if (!cand) break;
        // Replace a selected name that carries no scarce attribute and
        // whose removal keeps the availability quota intact.
        const counts = attrCounts();
        let replaceI = -1;
        for (let i = selected.length - 1; i >= 0; i--) {
          const c = selected[i];
          if ((c._attrGroups || []).includes(gi)) continue;
          if ((c._attrGroups || []).some(g => (counts.get(g) || 0) <= 3)) continue;
          if (c._status === "avail" && cand._status !== "avail" && availCount(selected) <= quota) continue;
          replaceI = i; break;
        }
        if (replaceI < 0) break;
        rest.push(selected[replaceI]);
        selected[replaceI] = cand;
        rest.splice(rest.indexOf(cand), 1);
      }
    }
    swapInAvail(quota); // attribute swaps must not break the guarantee
    // Display order: tiered greedy, then positional top-10 enforcement.
    let display = greedyOrder(selected, c => tieredScore(c));
    const topTarget = Math.min(8, display.filter(cleanAvail).length + rest.filter(cleanAvail).length, 10);
    if (display.slice(0, 10).filter(c => c._status === "avail").length < topTarget) {
      // Pull available names from below the fold (or rest) into top-10
      // slots held by non-available names, preserving relative order.
      const below = display.slice(10).filter(c => c._status === "avail");
      const fromRest = rest.filter(cleanAvail).sort((a, z) => tieredScore(z) - tieredScore(a));
      const pull = [...below, ...fromRest];
      for (let i = 9; i >= 0 && pull.length; i--) {
        if (display.slice(0, 10).filter(c => c._status === "avail").length >= topTarget) break;
        if (display[i]._status === "avail") continue;
        const cand = pull.shift();
        const belowI = display.indexOf(cand);
        if (belowI >= 10) { display[belowI] = display[i]; display[i] = cand; }
        else { rest.push(display[i]); display[i] = cand; rest.splice(rest.indexOf(cand), 1); }
      }
    }
    // R-087 second-clause top-10 quota: >=3 of the top 10 carry a
    // second-clause attribute when the pool supplies them, swapping
    // like-for-like on availability so the avail guarantee holds.
    {
      const secondInTop = () => display.slice(0,10).filter(c => (c._secondAttrGroups||[]).length).length;
      let guard = 0;
      while (secondInTop() < 3 && guard++ < 8) {
        const candPool = [...display.slice(10), ...rest]
          .filter(c => (c._secondAttrGroups||[]).length && !c._risk && !c._critFlag && !c._negative)
          .sort((a,z) => ((z._status==="avail")-(a._status==="avail")) || tieredScore(z)-tieredScore(a));
        if (!candPool.length) break;
        let done = false;
        for (const cand of candPool) {
          for (let i = 9; i >= 0; i--) {
            if ((display[i]._secondAttrGroups||[]).length) continue;
            if ((display[i]._status==="avail") !== (cand._status==="avail")) continue; // preserve avail count in top10
            const bi = display.indexOf(cand);
            if (bi >= 10) { display[bi] = display[i]; display[i] = cand; }
            else { rest.push(display[i]); display[i] = cand; rest.splice(rest.indexOf(cand),1); }
            done = true; break;
          }
          if (done) break;
        }
        if (!done) break;
      }
    }
    // R-087 SORT INTEGRITY: display sort is availability-monotonic
    // with NO exceptions — every avail above every unknown above
    // every taken (tier/score only order within a status). Tier-first
    // sorting stranded avail tier-4 names (Roastling #19) below taken.
    const statusRankS = c => c._status === "avail" ? 2 : c._status === "taken" ? 0 : 1;
    display.sort((a, z) => statusRankS(z) - statusRankS(a) || rankTier(a) - rankTier(z) || composite(z) - composite(a));
    // R-087 positional second-clause enforcement after monotonic sort
    // (score re-sort would undo quota swaps): like-for-like status
    // swaps keep avail-monotonic order intact.
    {
      let guard = 0;
      while (display.slice(0,10).filter(c => (c._secondAttrGroups||[]).length).length < 3 && guard++ < 8) {
        let done = false;
        for (let bi = 10; bi < display.length && !done; bi++) {
          if (!(display[bi]._secondAttrGroups||[]).length || display[bi]._critFlag || display[bi]._negative) continue;
          for (let i = 9; i >= 0; i--) {
            if ((display[i]._secondAttrGroups||[]).length) continue;
            if (display[i]._status !== display[bi]._status) continue;
            [display[i], display[bi]] = [display[bi], display[i]]; done = true; break;
          }
        }
        if (!done) break;
      }
    }
    candidates = [...display, ...greedyOrder(rest, c => tieredScore(c))];
    // Drop near-duplicates from the returned pool entirely (Espressia/
    // Espressi pattern) — keep the higher-ranked of each pair (R-076).
    const deduped = [];
    for (const c of candidates) {
      const di = deduped.findIndex(d => nearDupe(d._clean, c._clean));
      if (di >= 0) {
        // R-085: an available near-dupe replaces a taken/unknown one —
        // dedupe must never discard the registrable variant.
        if (c._status === "avail" && deduped[di]._status !== "avail") deduped[di] = c;
        continue;
      }
      deduped.push(c);
    }
    candidates = deduped;
    const stats = {
      pool: candidates.length,
      available: candidates.filter(c => c._status === "avail").length,
      taken: candidates.filter(c => c._status === "taken").length,
      unknown: candidates.filter(c => c._status === "unknown").length,
      calls: callsMade, ms: Date.now() - t0, poolSize: pool ? pool.length : 1,
      checked: toCheck.length,
      soupDemoted: candidates.filter(c => c._soup).length,
      critique: diag.critique,
      riskDemoted: candidates.filter(c => c._risk).length,
    };
    stats.takenFiltered = stats.taken; stats.returned = Math.min(candidates.length, 168); // R-093 full v2 pool to frontend RDAP batches stats.batchIndex = batchIndex; // back-compat for older frontends
    const out = candidates.slice(0, 168) // R-093 full v2 pool (frontend resolves unknowns in parallel /api/domain batches)
      .map(c => ({ name: c.name, feedback: c.feedback, domainStatus: c._status, fit: c._fit, brand: c._brand, score: Math.round(baseScore(c) * 10) / 10, ...(c._soup || c._trunc || c._satFiller || c._bleed || c._negative ? { soup: true } : {}), ...(c._risk ? { risk: c._risk } : {}), ...(c._crit != null ? { crit: c._crit } : {}), ...(c._critFlag ? { soup: true } : {}), attrs: c._attrGroups || [], secondAttrs: c._secondAttrGroups || [] }));
    const payload = { source: "ai", provider: provider.name, model, fallback, names: out, attributes: attrs.lines, attributeMeta: (attrs.groups||[]).map(gr=>({line:gr.line,second:!!gr.second})), stats, diag };
    if (cacheKey) { try { await caches.default.put(cacheKey, new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } })); } catch (e) {} }
    return Response.json(payload);
  } catch (e) {
    // Never hang, never 1101: clean JSON error, frontend falls back locally.
    return Response.json({ error: "ai provider error" }, { status: 502 });
  }
}

export const __test = { brandScore, ANGLES, FEWSHOT };
