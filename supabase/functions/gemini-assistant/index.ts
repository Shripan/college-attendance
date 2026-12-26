// Supabase Edge Function: gemini-assistant
// Safely proxies Easy Roll attendance oversight prompts to Google AI (Gemini).
// Secret required in Supabase Dashboard -> Edge Functions -> Secrets:
//   GEMINI_API_KEY = <your key from https://aistudio.google.com/apikey>

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SYSTEM_INSTRUCTION = `You are the Easy Roll AI Attendance Officer for National Institute of Electronics and Information Technology (NIELIT).
Analyze the provided structured attendance snapshot carefully and concisely.
Focus on:
1. Below-attendance threats (students below minimum threshold or close to shortage, including exact recovery classes needed).
2. Campus-presence vs class mismatch ("bunking" risk): students who gave main/first attendance of the day or verified GPS + live camera check-in on campus, yet were marked Absent in another class/subject on the same date.
3. Consecutive absence streaks and unreviewed check-in verification proofs.
4. Actionable next steps, notices, or recommendations for Faculty/Admin.

Be accurate strictly to the supplied data. Never invent student names, roll numbers, or percentages. Format answers clearly with short headings and bullet points.`;

function extractOutputText(data: Record<string, unknown>): string {
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  const chunks: string[] = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i] as { type?: string; content?: Array<{ type?: string; text?: string }> };
    if (step?.type !== 'model_output') {
      if (chunks.length) break;
      continue;
    }
    const parts = Array.isArray(step.content) ? step.content : [];
    const stepTexts: string[] = [];
    for (const part of parts) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        stepTexts.push(part.text);
      }
    }
    if (stepTexts.length) {
      chunks.unshift(stepTexts.join(''));
    }
  }
  return chunks.join('\n').trim();
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    if (!supabaseUrl || !supabaseAnonKey) {
      return new Response(
        JSON.stringify({ error: 'Supabase environment variables missing.' }),
        { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const sb = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user }, error: userErr } = await sb.auth.getUser();
    if (userErr || !user) {
      return new Response(
        JSON.stringify({ error: 'Please sign in first to use Google AI.' }),
        { status: 401, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const { data: profile } = await sb
      .from('profiles')
      .select('role, status')
      .eq('id', user.id)
      .maybeSingle();

    const isApproved = profile?.role === 'admin' || profile?.status === 'approved';
    if (!isApproved) {
      return new Response(
        JSON.stringify({ error: 'Your account must be approved by Admin to use Google AI.' }),
        { status: 403, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const geminiApiKey = Deno.env.get('GEMINI_API_KEY') || '';
    if (!geminiApiKey) {
      return new Response(
        JSON.stringify({
          configured: false,
          error: 'GEMINI_API_KEY is not configured yet in Supabase Edge Function Secrets.',
        }),
        { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const question = String(body?.question || '').trim().slice(0, 1500);
    const context = body?.context || {};
    if (!question) {
      return new Response(
        JSON.stringify({ error: 'Please enter a question for Google AI.' }),
        { status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const promptInput = `USER QUESTION:\n${question}\n\nATTENDANCE DATA SNAPSHOT (JSON):\n${JSON.stringify(context).slice(0, 60000)}`;

    const gemRes = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
      method: 'POST',
      headers: {
        'x-goog-api-key': geminiApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gemini-helium',
        system_instruction: SYSTEM_INSTRUCTION,
        input: promptInput,
        store: false,
        generation_config: {
          max_output_tokens: 1200,
        },
      }),
    });

    const gemData = await gemRes.json().catch(() => ({}));
    if (!gemRes.ok) {
      const msg = (gemData as { error?: { message?: string } })?.error?.message || `Gemini HTTP ${gemRes.status}`;
      return new Response(
        JSON.stringify({ configured: true, error: `Google AI error: ${msg}` }),
        { status: 502, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const answer = extractOutputText(gemData as Record<string, unknown>) || 'No response text returned by Google AI.';
    return new Response(
      JSON.stringify({ configured: true, model: 'gemini-helium', answer }),
      { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Unexpected server error.' }),
      { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
