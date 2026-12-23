import express from 'express';
import { registerAdminAuthRoutes } from './security/auth.ts';
import { applySecurityFirewall, payloadSanitizerMiddleware } from './security/firewall.ts';
import { registerAdminBotRoutes } from './routes/adminBotRoutes.ts';
import { registerAdminCoreRoutes } from './routes/adminCoreRoutes.ts';
import { registerProviderCatalogRoutes } from './routes/providerCatalogRoutes.ts';
import { registerSmsConfigRoutes } from './routes/smsConfigRoutes.ts';
import { registerStorefrontRoutes } from './routes/storefrontRoutes.ts';
import {
  registerDeferredCancelAlertHandler,
  runAutoReplaceWatchdogSweep,
} from './services/smsOrderActions.ts';
import { telegramBot } from './telegramBot.ts';

export function createApp(): express.Express {
  const instance = express();

  applySecurityFirewall(instance);
  instance.use(express.json({ limit: '1mb' }));
  instance.use(payloadSanitizerMiddleware);

  // Auth & Role Gate routes must be mounted alongside firewall
  registerAdminAuthRoutes(instance);

  // Domain route modules
  registerStorefrontRoutes(instance);
  registerAdminCoreRoutes(instance);
  registerAdminBotRoutes(instance);
  registerProviderCatalogRoutes(instance);
  registerSmsConfigRoutes(instance);

  return instance;
}

export const app = createApp();

// ---- Background Zero-Fee Auto-Replace Watchdog (GrizzlySMS & SMS Orders) ----
registerDeferredCancelAlertHandler((job, kind) =>
  telegramBot.notifyAdminDeferredCancelAlert(job, kind)
);

let watchdogRunning = false;
const autoReplaceWatchdogTimer = setInterval(() => {
  if (watchdogRunning) return;
  watchdogRunning = true;
  void runAutoReplaceWatchdogSweep(
    (event) => telegramBot.notifyWatchdogOrderEvent(event),
    {
      onDeferredCancelAlert: (job, kind) =>
        telegramBot.notifyAdminDeferredCancelAlert(job, kind),
    }
  )
    .catch((err) => {
      console.error('[SmsAutoReplaceWatchdog] Sweep error:', err);
    })
    .finally(() => {
      watchdogRunning = false;
    });
}, 5_000);
autoReplaceWatchdogTimer.unref();
