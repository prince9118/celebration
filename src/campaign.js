import { renderDec25Email } from './template.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CampaignRunner {
  constructor({ config, store, mailer, logger = console }) {
    this.config = config;
    this.store = store;
    this.mailer = mailer;
    this.logger = logger;
    this.isRunning = false;
  }

  async run({ year, dryRun = this.config.mailMode === 'dry-run', limit = Infinity } = {}) {
    if (this.isRunning) {
      return { skipped: true, reason: 'campaign-already-running' };
    }

    const targetYear = Number(year || new Date().getUTCFullYear());
    this.isRunning = true;

    const summary = {
      year: targetYear,
      dryRun,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      eligible: 0,
      alreadySent: 0,
      sent: 0,
      failed: 0,
      errors: [],
    };

    try {
      const subscribers = this.store.getActiveSubscribers();
      const customTemplate = this.store.getTemplate?.() || null;
      const deliveryMap = dryRun ? {} : this.store.getYearDeliveryMap(targetYear);
      const queue = [];

      for (const subscriber of subscribers) {
        if (!dryRun && deliveryMap[subscriber.email]?.status === 'sent') {
          summary.alreadySent += 1;
          continue;
        }
        queue.push(subscriber);
        if (queue.length >= limit) break;
      }

      summary.eligible = queue.length;
      const minIntervalMs = Math.ceil(1000 / Math.max(1, this.config.rateLimitPerSec));

      for (let i = 0; i < queue.length; i += this.config.batchSize) {
        const batch = queue.slice(i, i + this.config.batchSize);

        for (const subscriber of batch) {
          const emailPayload = renderDec25Email({
            subscriber,
            config: this.config,
            year: targetYear,
            template: customTemplate,
          });

          const startedMs = Date.now();
          let lastError = null;
          let sentResult = null;
          let attempts = 0;

          for (let attempt = 1; attempt <= this.config.maxRetries; attempt += 1) {
            attempts = attempt;
            try {
              sentResult = await this.mailer.sendEmail(
                {
                  to: subscriber.email,
                  subject: emailPayload.subject,
                  text: emailPayload.text,
                  html: emailPayload.html,
                  unsubscribeUrl: emailPayload.unsubscribeUrl,
                },
                { dryRun, folder: `dec25-${targetYear}` }
              );
              lastError = null;
              break;
            } catch (err) {
              lastError = err;
              if (attempt < this.config.maxRetries) {
                await sleep(this.config.retryBaseDelayMs * 2 ** (attempt - 1));
              }
            }
          }

          if (sentResult && !lastError) {
            summary.sent += 1;
            if (!dryRun) {
              this.store.recordDelivery(targetYear, subscriber.email, {
                status: 'sent',
                sentAt: new Date().toISOString(),
                attempts,
                provider: sentResult.provider,
                messageId: sentResult.messageId,
              });
            }
          } else {
            summary.failed += 1;
            const errorMessage = lastError ? lastError.message : 'Unknown delivery error';
            summary.errors.push({ email: subscriber.email, error: errorMessage });
            if (!dryRun) {
              this.store.recordDelivery(targetYear, subscriber.email, {
                status: 'failed',
                attempts,
                lastError: errorMessage,
              });
            }
          }

          const elapsedMs = Date.now() - startedMs;
          if (!dryRun && elapsedMs < minIntervalMs) {
            await sleep(minIntervalMs - elapsedMs);
          }
        }
      }

      summary.finishedAt = new Date().toISOString();
      this.logger.log?.(
        `[campaign] year=${targetYear} dryRun=${dryRun} eligible=${summary.eligible} sent=${summary.sent} failed=${summary.failed} alreadySent=${summary.alreadySent}`
      );
      return summary;
    } finally {
      this.isRunning = false;
    }
  }
}
