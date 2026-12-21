import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";

const allowedOrigins = new Set([
  "https://www.ozzotaxi.com",
  "https://ozzotaxi.com",
  "http://127.0.0.1:4173",
  "http://localhost:4173",
]);
const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);
const encoder = new TextEncoder();

function response(origin: string, status: number, body: unknown) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": origin,
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "POST, OPTIONS",
      "vary": "Origin",
      "x-content-type-options": "nosniff",
    },
  });
}

async function digest(value: string) {
  const data = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(data), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}

async function hashPin(pin: string, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const iterations = 50000;
  const pepper = Deno.env.get("RATE_LIMIT_PEPPER") || "";
  const key = await crypto.subtle.importKey("raw", encoder.encode(pin + pepper), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return `pbkdf2-sha256$${iterations}$${base64(salt)}$${base64(new Uint8Array(bits))}`;
}

async function verifyPin(pin: string, encoded: string) {
  const [algorithm, count, salt64, expected] = encoded.split("$");
  if (algorithm !== "pbkdf2-sha256" || !count || !salt64 || !expected) return false;
  const salt = Uint8Array.from(atob(salt64), (char) => char.charCodeAt(0));
  const pepper = Deno.env.get("RATE_LIMIT_PEPPER") || "";
  const key = await crypto.subtle.importKey("raw", encoder.encode(pin + pepper), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: Number(count) }, key, 256));
  const actual = base64(bits);
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function source(referrer: unknown) {
  if (typeof referrer !== "string" || !referrer) return "Direct";
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    if (host.includes("google.")) return "Google";
    if (host.includes("facebook.") || host === "fb.com" || host === "l.facebook.com") return "Facebook";
    if (host.includes("instagram.")) return "Instagram";
    if (host.includes("bing.")) return "Bing";
    if (host.endsWith("ozzotaxi.com")) return "Internal";
    return host.slice(0, 80);
  } catch { return "Direct"; }
}

