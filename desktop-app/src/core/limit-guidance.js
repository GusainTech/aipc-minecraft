// What the player reads when Invite is refused, or play ends, because of a limit, and the next
// step. Codes are the protocol LIMIT_CODES; `account` is the public account summary, which tells an
// account on the waitlist apart from a full beta. Times are shown in the player's local time.

function resumeTime(resetAt, now, timeZone) {
    const at = new Date(resetAt), today = new Date(now);
    const day = (date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(at);
    if (day(at) === day(today)) return `at ${time} today`;
    if (day(at) === day(new Date(now + 86400000))) return `at ${time} tomorrow`;
    return `on ${new Intl.DateTimeFormat('en-US', { timeZone, month: 'long', day: 'numeric' }).format(at)} at ${time}`;
}

export function describeLimit(limit, { account = null, ended = false, name = 'Aro', now = Date.now(), timeZone } = {}) {
    const left = ended ? `${name} left your world. ` : '';
    const guidance = (title, detail, action = null, extra = {}) => Object.freeze({ code: limit.code, title, detail: `${left}${detail}`, action, ...extra });
    switch (limit?.code) {
        case 'subscription_required':
            // The free beta has no time limit since 2026-11-02 (no "free hour is up", no interview bonus).
            // The free beta is invite-only (owner decisions 2026-10-22 and 2026-11-02): this account is on the waitlist, at its
            // front when a friend's invite put it there. A friend's invite link or a code lets it in.
            if (account?.inviteRequired) {
                return guidance('You’re on the list', account.queued ? 'You’re at the front of the list.' : 'We’ll email you when it’s your turn.', 'invite');
            }
            if (account?.status === 'none' && !account.billingAvailable) {
                return guidance('The free beta is full', `All free play spots are taken right now, so ${name} can’t join on this account yet.`, 'account');
            }
            return guidance('Your plan isn’t active', `Check your plan in your account to keep playing with ${name}.`, 'account');
        case 'account_usage_exhausted':
            return guidance('This month’s play time is used up', account?.periodEnd
                ? `Your play time renews on ${new Intl.DateTimeFormat('en-US', { timeZone, month: 'long', day: 'numeric' }).format(new Date(account.periodEnd))}.`
                : 'Check your plan in your account.', 'account');
        case 'service_budget_exhausted':
            // The free beta's daily play or the service's own budget (owner 2026-11-16): when play comes back, never that a limit
            // was reached, and no retry before then (`wait` with `resetAt`; renderer.js hides Try connecting again until it).
            return limit.resetAt
                ? guidance(`${name} is taking a short break`, `${name} can play again ${resumeTime(limit.resetAt, now, timeZone)}.`, 'wait', { resetAt: limit.resetAt })
                : guidance(`${name} is taking a short break`, 'Try again later.');
        case 'service_paused':
            return guidance('Aro is paused for now', 'The service is paused for maintenance. Try again a little later.');
        case 'account_in_use':
            return guidance(`${name} is already playing`, `Your account is playing on another computer. Stop ${name} there first.`);
        default:
            return null;
    }
}
