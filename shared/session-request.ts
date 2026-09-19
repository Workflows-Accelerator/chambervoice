/**
 * Session creation request helper shared between panel and tests.
 * Ensures compatibility with @openchamber/sdk clampStartSessionRequest
 * so that start_task_worktree never crashes on missing id/providerId/url.
 */

export interface StartWorktreeArgs {
  branch_name?: string;
  prompt?: string;
  base_branch?: string;
}

export interface StartWorktreeOptions {
  projectId?: string | null;
  providerId?: string;
}

export function sanitizeBranchName(name?: string): string {
  if (!name || typeof name !== 'string') return 'task';
  const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return (clean || 'task').slice(0, 80);
}

export function buildStartSessionRequest(
  args: StartWorktreeArgs,
  options?: StartWorktreeOptions
) {
  const branch = sanitizeBranchName(args.branch_name);
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  const providerId = options?.providerId || 'gemini-live';
  const id = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const title = `Voice: ${branch}`.slice(0, 150);

  const request: any = {
    providerId,
    id,
    title,
    url: 'about:blank',
    text: prompt,
    worktree: {
      kind: 'new',
      name: branch,
      baseBranch: args.base_branch || undefined,
    },
  };

  if (options?.projectId) {
    request.projectId = options.projectId;
  }

  return request;
}
