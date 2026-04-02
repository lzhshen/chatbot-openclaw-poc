export interface OpenClawFileConfig {
  gateway?: {
    port?: number;
    auth?: {
      mode?: string;
      token?: string;
    };
    http?: {
      endpoints?: {
        responses?: {
          enabled?: boolean;
        };
      };
    };
  };
  agents?: {
    defaults?: {
      model?: {
        primary?: string;
      };
    };
  };
}

export interface DemoConfig {
  port: number;
  gatewayBaseUrl: string;
  gatewayToken: string;
  agentId: string | null;
  backendModel: string | null;
  operatorScopes: string[];
  openClawConfigDir: string;
  openClawConfigPath: string;
  configSource: string;
  defaultAgentModel: string | null;
  responsesEndpointEnabled: boolean | null;
}

export interface HealthStatus {
  ok: boolean;
  config: {
    gatewayBaseUrl: string | null;
    agentId: string | null;
    backendModel: string | null;
    operatorScopes: string[];
    openClawConfigPath: string;
    configSource: string;
    defaultAgentModel: string | null;
    responsesEndpointEnabled: boolean | null;
    tokenConfigured: boolean;
  };
  gateway: {
    reachable: boolean;
    status: number | null;
    detail: string;
  };
}
