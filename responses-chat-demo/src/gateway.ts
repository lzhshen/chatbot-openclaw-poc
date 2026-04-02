import type { DemoConfig, HealthStatus } from "./types.js";

export interface ChatRequestInput {
  message: string;
  previousResponseId?: string | null;
}

export function isGatewayConfigured(config: DemoConfig): boolean {
  return Boolean(config.gatewayBaseUrl && config.gatewayToken);
}

export function buildGatewayHeaders(config: DemoConfig): Headers {
  const headers = new Headers({
    "Authorization": `Bearer ${config.gatewayToken}`,
    "Content-Type": "application/json",
    "x-openclaw-scopes": config.operatorScopes.join(","),
  });

  if (config.agentId) {
    headers.set("x-openclaw-agent-id", config.agentId);
  }
  if (config.backendModel) {
    headers.set("x-openclaw-model", config.backendModel);
  }

  return headers;
}

export function buildResponsesRequestBody(input: ChatRequestInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: "openclaw",
    stream: true,
    input: input.message,
  };

  if (input.previousResponseId) {
    body.previous_response_id = input.previousResponseId;
  }

  return body;
}

export async function startGatewayChatStream(
  config: DemoConfig,
  input: ChatRequestInput,
  signal: AbortSignal,
): Promise<Response> {
  const url = new URL("/v1/responses", config.gatewayBaseUrl).toString();

  return fetch(url, {
    method: "POST",
    headers: buildGatewayHeaders(config),
    body: JSON.stringify(buildResponsesRequestBody(input)),
    signal,
  });
}

function detailFromStatus(status: number | null): string {
  if (status === 200) {
    return "Gateway HTTP endpoint reachable";
  }
  if (status === 401) {
    return "Gateway reachable, but token was rejected";
  }
  if (status === 404) {
    return "Gateway reachable, but /v1/models is unavailable; HTTP compatibility endpoints may be disabled";
  }
  if (status === 405) {
    return "Gateway reachable, but method/path compatibility check failed";
  }
  if (status) {
    return `Gateway responded with HTTP ${status}`;
  }
  return "Gateway probe did not return a status code";
}

export async function probeGateway(config: DemoConfig): Promise<HealthStatus["gateway"]> {
  if (!isGatewayConfigured(config)) {
    return {
      reachable: false,
      status: null,
      detail: "Gateway base URL or token is not configured",
    };
  }

  try {
    const response = await fetch(new URL("/v1/models", config.gatewayBaseUrl), {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${config.gatewayToken}`,
        "x-openclaw-scopes": config.operatorScopes.join(","),
      },
      signal: AbortSignal.timeout(3000),
    });

    const contentType = response.headers.get("content-type") ?? "";
    if (response.ok && !contentType.includes("application/json")) {
      return {
        reachable: false,
        status: response.status,
        detail: "Gateway returned a non-JSON /v1/models response; compatibility endpoints may still be disabled",
      };
    }

    return {
      reachable: response.ok,
      status: response.status,
      detail: detailFromStatus(response.status),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      reachable: false,
      status: null,
      detail: `Gateway probe failed: ${message}`,
    };
  }
}
