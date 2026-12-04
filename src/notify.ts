import type { Config } from './config.js';
import { toTransportError } from './send/transport.js';
import type { Transport } from './types.js';
import { log } from './util/log.js';

const PREFIX = '[emailagent] ';

/**
 * Sends a short plain-text alert to the team (REPORT_EMAILS, or the approvers). It has no
 * marketing footer and goes to the team only. Failures are logged, never thrown, so an alert
 * can never break the job that raised it.
 */
export async function notifyTeam(deps: { cfg: Config; transport: Transport }, subject: string, text: string): Promise<void> {
  try {
    const recipients = deps.cfg.people.reportTo;
    const line = subject.replace(/[\r\n]+/g, ' ').trim();
    const fullSubject = line.startsWith(PREFIX.trim()) ? line : `${PREFIX}${line}`;
    let failed = 0;
    for (const to of recipients) {
      try {
        await deps.transport.send({
          from: deps.cfg.mail.from,
          to,
          replyTo: null,
          subject: fullSubject,
          html: '',
          text: text.endsWith('\n') ? text : `${text}\n`,
          headers: {},
        });
      } catch (err) {
        failed += 1;
        const e = toTransportError(err);
        log.warn('team alert not sent', { responseCode: e.responseCode, permanent: e.permanent });
      }
    }
    if (failed > 0) log.error('team alert failed for some recipients', { failed, total: recipients.length });
  } catch (err) {
    log.error('team alert failed', { error: err instanceof Error ? err.name : 'unknown' });
  }
}
