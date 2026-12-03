// The dashboard parts of the Inbox (memo 1421): the Skill Suggestion card, the Quick Access card, and the widgets "Today's focus" and "Asana: due next" of the side
// column. The data of the skill card is that of the skill trial (memo 1418, src/registry.js): the prediction of each
// memo and its other suggestions. No DOM code outside the builders, which take `el` of ui/common.js, so a test can
// import the file.

// ---------- the Skill Suggestion card ----------
// A skill name as a title: "funding-analysis" is "Funding Analysis".
export const skillTitle = (name) => String(name || '').split(/[-_]/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
// The description of a skill without its fixed start: "Use when you draft a reply" is "When you draft a reply".
export function shortDescription(text, max = 130) {
  const t = String(text || '').replace(/^Use when\b/, 'When').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : t;
}
// The memo the card speaks about: the open memo, or else the selected one; when that memo has no skill at all, the
// first memo of the list with a predicted skill. null with no memo.
export function contextMemo(list, { openId = null, selected = null, skills = {}, others = {} } = {}) {
  const has = (m) => skills[m.id]?.kind === 'match' || (others[m.id] || []).length > 0 || skills[m.id]?.kind === 'suggest';
  const now = list.find((m) => m.id === openId) || list.find((m) => m.id === selected) || null;
  if (now && has(now)) return now;
  return list.find((m) => skills[m.id]?.kind === 'match') || now || list[0] || null;
}
// The skill in the middle of the card and the chips under it. picked: the name of a chip she chose for this memo.
// { main, chips }: main is a prediction of kind 'match' or one of the others, or null; chips are the rest, at most 3.
export function suggestionOf(top, others = [], picked = null) {
  const match = top?.kind === 'match' ? top : null;
  const all = [...(match ? [match] : []), ...others];
  const main = all.find((s) => s.skill === picked) || all[0] || null;
  return { main, chips: all.filter((s) => s !== main).slice(0, 3) };
}
// The badge of a skill for the agent of the memo: Available, Sync needed, or that the agent loads no Claude skills.
export function badgeOf(access) {
  if (access?.has === true) return { text: 'Available', level: 'ok', title: access.line };
  if (access?.has === false) return { text: 'Sync needed', level: 'warn', title: `${access.line} ${access.next || ''}`.trim() };
  return { text: 'Not loaded', level: '', title: `${access?.line || ''} ${access?.next || ''}`.trim() };
}
// "Use skill" writes this line into the reply field of the memo. Nothing is sent: she presses Note or Reply.
export const useLine = (name) => `Use the skill ${name} for this memo.`;
// The reply text with the line of a skill in it; a line of another skill from this card goes out.
export function withSkillLine(text, name) {
  const kept = String(text || '').split('\n').filter((line) => !/^Use the skill [a-z0-9][a-z0-9_-]* for this memo\.$/.test(line.trim())).join('\n').trimEnd();
  return kept ? `${kept}\n${useLine(name)}` : useLine(name);
}
// The card. memo: the memo it speaks about, or null. top: its prediction; others: its other suggestions.
// on: { use(memo, name), pick(name), open(memo) }. link: (prediction, memoId) => the address in the System page.
export function suggestCard({ memo, top, others, picked }, el, { on, link = () => null, icon = () => '' } = {}) {
  const box = el('div', { className: 'sg' });
  if (!memo) { box.append(el('p', { className: 'dim' }, 'No memo to suggest a skill for.')); return box; }
  const name = memo.code || `Memo ${memo.id}`;
  const about = el('a', { href: `#memo-${memo.id}`, title: 'Open this memo' }, memo.title ? `${name} · ${memo.title}` : name);
  about.addEventListener('click', (event) => { event.preventDefault(); on.open(memo); });
  box.append(el('p', { className: 'sg-for dim' }, 'For ', about));
  const { main, chips } = suggestionOf(top, others, picked);
  if (!main) {
    if (top?.kind === 'suggest') {
      box.append(el('p', { className: 'sg-none' }, 'No skill fits this memo yet. Work like it repeats: ', el('b', {}, skillTitle(top.name)), ' could be a new skill.'),
        el('a', { className: 'sg-use', href: link(top, memo.id) || '/system#h-skills', title: 'Open a draft of the new skill on the System page. Nothing is saved until you save it there.' }, 'Draft the skill →'));
    } else box.append(el('p', { className: 'sg-none dim' }, 'No skill stands out for this memo.'));
    return box;
  }
  const badge = badgeOf(main.access);
  const pill = el('span', { className: `sg-badge ${badge.level}`.trim(), title: badge.title }, badge.text);
  const edit = link(main, memo.id);
  const pencil = edit ? el('a', { className: 'skill-edit', href: edit, title: main.editable ? `Edit skill ${main.skill}` : `View skill ${main.skill} (hand-made: view only)` }, '✎') : '';
  if (pencil) pencil.setAttribute('aria-label', pencil.title);
  box.append(el('div', { className: 'sg-main' }, icon('skill'),
    el('div', { className: 'sg-text' }, el('b', { title: main.skill }, `“${skillTitle(main.skill)}”`), el('p', {}, shortDescription(main.description))), pill, pencil));
  if (main.reason || main.why) box.append(el('p', { className: 'sg-why dim' }, main.reason || main.why));
  const use = el('button', { type: 'button', className: 'sg-use' }, 'Use Skill →');
  if (main.access?.has === false) {
    use.disabled = true;
    box.append(use, el('p', { className: 'sg-why' }, badge.title));
  } else {
    use.title = `Opens the memo and writes "${useLine(main.skill)}" in its reply field. Nothing is sent until you press Note or Reply.`;
    use.addEventListener('click', (event) => { event.stopPropagation(); on.use(memo, main.skill); });
    box.append(use);
  }
  if (chips.length) {
    const row = el('div', { className: 'sg-chips' }, ...chips.map((s) => {
      const chip = el('button', { type: 'button', title: `${s.skill}: ${shortDescription(s.description, 200)}` }, skillTitle(s.skill));
      chip.addEventListener('click', (event) => { event.stopPropagation(); on.pick(s.skill); });
      return chip;
    }));
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Other suggestions');
    box.append(el('p', { className: 'sg-other dim' }, 'Other suggestions'), row);
  }
  return box;
}

// ---------- the Quick Access card ----------
// The five buttons. Each is a link (href), an action on this page (run), or not built yet (neither): then it shows as
// off, with the words "not built yet", and does nothing.
// layout: the page has the settings of the minimal view (memo 1531); open: they show now.
export function quickItems({ routing = false, theme = '', layout = false, open = false } = {}) {
  return [
    { key: 'charters', label: 'Edit Charters', href: '/system#h-charters', title: 'The charters of your agents, on the System page. Each opens in the editor.' },
    { key: 'routing', label: 'Routing', run: routing ? 'routing' : null, title: routing ? 'Tasks go to an agent automatically. This puts you in the agent picker of the capture field, to pick one by hand for the next task.' : 'Not built yet: there are no routing settings. Tasks go to an agent automatically.' },
    { key: 'skills', label: 'Skills', href: '/system#h-skills', title: 'The skills of your agents, on the System page, with their workstreams and who has them.' },
    { key: 'themes', label: 'Themes', run: theme ? 'theme' : null, title: theme || 'Not built yet.' },
    { key: 'layout', label: 'Layout', run: layout ? 'layout' : null, expanded: layout ? open : undefined, title: layout ? 'Minimal view: pick which widgets show when ADHD mode is off. The settings open under these buttons.' : 'Not built yet: the layout of this page cannot be changed.' },
  ];
}
export function quickAccess(items, el, { run = () => {}, icon = () => '' } = {}) {
  const row = el('div', { className: 'qa-row' }, ...items.map((item) => {
    const inside = [icon(item.key), el('span', {}, item.label)];
    if (item.href) return el('a', { className: 'qa', href: item.href, title: item.title }, ...inside);
    if (item.run) {
      const b = el('button', { type: 'button', className: 'qa', title: item.title }, ...inside);
      b.addEventListener('click', (event) => { event.stopPropagation(); run(item.run); });
      // A button that opens a part of this card says whether the part is open.
      if (item.expanded !== undefined) b.setAttribute('aria-expanded', String(item.expanded));
      return b;
    }
    // Not built yet: not a button and not a link, so no click and no place in the tab order; the words say why.
    const off = el('span', { className: 'qa off', title: item.title }, ...inside, el('small', {}, 'not built yet'));
    off.setAttribute('aria-disabled', 'true');
    return off;
  }));
  return row;
}

// ---------- the widget "Asana: due next" (memo 1623) ----------
// A small card of the side column, over the Today card: her open Asana tasks that have a due date, the soonest first, the overdue ones at
// the top. The data is that of GET /api/asana/mine (src/app.js), the file data/asana-mine.json that the agents write:
// { updated, tasks: [{ gid, name, due_on, project, parent, url }] }. The card only reads; it has no button.
export const ASANA_TITLE = 'Asana: due next';
export const ASANA_MAX = 10;
export const ASANA_NONE = 'No Asana list yet.';
// A day of the calendar, or null: 2026-02-31 and "soon" are no day, and such a task counts as one with no due date.
const asanaDate = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const at = Date.parse(`${v}T12:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === v ? v : null;
};
// When a task is due, in words relative to today (both YYYY-MM-DD, today in her time zone): "today", "tomorrow",
// "Fri Nov 14" (with the year when it is another year), "1 day overdue", "3 days overdue".
export function asanaDue(due, today) {
  const days = Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
  if (days < 0) return days === -1 ? '1 day overdue' : `${-days} days overdue`;
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  const part = (options) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${due}T12:00:00Z`));
  const words = `${part({ weekday: 'short' })} ${part({ month: 'short' })} ${part({ day: 'numeric' })}`;
  return due.slice(0, 4) === today.slice(0, 4) ? words : `${words}, ${due.slice(0, 4)}`;
}
// What the card shows. data: the answer of the server, or nothing. today: YYYY-MM-DD in her time zone.
//   state 'none': no file yet, or an empty one (no time and no task): the card says ASANA_NONE.
//   state 'list': rows (at most max, each { name, url, due, words, late, today, from }), more (tasks with a date past
//   the rows), undated (tasks with no due date; they are counted, never listed), updated (the time of the file).
// from: the project, and the parent task of a subtask: "Fundraising · part of Year-end appeal".
export function asanaModel(data, today, max = ASANA_MAX) {
  const tasks = Array.isArray(data?.tasks) ? data.tasks.filter((t) => t && typeof t.name === 'string' && t.name.trim()) : [];
  const updated = typeof data?.updated === 'string' && !Number.isNaN(Date.parse(data.updated)) ? data.updated : null;
  if (!tasks.length && !updated) return { state: 'none', rows: [], more: 0, undated: 0, updated: null };
  // The soonest first, so the overdue ones are at the top, the longest overdue first. The same day: the order of the file.
  const dated = tasks.map((t, i) => ({ t, i, due: asanaDate(t.due_on) })).filter((r) => r.due).sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.i - b.i));
  const rows = dated.slice(0, max).map(({ t, due }) => ({
    name: t.name.trim(),
    // Only an address of Asana becomes a link; any other text shows the name with no link.
    url: typeof t.url === 'string' && /^https:\/\/app\.asana\.com\/\S*$/.test(t.url) ? t.url : '',
    due, words: asanaDue(due, today), late: due < today, today: due === today,
    from: [typeof t.project === 'string' ? t.project.trim() : '', typeof t.parent === 'string' && t.parent.trim() ? `part of ${t.parent.trim()}` : ''].filter(Boolean).join(' · '),
  }));
  return { state: 'list', rows, more: dated.length - rows.length, undated: tasks.length - dated.length, updated };
}
// The line under the rows, or '': "4 more tasks with a due date. 2 tasks have no due date."
export function asanaCount(model) {
  const lines = [];
  if (model.more) lines.push(`${model.more} more ${model.more === 1 ? 'task' : 'tasks'} with a due date.`);
  if (model.undated) lines.push(model.undated === 1 ? '1 task has no due date.' : `${model.undated} tasks have no due date.`);
  return lines.join(' ');
}
// The time of the file in words, so she sees how old the list is: "Updated Fri, Nov 13, 8:30 AM" in her time zone.
export function asanaUpdated(updated, timeZone) {
  if (!updated) return 'Updated: the file gives no time.';
  const options = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  let when;
  try { when = new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(new Date(updated)); } catch { when = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(new Date(updated)); }
  return `Updated ${when}`;
}
// The body of the card, under its heading (the heading is in the page, so the card has a name before the data).
// All of it is plain text: the name of a task is a link that opens Asana in a new tab, and "overdue" is a word.
export function asanaCard(model, el, { timeZone = 'UTC' } = {}) {
  const box = el('div', { className: 'asana' });
  if (model.state === 'none') { box.append(el('p', { className: 'dim asana-empty' }, ASANA_NONE)); return box; }
  if (model.rows.length) {
    box.append(el('ul', { className: 'asana-list' }, ...model.rows.map((r) => el('li', { className: 'asana-task' },
      r.url ? el('a', { className: 'asana-name', href: r.url, target: '_blank', rel: 'noopener noreferrer', title: 'Open this task in Asana, in a new tab' }, r.name) : el('span', { className: 'asana-name' }, r.name),
      // The space is for a reader that joins the parts of a row: "Call the printer due tomorrow".
      el('span', { className: r.late ? 'asana-due late' : r.today ? 'asana-due today' : 'asana-due' }, r.late ? r.words : `due ${r.words}`),
      r.from ? el('small', { className: 'asana-from' }, r.from) : ''))));
  } else box.append(el('p', { className: 'dim asana-empty' }, 'No open task with a due date.'));
  const count = asanaCount(model);
  if (count) box.append(el('p', { className: 'dim asana-count' }, count));
  box.append(el('p', { className: 'dim asana-updated' }, asanaUpdated(model.updated, timeZone)));
  return box;
}

