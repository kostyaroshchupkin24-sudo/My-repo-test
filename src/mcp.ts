import type { Config, Env } from "./config";
import { CALLEE_TYPES, ToolError, cancelCall, getCallLog, getCallResult, placeCall, prepareCall } from "./tools";

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export const TOOLS = [
  {
    name: "prepare_call",
    title: "Подготовить звонок (без звонка)",
    description:
      "Проверяет номер (E.164, белый список стран, тип линии), составляет план звонка для ИИ-агента и оценивает стоимость. " +
      "Сам НЕ звонит. Звонить можно только в организации (рестораны, клубы, клиники, сервисы и т. п.), частным лицам нельзя. " +
      "Покажите пользователю возвращённый план и стоимость и дождитесь явного подтверждения, прежде чем вызывать place_call.",
    inputSchema: {
      type: "object",
      properties: {
        phone: { type: "string", description: "Номер в формате E.164, например +37322123456" },
        callee_name: { type: "string", description: "Название организации" },
        callee_type: { type: "string", enum: [...CALLEE_TYPES], description: "Тип организации. test_own_number только для номеров из TEST_NUMBERS." },
        goal: { type: "string", description: "Цель звонка: узнать, забронировать или уточнить. Конкретно, с датами и временем." },
        language: { type: "string", enum: ["ru", "ro", "en"], description: "Язык начала разговора" },
        questions: { type: "array", items: { type: "string" }, description: "Вопросы, на которые нужно получить ответы (до 8)" },
        context: { type: "string", description: "Что агент может сообщить: имя для брони, число гостей, пожелания. Без данных карт и документов." },
      },
      required: ["phone", "callee_name", "callee_type", "goal", "language"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "place_call",
    title: "Позвонить по подготовленному плану",
    description:
      "Совершает реальный платный звонок по плану из prepare_call. Вызывайте ТОЛЬКО после явного подтверждения пользователя " +
      "на этот конкретный звонок в текущем разговоре. Один план даёт один звонок, план действует ограниченное время.",
    inputSchema: {
      type: "object",
      properties: { prepared_call_id: { type: "string" } },
      required: ["prepared_call_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "get_call_result",
    title: "Итог звонка",
    description: "Статус, длительность, стоимость, краткий итог, ответы на вопросы и полный транскрипт звонка.",
    inputSchema: {
      type: "object",
      properties: {
        call_id: { type: "string" },
        include_transcript: { type: "boolean", default: true },
      },
      required: ["call_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "cancel_call",
    title: "Отменить звонок",
    description: "Отменяет подготовленный план (prep_...) или прерывает идущий звонок (call_...).",
    inputSchema: {
      type: "object",
      properties: { call_id: { type: "string", description: "call_... или prep_..." } },
      required: ["call_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "get_call_log",
    title: "Журнал звонков",
    description: "Журнал звонков за N дней: номер, время, цель, итог, стоимость, а также расход за сегодня.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "number", default: 7 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

const HANDLERS: Record<string, (env: Env, cfg: Config, args: any) => Promise<unknown>> = {
  prepare_call: prepareCall,
  place_call: placeCall,
  get_call_result: getCallResult,
  cancel_call: cancelCall,
  get_call_log: getCallLog,
};

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

export async function handleRpc(msg: Rpc, env: Env, cfg: Config): Promise<object | null> {
  const isNotification = msg.id === undefined || msg.id === null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });

  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(-32600, "Invalid Request");

  switch (msg.method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion;
      return ok({
        protocolVersion: SUPPORTED.includes(requested) ? requested : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "elevenlabs-caller", title: "Звонки через ElevenLabs", version: "1.0.0" },
        instructions:
          "Порядок работы: prepare_call → показать план и стоимость пользователю → явное «да» → place_call → get_call_result. " +
          "Никогда не вызывайте place_call без подтверждения пользователя на конкретный звонок. Не звоните частным лицам.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = msg.params?.name;
      const h = HANDLERS[name];
      if (!h) return err(-32602, `Unknown tool: ${name}`);
      try {
        const data = await h(env, cfg, msg.params?.arguments ?? {});
        return ok({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: false });
      } catch (e: any) {
        const text = e instanceof ToolError ? e.message : `Внутренняя ошибка: ${e?.message ?? e}`;
        if (!(e instanceof ToolError)) console.error(name, e);
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    default:
      if (isNotification) return null; // notifications/initialized и т. п.
      return err(-32601, `Method not found: ${msg.method}`);
  }
}
