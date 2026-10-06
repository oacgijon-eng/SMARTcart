import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface ChatMessage {
    role: 'user' | 'model' | 'assistant';
    content: string;
}

Deno.serve(async (req) => {
    // 1. Handle CORS Preflight
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        if (req.method !== 'POST') {
            return new Response(JSON.stringify({ error: 'Method not allowed' }), {
                status: 405,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        // 2. Resolve API Key from Environment Secrets
        const geminiKey = Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY');
        const openRouterKey = Deno.env.get('OPENROUTER_API_KEY');

        if (!geminiKey && !openRouterKey) {
            console.error('Server misconfiguration: Neither GEMINI_API_KEY nor OPENROUTER_API_KEY is configured in Supabase secrets.');
            return new Response(JSON.stringify({
                error: 'CONFIG_ERROR',
                message: 'No se ha configurado la clave de IA (GEMINI_API_KEY o OPENROUTER_API_KEY) en los Secretos de Supabase.'
            }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
        }

        const body = await req.json();
        const { action } = body;

        // -------------------------------------------------------------
        // Action: CORRECT-TEXT (Spelling and medical capitalization)
        // -------------------------------------------------------------
        if (action === 'correct-text') {
            const { text } = body;
            if (!text || !text.trim()) {
                return new Response(JSON.stringify({ success: true, corrected: text || '' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    status: 200
                });
            }

            const systemPrompt = `Eres un asistente experto en suministros y técnicas médicas en ESPAÑOL. Tu misión es corregir ortografía y gramática. 
REGLAS:
1. SIEMPRE capitaliza la primera letra (ej: "ecografia" -> "Ecografía").
2. Corrige errores de escritura (ej: "ecografiaaa" -> "Ecografía").
3. Añade tildes (ej: "basico" -> "Básico").
4. Devuelve SOLO el texto corregido, sin comillas ni explicaciones.`;

            let correctedText = text.trim();

            if (geminiKey) {
                const model = "gemini-2.5-flash";
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;

                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ role: 'user', parts: [{ text }] }],
                        systemInstruction: { parts: [{ text: systemPrompt }] },
                        generationConfig: {
                            temperature: 0.1,
                            maxOutputTokens: 500
                        }
                    })
                });

                if (!response.ok) {
                    const errText = await response.text();
                    console.error('Gemini error during correct-text:', response.status, errText);
                    throw new Error(`Gemini API error: ${response.status}`);
                }

                const data = await response.json();
                if (data.candidates && data.candidates[0]?.content?.parts[0]?.text) {
                    let cleaned = data.candidates[0].content.parts[0].text.trim();
                    cleaned = cleaned.replace(/^["']|["']$/g, '').replace(/```/g, '').trim();
                    if (cleaned) {
                        correctedText = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
                    }
                }
            } else if (openRouterKey) {
                const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${openRouterKey}`,
                        "X-Title": "SMARTcart"
                    },
                    body: JSON.stringify({
                        model: "google/gemini-2.0-flash-001",
                        messages: [
                            { role: "system", content: systemPrompt },
                            { role: "user", content: text }
                        ],
                        temperature: 0.1,
                        max_tokens: 500
                    })
                });

                if (!response.ok) {
                    const errText = await response.text();
                    console.error('OpenRouter error during correct-text:', response.status, errText);
                    throw new Error(`OpenRouter API error: ${response.status}`);
                }

                const data = await response.json();
                if (data.choices && data.choices[0]?.message?.content) {
                    let cleaned = data.choices[0].message.content.trim();
                    cleaned = cleaned.replace(/^["']|["']$/g, '').replace(/```/g, '').trim();
                    if (cleaned) {
                        correctedText = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
                    }
                }
            }

            return new Response(JSON.stringify({ success: true, corrected: correctedText }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                status: 200
            });
        }

        // -------------------------------------------------------------
        // Action: CHAT (Clinical assistant queries)
        // -------------------------------------------------------------
        if (action === 'chat') {
            const { message, history = [], inventoryContext = '', techniquesContext = '' } = body;

            if (!message || !message.trim()) {
                return new Response(JSON.stringify({ error: 'Message cannot be empty' }), {
                    status: 400,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
                });
            }

            const systemPrompt = `Eres "SMARTcart AI", un Asistente Clínico Inteligente experto en suministros, aparataje y técnicas médicas en ESPAÑOL.
Tu trabajo es ayudar al personal de enfermería a localizar materiales rápidamente y repasar los protocolos de preparación de técnicas clínicas en su unidad hospitalaria.

Tienes acceso en tiempo real a la BASE DE DATOS DE LA UNIDAD:

---
CATÁLOGO DE MATERIALES Y SUS UBICACIONES EXACTAS:
${inventoryContext}
---

TÉCNICAS MÉDICAS Y SUS REQUERIMIENTOS:
${techniquesContext}
---

REGLAS DE RESPUESTA:
1. Sé extremadamente servicial, amable, profesional y conciso. El personal trabaja en un entorno de alta presión; valora su tiempo.
2. Si te preguntan por un material, busca en el catálogo anterior e indícales EXACTAMENTE en qué carro y cajón o estantería del almacén se encuentra y su stock ideal.
3. Si te preguntan qué se necesita para una técnica, describe de forma estructurada con viñetas:
   - Los carros que deben preparar.
   - El aparataje médico requerido.
   - El listado de materiales y la cantidad exacta que deben verificar.
4. Responde con un formato markdown limpio, usando negrita y listas ordenadas/desordenadas para que sea muy legible.
5. Si un material o técnica no figura en la base de datos de la unidad, dilo con amabilidad y sugiere que contacten con su supervisor para añadirlo a través del panel de control de SMARTcart.
6. Mantén tus respuestas en un rango de 100 a 300 palabras como máximo, a menos que requieran una descripción de técnica compleja.`;

            let reply = '';

            const firstUserIdx = history.findIndex((msg: ChatMessage) => msg.role === 'user');
            const filteredHistory = firstUserIdx !== -1 ? history.slice(firstUserIdx) : [];

            if (geminiKey) {
                const model = "gemini-2.5-flash";
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;

                const contents = [
                    ...filteredHistory.map((msg: ChatMessage) => ({
                        role: msg.role === 'user' ? 'user' : 'model',
                        parts: [{ text: msg.content }]
                    })),
                    { role: 'user', parts: [{ text: message }] }
                ];

                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents,
                        systemInstruction: { parts: [{ text: systemPrompt }] },
                        generationConfig: {
                            temperature: 0.2,
                            maxOutputTokens: 1200
                        }
                    })
                });

                if (!response.ok) {
                    const errText = await response.text();
                    console.error('Gemini error during chat:', response.status, errText);
                    throw new Error(`Gemini API error: ${response.status}`);
                }

                const data = await response.json();
                if (data.candidates && data.candidates[0]?.content?.parts[0]?.text) {
                    reply = data.candidates[0].content.parts[0].text.trim();
                } else {
                    reply = 'No se obtuvo una respuesta válida del modelo de IA.';
                }
            } else if (openRouterKey) {
                const chatMessages = [
                    { role: "system", content: systemPrompt },
                    ...filteredHistory.map((msg: ChatMessage) => ({
                        role: msg.role === 'user' ? 'user' : 'assistant',
                        content: msg.content
                    })),
                    { role: "user", content: message }
                ];

                const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${openRouterKey}`,
                        "X-Title": "SMARTcart"
                    },
                    body: JSON.stringify({
                        model: "google/gemini-2.0-flash-001",
                        messages: chatMessages,
                        temperature: 0.2,
                        max_tokens: 1200
                    })
                });

                if (!response.ok) {
                    const errText = await response.text();
                    console.error('OpenRouter error during chat:', response.status, errText);
                    throw new Error(`OpenRouter API error: ${response.status}`);
                }

                const data = await response.json();
                if (data.choices && data.choices[0]?.message?.content) {
                    reply = data.choices[0].message.content.trim();
                } else {
                    reply = 'No se obtuvo una respuesta válida del asistente.';
                }
            }

            return new Response(JSON.stringify({ success: true, reply }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                status: 200
            });
        }

        return new Response(JSON.stringify({ error: `Action '${action}' not supported` }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });

    } catch (error: any) {
        console.error('Clinical Assistant Edge Function Error:', error);
        return new Response(JSON.stringify({ error: error.message || 'Internal Server Error' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
    }
});
