import { parseProgramBlueprintFile } from '@/models/plan-file';
import { showSnackbar } from '@/store/app';
import { fetchUpcomingSessions, savePlan, setActivePlan } from '@/store/program';
import { executePlanSync, setPlanSyncSettings } from '@/store/settings';
import { AddEffectFn } from '@/store/store';
import { toUrlSafeHexString } from '@/utils/to-url-safe-hex-string';
import { uuid } from '@/utils/uuid';
import { TaskAbortError } from '@reduxjs/toolkit';

export function addPlanSyncEffects(addEffect: AddEffectFn) {
  addEffect(
    executePlanSync,
    async (
      { payload: { settings, force } },
      { getState, dispatch, extra: { logger, encryptionService, tolgee }, cancelActiveListeners, throwIfCancelled },
    ) => {
      cancelActiveListeners();
      settings ??= getState().settings.planSyncSettings;
      const { endpoint, apiKey } = settings;

      if (!endpoint?.trim()) {
        return;
      }

      try {
        throwIfCancelled();

        const headers: Record<string, string> = {};
        if (apiKey?.trim()) {
          headers['X-Api-Key'] = apiKey;
        }
        const response = await fetch(endpoint, { headers });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        const bytes = new Uint8Array(await response.arrayBuffer());

        throwIfCancelled();

        const hash = toUrlSafeHexString(await encryptionService.sha256(bytes));
        if (!force && hash === settings.lastSyncedPlanHash) {
          return;
        }

        const result = parseProgramBlueprintFile(bytes);
        if (!result.ok) {
          throw new Error(`Invalid plan file: ${result.error}`);
        }

        throwIfCancelled();

        const programId = settings.subscribedProgramId ?? uuid();
        const planChanged = hash !== settings.lastSyncedPlanHash;
        if (planChanged) {
          dispatch(savePlan({ programId, programBlueprint: result.blueprint }));
          // A fresh install's default plan is empty; make the subscription active then
          // so the synced plan is usable without any further taps.
          const activeProgram = getState().program.savedPrograms[getState().program.activePlanId];
          if (!activeProgram?.sessions.length) {
            dispatch(setActivePlan({ activePlanId: programId }));
          }
          dispatch(fetchUpcomingSessions());
        }
        dispatch(
          setPlanSyncSettings({
            ...settings,
            subscribedProgramId: programId,
            lastSyncedPlanHash: hash,
          }),
        );

        if (planChanged) {
          dispatch(
            showSnackbar({
              text: tolgee.t('plan.sync.updated.message', { planName: result.blueprint.name }),
            }),
          );
        } else if (force) {
          dispatch(showSnackbar({ text: tolgee.t('plan.sync.up_to_date.message') }));
        }
        logger.info(`Plan sync completed for program ${programId} (changed: ${planChanged})`);
      } catch (error) {
        if (error instanceof TaskAbortError) {
          logger.info('Cancelled due to concurrent plan sync');
          return;
        }
        logger.warn('Failed to sync plan from remote', error);
        // Only surface errors on user-initiated syncs; background syncs fail quietly
        // (the phone may simply be away from a self-hosted server).
        if (force) {
          dispatch(showSnackbar({ text: tolgee.t('plan.sync.error.message') }));
        }
      }
    },
  );
}
