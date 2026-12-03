#!/usr/bin/env python3
"""A Claude Code PreToolUse hook: deterministic checks on a Gmail or Slack draft before the tool call runs
(audit fix D2, memo SYS-178). The rules are those of the prototype tests/draft_lint.py of the task audit.

Run it as: python3 -I scripts/draft_lint_hook.py   (the standard library only)
Input: the hook JSON on standard input, with tool_name and tool_input.
  mcp__..._Gmail__create_draft, mcp__..._Gmail__update_draft   the Gmail rules (lint_gmail)
  mcp__..._Slack__slack_send_message_draft                     the Slack rules (lint_slack)
Exit 2 with the problems and the skill step to follow on standard error: Claude Code then refuses the call and
gives that text to the agent, which drafts again in the same turn. Exit 0 in each other case: a different tool,
a clean draft, or input that the script cannot read. The hook never refuses a call by accident.
"""
import json
import re
import sys

URL = re.compile(r'https?://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+')          # a contiguous URL that a mail program links
BARE = re.compile(r'(?<![\w@/.])[A-Za-z0-9-]+\.(com|org|ai|net|io|co|edu)\b(?!@)')  # a bare domain
EMAIL = re.compile(r'[\w.+-]+@[\w-]+(\.[\w-]+)+')

GMAIL_SKILL = ('Follow skills/agent/email-reply-drafts/SKILL.md in the vault, step 7: no link on words; write the '
               'address as text in htmlBody, split with empty spans (https<span>://example</span><span>.org/page</span>), '
               'and keep URLs and bare domains out of the plain body.')
SLACK_SKILL = ('Follow skills/agent/slack-message-drafts/SKILL.md in the vault, step 3: standard markdown, '
               'bold is **double asterisks**, a link is [text](url), and the draft holds the full text with no placeholder.')


def _text(v):
    return v if isinstance(v, str) else ''


def _strip(s):
    return EMAIL.sub('', s or '')


def lint_gmail(inp):
    """The problems of a create_draft or update_draft input. An empty list: the draft is clean."""
    p = []
    html = _text(inp.get('htmlBody'))
    body = _text(inp.get('body'))
    if re.search(r'<a\s[^>]*href', html, re.I):
        p.append('hyperlink on words (<a href>): the connector rewrites it to google.com/url')
    if 'google.com/url' in html + body:
        p.append('the draft already contains a google.com/url redirect')
    text_html = re.sub(r'<a\s[^>]*>.*?</a>', '', html, flags=re.I | re.S)
    if URL.search(_strip(re.sub(r'<[^>]+>', ' ', text_html).replace('&nbsp;', ' '))) and URL.search(_strip(text_html)):
        p.append('unsplit URL in htmlBody: split it with empty spans')
    if URL.search(_strip(body)) or BARE.search(_strip(body)):
        p.append('URL or bare domain in the plain body')
    return p


def lint_slack(inp):
    """The problems of a slack_send_message_draft input. An empty list: the draft is clean."""
    p = []
    msg = _text(inp.get('message')) or _text(inp.get('text'))
    if len(msg.strip()) < 20:
        p.append('empty or near-empty draft (fewer than 20 characters)')
    if re.search(r'(?<![*\w])\*[^*\n]+\*(?![*\w])', msg):
        p.append('single-asterisk span renders as italics; bold is **double**')
    if re.search(r'<https?://[^|>]+\|[^>]+>', msg):
        p.append('mrkdwn <url|text> link; the draft tool reads standard markdown [text](url)')
    if re.search(r'<add [^>]*>|\[TODO|XXX', msg, re.I):
        p.append('placeholder left in the draft')
    return p


def check(data):
    """(what, problems, skill step) for the hook input, or None when the hook has nothing to say."""
    if not isinstance(data, dict):
        return None
    name = data.get('tool_name')
    inp = data.get('tool_input')
    if not isinstance(name, str) or not isinstance(inp, dict) or not name.startswith('mcp__'):
        return None
    if name.endswith('Gmail__create_draft') or name.endswith('Gmail__update_draft'):
        return 'Gmail draft', lint_gmail(inp), GMAIL_SKILL
    if name.endswith('Slack__slack_send_message_draft'):
        return 'Slack draft', lint_slack(inp), SLACK_SKILL
    return None


def main():
    try:
        found = check(json.loads(sys.stdin.read()))
    except Exception:  # input that is not the hook JSON: let the call through
        return 0
    if not found or not found[1]:
        return 0
    what, problems, skill = found
    sys.stderr.write('%s refused by the draft check (scripts/draft_lint_hook.py): %s. %s Then make the draft again.\n'
                     % (what, '; '.join(problems), skill))
    return 2


if __name__ == '__main__':
    sys.exit(main())
