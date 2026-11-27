/**
 * CORNESTONE same-origin API proxy.
 * Browser requests stay on the Pages hostname, so HttpOnly session cookies
 * remain first-party while the API runs on Render.
 *
 * Required Pages Function variable:
 *   RENDER_API_ORIGIN=https://<your-render-service>.onrender.com
 */
function jsonError(status, message) {
  return new Response(JSON.stringify({
    success: false,
    message,
  }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function onRequest({ request, env }) {
  const configuredOrigin = String(env.RENDER_API_ORIGIN || "").trim();

  if (!configuredOrigin) {
    return jsonError(503, "The CORNESTONE API proxy is not configured.");
  }

  let renderOrigin;
  try {
    const parsed = new URL(configuredOrigin);
    if (
      parsed.protocol !== "https:" ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error("Invalid Render origin");
    }
    renderOrigin = parsed.origin;
  } catch {
    return jsonError(500, "The CORNESTONE API proxy configuration is invalid.");
  }

  const incomingUrl = new URL(request.url);
  if (incomingUrl.pathname !== "/api" && !incomingUrl.pathname.startsWith("/api/")) {
    return jsonError(404, "API route not found.");
  }

  // Keep the full /api path and query string. Constructing a new Request from
  // the original preserves method, body, Cookie, Origin, Authorization and
  // Idempotency-Key headers. The upstream response is returned untouched so
  // Set-Cookie from Express reaches the browser on the Pages hostname.
  const upstreamUrl = new URL(
    `${incomingUrl.pathname}${incomingUrl.search}`,
    renderOrigin,
  );

  try {
    const upstreamRequest = new Request(upstreamUrl.toString(), request);
    return await fetch(upstreamRequest, { cache: "no-store" });
  } catch (error) {
    // Do not expose the upstream host or internal network details to visitors.
    console.error("[cornestone-api-proxy] upstream request failed", error?.name || "Error");
    return jsonError(502, "The CORNESTONE API is temporarily unavailable. Please try again.");
  }
}
