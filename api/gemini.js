import {
  checkGeminiAccess, getGeminiModels, isGeminiConfigured, json,
  readAllowlist, readBody, verifyGoogleToken
} from './_lib.js';

const VALID_MONTH = /^\d{4}-\d{2}$/;
const MAX_MONTHS = 12;
const MAX_SUMMARY_BYTES = 48_000;
const FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

function getBearer(req) {
  const h = req.headers?.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    headline: { type: 'STRING', description: '2-3 sentence executive summary of spending, income, and savings.' },
    answer: { type: 'STRING', description: 'Direct answer to the user question if provided; otherwise empty string.' },
    highlights: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: '3 to 5 concise data-backed insights (top categories, trends, recurring habits).'
    },
    watchouts: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: '2 to 4 notable spikes, unusual expenses, or areas needing attention.'
    },
    suggestions: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: '3 concrete, realistic, personalized ways to save based on the provided categories/merchants.'
    }
  },
  required: ['headline', 'highlights', 'watchouts', 'suggestions']
};

function parseAnalysis(rawText) {
  const cleaned = String(rawText || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const obj = JSON.parse(cleaned);
    if (obj && typeof obj === 'object') {
      return {
        headline: String(obj.headline || '').trim(),
        answer: String(obj.answer || '').trim(),
        highlights: Array.isArray(obj.highlights) ? obj.highlights.map(s => String(s).trim()).filter(Boolean).slice(0, 6) : [],
        watchouts: Array.isArray(obj.watchouts) ? obj.watchouts.map(s => String(s).trim()).filter(Boolean).slice(0, 5) : [],
        suggestions: Array.isArray(obj.suggestions) ? obj.suggestions.map(s => String(s).trim()).filter(Boolean).slice(0, 5) : []
      };
    }
  } catch { }
  return {
    headline: cleaned.slice(0, 1200) || 'Analysis complete.',
    answer: '',
    highlights: [],
    watchouts: [],
    suggestions: []
  };
}

export default async function handler(req, res) {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  // Fail fast before touching Google or Vercel Blob when Gemini is unconfigured.
  if (!isGeminiConfigured()) {
    return json(res, 503, { error: 'Gemini is not configured (set GEMINI_API_KEY in Vercel Environment Variables).' });
  }

  const token = getBearer(req);
  if (!token) return json(res, 401, { error: 'Missing Authorization token' });

  const email = await verifyGoogleToken(token);
  if (!email) return json(res, 401, { error: 'Invalid or expired Google token' });

  try {
    // Uses 60s in-memory allowlist cache to protect Vercel Blob quota.
    const allowlist = await readAllowlist();
    const { geminiAllowed } = checkGeminiAccess(email, allowlist);
    if (!geminiAllowed) {
      return json(res, 403, { error: 'Gemini access is not enabled for your account. Ask the admin to allowlist you for Gemini.' });
    }

    const body = await readBody(req);
    const months = Array.isArray(body.months) ? [...new Set(body.months.map(m => String(m || '').trim()))].filter(m => VALID_MONTH.test(m)).sort() : [];
    if (!months.length || months.length > MAX_MONTHS) {
      return json(res, 400, { error: `Select between 1 and ${MAX_MONTHS} valid months to analyze.` });
    }
    if (!body.summary || typeof body.summary !== 'object') {
      return json(res, 400, { error: 'Missing expense summary data.' });
    }
    const summaryJson = JSON.stringify(body.summary);
    if (summaryJson.length > MAX_SUMMARY_BYTES) {
      return json(res, 400, { error: 'Expense summary payload is too large.' });
    }

    const question = String(body.question || '').trim().slice(0, 300);
    const periodLabel = String(body.periodLabel || (months.length === 1 ? months[0] : `${months[0]} to ${months[months.length - 1]}`)).slice(0, 80);
    const models = getGeminiModels();
    const apiKey = String(process.env.GEMINI_API_KEY || '').trim();

    const modeDesc = months.length === 1
      ? `single-month expense analysis for ${periodLabel}`
      : `${months.length}-month trend & expense analysis covering ${periodLabel} (${months.join(', ')})`;

    const systemText = [
      'You are a sharp, practical personal finance analyst inside a daily expense tracker app.',
      'Analyze ONLY the exact numbers provided in the JSON summary—never invent transactions, amounts, or categories.',
      'Use clean plain text inside each JSON string (no markdown asterisks or bullet symbols).',
      'Be concise, specific (cite exact category names, merchants/notes, amounts, and percentages), and actionable.',
      'If comparing multiple months, highlight month-over-month spending trajectory, highest/lowest spend months, recurring habits, and category shifts.',
      'Do not assume a specific currency symbol unless evident; format numbers cleanly (e.g. 3,200).'
    ].join(' ');

    const userPrompt = [
      `Perform a ${modeDesc}.`,
      question ? `User's specific question (answer directly in the "answer" field): ${question}` : 'No custom question was asked; leave the "answer" field as an empty string.',
      '',
      'Expense summary JSON:',
      summaryJson
    ].join('\n');

    const tried = [];
    let lastStatus = 502;
    let lastError = 'Gemini analysis failed';
    let sawRateLimit = false;

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const hasNext = i < models.length - 1;
      const isGemma = /^gemma-/i.test(model);
      tried.push(model);

      const generationConfig = {
        temperature: 0.3,
        maxOutputTokens: 4096,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA
      };
      // Gemma 4 supports MINIMAL thinking level to keep responses fast and token usage low.
      if (isGemma) generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };

      const payloadBody = JSON.stringify({
        systemInstruction: { role: 'system', parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig
      });

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const geminiRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: payloadBody
      });

      const data = await geminiRes.json().catch(() => ({}));
      if (!geminiRes.ok) {
        const msg = data?.error?.message || `Gemini API returned ${geminiRes.status}`;
        lastStatus = geminiRes.status;
        lastError = `Gemini error (${model}): ${msg}`;
        if (geminiRes.status === 429) sawRateLimit = true;
        // Retry next fallback model on rate-limit, overload, or unavailable model; fail fast on bad key (401/403) or bad request (400).
        if (hasNext && FALLBACK_STATUSES.has(geminiRes.status)) continue;
        if (sawRateLimit) {
          return json(res, 429, { error: `Gemini rate limit reached across ${tried.join(', ')}. Please wait a minute and try again.` });
        }
        return json(res, geminiRes.status === 400 ? 400 : 502, { error: lastError });
      }

      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.filter(p => !p?.thought).map(p => p?.text || '').join('').trim();
      if (!text) {
        const reason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || 'empty response';
        lastError = `Gemini returned no analysis (${model}: ${reason}).`;
        if (hasNext) continue;
        return json(res, 502, { error: lastError });
      }

      return json(res, 200, {
        ok: true,
        model,
        triedModels: tried,
        periodLabel,
        monthCount: months.length,
        analysis: parseAnalysis(text)
      });
    }

    return json(res, sawRateLimit ? 429 : (lastStatus === 400 ? 400 : 502), { error: lastError });
  } catch (err) {
    return json(res, 500, { error: err?.message || 'Gemini analysis failed' });
  }
}