// ---------- the card "Today's focus" (SYS-183) ----------
// A small card of the side column, over "Asana: due next": what she is to do today (from Asana, the memos and the
// calendar) and the time the time tracker tracked on each thing. The data is that of GET /api/focus/today (src/app.js), the
// file data/focus-today.json that an agent writes: { updated, date, note, items: [{ title, why, url, source,
// spent_min, matched }], other: [{ task, min }], tracked_min }. The card only reads; it has no button.
export const FOCUS_TITLE = "Today's focus";
// Minutes in words: "1 h 05 m", "25 m", "0 m".
export function focusTime(min) {
  const m = typeof min === 'number' && Number.isFinite(min) && min > 0 ? Math.round(min) : 0;
  return m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`;
}
// An address the card may link to: one of Asana (a new tab), or a path of this server ("/inbox#memo-1739"). Else ''.
export const focusUrl = (v) => (typeof v === 'string' && (/^https:\/\/app\.asana\.com\/\S*$/.test(v) || /^\/(?![\/\\])[^\s\\]*$/.test(v)) ? v : '');
// What the card shows, or null: no file, or a file of another day than today (YYYY-MM-DD in her time zone), hides the card.
//   rows: each { title, why, url, external, min, time, pct (its minutes against the largest of the rows, 0 to 100), matched }.
//   other: the tasks the time tracker tracked that are part of no row, otherMin: their minutes together; note; updated.
export function focusModel(data, today) {
  if (!data || typeof data !== 'object' || typeof data.date !== 'string' || data.date !== today) return null;
  const mins = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const items = (Array.isArray(data.items) ? data.items : []).filter((t) => t && text(t.title));
  const top = Math.max(0, ...items.map((t) => mins(t.spent_min)));
  const rows = items.map((t) => {
    const url = focusUrl(t.url);
    const min = mins(t.spent_min);
    return { title: text(t.title), why: text(t.why), url, external: Boolean(url) && !url.startsWith('/'), min, time: focusTime(min), pct: top ? Math.round((min / top) * 100) : 0,
      matched: Array.isArray(t.matched) ? t.matched.map(text).filter(Boolean) : [] };
  });
  const other = (Array.isArray(data.other) ? data.other : []).filter((t) => t && text(t.task)).map((t) => ({ task: text(t.task), min: mins(t.min), time: focusTime(mins(t.min)) }));
  return { rows, other, otherMin: other.reduce((sum, t) => sum + t.min, 0), note: text(data.note),
    updated: typeof data.updated === 'string' && !Number.isNaN(Date.parse(data.updated)) ? data.updated : null };
}
// The line at the foot: "tracked time · updated 25 min ago". age: the words of a time (ui/common.js age).
export const focusFrom = (updated, age) => `tracked time · ${updated ? `updated ${age(updated)}` : 'the file gives no time'}`;
// The body of the card, under its heading. All of it is plain text (el sets text, never HTML): a row for each thing
// with its title (a link when it has an address), the time, a thin bar against the largest row, and the reason in
// small dim words; then the other tracked time, with its tasks in a <details>; then the source and the age.
export function focusCard(model, el, { age = () => '' } = {}) {
  const box = el('div', { className: 'focus' });
  if (model.note) box.append(el('p', { className: 'dim focus-note' }, model.note));
  if (model.rows.length) {
    box.append(el('ul', { className: 'focus-list' }, ...model.rows.map((r) => {
      const fill = el('span', { className: 'focus-fill' });
      fill.style?.setProperty('--pct', `${r.pct}%`);
      const bar = el('span', { className: 'focus-bar' }, fill);
      bar.setAttribute('aria-hidden', 'true');
      const name = !r.url ? el('span', { className: 'focus-name' }, r.title)
        : r.external ? el('a', { className: 'focus-name', href: r.url, target: '_blank', rel: 'noopener noreferrer', title: 'Open this task in Asana, in a new tab' }, r.title)
          : el('a', { className: 'focus-name', href: r.url }, r.title);
      return el('li', { className: 'focus-item', title: r.matched.length ? `Tracked as: ${r.matched.join('; ')}` : '' },
        name, el('span', { className: r.min ? 'focus-time' : 'focus-time none' }, r.time), bar, r.why ? el('small', { className: 'focus-why' }, r.why) : '');
    })));
  } else box.append(el('p', { className: 'dim focus-empty' }, 'Nothing is listed for today.'));
  const line = `Other tracked time: ${focusTime(model.otherMin)}`;
  if (model.other.length) {
    box.append(el('details', { className: 'focus-other' }, el('summary', {}, line),
      el('ul', { className: 'focus-other-list' }, ...model.other.map((t) => el('li', {}, el('span', { className: 'focus-other-task' }, t.task), el('span', { className: 'focus-other-time' }, t.time))))));
  } else box.append(el('p', { className: 'dim focus-other' }, line));
  box.append(el('p', { className: 'dim focus-from' }, focusFrom(model.updated, age)));
  return box;
}
