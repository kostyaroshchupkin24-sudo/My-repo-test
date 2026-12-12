import type { Config } from "./config";

export interface OutboundResult {
  conversationId: string | null;
  providerCallId: string | null;
  message?: string;
}

export class ElevenLabs {
  constructor(private apiKey: string, private cfg: Config) {}

  private async req(path: string, init: RequestInit = {}) {
    const res = await fetch(this.cfg.elevenBaseUrl + path, {
      ...init,
      headers: { "xi-api-key": this.apiKey, "content-type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
    if (!res.ok) {
      const detail = body?.detail ? JSON.stringify(body.detail) : text.slice(0, 500);
      throw new Error(`ElevenLabs ${res.status}: ${detail}`);
    }
    return body;
  }

  async outboundCall(toNumber: string, clientData: unknown): Promise<OutboundResult> {
    const path = this.cfg.telephony === "sip" ? "/v1/convai/sip-trunk/outbound-call" : "/v1/convai/twilio/outbound-call";
    const body = await this.req(path, {
      method: "POST",
      body: JSON.stringify({
        agent_id: this.cfg.agentId,
        agent_phone_number_id: this.cfg.phoneNumberId,
        to_number: toNumber,
        conversation_initiation_client_data: clientData,
      }),
    });
    if (body?.success === false) throw new Error(`ElevenLabs отказал: ${body?.message ?? "unknown"}`);
    return {
      conversationId: body?.conversation_id ?? null,
      providerCallId: body?.callSid ?? body?.call_sid ?? body?.sip_call_id ?? null,
      message: body?.message,
    };
  }

  async getConversation(conversationId: string): Promise<any> {
    return this.req(`/v1/convai/conversations/${encodeURIComponent(conversationId)}`);
  }
}
