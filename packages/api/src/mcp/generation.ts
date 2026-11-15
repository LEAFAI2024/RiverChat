import type { ParsedServerConfig } from '~/mcp/types';
import { getMCPAppToolsPublicationGeneration } from '~/mcp/toolsChanged';

export function getMCPServerGeneration(config: ParsedServerConfig): string {
  const definitionGeneration = getMCPAppToolsPublicationGeneration(config);
  if (config.dbId) {
    return `db:${config.dbId}:${definitionGeneration}`;
  }
  return `config:${definitionGeneration}`;
}
