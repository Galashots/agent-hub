// One-line, human-readable summaries of tool calls for the activity list and approval cards.

function clip(s, n = 160) {
  const str = String(s ?? '').replace(/\s+/g, ' ').trim();
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

export function summarizeToolInput(name, input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'Bash':
    case 'PowerShell':
    case 'shell':
    case 'local_shell':
    case 'exec_command':
    case 'shell_command':
    case 'run_command': {
      const cmd = i.command ?? i.cmd ?? i.description;
      return clip(Array.isArray(cmd) ? cmd.join(' ') : cmd);
    }
    case 'file_change': {
      const paths = Array.isArray(i.paths) ? i.paths.join(', ') : '';
      return clip(paths || i.grantRoot || i.file_path || i.path || 'File changes');
    }
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return clip(i.file_path || i.notebook_path || i.path);
    case 'Glob':
    case 'Grep':
      return clip(`${i.pattern || ''}${i.path ? ` in ${i.path}` : ''}`);
    case 'WebFetch':
      return clip(i.url);
    case 'WebSearch':
      return clip(i.query);
    case 'ExitPlanMode':
      return 'Plan ready for review';
    case 'AskUserQuestion':
      return clip((i.questions || []).map((q) => q.question).join(' / ') || 'Question for you');
    case 'Task':
    case 'Agent':
      return clip(i.description || i.prompt);
    default: {
      const firstString = Object.values(i).find((v) => typeof v === 'string');
      return clip(firstString || '');
    }
  }
}
