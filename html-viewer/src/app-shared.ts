import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type App,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';

export type JsonObject = Record<string, unknown>;
export type Locale = 'en' | 'ko';

export interface AppButton {
  id: string;
  label: string;
  enabled: boolean;
  confirmation?: 'none' | 'native';
  disabledReason?: string | null;
  inputSchema?: JsonObject;
}

export interface AppProjection {
  schemaVersion: 1;
  source: 'server';
  instanceId: string;
  definition: { id: string; version: number; hash: string };
  revision: number;
  status: string;
  state: JsonObject;
  buttons: AppButton[];
}

export interface AppScope {
  workspace: string;
  threadId: string;
  instanceId: string;
}

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function readProjection(result: CallToolResult): AppProjection | null {
  const value = result.structuredContent;
  if (!isRecord(value)
    || value.schemaVersion !== 1
    || value.source !== 'server'
    || typeof value.instanceId !== 'string'
    || !isRecord(value.definition)
    || typeof value.definition.id !== 'string'
    || typeof value.definition.version !== 'number'
    || typeof value.definition.hash !== 'string'
    || !Number.isSafeInteger(value.revision)
    || typeof value.status !== 'string'
    || !isRecord(value.state)
    || !Array.isArray(value.buttons)) {
    return null;
  }

  const buttons = value.buttons.filter((button): button is AppButton => (
    isRecord(button)
    && typeof button.id === 'string'
    && typeof button.label === 'string'
    && typeof button.enabled === 'boolean'
    && (button.confirmation === undefined || button.confirmation === 'none' || button.confirmation === 'native')
    && (button.disabledReason === undefined || button.disabledReason === null || typeof button.disabledReason === 'string')
  ));
  if (buttons.length !== value.buttons.length) return null;

  return {
    schemaVersion: 1,
    source: 'server',
    instanceId: value.instanceId,
    definition: {
      id: value.definition.id,
      version: value.definition.version,
      hash: value.definition.hash,
    },
    revision: value.revision as number,
    status: value.status,
    state: value.state,
    buttons,
  };
}

export function scopeFromToolInput(value: unknown): AppScope {
  const args = isRecord(value) ? value : {};
  return {
    workspace: readString(args.workspace),
    threadId: readString(args.threadId),
    instanceId: readString(args.instanceId),
  };
}

export function hasAppScope(scope: AppScope): boolean {
  return scope.workspace.trim().length > 0
    && scope.threadId.trim().length > 0
    && scope.instanceId.trim().length > 0;
}

export function localeFromHost(context: McpUiHostContext | undefined): Locale {
  return context?.locale?.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

export function applyHostContext(
  context: McpUiHostContext,
  setLocale: (locale: Locale) => void,
): void {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
  setLocale(localeFromHost(context));
}

export async function findActionToolName(app: App, actionIds: readonly string[]): Promise<string | null> {
  const result = await app.request({ method: 'tools/list', params: {} }, ListToolsResultSchema);
  const candidates = result.tools.filter((tool) => {
    if (!isRecord(tool.inputSchema)) return false;
    const schema = tool.inputSchema;
    if (!isRecord(schema.properties)) return false;
    const actionId = schema.properties.actionId;
    const input = schema.properties.input;
    return isRecord(actionId)
      && Array.isArray(actionId.enum)
      && actionIds.every((candidate) => (actionId.enum as unknown[]).includes(candidate))
      && isRecord(input)
      && input.type === 'object'
      && Array.isArray(schema.required)
      && schema.required.includes('actionId')
      && schema.required.includes('input')
      && schema.additionalProperties === false;
  });
  return candidates.length === 1 ? candidates[0]!.name : null;
}

export function callLocalAction(
  app: App,
  toolName: string,
  actionId: string,
  input: JsonObject,
): Promise<CallToolResult> {
  return app.callServerTool({ name: toolName, arguments: { actionId, input } });
}

export function resultText(result: CallToolResult, fallback: string): string {
  const textBlock = result.content?.find((block) => block.type === 'text' && !block.text.startsWith('<crewx_ui_state'));
  return textBlock?.type === 'text' ? textBlock.text : fallback;
}

export function formatTimestamp(value: unknown, locale: Locale): string {
  if (typeof value !== 'string' || value.length === 0) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function interpolate(template: string, values: Record<string, string | number>): string {
  let output = template;
  for (const [key, value] of Object.entries(values)) output = output.replaceAll(`{{${key}}}`, String(value));
  return output;
}
