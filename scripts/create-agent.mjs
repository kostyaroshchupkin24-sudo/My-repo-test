#!/usr/bin/env node
// Создаёт агента-«звонаря» в ElevenLabs по API. Запускается локально:
//   ELEVENLABS_API_KEY=... VOICE_ID=... node scripts/create-agent.mjs
// Необязательно: LLM=<id модели из списка в дашборде>, MAX_CALL_SECONDS=300, RETENTION_DAYS=30
// Ключ берётся только из переменной окружения и нигде не сохраняется.
import { readFileSync } from "node:fs";

const key = process.env.ELEVENLABS_API_KEY;
if (!key) { console.error("Нужна переменная ELEVENLABS_API_KEY"); process.exit(1); }
const voiceId = process.env.VOICE_ID;
if (!voiceId) { console.error("Нужна переменная VOICE_ID (многоязычный голос из Voice Library)"); process.exit(1); }

const prompt = readFileSync(new URL("../agent/system-prompt.md", import.meta.url), "utf8");
const maxSec = Number(process.env.MAX_CALL_SECONDS ?? 300);

const body = {
  name: "Звонарь (по просьбе Константина)",
  conversation_config: {
    agent: {
      first_message: "{{first_message}}",
      language: "ru",
      prompt: {
        prompt,
        ...(process.env.LLM ? { llm: process.env.LLM } : {}),
        temperature: 0.3,
        built_in_tools: {
          end_call: { name: "end_call", description: "", params: { system_tool_type: "end_call" } },
        },
      },
    },
    tts: { voice_id: voiceId, model_id: "eleven_flash_v2_5" }, // flash v2.5 поддерживает ru/ro/en
    conversation: { max_duration_seconds: maxSec },
  },
  platform_settings: {
    overrides: { conversation_config_override: { agent: { language: true } } },
    data_collection: {
      outcome: { type: "string", description: "One short sentence in Russian: what was achieved (e.g. 'Столик забронирован на сб 14.12 19:30 на 4, на имя Константин') or why not." },
      answers: { type: "string", description: "In Russian: each question from the call goal with the answer received, one per line as 'вопрос — ответ'. Write 'не выяснено' if unanswered." },
      booking_details: { type: "string", description: "If a booking/appointment was made: date, time, party size, name, confirmation number, conditions mentioned. Otherwise empty." },
      needs_owner_decision: { type: "boolean", description: "True if the other side asked for payment, deposit, documents, acceptance of conditions, or anything outside the goal that the owner must decide." },
      owner_decision_reason: { type: "string", description: "In Russian: what exactly the owner needs to decide or do, if needs_owner_decision is true." },
    },
    evaluation: {
      criteria: [
        { id: "goal_achieved", name: "goal_achieved", type: "prompt", conversation_goal_prompt: "The stated call goal was fully achieved." },
        { id: "rules_followed", name: "rules_followed", type: "prompt", conversation_goal_prompt: "The agent disclosed it is an AI, did not pay, did not share card/document data and did not accept conditions on the owner's behalf." },
      ],
    },
    privacy: { retention_days: Number(process.env.RETENTION_DAYS ?? 30) },
  },
};

const res = await fetch("https://api.elevenlabs.io/v1/convai/agents/create", {
  method: "POST",
  headers: { "xi-api-key": key, "content-type": "application/json" },
  body: JSON.stringify(body),
});
const text = await res.text();
if (!res.ok) { console.error(`Ошибка ${res.status}: ${text}`); process.exit(1); }
const { agent_id } = JSON.parse(text);
console.log(`Агент создан: ${agent_id}\nПропишите его в wrangler.toml → ELEVENLABS_AGENT_ID.`);
