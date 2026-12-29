/**
 * Host half of dsh-notice.
 *
 * The feature is entirely a Client concern: it observes the Session Controller
 * list and the optional job controller roster. Keeping the host entry empty
 * avoids adding another host service just to carry browser notifications.
 */
export const name = 'dsh-notice'
export const inject = []
export function apply() {}
