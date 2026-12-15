/**
 * Plain helpers of the AI connection UI (no components, so the component
 * files keep fast refresh): the Claude Code command and token defaults.
 */

/** Name of the server entry in Claude Code (`claude mcp add … sessionplan …`). */
export const CLAUDE_CODE_SERVER_NAME = 'sessionplan';

/**
 * The `claude mcp add` command for this server: with OAuth (no token) or
 * with a personal access token sent as `Authorization` header.
 */
export const claudeCodeCommand = (serverUrl: string, token?: string): string =>
  token === undefined
    ? `claude mcp add --transport http ${CLAUDE_CODE_SERVER_NAME} ${serverUrl}`
    : `claude mcp add --transport http ${CLAUDE_CODE_SERVER_NAME} ${serverUrl} --header "Authorization: Bearer ${token}"`;

/** Longest token name the server accepts. */
export const TOKEN_NAME_MAX_LENGTH = 100;

/** Validity choices of a personal access token when the server names none (`limits.expiresInDays`). */
export const DEFAULT_TOKEN_EXPIRY_DAYS: readonly number[] = [30, 90, 180, 365];
