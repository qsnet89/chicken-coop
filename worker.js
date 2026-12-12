const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_HEADERS,
  });
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validStatus(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }

  const { sensors, devices, mode, thresholds } = payload;
  if (!sensors || !devices || !mode || !thresholds) return false;

  const numericSensors = [
    "temperature",
    "humidity",
    "light_current_a",
    "fan_current_a",
  ];
  if (!numericSensors.every((key) => isFiniteNumber(sensors[key]))) {
    return false;
  }

  if (
    !Number.isInteger(sensors.light_count) ||
    sensors.light_count < 0 ||
    sensors.light_count > 2
  ) {
    return false;
  }
  if (
    sensors.temperature < -50 ||
    sensors.temperature > 100 ||
    sensors.humidity < 0 ||
    sensors.humidity > 100 ||
    sensors.light_current_a < 0 ||
    sensors.light_current_a > 20 ||
    sensors.fan_current_a < 0 ||
    sensors.fan_current_a > 20
  ) {
    return false;
  }

  return (
    typeof devices.light_relay === "boolean" &&
    typeof devices.fan_relay === "boolean" &&
    typeof mode.auto === "boolean" &&
    isFiniteNumber(thresholds.fan_on_c) &&
    isFiniteNumber(thresholds.fan_off_c) &&
    thresholds.fan_on_c >= thresholds.fan_off_c
  );
}

function tokenMatches(expected, actual) {
  const encoder = new TextEncoder();
  const expectedBytes = encoder.encode(expected);
  const actualBytes = encoder.encode(actual);
  let difference = expectedBytes.length ^ actualBytes.length;
  const length = Math.max(expectedBytes.length, actualBytes.length);

  for (let index = 0; index < length; index += 1) {
    difference |=
      (expectedBytes[index] || 0) ^ (actualBytes[index] || 0);
  }
  return difference === 0;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function handleApi(request, env, url) {
  if (!env.DB) return jsonResponse({ error: "storage_unavailable" }, 503);

  const route = url.pathname.slice("/api/".length);
  const method = request.method;

  if (route.startsWith("device/")) {
    const token = env.COOP_DEVICE_TOKEN;
    if (
      typeof token !== "string" ||
      token.length < 32 ||
      token === "REPLACE_WITH_RANDOM_DEVICE_TOKEN"
    ) {
      return jsonResponse({ error: "server_not_configured" }, 503);
    }

    const authorization = request.headers.get("Authorization") || "";
    if (!tokenMatches(`Bearer ${token}`, authorization.trim())) {
      return jsonResponse({ error: "device_unauthorized" }, 401);
    }

    if (route === "device/next" && method === "GET") {
      const command = await env.DB.prepare(
        "SELECT id, payload_json, created_at FROM commands ORDER BY id LIMIT 1",
      ).first();
      return jsonResponse({
        command: command
          ? {
              id: command.id,
              payload: JSON.parse(command.payload_json),
              created_at: command.created_at,
            }
          : null,
      });
    }

    if (route === "device/status" && method === "POST") {
      const payload = await readJson(request);
      if (!validStatus(payload)) {
        return jsonResponse({ error: "invalid_status" }, 400);
      }

      const updatedAt = Math.floor(Date.now() / 1000);
      await env.DB.prepare(
        `INSERT INTO device_status (id, status_json, updated_at)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status_json = excluded.status_json,
           updated_at = excluded.updated_at`,
      )
        .bind(JSON.stringify(payload), updatedAt)
        .run();
      return jsonResponse({ ok: true });
    }

    if (route === "device/ack" && method === "POST") {
      const payload = await readJson(request);
      if (
        !payload ||
        !Number.isSafeInteger(payload.id) ||
        payload.id < 1
      ) {
        return jsonResponse({ error: "invalid_command_id" }, 400);
      }

      const result = await env.DB.prepare(
        `DELETE FROM commands
         WHERE id = ?
           AND id = (SELECT id FROM commands ORDER BY id LIMIT 1)`,
      )
        .bind(payload.id)
        .run();
      const acknowledged = result.meta.changes === 1;
      return jsonResponse(
        { ok: acknowledged },
        acknowledged ? 200 : 409,
      );
    }

    return jsonResponse({ error: "not_found" }, 404);
  }

  if (route === "status" && method === "GET") {
    const stored = await env.DB.prepare(
      "SELECT status_json, updated_at FROM device_status WHERE id = 1",
    ).first();
    const updatedAt = stored?.updated_at || 0;
    return jsonResponse({
      status: stored ? JSON.parse(stored.status_json) : null,
      online: updatedAt > 0 && Math.floor(Date.now() / 1000) - updatedAt < 20,
      updated_at: updatedAt,
    });
  }

  if (route === "control" && method === "POST") {
    const payload = await readJson(request);
    const allowed = ["auto", "lights", "fan"];
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      Object.keys(payload).length !== 1 ||
      !allowed.includes(Object.keys(payload)[0]) ||
      typeof Object.values(payload)[0] !== "boolean"
    ) {
      return jsonResponse({ error: "invalid_command" }, 400);
    }

    const inserted = await env.DB.prepare(
      `INSERT INTO commands (payload_json, created_at)
       SELECT ?, ?
       WHERE (SELECT COUNT(*) FROM commands) < 50`,
    )
      .bind(JSON.stringify(payload), Math.floor(Date.now() / 1000))
      .run();
    if (inserted.meta.changes !== 1) {
      return jsonResponse({ error: "command_queue_full" }, 429);
    }

    return jsonResponse(
      { queued: true, id: inserted.meta.last_row_id },
      202,
    );
  }

  return jsonResponse({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (error) {
        console.error("Chicken coop API request failed", error);
        return jsonResponse({ error: "internal_server_error" }, 500);
      }
    }

    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Referrer-Policy", "no-referrer");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
