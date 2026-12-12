import type { Config, Env } from "./config";

export class Twilio {
  private constructor(private sid: string, private token: string, private cfg: Config) {}

  static from(env: Env, cfg: Config): Twilio | null {
    if (cfg.telephony !== "twilio" || !env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) return null;
    return new Twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, cfg);
  }

  private url(callSid: string) {
    return `${this.cfg.twilioBaseUrl}/2010-04-01/Accounts/${this.sid}/Calls/${encodeURIComponent(callSid)}.json`;
  }
  private auth() {
    return { authorization: "Basic " + btoa(`${this.sid}:${this.token}`) };
  }

  /** Завершает идущий звонок (Status=completed); на ещё не начавшийся отвечает Status=canceled. */
  async endCall(callSid: string): Promise<void> {
    for (const status of ["completed", "canceled"]) {
      const res = await fetch(this.url(callSid), {
        method: "POST",
        headers: { ...this.auth(), "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ Status: status }),
      });
      if (res.ok) return;
      if (status === "canceled") throw new Error(`Twilio ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
  }

  /** Фактическая цена звонка в USD (Twilio иногда заполняет её с задержкой). */
  async getPrice(callSid: string): Promise<number | null> {
    const res = await fetch(this.url(callSid), { headers: this.auth() });
    if (!res.ok) return null;
    const j: any = await res.json();
    if (j?.price == null) return null;
    const p = Math.abs(Number(j.price));
    return Number.isFinite(p) ? p : null;
  }
}
