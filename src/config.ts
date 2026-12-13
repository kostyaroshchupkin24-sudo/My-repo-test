export interface Env {
  DB: D1Database;
  // secrets
  MCP_AUTH_TOKEN: string;
  ELEVENLABS_API_KEY: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TEST_NUMBERS?: string; // E.164 через запятую: номера, которым можно звонить вне правила «только организации»
  RATES_JSON?: string;   // переопределение тарифов, напр. {"MD:MOBILE":0.5895,"MD:FIXED":0.4946,"RO:*":0.05}
  // vars
  OWNER_NAME: string;
  OWNER_NAME_RO?: string;
  OWNER_NAME_EN?: string;
  TELEPHONY: string;
  ELEVENLABS_AGENT_ID: string;
  ELEVENLABS_PHONE_NUMBER_ID: string;
  ALLOWED_COUNTRIES: string;
  MAX_CALL_SECONDS: string;
  DAILY_BUDGET_USD: string;
  MAX_CALLS_PER_DAY: string;
  MAX_CALLS_PER_NUMBER_PER_DAY: string;
  PREPARED_TTL_MINUTES: string;
  CALL_HOURS?: string;
  ELEVENLABS_RATE_PER_MIN: string;
  LLM_RATE_PER_MIN: string;
  ENABLE_LANGUAGE_OVERRIDE?: string;
  TIMEZONE?: string;
  ELEVENLABS_BASE_URL?: string; // для тестов
  TWILIO_BASE_URL?: string;     // для тестов
}

export interface Config {
  ownerName: { ru: string; ro: string; en: string };
  telephony: "twilio" | "sip";
  agentId: string;
  phoneNumberId: string;
  allowedCountries: Set<string>;
  maxCallSeconds: number;
  dailyBudgetUsd: number;
  maxCallsPerDay: number;
  maxCallsPerNumberPerDay: number;
  preparedTtlMinutes: number;
  callHours: [number, number] | null;
  elevenRatePerMin: number;
  llmRatePerMin: number;
  languageOverride: boolean;
  timezone: string;
  testNumbers: Set<string>;
  rates: Record<string, number>;
  elevenBaseUrl: string;
  twilioBaseUrl: string;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== "" && v !== undefined ? n : d;
};

export function loadConfig(env: Env): Config {
  let callHours: [number, number] | null = null;
  const m = (env.CALL_HOURS ?? "").match(/^(\d{1,2})-(\d{1,2})$/);
  if (m) callHours = [Number(m[1]), Number(m[2])];
  let rates: Record<string, number> = {};
  if (env.RATES_JSON) {
    try { rates = JSON.parse(env.RATES_JSON); } catch { /* ignore, defaults used */ }
  }
  return {
    ownerName: {
      ru: env.OWNER_NAME || "Константин",
      ro: env.OWNER_NAME_RO || "Constantin",
      en: env.OWNER_NAME_EN || "Konstantin",
    },
    telephony: env.TELEPHONY === "sip" ? "sip" : "twilio",
    agentId: env.ELEVENLABS_AGENT_ID,
    phoneNumberId: env.ELEVENLABS_PHONE_NUMBER_ID,
    allowedCountries: new Set(
      (env.ALLOWED_COUNTRIES || "MD").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean),
    ),
    maxCallSeconds: num(env.MAX_CALL_SECONDS, 300),
    dailyBudgetUsd: num(env.DAILY_BUDGET_USD, 10),
    maxCallsPerDay: num(env.MAX_CALLS_PER_DAY, 10),
    maxCallsPerNumberPerDay: num(env.MAX_CALLS_PER_NUMBER_PER_DAY, 2),
    preparedTtlMinutes: num(env.PREPARED_TTL_MINUTES, 30),
    callHours,
    elevenRatePerMin: num(env.ELEVENLABS_RATE_PER_MIN, 0.08),
    llmRatePerMin: num(env.LLM_RATE_PER_MIN, 0.02),
    languageOverride: env.ENABLE_LANGUAGE_OVERRIDE !== "false",
    timezone: env.TIMEZONE || "Europe/Chisinau",
    testNumbers: new Set((env.TEST_NUMBERS ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
    rates,
    elevenBaseUrl: env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io",
    twilioBaseUrl: env.TWILIO_BASE_URL || "https://api.twilio.com",
  };
}