async function authenticated(req: Request) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || token.length < 40) return null;
  const tokenHash = await digest(token);
  const { data } = await supabase.from("dashboard_sessions")
    .select("token_hash,last_seen_at,expires_at").eq("token_hash", tokenHash).maybeSingle();
  const now = Date.now();
  if (!data || new Date(data.expires_at).getTime() <= now || now - new Date(data.last_seen_at).getTime() > 20 * 60_000) {
    if (data) await supabase.from("dashboard_sessions").delete().eq("token_hash", tokenHash);
    return null;
  }
  await supabase.from("dashboard_sessions").update({ last_seen_at: new Date().toISOString() }).eq("token_hash", tokenHash);
  return tokenHash;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";
  if (!allowedOrigins.has(origin)) return response("null", 403, { error: "Origin not allowed" });
  if (req.method === "OPTIONS") return response(origin, 204, null);
  if (req.method !== "POST") return response(origin, 405, { error: "Method not allowed" });
  const route = new URL(req.url).pathname.split("/").filter(Boolean).pop() || "";
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return response(origin, 400, { error: "Invalid request" }); }
  const ua = req.headers.get("user-agent") || "";

  if (route === "track") {
    if (/bot|crawl|spider|headless|monitor|lighthouse|pagespeed/i.test(ua) || body.staff === true) return response(origin, 202, { recorded: false });
    const names = new Set(["page_view","heartbeat","book_click","app_download_click","apple_download_click","android_download_click","call_click","quote_request","quote_completed","email_click","drive_with_us_click"]);
    if (!names.has(String(body.event_name)) || !isUuid(body.visitor_id) || !isUuid(body.session_id)) return response(origin, 400, { error: "Invalid event" });
    const pagePath = String(body.page_path || "/").split("?")[0].slice(0, 240);
    if (pagePath.startsWith("/visitors")) return response(origin, 202, { recorded: false });
    if (body.event_name === "heartbeat") {
      const since = new Date(Date.now() - 210_000).toISOString();
      const { count } = await supabase.from("analytics_events")
        .select("id", { count: "exact", head: true }).eq("session_id", body.session_id).gte("occurred_at", since);
      if ((count || 0) > 0) return response(origin, 202, { recorded: false });
    }
    const device = ["mobile","desktop","tablet"].includes(String(body.device_type)) ? body.device_type : "desktop";
    const metadata = typeof body.metadata === "object" && body.metadata && JSON.stringify(body.metadata).length <= 2048 ? body.metadata : {};
    const { error } = await supabase.from("analytics_events").insert({
      visitor_id: body.visitor_id, session_id: body.session_id, event_name: body.event_name,
      page_path: pagePath, referrer_source: source(body.referrer), device_type: device, metadata,
    });
    return error ? response(origin, 500, { error: "Event unavailable" }) : response(origin, 202, { recorded: true });
  }

  if (route === "login") {
    const pin = String(body.pin || "");
    if (!/^\d{8}$/.test(pin)) return response(origin, 400, { error: "Enter the eight-digit PIN" });
    const clientHash = await digest(`${req.headers.get("x-forwarded-for") || "unknown"}:${Deno.env.get("RATE_LIMIT_PEPPER") || "ozzo"}`);
    const { data: attempt } = await supabase.from("login_attempts").select("*").eq("client_hash", clientHash).maybeSingle();
    if (attempt?.locked_until && new Date(attempt.locked_until).getTime() > Date.now()) return response(origin, 429, { error: "Too many attempts. Try again in 15 minutes." });
    let { data: setting } = await supabase.from("dashboard_settings").select("value").eq("key", "pin_hash").maybeSingle();
    if (!setting) {
      const bootstrap = Deno.env.get("OZZO_INITIAL_PIN");
      if (!bootstrap || !/^\d{8}$/.test(bootstrap)) return response(origin, 503, { error: "Dashboard setup is incomplete" });
      const value = await hashPin(bootstrap);
      await supabase.from("dashboard_settings").insert({ key: "pin_hash", value });
      setting = { value };
    }
    if (!(await verifyPin(pin, setting.value))) {
      const now = new Date();
      const inWindow = attempt && Date.now() - new Date(attempt.window_started_at).getTime() < 15 * 60_000;
      const failures = inWindow ? attempt.failed_count + 1 : 1;
      await supabase.from("login_attempts").upsert({
        client_hash: clientHash, failed_count: failures, window_started_at: inWindow ? attempt.window_started_at : now.toISOString(),
        locked_until: failures >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null,
      });
      return response(origin, 401, { error: failures >= 5 ? "Too many attempts. Try again in 15 minutes." : "Incorrect PIN" });
    }
    await supabase.from("login_attempts").delete().eq("client_hash", clientHash);
    const token = base64(crypto.getRandomValues(new Uint8Array(48))).replace(/[+/=]/g, "");
    const tokenHash = await digest(token);
    const uaHash = await digest(ua);
    const { error: sessionError } = await supabase.from("dashboard_sessions").insert({
      token_hash: tokenHash, user_agent_hash: uaHash, expires_at: new Date(Date.now() + 8 * 60 * 60_000).toISOString(),
    });
    if (sessionError) return response(origin, 503, { error: "Unable to start a secure session" });
    return response(origin, 200, { token, inactivity_minutes: 20 });
  }

  const tokenHash = await authenticated(req);
  if (!tokenHash) return response(origin, 401, { error: "Session expired" });
  if (route === "logout") {
    await supabase.from("dashboard_sessions").delete().eq("token_hash", tokenHash);
    return response(origin, 200, { ok: true });
  }
  if (route === "change-pin") {
    const current = String(body.current_pin || ""), next = String(body.new_pin || "");
    if (!/^\d{8}$/.test(next) || current === next) return response(origin, 400, { error: "Choose a different eight-digit PIN" });
    const { data: setting } = await supabase.from("dashboard_settings").select("value").eq("key", "pin_hash").single();
    if (!setting || !(await verifyPin(current, setting.value))) return response(origin, 401, { error: "Current PIN is incorrect" });
    await supabase.from("dashboard_settings").update({ value: await hashPin(next), updated_at: new Date().toISOString() }).eq("key", "pin_hash");
    await supabase.from("dashboard_sessions").delete().neq("token_hash", tokenHash);
    return response(origin, 200, { ok: true });
  }
  if (route === "data") {
    const start = new Date(String(body.start)), end = new Date(String(body.end));
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start || end.getTime() - start.getTime() > 370 * 86400000) return response(origin, 400, { error: "Invalid date range" });
    const { data, error } = await supabase.rpc("dashboard_analytics_report", { range_start: start.toISOString(), range_end: end.toISOString() });
    return error ? response(origin, 500, { error: "Analytics unavailable" }) : response(origin, 200, data);
  }
  return response(origin, 404, { error: "Not found" });
});
