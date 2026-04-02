export interface OpenClawFileConfig {
  gateway?: {
    port?: number;
    auth?: {
      mode?: string;
      token?: string;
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
  gatewayWsUrl: string;
  gatewayToken: string;
  operatorScopes: string[];
  defaultSessionKey: string;
  gatewayStateDir: string;
  openClawConfigDir: string;
  openClawConfigPath: string;
  configSource: string;
  defaultAgentModel: string | null;
}

export type DemoChatRole = "user" | "assistant" | "system";

export interface DemoChatMessage {
  role: DemoChatRole;
  content: string;
  timestamp: number | null;
}

export interface HealthStatus {
  ok: boolean;
  config: {
    gatewayWsUrl: string | null;
    operatorScopes: string[];
    defaultSessionKey: string;
    gatewayStateDir: string;
    openClawConfigPath: string;
    configSource: string;
    defaultAgentModel: string | null;
    tokenConfigured: boolean;
  };
  gateway: {
    connected: boolean;
    detail: string;
    protocol: number | null;
    serverVersion: string | null;
    methods: string[];
    events: string[];
  };
}
