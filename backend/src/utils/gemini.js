/**
 * gemini.js — Google Gemini API utility with Native Function Calling (Agent Loop)
 *
 * Uses native Node.js fetch (Node 18+). No extra packages required.
 * Supports multi-step tool execution (ReAct loop) so the AI Agent can query
 * live database state and execute actions before formulating its final answer.
 *
 * Endpoint: POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
 */

const env = require('../config/env');
const logger = require('./logger');
const { redactSecrets } = require('./ai.security');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_AGENT_ITERATIONS = 5;
const MAX_TOOL_CALLS_PER_TURN = 8;
const REQUEST_TIMEOUT_MS = 25000;

/**
 * Low-level HTTP call to Gemini generateContent with retry + exponential backoff.
 * Passes API key via x-goog-api-key header (never in URL query string).
 *
 * @param {object} requestBody
 * @returns {Promise<object>} Raw Gemini API response JSON
 */
async function postGenerateContent(requestBody) {
  const apiKey = env.GEMINI_API_KEY;
  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;

  const maxRetries = 3;
  let delayMs = 1000;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = redactSecrets(await response.text());
        const errStatus = response.status;
        logger.error(
          `[Gemini] API error ${errStatus} (Attempt ${attempt}/${maxRetries}): ${errorText.slice(0, 500)}`
        );

        if ((errStatus === 429 || errStatus === 503 || errStatus === 500) && attempt < maxRetries) {
          logger.warn(`[Gemini] Temporary error ${errStatus}. Retrying in ${delayMs}ms...`);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          delayMs *= 2;
          continue;
        }

        throw new Error(`Gemini API returned ${errStatus}`);
      }

      return await response.json();
    } catch (err) {
      const safeMsg = redactSecrets(err.message || 'Unknown error');
      if (attempt === maxRetries) {
        logger.error(`[Gemini] Final attempt failed: ${safeMsg}`);
        throw new Error(safeMsg);
      }
      logger.warn(`[Gemini] Attempt ${attempt} failed: ${safeMsg}. Retrying in ${delayMs}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs *= 2;
    }
  }
}

/**
 * Extract visible text from Gemini candidate parts (skipping internal thought parts if any).
 *
 * @param {Array<object>} parts
 * @returns {string}
 */
function extractText(parts = []) {
  return parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n')
    .trim();
}

/**
 * Extract functionCall objects from Gemini candidate parts.
 *
 * @param {Array<object>} parts
 * @returns {Array<{name: string, args: object}>}
 */
function extractFunctionCalls(parts = []) {
  return parts
    .filter((p) => p.functionCall && p.functionCall.name)
    .map((p) => ({
      name: p.functionCall.name,
      args: p.functionCall.args || {},
    }));
}

/**
 * Run a multi-step Gemini Agent loop with Function Calling.
 *
 * @param {object} options
 * @param {Array<{role: 'user'|'assistant', content: string}>} options.history
 * @param {string} options.userMessage
 * @param {string} options.systemPrompt
 * @param {Array<object>} options.toolDeclarations - Gemini function_declarations array
 * @param {(name: string, args: object) => Promise<object>} options.executeTool - Tool runner
 * @returns {Promise<{reply: string, toolsUsed: string[]}>}
 */
async function runAgentLoop({
  history = [],
  userMessage,
  systemPrompt,
  toolDeclarations = [],
  executeTool,
}) {
  if (!env.GEMINI_API_KEY) {
    return {
      reply:
        '⚠️ AI Agent chưa được cấu hình. Vui lòng liên hệ quản trị viên để thêm `GEMINI_API_KEY` vào file `.env`.',
      toolsUsed: [],
    };
  }

  // Build initial conversation contents (Gemini format: 'user' / 'model')
  const contents = [];
  const recentHistory = history.slice(-20);
  for (const msg of recentHistory) {
    if (!msg.content || !msg.content.trim()) continue;
    const role = msg.role === 'assistant' ? 'model' : 'user';
    // Merge consecutive same-role messages to keep strict user/model alternation
    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      contents[contents.length - 1].parts.push({ text: msg.content });
    } else {
      contents.push({
        role,
        parts: [{ text: msg.content }],
      });
    }
  }

  // Gemini requires conversation to start with a 'user' turn
  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }

  // Append current user message
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts.push({ text: userMessage });
  } else {
    contents.push({
      role: 'user',
      parts: [{ text: userMessage }],
    });
  }

  const toolsUsed = [];
  const toolsConfig =
    toolDeclarations.length > 0
      ? [{ function_declarations: toolDeclarations }]
      : undefined;

  for (let step = 0; step < MAX_AGENT_ITERATIONS; step++) {
    const requestBody = {
      system_instruction: {
        parts: [{ text: systemPrompt }],
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        max_output_tokens: 2048,
      },
    };

    if (toolsConfig) {
      requestBody.tools = toolsConfig;
      requestBody.tool_config = {
        function_calling_config: { mode: 'AUTO' },
      };
    }

    const data = await postGenerateContent(requestBody);
    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts || [];

    if (parts.length === 0) {
      logger.warn('[Gemini] Empty parts returned from candidate:', JSON.stringify(candidate));
      break;
    }

    const functionCalls = extractFunctionCalls(parts);

    // No tool calls -> final answer reached
    if (functionCalls.length === 0) {
      const finalText = extractText(parts);
      return {
        reply: finalText || 'Mình đã xử lý yêu cầu của bạn.',
        toolsUsed,
      };
    }

    // Preserve the exact model turn (including any thought_signature / functionCall parts)
    contents.push({
      role: 'model',
      parts,
    });

    // Enforce per-turn tool call budget to prevent runaway / prompt-injected fan-out
    const remainingBudget = MAX_TOOL_CALLS_PER_TURN - toolsUsed.length;
    if (remainingBudget <= 0) {
      logger.warn('[AIAgent] Tool call budget exceeded for turn; forcing final synthesis.');
      break;
    }
    const callsToRun = functionCalls.slice(0, remainingBudget);

    // Execute requested tool calls in parallel
    const responseParts = await Promise.all(
      callsToRun.map(async (fc) => {
        toolsUsed.push(fc.name);
        logger.info(`[AIAgent] Calling tool: ${fc.name}`);
        try {
          const result = await executeTool(fc.name, fc.args);
          return {
            functionResponse: {
              name: fc.name,
              response: { result },
            },
          };
        } catch (toolErr) {
          const safeErr = redactSecrets(toolErr.message || 'Tool execution failed');
          logger.error(`[AIAgent] Tool ${fc.name} error: ${safeErr}`);
          return {
            functionResponse: {
              name: fc.name,
              response: {
                error: safeErr,
              },
            },
          };
        }
      })
    );

    // Feed tool results back as a 'user' turn
    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  // Fallback if max iterations reached without a final text turn
  const fallbackBody = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: {
      temperature: 0.4,
      max_output_tokens: 1024,
    },
  };
  const fallbackData = await postGenerateContent(fallbackBody);
  const fallbackParts = fallbackData?.candidates?.[0]?.content?.parts || [];
  return {
    reply: extractText(fallbackParts) || 'Mình đã hoàn tất tra cứu thông tin cho bạn.',
    toolsUsed,
  };
}

module.exports = { runAgentLoop };
