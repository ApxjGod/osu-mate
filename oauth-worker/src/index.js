const NO_STORE = {
  "Cache-Control": "no-store, private",
  "Pragma": "no-cache",
  "X-Content-Type-Options": "nosniff",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...NO_STORE, "Content-Type": "application/json; charset=utf-8" },
  });
}

function page(title, message, status = 400) {
  const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escape(title)} · osu!mate</title><style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#101114;color:#f4f4f5;font:15px/1.5 system-ui,sans-serif}main{padding:24px;text-align:center}h1{margin:0 0 8px;font-size:24px}p{color:#aaa}</style><main><h1>${escape(title)}</h1><p>${escape(message)}</p></main></html>`, {
    status,
    headers: { ...NO_STORE, "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer" },
  });
}

function ready(env) {
  const id = Number(env.OSU_CLIENT_ID);
  return Number.isSafeInteger(id) && id > 0 && typeof env.OSU_CLIENT_SECRET === "string" && env.OSU_CLIENT_SECRET.length >= 16;
}

function callbackUrl(request) {
  return `${new URL(request.url).origin}/oauth/callback`;
}

async function oauthCallback(request) {
  const params = new URL(request.url).searchParams;
  const state = params.get("state") || "";
  const match = /^(\d{1,5})-([a-f0-9]{48})$/.exec(state);
  const port = match ? Number(match[1]) : 0;
  if (!match || port < 1 || port > 65535) {
    return page("Login could not finish", "This osu!mate login request is invalid or has expired.");
  }

  const code = params.get("code");
  const error = params.get("error");
  if ((!code || code.length > 2048) && !error) {
    return page("Login could not finish", "osu! did not return a login code.");
  }

  const local = new URL(`http://127.0.0.1:${port}/callback`);
  local.searchParams.set("state", state);
  if (code) local.searchParams.set("code", code);
  if (error) local.searchParams.set("error", error.slice(0, 100));
  const description = params.get("error_description");
  if (description) local.searchParams.set("error_description", description.slice(0, 300));
  return Response.redirect(local.toString(), 302);
}

async function exchange(request, env, grant) {
  if (!ready(env)) return json({ message: "osu!mate's osu! login service is not configured." }, 503);

  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 8192) return json({ message: "The login request is too large." }, 413);
  let input;
  try {
    input = await request.json();
  } catch {
    return json({ message: "The login request wasn't valid JSON." }, 400);
  }

  const form = new URLSearchParams({
    client_id: String(Number(env.OSU_CLIENT_ID)),
    client_secret: env.OSU_CLIENT_SECRET,
    grant_type: grant,
  });
  if (grant === "authorization_code") {
    if (typeof input.code !== "string" || input.code.length < 1 || input.code.length > 2048) {
      return json({ message: "osu! did not return a valid login code." }, 400);
    }
    form.set("code", input.code);
    form.set("redirect_uri", callbackUrl(request));
  } else {
    if (typeof input.refresh_token !== "string" || input.refresh_token.length < 1 || input.refresh_token.length > 4096) {
      return json({ message: "The saved osu! login has expired. Log in again." }, 400);
    }
    form.set("refresh_token", input.refresh_token);
  }

  let upstream;
  try {
    upstream = await fetch("https://osu.ppy.sh/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form,
    });
  } catch {
    return json({ message: "osu! could not be reached. Check the connection and try again." }, 502);
  }

  const text = await upstream.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return json({ message: "osu! returned an unreadable login response." }, 502);
  }
  return json(data, upstream.status);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ service: "osu!mate OAuth", ok: true });
    if (url.pathname === "/oauth/config" && request.method === "GET") {
      if (!ready(env)) return json({ message: "osu!mate's osu! login service is not configured." }, 503);
      return json({ client_id: Number(env.OSU_CLIENT_ID), callback_url: callbackUrl(request) });
    }
    if (url.pathname === "/oauth/callback" && request.method === "GET") return oauthCallback(request);
    if (url.pathname === "/oauth/token" && request.method === "POST") return exchange(request, env, "authorization_code");
    if (url.pathname === "/oauth/refresh" && request.method === "POST") return exchange(request, env, "refresh_token");
    if (url.pathname.startsWith("/oauth/")) return json({ message: "Method not allowed." }, 405);
    return json({ message: "Not found." }, 404);
  },
};
