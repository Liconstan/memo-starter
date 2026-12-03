import { displayName } from '../ui/agentstate.js';

// Keep the action from a terminal permission dialog, without its answer choices or terminal borders.
export function permissionPrompt(text) {
  const lines = String(text || '').split('\n').map((line) => line.replace(/[\u2500-\u257f]/g, ''));
  const firstChoice = lines.findIndex((line) => /^\s*[❯>]?\s*\d+\.\s/.test(line));
  const action = (firstChoice < 0 ? lines : lines.slice(0, firstChoice))
    .map((line) => line.replace(/^\s*[⏺⎿❯]\s*/, '').trim())
    .filter(Boolean)
    .join('\n');
  return redactSecrets(action).slice(0, 400).trim();
}

export function redactSecrets(text) {
  return String(text || '')
    .replace(/\b(password|token|key|secret)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=redacted')
    .replace(/\bAuthorization:\s*[^\n]+/gi, 'Authorization: redacted')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer redacted')
    .replace(/\b(?:sk-[A-Za-z0-9_-]+|ghp_[A-Za-z0-9_]+|xox[A-Za-z0-9_-]+)\b/gi, 'redacted')
    .replace(/(?<![A-Za-z0-9_+/=-])[A-Za-z0-9+/]{20,}={0,2}(?![A-Za-z0-9_+/=-])/g, 'redacted');
}

// The text of the memo for a blocked agent. The words say the name the pages show for the agent (Peeve for main,
// ui/agentstate.js DISPLAY_NAMES); the tmux command keeps the id, which is the name of the session.
export function blockText(id, reason, prompt) {
  const name = displayName(id);
  const open = `On the Mac, open the Terminal app: press Command and Space, type Terminal, press Return. In the Terminal window, type tmux attach -t memo-${id} and press Return. You now see ${name}'s screen.`;
  const leave = `Then press Control and b together, let go, and press d. That leaves ${name} running and gives you the plain Terminal back.`;
  const attach = `${open} ${leave}`;
  if (reason === 'sign-in') {
    return `**${name} is blocked: Claude needs you to sign in again.**\n\n${open} Type /login and press Return, choose your Claude account, and finish the sign-in in the browser window that opens. When ${name}'s screen says you are logged in, you are done there. ${leave}\n\nThis memo closes by itself when ${name} works again.`;
  }
  const action = permissionPrompt(prompt);
  const detail = action ? `What it asks to do:\n${action}\n\n` : '';
  return `**${name} waits for you to answer a permission question.**\n\n${detail}Open the Agents page in Memo: it shows the question with buttons to answer it, also on your phone. Or: ${attach}\n\nThis memo closes by itself when ${name} works again.`;
}
