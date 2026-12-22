import type {RunConfig} from './types.ts';

export function codexPermissions(config: RunConfig) {
  if (config.readOnly || config.botChat || config.overlay) return {
    approvalPolicy: config.botChat || config.overlay ? 'never' : 'on-request', sandbox: 'read-only', sandboxPolicy: {type: 'readOnly'},
  };
  if (config.permissionMode === 'bypass') return {
    approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: {type: 'dangerFullAccess'},
  };
  if (config.permissionMode === 'guarded') return {
    approvalPolicy: 'untrusted', sandbox: 'danger-full-access', sandboxPolicy: {type: 'dangerFullAccess'},
  };
  return {
    approvalPolicy: 'on-request', sandbox: 'workspace-write',
    sandboxPolicy: {type: 'workspaceWrite', writableRoots: [config.cwd, ...config.workDirs ?? []], networkAccess: false,
      excludeTmpdirEnvVar: false, excludeSlashTmp: false},
  };
}
