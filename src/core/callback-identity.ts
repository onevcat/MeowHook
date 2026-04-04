export interface AgentCallbackIdentity {
  agent: string;
  logicalAgentId?: string | undefined;
}

export function resolveLogicalAgentIdFromCallback(payload: AgentCallbackIdentity): string {
  return payload.logicalAgentId?.trim() || payload.agent;
}
