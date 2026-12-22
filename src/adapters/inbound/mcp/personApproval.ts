import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ApplicationError, type JsonValue } from '../../../application/errors.js';

/** Protocol fields that mean nothing to a person. The token must never be shown either. */
const HIDDEN = new Set(['approvalToken', 'expiresAt']);

/** Goes in the description of every gated tool: with such a client, a first call is not a preview. */
export const PERSON_APPROVAL_NOTE =
  ' If the client can prompt the user, the first call asks them instead and applies the change if they accept, ' +
  'so never call it only to preview.';

/**
 * Strings may come from the model or from the chart. Quoting them and escaping control, format
 * and separator characters keeps each one a single value that cannot forge or hide other lines.
 */
function quote(value: JsonValue): string {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`);
}

function describe(value: JsonValue, path: string): string[] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value)
      .filter(([key]) => !HIDDEN.has(key))
      .flatMap(([key, item]) => describe(item, path ? `${path}.${key}` : key));
  }
  return [`- ${path}: ${quote(value)}`];
}

/**
 * Lets the person approve a gated write instead of the model.
 *
 * When the client supports form elicitation, an APPROVAL_REQUIRED challenge is put to the
 * person directly and the one-time token never leaves this process: the model only sees the
 * result, or a denial. Other clients keep the two-step token challenge. The retried handler
 * validates its scope again, so a chart that changed while the person was deciding fails closed.
 */
export function withPersonApproval<
  Input extends Record<string, unknown>,
  Context extends { signal: AbortSignal },
  Outcome,
>(
  server: McpServer,
  title: string,
  inputKeys: readonly string[],
  handler: (input: Input, context: Context) => Promise<Outcome> | Outcome,
): (input: Input, context: Context) => Promise<Outcome> {
  return async (input, context) => {
    try {
      return await handler(input, context);
    } catch (error) {
      const parameters = error instanceof ApplicationError && error.code === 'APPROVAL_REQUIRED'
        ? error.recovery?.parameters
        : undefined;
      if (!parameters || !server.server.getClientCapabilities()?.elicitation?.form) throw error;

      const expiresAt = Number(parameters.expiresAt);
      const answer = await server.server.elicitInput({
        mode: 'form',
        message: [`${title}: approve this change?`, ...describe(parameters, '')].join('\n'),
        requestedSchema: { type: 'object', properties: {} },
      }, {
        signal: context.signal,
        timeout: Math.max(1, expiresAt - Date.now()),
      }).then(({ action }) => action, () => 'unavailable' as const);

      if (answer !== 'accept') {
        throw new ApplicationError('ACTION_DENIED', answer === 'unavailable'
          ? 'The user could not be asked or did not answer the approval prompt. Nothing was changed.'
          : 'The user did not approve this change. Nothing was changed.', {
          recovery: { action: 'change_input', instruction: 'Do not repeat this call unless the user asks for it.' },
        });
      }
      const approved = Object.fromEntries(Object.entries(parameters).filter(([key]) => inputKeys.includes(key)));
      return handler({ ...input, ...approved }, context);
    }
  };
}
