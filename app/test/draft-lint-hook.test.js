import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './helpers.js';

// scripts/draft_lint_hook.py: the PreToolUse hook that checks a Gmail or Slack draft before the call runs (audit
// fix D2, memo SYS-178). The cases are those of the prototype of the audit; G1, S1 and S3 are past complaints.
const HOOK = join(ROOT, 'scripts', 'draft_lint_hook.py');
const GMAIL = 'mcp__claude_ai_Gmail__create_draft';
const GMAIL_UPDATE = 'mcp__claude_ai_Gmail__update_draft';
const SLACK = 'mcp__claude_ai_Slack__slack_send_message_draft';

const raw = (stdin) => {
  const r = spawnSync('python3', ['-I', HOOK], { input: stdin, encoding: 'utf8' });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
};
const hook = (tool_name, tool_input) => raw(JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', tool_name, tool_input }));

// [name, tool, input, the text of the problem, or null for a draft that must pass]
const CASES = [
  ['G1 a link on words (the memo 629 complaint)', GMAIL, { htmlBody: 'Register <a href="https://app.example.com/x">here</a>.' }, /hyperlink on words/],
  ['G2 a bare URL in htmlBody', GMAIL, { htmlBody: '<p>Register: https://app.example.com/event/x</p>' }, /unsplit URL in htmlBody/],
  ['G3 a URL split with empty spans, as skill step 7 says', GMAIL, { htmlBody: '<p>summit page. https<span>://example</span><span>.org/summit</span></p>' }, null],
  ['G4 a bare domain in the plain body', GMAIL, { body: 'See example.org for details' }, /URL or bare domain in the plain body/],
  ['G5 an email address only (boundary)', GMAIL, { htmlBody: '<p>Write to hello@example.org</p>', body: 'Write to hello@example.org' }, null],
  ['G6 no links at all (boundary)', GMAIL, { htmlBody: '<p>Thanks, see you Monday.</p>' }, null],
  ['G7 a google.com/url redirect already in the draft', GMAIL, { htmlBody: '<p>See www.google.com/url?q=x</p>' }, /google\.com\/url redirect/],
  ['S1 a header in single asterisks (the memo 1467 complaint)', SLACK, { message: ':writing_hand: *Our call Nov 11: decisions and next steps*\n- item' }, /single-asterisk span/],
  ['S2 a bold header', SLACK, { message: ':writing_hand: **Our call Nov 11: decisions and next steps**\n- item one\n- item two' }, null],
  ['S3 an empty draft (the memo 1509 blank)', SLACK, { message: '' }, /empty or near-empty draft/],
  ['S4 a placeholder left in', SLACK, { message: '**Our call** <add notes share link>\n- a decision we made today' }, /placeholder left/],
  ['S5 multiplication and list bullets (boundary)', SLACK, { message: '**Budget**\n* 3 x 4 = 12 seats\n* second bullet here' }, null],
  ['S6 a mrkdwn link', SLACK, { message: '**Header** see <https://example.org|the doc> for the plan details' }, /mrkdwn <url\|text> link/],
  ['S7 a mention and a markdown link', SLACK, { message: '**Header** <@U123ABC> see [the doc](https://example.org/doc) for the plan' }, null],
];

for (const [name, tool, input, problem] of CASES) {
  test(`draft check: ${name} ${problem ? 'is refused' : 'passes'}`, () => {
    const r = hook(tool, input);
    if (!problem) return assert.deepEqual(r, { code: 0, stderr: '', stdout: '' });
    assert.equal(r.code, 2);
    assert.match(r.stderr, problem);
    assert.equal(r.stdout, '');
  });
}

test('draft check: the refusal names the skill step to follow, for Gmail and for Slack', () => {
  const gmail = hook(GMAIL, { htmlBody: '<a href="https://example.org">here</a>' });
  assert.match(gmail.stderr, /^Gmail draft refused by the draft check/);
  assert.match(gmail.stderr, /skills\/agent\/email-reply-drafts\/SKILL\.md in the vault, step 7/);
  const slack = hook(SLACK, { message: '*Header* and then enough text to pass the length' });
  assert.match(slack.stderr, /^Slack draft refused by the draft check/);
  assert.match(slack.stderr, /skills\/agent\/slack-message-drafts\/SKILL\.md in the vault, step 3/);
});

test('draft check: update_draft gets the Gmail rules, and a refusal lists each problem', () => {
  const r = hook(GMAIL_UPDATE, { draftId: 'r1', htmlBody: 'Register <a href="https://example.org/x">here</a>', body: 'Register at example.org' });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /hyperlink on words.*; URL or bare domain in the plain body/);
  // An update that changes no body text (the recipients only) has nothing to check.
  assert.equal(hook(GMAIL_UPDATE, { draftId: 'r1', to: ['hello@example.org'] }).code, 0);
});

test('draft check: a different tool and input it cannot read always pass', () => {
  const bad = { htmlBody: '<a href="https://example.org">here</a>', body: 'example.org', message: '' };
  for (const tool of ['Bash', 'mcp__claude_ai_Gmail__send_message', 'mcp__claude_ai_Gmail__get_draft', 'mcp__claude_ai_Slack__slack_send_message', 'Gmail__create_draft']) {
    assert.equal(hook(tool, bad).code, 0, tool);
  }
  for (const stdin of ['', 'not json', '[]', 'null', '"text"', '{}', '{"tool_name": 5, "tool_input": {}}',
    JSON.stringify({ tool_name: GMAIL }), JSON.stringify({ tool_name: GMAIL, tool_input: 'text' }), JSON.stringify({ tool_name: SLACK, tool_input: null }),
    JSON.stringify({ tool_name: GMAIL, tool_input: { htmlBody: 5, body: ['x'] } })]) {
    assert.deepEqual(raw(stdin), { code: 0, stderr: '', stdout: '' }, stdin);
  }
});
