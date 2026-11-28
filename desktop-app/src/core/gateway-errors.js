// The plain English notices the app shows for a companion service failure. Pure module: no I/O,
// no electron. Keys are the gateway client's failure reasons (src/main/gateway-client.js).

/** One single-line notice per gateway client failure reason. */
export const GATEWAY_NOTICES = Object.freeze({
    'not-confirmed': 'Confirm your age before Aro can start.',
    'not-configured': 'Aro isn’t available in this version yet.',
    'secure-storage-unavailable': 'Windows could not protect your Aro sign-in on this PC, so Aro cannot start.',
    network: 'Could not reach Aro. Check your internet connection, then try again.',
    'age-restricted': 'Aro is only for people 16 and older.',
    'device-revoked': 'This PC can no longer use Aro.',
    'registration-limited': 'Too many sign-ups to Aro from this PC today. Try again tomorrow.',
    'rate-limited': 'Aro is sending too many requests. It will slow down and answer again shortly.',
    'service-budget': 'Aro has reached its play limit for now. Try again later.',
    'service-disabled': 'Aro is paused right now. Try again later.',
    'service-unavailable': 'Aro is not available right now. Try again later.',
    'bad-response': 'Aro sent an unexpected answer. Try again later.'
});
