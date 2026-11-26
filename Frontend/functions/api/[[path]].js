/**
 * Same-origin API proxy for the free Cloudflare Pages + Render deployment.
 * The browser calls https://<pages-domain>/api/*, so the HttpOnly session
 * cookie is stored and sent on the Pages origin rather than as a third-party
 * cookie on onrender.com. BACKEND_API_URL is a Cloudflare Pages runtime secret
 * or variable set by the site owner, e.g. https://cornestone-api.onrender.com.
 */
const HOP_BY_HOP_HEADERS = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length",
];

export async function onRequest(context) {
  const configuredBackend = String(context.env.BACKEND_API_URL || "").trim().replace(/\/+$/, "");
  let backend;
  try {
    backend = new URL(configuredBackend);
  } catch {
    return jsonError(503, "API proxy is not configured. Set BACKEND_API_URL in Cloudflare Pages runtime variables.");
  }
  if (backend.protocol !== "https:" || backend.username || backend.password || backend.search || backend.hash || backend.pathname !== "/") {
    return jsonError(503, "BACKEND_API_URL must be an HTTPS backend origin without a path, query, or credentials.");
  }

  const incomingUrl = new URL(context.request.url);
  const upstreamUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, backend.origin);
  const headers = new Headers(context.request.headers);
  for (const header of HOP_BY_HOP_HEADERS) headers.delete(header);

  // Don't trust client-supplied forwarding metadata. Cloudflare sets CF-Connecting-IP
  // at the edge; forward only that value for backend request-rate-limit logging.
  const clientIp = context.request.headers.get("CF-Connecting-IP");
  headers.delete("x-forwarded-for");
  headers.delete("x-real-ip");
  headers.delete("cf-connecting-ip");
  headers.delete("cf-ray");
  if (clientIp && /^[0-9a-fA-F:.]{3,64}$/.test(clientIp)) headers.set("x-forwarded-for", clientIp);
  headers.set("x-forwarded-host", incomingUrl.host);
  headers.set("x-forwarded-proto", incomingUrl.protocol.slice(0, -1));

  const init = {
    method: context.request.method,
    headers,
    redirect: "manual",
  };
  if (!new Set(["GET", "HEAD"]).has(context.request.method.toUpperCase())) {
    init.body = context.request.body;
  }

  let upstreamResponse;
  try {
    upstreamResponse = await fetch(upstreamUrl.toString(), init);
  } catch {
    return jsonError(502, "The CORNESTONE API is temporarily unavailable. Try again shortly.");
  }

  const responseHeaders = new Headers(upstreamResponse.headers);
  for (const header of HOP_BY_HOP_HEADERS) responseHeaders.delete(header);
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}

function jsonError(status, message) {
  return new Response(JSON.stringify({ success: false, message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
