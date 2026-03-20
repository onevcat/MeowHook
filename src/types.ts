export type DispatchMode = "parallel" | "sequential";

export interface CanonicalEvent {
  traceId: string;
  receivedAt: string;
  source: {
    platform: string;
    eventType: string;
    deliveryId?: string;
    signatureValid: boolean;
  };
  actor: {
    login: string;
    id?: string;
    type?: string;
  };
  routing: {
    mentionedAgents: string[];
    targetAgents: string[];
    dispatch: DispatchMode;
    userPrompt: string;
  };
  reply: {
    platform: string;
    targetRef: string;
  };
  raw: {
    headers: Record<string, string>;
    payload: unknown;
  };
}

export interface AuthDecision {
  allowed: boolean;
  reason?: string;
}

export interface ExecutionResult {
  accepted: boolean;
  succeededAgents: string[];
  errors: Array<{ agent: string; error: string }>;
}
