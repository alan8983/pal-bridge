// Operator commands (run on the VM):
//   npm run add-user -- "Name"   new user with no circle (e.g. the reviewer test account)
//   npm run rekey -- "Name"      lost key: issue a new one; the old key and every connected Agent's token stop working
//   npm run link-code -- "Name"  code to connect an Agent to this account again (10 min), e.g. when none of its Agents can connect
//   npm run rekey -- <user_id>   either command, by account id — use this if a duplicate nickname makes the name ambiguous
//   npm run funnel               onboarding totals (invite page opened ... first message sent); nothing about who
import { createUser, issueKey, newLinkCode } from './auth.ts';
import { db, FUNNEL } from './db.ts';

const [cmd, name] = process.argv.slice(2);
if (cmd === 'funnel') {
  const rows = db.prepare('SELECT event, count FROM funnel').all() as { event: string; count: number }[];
  console.log(JSON.stringify(Object.fromEntries(FUNNEL.map((e) => [e, rows.find((r) => r.event === e)?.count ?? 0]))));
} else if (cmd === 'add-user' && name) {
  const user = createUser(name);
  console.log(JSON.stringify({ user_id: user.id, api_key: issueKey(user.id) }));
} else if ((cmd === 'rekey' || cmd === 'link-code') && name) {
  // Match by id OR nickname: an attacker who registers a second account with the victim's nickname could otherwise
  // make the name ambiguous and block an emergency rekey (DoS). Passing the user_id is always unambiguous.
  const rows = db.prepare('SELECT id FROM users WHERE id = ? OR display_name = ?').all(name, name) as { id: string }[];
  if (rows.length !== 1) {
    console.error(`${rows.length} users matching "${name}"; need exactly 1 — pass the user_id to disambiguate`);
    process.exit(1);
  }
  console.log(JSON.stringify(cmd === 'rekey'
    ? { user_id: rows[0].id, api_key: issueKey(rows[0].id) }
    : { user_id: rows[0].id, link_code: newLinkCode(rows[0].id, Date.now()) }));
} else {
  console.error('usage: npm run add-user -- "<name>"  |  npm run rekey -- "<name>"  |  npm run link-code -- "<name>"  |  npm run funnel');
  process.exit(1);
}
