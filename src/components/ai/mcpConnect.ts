/**
 * Plain helpers of the AI connection UI (no components, so the component
 * files keep fast refresh): the Claude Code command and token defaults.
 */

/** Name of the server entry in Claude Code (`claude mcp add … sessionplan …`). */
export const CLAUDE_CODE_SERVER_NAME = 'sessionplan';

/**
 * The `claude mcp add` command for this server: with OAuth (no token) or
 * with a personal access token sent as `Authorization` header. `userScope`
 * adds `--scope user` (available in all projects instead of only the current one).
 */
export const claudeCodeCommand = (serverUrl: string, token?: string, { userScope = false }: { userScope?: boolean } = {}): string => {
  const base = `claude mcp add --transport http${userScope ? ' --scope user' : ''} ${CLAUDE_CODE_SERVER_NAME} ${serverUrl}`;
  return token === undefined ? base : `${base} --header "Authorization: Bearer ${token}"`;
};

/** Starts the OAuth login of the server entry in Claude Code (opens the consent page). */
export const CLAUDE_CODE_LOGIN_COMMAND = `claude mcp login ${CLAUDE_CODE_SERVER_NAME}`;

/** Longest token name the server accepts. */
export const TOKEN_NAME_MAX_LENGTH = 100;

/** Validity choices of a personal access token when the server names none (`limits.expiresInDays`). */
export const DEFAULT_TOKEN_EXPIRY_DAYS: readonly number[] = [30, 90, 180, 365];
