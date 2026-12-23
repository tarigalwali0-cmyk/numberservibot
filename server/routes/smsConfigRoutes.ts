import type { Express } from 'express';
import { telegrafServiceManager } from '../bot/telegrafBot.ts';
import { db } from '../db.ts';
import { requireAdminAuth } from '../security/auth.ts';
import {
  getSmsReplacementPolicy,
  updateSmsReplacementPolicy,
  type SmsReplacementPolicy,
} from '../services/grizzlyAutoReplace.ts';
import { runDeferredCancelBackgroundWorker } from '../services/smsOrderActions.ts';
import {
  createSmsEndpointMapping,
  deleteSmsEndpointMapping,
  listAllowlistedSmsProviders,
  listSmsEndpointMappings,
  setAllSmsEndpointMappingsActive,
  updateSmsEndpointMapping,
  type CreateSmsEndpointMappingInput,
} from '../services/smsProviderAbstraction.ts';
import { sanitizePublicErrorMessage } from './sharedHelpers.ts';

export function registerSmsConfigRoutes(app: Express): void {
  app.get('/api/sms-config/mappings', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      providers: listAllowlistedSmsProviders(),
      mappings: listSmsEndpointMappings(),
      telegraf: telegrafServiceManager.getStatus(),
      replacementPolicy: getSmsReplacementPolicy(),
      deferredCancels: db.listDeferredCancels(30),
    });
  });

  app.get('/api/sms-config/replacement-policy', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      policy: getSmsReplacementPolicy(),
    });
  });

  app.put('/api/sms-config/replacement-policy', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as Partial<SmsReplacementPolicy>;
    const policy = updateSmsReplacementPolicy({
      autoReplaceEnabled:
        typeof body.autoReplaceEnabled === 'boolean' ? body.autoReplaceEnabled : undefined,
      autoReplaceTimeoutSec:
        body.autoReplaceTimeoutSec !== undefined ? Number(body.autoReplaceTimeoutSec) : undefined,
      maxFreeReplacements:
        body.maxFreeReplacements !== undefined ? Number(body.maxFreeReplacements) : undefined,
      unlimitedReplacements:
        typeof body.unlimitedReplacements === 'boolean' ? body.unlimitedReplacements : undefined,
      avoidDuplicateNumbers:
        typeof body.avoidDuplicateNumbers === 'boolean' ? body.avoidDuplicateNumbers : undefined,
      queueEarlyCancelAutoRetry:
        typeof body.queueEarlyCancelAutoRetry === 'boolean'
          ? body.queueEarlyCancelAutoRetry
          : undefined,
      instantSwapWithBackgroundCancel:
        typeof body.instantSwapWithBackgroundCancel === 'boolean'
          ? body.instantSwapWithBackgroundCancel
          : undefined,
    });
    res.json({ ok: true, policy });
  });

  app.get('/api/sms-config/deferred-cancels', requireAdminAuth, (_req, res) => {
    const jobs = db.listDeferredCancels(50);
    const pendingCount = jobs.filter((j) => j.status === 'pending').length;
    res.json({
      ok: true,
      pendingCount,
      jobs,
    });
  });

  app.post('/api/sms-config/deferred-cancels/run', requireAdminAuth, async (_req, res) => {
    try {
      const summary = await runDeferredCancelBackgroundWorker();
      const jobs = db.listDeferredCancels(50);
      const pendingCount = jobs.filter((j) => j.status === 'pending').length;
      res.json({
        ok: true,
        summary,
        pendingCount,
        jobs,
      });
    } catch (err) {
      res.status(500).json({
        error: sanitizePublicErrorMessage(err, 'Failed to run deferred cancellation sweep.'),
      });
    }
  });

  app.post('/api/sms-config/mappings', requireAdminAuth, (req, res) => {
    try {
      const body = (req.body ?? {}) as Partial<CreateSmsEndpointMappingInput> & {
        syncToBotCatalog?: boolean;
      };
      const created = createSmsEndpointMapping({
        buttonLabel: String(body.buttonLabel ?? ''),
        providerId: String(body.providerId ?? ''),
        endpointUrl: body.endpointUrl ? String(body.endpointUrl) : undefined,
        country_id: String(body.country_id ?? ''),
        countryName: body.countryName ? String(body.countryName) : undefined,
        service_id: String(body.service_id ?? ''),
        serviceName: body.serviceName ? String(body.serviceName) : undefined,
        priceUsd: body.priceUsd !== undefined ? Number(body.priceUsd) : 1.0,
        rowWidth: body.rowWidth === 'half' ? 'half' : 'full',
        isActive: body.isActive !== false,
      });

      let syncedServiceId: number | null = null;
      if (body.syncToBotCatalog) {
        const firstCat = db.getCategories()[0];
        if (firstCat) {
          syncedServiceId = db.addService(
            firstCat.id,
            created.buttonLabel,
            `SMS API ${created.providerName} (${created.service_id}:${created.country_id})`,
            created.priceUsd,
            1,
            1,
            'sms',
            `${created.service_id}:${created.country_id}`,
            created.providerName
          );
          db.addBotButton({
            label: created.buttonLabel,
            target_type: 'service',
            target_value: String(syncedServiceId),
            row_width: created.rowWidth,
            is_active: created.isActive,
          });
        }
      }

      res.status(201).json({
        ok: true,
        mapping: created,
        syncedServiceId,
        mappings: listSmsEndpointMappings(),
        telegraf: telegrafServiceManager.getStatus(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create SMS endpoint mapping.',
      });
    }
  });

  app.patch('/api/sms-config/mappings/bulk-active', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as { isActive?: unknown };
    if (typeof body.isActive !== 'boolean') {
      res.status(400).json({ error: 'isActive boolean value is required.' });
      return;
    }
    const mappings = setAllSmsEndpointMappingsActive(body.isActive);
    res.json({
      ok: true,
      isActive: body.isActive,
      updatedCount: mappings.length,
      mappings,
      telegraf: telegrafServiceManager.getStatus(),
    });
  });

  app.patch('/api/sms-config/mappings/:id', requireAdminAuth, (req, res) => {
    try {
      const id = String(req.params.id ?? '').trim();
      const updated = updateSmsEndpointMapping(
        id,
        (req.body ?? {}) as Partial<CreateSmsEndpointMappingInput>
      );
      if (!updated) {
        res.status(404).json({ error: 'Endpoint mapping not found.' });
        return;
      }
      res.json({
        ok: true,
        mapping: updated,
        mappings: listSmsEndpointMappings(),
        telegraf: telegrafServiceManager.getStatus(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update SMS endpoint mapping.',
      });
    }
  });

  app.delete('/api/sms-config/mappings/:id', requireAdminAuth, (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!deleteSmsEndpointMapping(id)) {
      res.status(404).json({ error: 'Endpoint mapping not found.' });
      return;
    }
    res.json({
      ok: true,
      mappings: listSmsEndpointMappings(),
      telegraf: telegrafServiceManager.getStatus(),
    });
  });

  app.post('/api/sms-config/test-purchase', requireAdminAuth, async (req, res) => {
    const body = (req.body ?? {}) as {
      providerId?: string;
      country_id?: string;
      service_id?: string;
      endpointUrl?: string;
      liveExecute?: boolean;
    };
    const { controller } = telegrafServiceManager.getBundle();
    const result = await controller.testParameterizedCommand({
      providerId: String(body.providerId ?? ''),
      country_id: String(body.country_id ?? ''),
      service_id: String(body.service_id ?? ''),
      endpointUrl: body.endpointUrl ? String(body.endpointUrl) : undefined,
      liveExecute: Boolean(body.liveExecute),
    });
    res.status(result.ok ? 200 : 400).json(result);
  });
}
