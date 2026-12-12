import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import type { Config } from "./config";

export type LineType = "MOBILE" | "FIXED";

export interface PhoneCheck {
  ok: boolean;
  e164?: string;
  country?: string;
  lineType?: LineType;
  rawType?: string;
  error?: string;
}

// Тарифы Twilio (USD/мин, прайс twilio.com/voice/pricing/md, проверено 12.12.2026).
// Для остальных стран нарочно завышенная оценка; уточняйте через RATES_JSON.
const DEFAULT_RATES: Record<string, number> = {
  "MD:FIXED": 0.4946,
  "MD:MOBILE": 0.5895,
  "*": 0.6,
};

const BLOCKED_TYPES = new Set(["PREMIUM_RATE", "SHARED_COST", "PAGER", "UAN", "VOICEMAIL", "PERSONAL_NUMBER"]);

export function checkPhone(input: string, cfg: Config): PhoneCheck {
  const cleaned = (input || "").replace(/[\s()\-.]/g, "");
  if (!/^\+\d{7,15}$/.test(cleaned)) {
    return { ok: false, error: "Номер должен быть в формате E.164: +<код страны><номер>, например +37322123456." };
  }
  const p = parsePhoneNumberFromString(cleaned);
  if (!p || !p.isValid()) return { ok: false, error: `Номер ${cleaned} невалиден для своей страны.` };
  const country = p.country ?? "??";
  const rawType = p.getType() ?? "UNKNOWN";
  if (BLOCKED_TYPES.has(rawType)) {
    return { ok: false, error: `Тип номера ${rawType} запрещён (платные и персональные номера не обслуживаются).` };
  }
  if (!cfg.allowedCountries.has(country)) {
    return { ok: false, error: `Страна ${country} не в белом списке (${[...cfg.allowedCountries].join(", ")}).` };
  }
  const lineType: LineType = rawType === "MOBILE" || rawType === "FIXED_LINE_OR_MOBILE" ? "MOBILE" : "FIXED";
  return { ok: true, e164: p.number, country, lineType, rawType };
}

export function ratePerMin(country: string, lineType: LineType, cfg: Config): number {
  const r = { ...DEFAULT_RATES, ...cfg.rates };
  return r[`${country}:${lineType}`] ?? r[`${country}:*`] ?? r["*"];
}

export function estimateCost(minutes: number, telRate: number, cfg: Config) {
  // Twilio тарифицирует международные звонки поминутно с округлением вверх.
  const billedTelMin = Math.ceil(minutes);
  const telephony = billedTelMin * telRate;
  const platform = minutes * (cfg.elevenRatePerMin + cfg.llmRatePerMin);
  return { telephony: round(telephony), platform: round(platform), total: round(telephony + platform) };
}

export const round = (n: number) => Math.round(n * 1000) / 1000;

const TZ: Record<string, string> = {
  MD: "Europe/Chisinau", RO: "Europe/Bucharest", UA: "Europe/Kyiv", RU: "Europe/Moscow",
  DE: "Europe/Berlin", IT: "Europe/Rome", FR: "Europe/Paris", ES: "Europe/Madrid",
  GB: "Europe/London", PL: "Europe/Warsaw", TR: "Europe/Istanbul", PT: "Europe/Lisbon",
};

export function localHour(country: string, now = new Date()): { hour: number; tz: string } | null {
  const tz = TZ[country];
  if (!tz) return null;
  const h = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz }).format(now);
  return { hour: Number(h), tz };
}

export function dayIn(tz: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
