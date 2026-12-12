import type { Config, Env } from "./config";
import { checkPhone, dayIn, estimateCost, localHour, ratePerMin, round } from "./phone";
import { ElevenLabs } from "./elevenlabs";
import { Twilio } from "./twilio";

type Lang = "ru" | "ro" | "en";

export const CALLEE_TYPES = [
  "restaurant", "cafe_bar_club", "clinic", "pharmacy", "beauty_salon", "hotel", "shop",
  "auto_service", "service_company", "government_office", "other_organization", "test_own_number",
] as const;

export class ToolError extends Error {}

const nowIso = () => new Date().toISOString();
const newId = (p: string) => `${p}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

// --- Тексты, которые агент произносит первым -------------------------------------------
function firstMessage(lang: Lang, cfg: Config, callee: string): string {
  const o = cfg.ownerName;
  switch (lang) {
    case "ro":
      return `Bună ziua! Sunt un asistent virtual bazat pe inteligență artificială și sun din partea lui ${o.ro}. ` +
        `Convorbirea este înregistrată și transcrisă doar pentru a-i transmite rezultatul. Aveți un minut?`;
    case "en":
      return `Hello! I'm an AI assistant calling on behalf of ${o.en}. ` +
        `This call is recorded and transcribed only so I can pass the outcome on to him. Do you have a minute?`;
    default:
      return `Здравствуйте! Я ИИ-помощник, звоню по просьбе ${genitiveRu(o.ru)}. ` +
        `Разговор записывается и расшифровывается только для того, чтобы передать ему итог. Удобно сейчас минутку?`;
  }
}
function genitiveRu(name: string) {
  return name === "Константин" ? "Константина" : name;
}

// --- Защита от передачи чувствительных данных агенту ------------------------------------
function assertNoSensitiveData(...texts: string[]) {
  for (const t of texts) {
    const digits = t.replace(/(\d)[\s-](?=\d)/g, "$1");
    if (/\d{13,}/.test(digits)) {
      throw new ToolError(
        "В цели или контексте есть длинная последовательность цифр (похоже на номер карты, IDNP или документа). " +
        "Агенту запрещено получать такие данные: уберите их.",
      );
    }
    if (/\b(cvv|cvc|пин-?код|pin code|parol[aă]|пароль)\b/i.test(t)) {
      throw new ToolError("В цели или контексте упоминаются CVV/PIN/пароль: такие данные агенту передавать нельзя.");
    }
  }
}

