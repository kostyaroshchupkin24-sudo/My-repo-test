// Имитация ElevenLabs и Twilio для локального теста (без реальных звонков и ключей).
import http from "node:http";
const convs = new Map();
let n = 0;
http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (req.method === "POST" && req.url === "/v1/convai/twilio/outbound-call") {
    const b = JSON.parse(body);
    if (req.headers["xi-api-key"] !== "test-el-key") return send(401, { detail: "bad key" });
    if (!b.conversation_initiation_client_data?.dynamic_variables?.first_message) return send(422, { detail: "no first_message" });
    const id = `conv_${++n}`;
    convs.set(id, { created: Date.now(), to: b.to_number });
    console.error("[mock] outbound", b.to_number, JSON.stringify(b.conversation_initiation_client_data.conversation_config_override));
    return send(200, { success: true, message: "ok", conversation_id: id, callSid: `CA${n}` });
  }
  const m = req.url.match(/^\/v1\/convai\/conversations\/(.+)$/);
  if (m) {
    const c = convs.get(m[1]);
    if (!c) return send(404, { detail: "not found" });
    const done = Date.now() - c.created > 1500;
    return send(200, {
      conversation_id: m[1],
      status: done ? "done" : "in-progress",
      metadata: { call_duration_secs: done ? 137 : 20, termination_reason: done ? "end_call tool" : null },
      transcript: [
        { role: "agent", message: "Здравствуйте! Я ИИ-помощник...", time_in_call_secs: 0 },
        { role: "user", message: "Да, слушаю.", time_in_call_secs: 6 },
      ],
      analysis: done ? {
        call_successful: "success",
        transcript_summary: "Столик забронирован.",
        data_collection_results: {
          outcome: { value: "Столик на сб 19:30 на 4" },
          answers: { value: "Есть ли терраса — да" },
          needs_owner_decision: { value: false },
        },
      } : null,
    });
  }
  if (req.url.startsWith("/2010-04-01/Accounts/")) {
    console.error("[mock] twilio", req.method, req.url, body);
    return send(200, { sid: "CA1", status: "completed", price: req.method === "GET" ? "-1.4835" : null });
  }
  send(404, { detail: "unknown " + req.url });
}).listen(8788, () => console.error("[mock] listening 8788"));