// --- Лимиты -----------------------------------------------------------------------------
async function usageToday(env: Env, cfg: Config, phone?: string) {
  const day = dayIn(cfg.timezone);
  const agg = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(actual_cost_usd, reserved_cost_usd)),0) AS spent
       FROM calls WHERE day = ? AND status != 'failed_to_start'`,
  ).bind(day).first<{ n: number; spent: number }>();
  const perNumber = phone
    ? (await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM calls WHERE day = ? AND phone = ? AND status != 'failed_to_start'`,
      ).bind(day, phone).first<{ n: number }>())?.n ?? 0
    : 0;
  const active = (await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM calls WHERE status IN ('starting','in_progress')`,
  ).first<{ n: number }>())?.n ?? 0;
  return { day, calls: agg?.n ?? 0, spent: round(agg?.spent ?? 0), perNumber, active };
}

function hoursCheck(country: string, cfg: Config): string | null {
  if (!cfg.callHours) return null;
  const lh = localHour(country);
  if (!lh) return null;
  const [from, to] = cfg.callHours;
  if (lh.hour < from || lh.hour >= to) {
    return `Сейчас у собеседника ${lh.hour}:xx (${lh.tz}); звонки разрешены с ${from}:00 до ${to}:00.`;
  }
  return null;
}

// --- prepare_call -----------------------------------------------------------------------
export async function prepareCall(env: Env, cfg: Config, a: any) {
  const phone = checkPhone(String(a.phone ?? ""), cfg);
  if (!phone.ok) throw new ToolError(phone.error!);
  const calleeName = String(a.callee_name ?? "").trim();
  const calleeType = String(a.callee_type ?? "");
  const goal = String(a.goal ?? "").trim();
  const language = (["ru", "ro", "en"].includes(a.language) ? a.language : "ru") as Lang;
  const questions: string[] = Array.isArray(a.questions) ? a.questions.map((q: unknown) => String(q).trim()).filter(Boolean) : [];
  const context = String(a.context ?? "").trim();

  if (!calleeName) throw new ToolError("Укажите callee_name: название организации.");
  if (!(CALLEE_TYPES as readonly string[]).includes(calleeType)) {
    throw new ToolError(`callee_type должен быть одним из: ${CALLEE_TYPES.join(", ")}. Звонки частным лицам запрещены.`);
  }
  if (calleeType === "test_own_number" && !cfg.testNumbers.has(phone.e164!)) {
    throw new ToolError("test_own_number разрешён только для номеров из секрета TEST_NUMBERS.");
  }
  if (goal.length < 10) throw new ToolError("Опишите цель звонка конкретнее (минимум 10 символов).");
  if (goal.length > 600 || context.length > 1500 || questions.length > 8) {
    throw new ToolError("Слишком длинный план: цель до 600 символов, контекст до 1500, не больше 8 вопросов.");
  }
  assertNoSensitiveData(goal, context, ...questions);

  const rate = ratePerMin(phone.country!, phone.lineType!, cfg);
  const maxMin = cfg.maxCallSeconds / 60;
  const typical = estimateCost(2.5, rate, cfg);
  const max = estimateCost(maxMin, rate, cfg);
  const usage = await usageToday(env, cfg, phone.e164);
  const warnings: string[] = [];
  const h = hoursCheck(phone.country!, cfg);
  if (h) warnings.push(h + " place_call будет отклонён до начала рабочего времени.");
  if (usage.spent + max.total > cfg.dailyBudgetUsd) warnings.push("Максимальная стоимость звонка не помещается в остаток дневного бюджета.");
  if (usage.calls >= cfg.maxCallsPerDay) warnings.push("Дневной лимит звонков исчерпан.");
  if (usage.perNumber >= cfg.maxCallsPerNumberPerDay) warnings.push("Этому номеру сегодня уже звонили максимальное число раз.");

  const id = newId("prep");
  const expires = new Date(Date.now() + cfg.preparedTtlMinutes * 60_000).toISOString();
  await env.DB.prepare(
    `INSERT INTO prepared_calls (id, created_at, expires_at, phone, country, line_type, callee_name, callee_type,
       goal, language, questions_json, context, rate_per_min, max_cost_usd, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'prepared')`,
  ).bind(id, nowIso(), expires, phone.e164, phone.country, phone.lineType, calleeName, calleeType,
    goal, language, JSON.stringify(questions), context, rate, max.total).run();

  return {
    prepared_call_id: id,
    expires_at: expires,
    call_plan: {
      to: { phone: phone.e164, country: phone.country, line_type: phone.lineType, organization: calleeName, type: calleeType },
      language,
      opening_line: firstMessage(language, cfg, calleeName),
      goal,
      questions,
      context_for_agent: context || null,
      agent_limits: [
        "Представляется ИИ-помощником, звонящим по просьбе владельца, и предупреждает о записи.",
        "Только узнаёт, бронирует или уточняет. Ничего не оплачивает, не диктует данные карт и документов, не принимает условия.",
        "Если разговор выходит за рамки цели, вежливо завершает его и помечает, что нужно решение владельца.",
        `Звонок длится не дольше ${maxMin} мин.`,
      ],
    },
    cost_estimate_usd: {
      telephony_rate_per_min: rate,
      typical_2_5_min: typical,
      maximum: max,
      note: "Оценка: тариф Twilio, поминутное округление вверх, плюс ElevenLabs и LLM поминутно.",
    },
    today: {
      calls: usage.calls, max_calls: cfg.maxCallsPerDay,
      spent_usd: usage.spent, budget_usd: cfg.dailyBudgetUsd,
      remaining_usd: round(cfg.dailyBudgetUsd - usage.spent),
    },
    warnings,
    next_step: "Покажите этот план пользователю и вызывайте place_call только после его явного «да» именно на этот звонок.",
  };
}

// --- place_call -------------------------------------------------------------------------
export async function placeCall(env: Env, cfg: Config, a: any) {
  const pid = String(a.prepared_call_id ?? "");
  const p = await env.DB.prepare(`SELECT * FROM prepared_calls WHERE id = ?`).bind(pid).first<any>();
  if (!p) throw new ToolError("Подготовленный звонок не найден. Сначала вызовите prepare_call.");
  if (p.status !== "prepared") throw new ToolError(`Этот план уже использован или отменён (статус: ${p.status}).`);
  if (new Date(p.expires_at).getTime() < Date.now()) {
    await env.DB.prepare(`UPDATE prepared_calls SET status='expired' WHERE id=?`).bind(pid).run();
    throw new ToolError("Срок плана истёк. Подготовьте звонок заново и снова покажите план пользователю.");
  }
  if (!cfg.allowedCountries.has(p.country)) throw new ToolError(`Страна ${p.country} больше не в белом списке.`);
  if (!cfg.agentId || !cfg.phoneNumberId || !env.ELEVENLABS_API_KEY) {
    throw new ToolError("Сервер не настроен: нужны ELEVENLABS_API_KEY, ELEVENLABS_AGENT_ID и ELEVENLABS_PHONE_NUMBER_ID.");
  }
  const h = hoursCheck(p.country, cfg);
  if (h) throw new ToolError(h);
  const usage = await usageToday(env, cfg, p.phone);
  if (usage.active > 0) throw new ToolError("Уже идёт другой звонок. Одновременно разрешён только один.");
  if (usage.calls >= cfg.maxCallsPerDay) throw new ToolError(`Дневной лимит звонков (${cfg.maxCallsPerDay}) исчерпан.`);
  if (usage.perNumber >= cfg.maxCallsPerNumberPerDay) {
    throw new ToolError(`На этот номер сегодня уже звонили ${usage.perNumber} раз(а), лимит: ${cfg.maxCallsPerNumberPerDay}.`);
  }
  if (usage.spent + p.max_cost_usd > cfg.dailyBudgetUsd) {
    throw new ToolError(
      `Дневной бюджет: потрачено или зарезервировано $${usage.spent} из $${cfg.dailyBudgetUsd}, ` +
      `а этот звонок может стоить до $${p.max_cost_usd}.`,
    );
  }

  // Атомарно «съедаем» план: защита от двойного звонка при повторном вызове.
  const claim = await env.DB.prepare(`UPDATE prepared_calls SET status='placed' WHERE id=? AND status='prepared'`).bind(pid).run();
  if (!claim.meta.changes) throw new ToolError("Этот план уже использован.");

  const callId = newId("call");
  const questions: string[] = JSON.parse(p.questions_json);
  await env.DB.prepare(
    `INSERT INTO calls (id, prepared_id, created_at, day, phone, country, callee_name, goal, language, questions_json,
       telephony, status, reserved_cost_usd) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'starting', ?)`,
  ).bind(callId, pid, nowIso(), usage.day, p.phone, p.country, p.callee_name, p.goal, p.language, p.questions_json,
    cfg.telephony, p.max_cost_usd).run();

  const lang = p.language as Lang;
  const owner = cfg.ownerName[lang];
  const clientData: any = {
    dynamic_variables: {
      owner_name: owner,
      callee_name: p.callee_name,
      call_goal: p.goal,
      call_questions: questions.length ? questions.map((q, i) => `${i + 1}. ${q}`).join("\n") : "(нет отдельных вопросов)",
      call_context: p.context || "(нет)",
      call_language: lang,
      max_minutes: String(cfg.maxCallSeconds / 60),
      first_message: firstMessage(lang, cfg, p.callee_name),
      call_id: callId,
    },
  };
  if (cfg.languageOverride) {
    clientData.conversation_config_override = { agent: { language: lang } };
  }

  try {
    const el = new ElevenLabs(env.ELEVENLABS_API_KEY, cfg);
    const r = await el.outboundCall(p.phone, clientData);
    await env.DB.prepare(
      `UPDATE calls SET status='in_progress', conversation_id=?, provider_call_id=? WHERE id=?`,
    ).bind(r.conversationId, r.providerCallId, callId).run();
    return {
      call_id: callId,
      status: "in_progress",
      conversation_id: r.conversationId,
      provider_call_id: r.providerCallId,
      to: p.phone,
      organization: p.callee_name,
      max_duration_secs: cfg.maxCallSeconds,
      next_step: "Звонок идёт. Через 1–3 минуты вызовите get_call_result(call_id), чтобы получить итог.",
    };
  } catch (e: any) {
    await env.DB.prepare(
      `UPDATE calls SET status='failed_to_start', error=?, reserved_cost_usd=0, actual_cost_usd=0, ended_at=? WHERE id=?`,
    ).bind(String(e?.message ?? e), nowIso(), callId).run();
    throw new ToolError(`Звонок не начался: ${e?.message ?? e}`);
  }
}

// --- get_call_result --------------------------------------------------------------------
function mapStatus(s: string | undefined): string {
  switch (s) {
    case "done": return "done";
    case "failed": return "failed";
    case "processing": return "processing";
    case "initiated": case "in-progress": return "in_progress";
    default: return s ?? "unknown";
  }
}

export async function getCallResult(env: Env, cfg: Config, a: any) {
  const id = String(a.call_id ?? "");
  const includeTranscript = a.include_transcript !== false;
  const c = await env.DB.prepare(`SELECT * FROM calls WHERE id = ?`).bind(id).first<any>();
  if (!c) throw new ToolError("Звонок не найден.");
  const base = {
    call_id: c.id, to: c.phone, organization: c.callee_name, goal: c.goal, language: c.language,
    questions: JSON.parse(c.questions_json), started_at: c.created_at,
  };
  if (!c.conversation_id) {
    return { ...base, status: c.status, error: c.error ?? null };
  }

  const el = new ElevenLabs(env.ELEVENLABS_API_KEY, cfg);
  const conv = await el.getConversation(c.conversation_id);
  const status = c.status === "cancelled" && mapStatus(conv?.status) !== "done" ? "cancelled" : mapStatus(conv?.status);
  const md = conv?.metadata ?? {};
  const duration: number = Number(md.call_duration_secs ?? 0) || 0;
  const analysis = conv?.analysis ?? null;
  const dc = analysis?.data_collection_results ?? {};
  const val = (k: string) => (dc?.[k]?.value ?? null);

  // Фактическая стоимость
  let telephony: number | null = null;
  let telSource = "estimate";
  const tw = Twilio.from(env, cfg);
  if (tw && c.provider_call_id && (status === "done" || status === "failed" || status === "processing")) {
    telephony = await tw.getPrice(c.provider_call_id).catch(() => null);
    if (telephony != null) telSource = "twilio";
  }
  const prep = await env.DB.prepare(`SELECT rate_per_min FROM prepared_calls WHERE id=?`).bind(c.prepared_id).first<any>();
  if (telephony == null) telephony = round(Math.ceil(duration / 60) * (prep?.rate_per_min ?? 0.6));
  let platform: number;
  let platSource = "estimate";
  if (typeof md.cost_fiat === "number") { platform = round(md.cost_fiat); platSource = "elevenlabs"; }
  else platform = round((duration / 60) * (cfg.elevenRatePerMin + cfg.llmRatePerMin));
  const total = round(telephony + platform);

  const outcome = val("outcome");
  const needsDecision = val("needs_owner_decision");
  const finished = status === "done" || status === "failed";
  if (finished || status === "processing") {
    await env.DB.prepare(
      `UPDATE calls SET status=?, duration_secs=?, actual_cost_usd=?, summary=?, outcome=?, needs_owner_decision=?,
         ended_at=COALESCE(ended_at, ?) WHERE id=?`,
    ).bind(
      status === "processing" ? "in_progress" : (c.status === "cancelled" ? "cancelled" : status),
      duration, finished ? total : null, analysis?.transcript_summary ?? null,
      outcome == null ? null : String(outcome),
      needsDecision == null ? null : (needsDecision === true || needsDecision === "true" ? 1 : 0),
      nowIso(), id,
    ).run();
  }

  const transcript = Array.isArray(conv?.transcript)
    ? conv.transcript
        .filter((t: any) => t?.message)
        .map((t: any) => ({ t: t.time_in_call_secs ?? null, who: t.role === "agent" ? "agent" : "callee", text: t.message }))
    : [];

  return {
    ...base,
    status,
    finished,
    duration_secs: duration,
    termination_reason: md.termination_reason ?? null,
    cost_usd: { telephony, telephony_source: telSource, platform, platform_source: platSource, total },
    call_successful: analysis?.call_successful ?? null,
    summary: analysis?.transcript_summary ?? null,
    outcome,
    answers: val("answers"),
    booking_details: val("booking_details"),
    needs_owner_decision: needsDecision,
    owner_decision_reason: val("owner_decision_reason"),
    data_collection_raw: dc,
    transcript: includeTranscript ? transcript : undefined,
    hint: finished
      ? "Сопоставьте вопросы с транскриптом и кратко сообщите пользователю ответы, итог и стоимость."
      : "Звонок ещё идёт или обрабатывается. Повторите запрос через 30–60 секунд.",
  };
}

// --- cancel_call ------------------------------------------------------------------------
export async function cancelCall(env: Env, cfg: Config, a: any) {
  const id = String(a.call_id ?? "");
  if (id.startsWith("prep_")) {
    const r = await env.DB.prepare(`UPDATE prepared_calls SET status='cancelled' WHERE id=? AND status='prepared'`).bind(id).run();
    if (!r.meta.changes) throw new ToolError("План не найден или уже использован.");
    return { id, status: "cancelled", note: "Подготовленный звонок отменён, звонка не было." };
  }
  const c = await env.DB.prepare(`SELECT * FROM calls WHERE id=?`).bind(id).first<any>();
  if (!c) throw new ToolError("Звонок не найден.");
  if (!["starting", "in_progress"].includes(c.status)) throw new ToolError(`Звонок уже завершён (статус: ${c.status}).`);
  const tw = Twilio.from(env, cfg);
  if (!tw || !c.provider_call_id) {
    throw new ToolError(
      "Прервать звонок с сервера нельзя: нет TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN или используется SIP trunk. " +
      "Звонок сам закончится по лимиту длительности агента.",
    );
  }
  await tw.endCall(c.provider_call_id);
  await env.DB.prepare(`UPDATE calls SET status='cancelled', ended_at=? WHERE id=?`).bind(nowIso(), id).run();
  return { call_id: id, status: "cancelled", note: "Звонок прерван. Частичный итог можно получить через get_call_result." };
}

// --- get_call_log -----------------------------------------------------------------------
export async function getCallLog(env: Env, cfg: Config, a: any) {
  const days = Math.min(Math.max(Number(a.days ?? 7) || 7, 1), 90);
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const rows = await env.DB.prepare(
    `SELECT id, created_at, phone, callee_name, goal, status, duration_secs,
            COALESCE(actual_cost_usd, reserved_cost_usd) AS cost_usd, actual_cost_usd IS NULL AS cost_is_estimate,
            outcome, summary, needs_owner_decision, error
       FROM calls WHERE created_at >= ? ORDER BY created_at DESC LIMIT 200`,
  ).bind(since).all();
  const list = rows.results ?? [];
  const total = round(list.reduce((s: number, r: any) => s + (Number(r.cost_usd) || 0), 0));
  const usage = await usageToday(env, cfg);
  return {
    days, calls: list, total_cost_usd: total,
    today: { calls: usage.calls, spent_usd: usage.spent, budget_usd: cfg.dailyBudgetUsd },
  };
}

// --- Сторож (cron) ----------------------------------------------------------------------
export async function watchdog(env: Env, cfg: Config) {
  const active = await env.DB.prepare(
    `SELECT * FROM calls WHERE status IN ('starting','in_progress')
        OR (status = 'cancelled' AND actual_cost_usd IS NULL AND conversation_id IS NOT NULL)`,
  ).all<any>();
  const tw = Twilio.from(env, cfg);
  for (const c of active.results ?? []) {
    const ageSec = (Date.now() - new Date(c.created_at).getTime()) / 1000;
    try {
      if (c.status !== "cancelled" && ageSec > cfg.maxCallSeconds + 60 && tw && c.provider_call_id) {
        await tw.endCall(c.provider_call_id).catch(() => {});
      }
      if (c.conversation_id) await getCallResult(env, cfg, { call_id: c.id, include_transcript: false });
      if (ageSec > cfg.maxCallSeconds + 30 * 60) {
        await env.DB.prepare(`UPDATE calls SET status='failed', error=COALESCE(error,'timeout: no final status'), ended_at=? WHERE id=? AND status IN ('starting','in_progress')`)
          .bind(nowIso(), c.id).run();
      }
    } catch (e) {
      console.error("watchdog", c.id, e);
    }
  }
  await env.DB.prepare(`UPDATE prepared_calls SET status='expired' WHERE status='prepared' AND expires_at < ?`).bind(nowIso()).run();
}
